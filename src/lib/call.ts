import { TNSRTCIceCandidate, TNSRTCPeerConnection, TNSRTCSdpType, TNSRTCSessionDescription } from '@triniwiz/nativescript-webrtc';
import type { TNSRTCDataChannel, TNSRTCMediaStream, TNSRTCMediaStreamTrack } from '@triniwiz/nativescript-webrtc';
import type { SignalMessage, Signaling } from './signaling';

export type CallState = 'waiting' | 'connecting' | 'connected' | 'reconnecting' | 'ended';

export type PeerMessage =
  | { type: 'hello'; name: string; filter: string }
  | { type: 'chat'; text: string }
  | { type: 'reaction'; emoji: string }
  | { type: 'filter'; filter: string };

export interface CallOptions {
  name: string;
  /** Replies to chat messages; used by the loopback peer. */
  echo?: boolean;
  audio?: TNSRTCMediaStreamTrack | null;
  video?: TNSRTCMediaStreamTrack | null;
  filter?: string;
}

export class Call {
  state: CallState = 'waiting';
  peerName = '';
  remoteStream: TNSRTCMediaStream | null = null;

  onStateChange?: (state: CallState) => void;
  onRemoteStream?: (stream: TNSRTCMediaStream | null) => void;
  onPeerMessage?: (message: PeerMessage) => void;
  onSystemMessage?: (text: string) => void;
  onError?: (message: string) => void;

  private pc: TNSRTCPeerConnection | null = null;
  private channel: TNSRTCDataChannel | null = null;
  private pendingCandidates: TNSRTCIceCandidate[] = [];
  private remoteDescriptionSet = false;
  private filter: string;

  constructor(private signaling: Signaling, private options: CallOptions) {
    this.filter = options.filter ?? 'none';
    signaling.onMessage((message) => this.handle(message).catch((e) => this.fail(e)));
    signaling.onClose((reason) => {
      this.onError?.(reason);
      this.setState('ended');
    });
  }

  get chatAvailable() {
    return this.channel?.readyState === 'open';
  }

  async offer() {
    const pc = this.createPeer();
    this.attachChannel(pc.createDataChannel('chat', { ordered: true }));
    this.setState('connecting');
    const offer = await pc.createOffer({});
    await pc.setLocalDescription(offer);
    this.signaling.send({ type: 'offer', sdp: offer.sdp, name: this.options.name });
  }

  send(message: PeerMessage) {
    if (!this.chatAvailable) return false;
    this.channel!.send(JSON.stringify(message));
    return true;
  }

  setFilter(filter: string) {
    this.filter = filter;
    this.send({ type: 'filter', filter });
  }

  replaceTrack(kind: 'audio' | 'video', track: TNSRTCMediaStreamTrack | null) {
    this.options[kind] = track;
    const sender = this.pc?.getSenders?.().find((s) => s.track?.kind === kind);
    if (sender && track) sender.replaceTrack(track);
  }

  hangUp() {
    this.signaling.send({ type: 'bye' });
    this.closePeer();
    this.signaling.close();
    this.setState('ended');
  }

  private async handle(message: SignalMessage) {
    switch (message.type) {
      case 'joined':
        if (message.peers.length) {
          this.peerName = message.peers[0];
          this.setState('connecting');
        } else {
          this.setState('waiting');
        }
        break;
      case 'peer-joined':
        this.closePeer();
        this.peerName = message.name;
        this.onSystemMessage?.(`${message.name} joined`);
        await this.offer();
        break;
      case 'offer': {
        this.closePeer();
        if (message.name) this.peerName = message.name;
        this.setState('connecting');
        const pc = this.createPeer();
        await pc.setRemoteDescription(new TNSRTCSessionDescription(TNSRTCSdpType.OFFER, message.sdp));
        await this.remoteDescriptionReady();
        const answer = await pc.createAnswer({});
        await pc.setLocalDescription(answer);
        this.signaling.send({ type: 'answer', sdp: answer.sdp, name: this.options.name });
        break;
      }
      case 'answer':
        if (message.name) this.peerName = message.name;
        await this.pc?.setRemoteDescription(new TNSRTCSessionDescription(TNSRTCSdpType.ANSWER, message.sdp));
        await this.remoteDescriptionReady();
        break;
      case 'candidate': {
        const candidate = new TNSRTCIceCandidate(message.candidate, message.sdpMid, message.sdpMLineIndex);
        if (this.pc && this.remoteDescriptionSet) await this.addCandidate(candidate);
        else this.pendingCandidates.push(candidate);
        break;
      }
      case 'peer-left':
      case 'bye':
        if (this.peerName) this.onSystemMessage?.(`${this.peerName} left`);
        this.closePeer();
        this.peerName = '';
        this.setState('waiting');
        break;
      case 'full':
        this.fail(new Error('That room already has two people in it'));
        this.signaling.close();
        this.setState('ended');
        break;
      case 'error':
        this.fail(new Error(message.message));
        break;
    }
  }

  private createPeer() {
    const pc = new TNSRTCPeerConnection();
    this.pc = pc;
    this.remoteDescriptionSet = false;
    this.pendingCandidates = [];
    pc.onIceCandidate((c) => {
      if (this.pc !== pc || !c) return;
      this.signaling.send({ type: 'candidate', candidate: c.sdp, sdpMid: c.sdpMid, sdpMLineIndex: c.sdpMLineIndex });
    });
    pc.onTrack((event) => {
      if (this.pc !== pc) return;
      const stream = event.streams[0];
      if (!stream) return;
      this.remoteStream = stream;
      this.onRemoteStream?.(stream);
    });
    pc.onConnectionStateChange(() => {
      if (this.pc !== pc) return;
      switch (pc.connectionState) {
        case 'connected':
          this.setState('connected');
          break;
        case 'disconnected':
          this.setState('reconnecting');
          break;
        case 'failed':
          this.onSystemMessage?.('Connection failed');
          this.setState('reconnecting');
          pc.restartIce?.();
          break;
      }
    });
    pc.onDataChannel((event) => {
      if (this.pc === pc) this.attachChannel(event.channel);
    });
    const streamIds = ['local'];
    if (this.options.audio) pc.addTrack(this.options.audio, streamIds);
    if (this.options.video) pc.addTrack(this.options.video, streamIds);
    return pc;
  }

  private attachChannel(channel: TNSRTCDataChannel) {
    this.channel = channel;
    channel.onOpen(() => {
      if (this.channel !== channel) return;
      this.send({ type: 'hello', name: this.options.name, filter: this.filter });
      this.onSystemMessage?.('Chat connected');
    });
    channel.onMessage((data) => {
      if (this.channel !== channel || typeof data !== 'string') return;
      let message: PeerMessage;
      try {
        message = JSON.parse(data);
      } catch {
        return;
      }
      if (message.type === 'hello' && !this.peerName) this.peerName = message.name;
      if (this.options.echo && message.type === 'chat') {
        setTimeout(() => this.send({ type: 'chat', text: `You said: ${message.text}` }), 400);
      }
      this.onPeerMessage?.(message);
    });
    channel.onClose(() => {
      if (this.channel === channel) this.channel = null;
    });
  }

  private async remoteDescriptionReady() {
    this.remoteDescriptionSet = true;
    const queued = this.pendingCandidates;
    this.pendingCandidates = [];
    for (const candidate of queued) await this.addCandidate(candidate);
  }

  private async addCandidate(candidate: TNSRTCIceCandidate) {
    try {
      await this.pc?.addIceCandidate(candidate);
    } catch (e) {
      console.warn('addIceCandidate', e);
    }
  }

  private closePeer() {
    const pc = this.pc;
    this.pc = null;
    this.channel = null;
    this.remoteDescriptionSet = false;
    this.pendingCandidates = [];
    if (this.remoteStream) {
      this.remoteStream = null;
      this.onRemoteStream?.(null);
    }
    pc?.close();
    pc?.dispose?.();
  }

  private setState(state: CallState) {
    if (this.state === state) return;
    this.state = state;
    this.onStateChange?.(state);
  }

  private fail(e: any) {
    this.onError?.(e?.message ?? String(e));
  }
}
