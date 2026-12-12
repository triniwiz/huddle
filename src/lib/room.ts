import { MediaStream, RTCPeerConnection } from '@triniwiz/nativescript-webrtc';
import type { MediaStreamTrack, RTCDataChannel, RTCIceCandidateInit } from '@triniwiz/nativescript-webrtc';
import type { IncomingMessage, Signaling } from './signaling';
import type { GameMessage } from '../game/session';

export type RoomState = 'joining' | 'waiting' | 'connecting' | 'connected' | 'ended';
export type PeerState = 'connecting' | 'connected' | 'reconnecting';

export type PeerMessage =
  | { type: 'hello'; name: string; filter: string; mic: boolean; camera: boolean; echo?: boolean }
  | { type: 'media'; mic: boolean; camera: boolean }
  | { type: 'filter'; filter: string }
  | { type: 'chat'; text: string }
  | { type: 'reaction'; emoji: string }
  | { type: 'game'; game: GameMessage };

export interface Participant {
  id: string;
  name: string;
  state: PeerState;
  stream: MediaStream | null;
  filter: string;
  mic: boolean;
  camera: boolean;
  echo: boolean;
}

export interface RoomOptions {
  name: string;
  audio?: MediaStreamTrack | null;
  video?: MediaStreamTrack | null;
  filter?: string;
  mic?: boolean;
  camera?: boolean;
  /** A test peer: sends no media, answers chat and repeats reactions. */
  echo?: boolean;
}

class PeerLink implements Participant {
  state: PeerState = 'connecting';
  stream: MediaStream | null = null;
  filter = 'none';
  mic = true;
  camera = true;
  echo = false;
  pc: RTCPeerConnection | null = null;
  channel: RTCDataChannel | null = null;
  pending: RTCIceCandidateInit[] = [];
  remoteSet = false;

  constructor(readonly id: string, public name: string) {}
}

/**
 * A mesh call: one peer connection per participant. Whoever joins sends the offers, so two peers
 * never offer to each other at the same time.
 */
export class Room {
  state: RoomState = 'joining';
  selfId = '';

  onStateChange?: (state: RoomState) => void;
  onParticipantsChange?: (participants: Participant[]) => void;
  onPeerMessage?: (from: Participant, message: PeerMessage) => void;
  onSystemMessage?: (text: string) => void;
  onError?: (message: string) => void;

  private links = new Map<string, PeerLink>();
  private filter: string;
  private mic: boolean;
  private camera: boolean;

  constructor(private signaling: Signaling, private options: RoomOptions) {
    this.filter = options.filter ?? 'none';
    this.mic = options.mic ?? !!options.audio;
    this.camera = options.camera ?? !!options.video;
    signaling.onMessage((message) => this.handle(message).catch((e) => this.fail(e)));
    signaling.onClose((reason) => {
      this.onError?.(reason);
      this.end();
    });
  }

  get participants(): Participant[] {
    return [...this.links.values()];
  }

  join(room: string) {
    this.signaling.join(room, this.options.name);
  }

  broadcast(message: PeerMessage) {
    let sent = 0;
    for (const link of this.links.values()) if (this.sendTo(link, message)) sent++;
    return sent;
  }

  send(id: string, message: PeerMessage) {
    const link = this.links.get(id);
    return !!link && this.sendTo(link, message);
  }

  setFilter(filter: string) {
    this.filter = filter;
    this.broadcast({ type: 'filter', filter });
  }

  setMedia(mic: boolean, camera: boolean) {
    this.mic = mic;
    this.camera = camera;
    this.broadcast({ type: 'media', mic, camera });
  }

  replaceTrack(kind: 'audio' | 'video', track: MediaStreamTrack | null) {
    this.options[kind] = track;
    if (!track) return;
    for (const link of this.links.values()) {
      link.pc?.getSenders().find((s) => s.track?.kind === kind)?.replaceTrack(track);
    }
  }

  leave() {
    for (const link of this.links.values()) this.signaling.send(link.id, { type: 'bye' });
    this.end();
    this.signaling.close();
  }

  private end() {
    for (const link of this.links.values()) this.closePeer(link);
    this.links.clear();
    this.changed();
    this.setState('ended');
  }

  private async handle(message: IncomingMessage) {
    switch (message.type) {
      case 'joined':
        this.selfId = message.id;
        for (const peer of message.peers) {
          const link = this.addLink(peer.id, peer.name);
          await this.offer(link);
        }
        this.updateState();
        break;
      case 'peer-joined':
        this.addLink(message.id, message.name);
        this.onSystemMessage?.(`${message.name} joined`);
        this.updateState();
        break;
      case 'peer-left':
        this.removeLink(message.id);
        break;
      case 'offer': {
        const link = this.links.get(message.from) ?? this.addLink(message.from, message.name);
        link.name = message.name || link.name;
        this.closePeer(link);
        const pc = this.createPeer(link);
        await pc.setRemoteDescription({ type: 'offer', sdp: message.sdp });
        await this.remoteDescriptionReady(link);
        await pc.setLocalDescription();
        this.signaling.send(link.id, { type: 'answer', sdp: pc.localDescription!.sdp, name: this.options.name });
        this.updateState();
        break;
      }
      case 'answer': {
        const link = this.links.get(message.from);
        if (!link?.pc) return;
        link.name = message.name || link.name;
        await link.pc.setRemoteDescription({ type: 'answer', sdp: message.sdp });
        await this.remoteDescriptionReady(link);
        break;
      }
      case 'candidate': {
        const link = this.links.get(message.from);
        if (!link) return;
        const candidate: RTCIceCandidateInit = { candidate: message.candidate, sdpMid: message.sdpMid, sdpMLineIndex: message.sdpMLineIndex };
        if (link.pc && link.remoteSet) await this.addCandidate(link, candidate);
        else link.pending.push(candidate);
        break;
      }
      case 'bye':
        this.removeLink(message.from);
        break;
      case 'full':
        this.fail(new Error(`That room is full (up to ${message.max} people)`));
        this.signaling.close();
        this.end();
        break;
      case 'error':
        this.fail(new Error(message.message));
        break;
    }
  }

  private addLink(id: string, name: string) {
    const link = new PeerLink(id, name);
    this.links.set(id, link);
    this.changed();
    return link;
  }

  private removeLink(id: string) {
    const link = this.links.get(id);
    if (!link) return;
    this.links.delete(id);
    this.closePeer(link);
    this.onSystemMessage?.(`${link.name} left`);
    this.changed();
    this.updateState();
  }

  private async offer(link: PeerLink) {
    const pc = this.createPeer(link);
    this.attachChannel(link, pc.createDataChannel('chat', { ordered: true }));
    // An echo peer has no tracks; without these its offer has no media sections to answer with ours.
    if (!this.options.audio) pc.addTransceiver('audio', { direction: 'recvonly' });
    if (!this.options.video) pc.addTransceiver('video', { direction: 'recvonly' });
    await pc.setLocalDescription();
    this.signaling.send(link.id, { type: 'offer', sdp: pc.localDescription!.sdp, name: this.options.name });
  }

  private createPeer(link: PeerLink) {
    const pc = new RTCPeerConnection();
    link.pc = pc;
    link.remoteSet = false;
    link.pending = [];
    link.state = 'connecting';
    pc.onicecandidate = ({ candidate }) => {
      if (link.pc !== pc || !candidate) return;
      this.signaling.send(link.id, { type: 'candidate', candidate: candidate.candidate, sdpMid: candidate.sdpMid, sdpMLineIndex: candidate.sdpMLineIndex });
    };
    pc.ontrack = ({ streams }) => {
      const stream = streams[0];
      if (link.pc !== pc || !stream) return;
      link.stream = stream;
      this.changed();
    };
    pc.onconnectionstatechange = () => {
      if (link.pc !== pc) return;
      switch (pc.connectionState) {
        case 'connected':
          link.state = 'connected';
          break;
        case 'disconnected':
          link.state = 'reconnecting';
          break;
        case 'failed':
          link.state = 'reconnecting';
          this.onSystemMessage?.(`Connection to ${link.name} failed, retrying`);
          pc.restartIce();
          break;
        default:
          return;
      }
      this.changed();
      this.updateState();
    };
    pc.ondatachannel = ({ channel }) => {
      if (link.pc === pc) this.attachChannel(link, channel);
    };
    const tracks = [this.options.audio, this.options.video].filter((t): t is MediaStreamTrack => !!t);
    const stream = new MediaStream(tracks);
    for (const track of tracks) pc.addTrack(track, stream);
    return pc;
  }

  private attachChannel(link: PeerLink, channel: RTCDataChannel) {
    link.channel = channel;
    channel.onopen = () => {
      if (link.channel !== channel) return;
      this.sendTo(link, { type: 'hello', name: this.options.name, filter: this.filter, mic: this.mic, camera: this.camera, echo: this.options.echo });
    };
    channel.onmessage = ({ data }) => {
      if (link.channel !== channel || typeof data !== 'string') return;
      let message: PeerMessage;
      try {
        message = JSON.parse(data);
      } catch {
        return;
      }
      this.receive(link, message);
    };
    channel.onclose = () => {
      if (link.channel === channel) link.channel = null;
    };
  }

  private receive(link: PeerLink, message: PeerMessage) {
    switch (message.type) {
      case 'hello':
        link.name = message.name;
        link.filter = message.filter;
        link.mic = message.mic;
        link.camera = message.camera;
        link.echo = !!message.echo;
        this.changed();
        break;
      case 'media':
        link.mic = message.mic;
        link.camera = message.camera;
        this.changed();
        break;
      case 'filter':
        link.filter = message.filter;
        this.changed();
        break;
      case 'chat':
        if (this.options.echo) setTimeout(() => this.sendTo(link, { type: 'chat', text: `You said: ${message.text}` }), 400);
        break;
      case 'reaction':
        if (this.options.echo) setTimeout(() => this.sendTo(link, message), 300);
        break;
    }
    this.onPeerMessage?.(link, message);
  }

  private sendTo(link: PeerLink, message: PeerMessage) {
    if (link.channel?.readyState !== 'open') return false;
    link.channel.send(JSON.stringify(message));
    return true;
  }

  private async remoteDescriptionReady(link: PeerLink) {
    link.remoteSet = true;
    const queued = link.pending;
    link.pending = [];
    for (const candidate of queued) await this.addCandidate(link, candidate);
  }

  private async addCandidate(link: PeerLink, candidate: RTCIceCandidateInit) {
    try {
      await link.pc?.addIceCandidate(candidate);
    } catch (e) {
      console.warn('addIceCandidate', e);
    }
  }

  private closePeer(link: PeerLink) {
    const pc = link.pc;
    link.pc = null;
    link.channel = null;
    link.remoteSet = false;
    link.pending = [];
    link.stream = null;
    pc?.close();
  }

  private changed() {
    this.onParticipantsChange?.(this.participants);
  }

  private updateState() {
    if (this.state === 'ended') return;
    const links = [...this.links.values()];
    this.setState(!links.length ? 'waiting' : links.some((l) => l.state === 'connected') ? 'connected' : 'connecting');
  }

  private setState(state: RoomState) {
    if (this.state === state) return;
    this.state = state;
    this.onStateChange?.(state);
  }

  private fail(e: any) {
    this.onError?.(e?.message ?? String(e));
  }
}
