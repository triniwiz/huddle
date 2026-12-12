import './websocket';

export interface PeerInfo {
  id: string;
  name: string;
}

/** Relayed between two peers: `to` on the way out, `from` on the way in. */
export type PeerSignal =
  | { type: 'offer' | 'answer'; sdp: string; name: string }
  | { type: 'candidate'; candidate: string; sdpMid: string | null; sdpMLineIndex: number | null }
  | { type: 'bye' };

export type ServerMessage =
  | { type: 'joined'; room: string; id: string; peers: PeerInfo[] }
  | { type: 'peer-joined'; id: string; name: string }
  | { type: 'peer-left'; id: string }
  | { type: 'full'; max: number }
  | { type: 'error'; message: string };

export type IncomingMessage = ServerMessage | (PeerSignal & { from: string });

export interface Signaling {
  join(room: string, name: string): void;
  send(to: string | null, signal: PeerSignal): void;
  onMessage(callback: (message: IncomingMessage) => void): void;
  onClose(callback: (reason: string) => void): void;
  close(): void;
}

export class WebSocketSignaling implements Signaling {
  private socket: WebSocket;
  private messageCallback?: (message: IncomingMessage) => void;
  private closeCallback?: (reason: string) => void;
  private closedByUs = false;

  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.onmessage = (event: MessageEvent) => {
      try {
        this.messageCallback?.(JSON.parse(String(event.data)));
      } catch (e) {
        console.warn('signaling: bad message', e);
      }
    };
    socket.onclose = () => {
      if (!this.closedByUs) this.closeCallback?.('Signaling server disconnected');
    };
  }

  static connect(url: string, timeoutMs = 8000): Promise<WebSocketSignaling> {
    return new Promise((resolve, reject) => {
      let socket: WebSocket;
      try {
        socket = new WebSocket(url);
      } catch (e) {
        reject(e);
        return;
      }
      const timer = setTimeout(() => {
        socket.close();
        reject(new Error(`Timed out connecting to ${url}`));
      }, timeoutMs);
      socket.onopen = () => {
        clearTimeout(timer);
        resolve(new WebSocketSignaling(socket));
      };
      socket.onerror = () => {
        clearTimeout(timer);
        reject(new Error(`Can't reach ${url}`));
      };
    });
  }

  private write(message: object) {
    if (this.socket.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  join(room: string, name: string) {
    this.write({ type: 'join', room, name });
  }

  send(to: string | null, signal: PeerSignal) {
    this.write(to ? { ...signal, to } : signal);
  }

  onMessage(callback: (message: IncomingMessage) => void) {
    this.messageCallback = callback;
  }

  onClose(callback: (reason: string) => void) {
    this.closeCallback = callback;
  }

  close() {
    this.closedByUs = true;
    this.write({ type: 'leave' });
    this.socket.close();
  }
}

/** The signaling server's protocol in memory, so "Call yourself" runs the same code as a real room. */
export class LoopbackHub {
  private members: LoopbackEnd[] = [];
  private ids = 0;

  constructor(readonly maxPeers = 4) {}

  connect(): Signaling {
    return new LoopbackEnd(this, `local-${++this.ids}`);
  }

  get size() {
    return this.members.length;
  }

  /** @internal */
  enter(end: LoopbackEnd, name: string) {
    if (this.members.length >= this.maxPeers) return end.deliver({ type: 'full', max: this.maxPeers });
    const others = [...this.members];
    this.members.push(end);
    end.name = name;
    end.deliver({ type: 'joined', room: 'loopback', id: end.id, peers: others.map((m) => ({ id: m.id, name: m.name })) });
    for (const other of others) other.deliver({ type: 'peer-joined', id: end.id, name });
  }

  /** @internal */
  exit(end: LoopbackEnd) {
    if (!this.members.includes(end)) return;
    this.members = this.members.filter((m) => m !== end);
    for (const other of this.members) other.deliver({ type: 'peer-left', id: end.id });
  }

  /** @internal */
  relay(from: LoopbackEnd, to: string | null, signal: PeerSignal) {
    for (const member of this.members) {
      if (member !== from && (!to || member.id === to)) member.deliver({ ...signal, from: from.id });
    }
  }
}

class LoopbackEnd implements Signaling {
  name = '';
  private callback?: (message: IncomingMessage) => void;

  constructor(private hub: LoopbackHub, readonly id: string) {}

  deliver(message: IncomingMessage) {
    const copy = JSON.parse(JSON.stringify(message));
    setTimeout(() => this.callback?.(copy), 0);
  }

  join(_room: string, name: string) {
    this.hub.enter(this, name);
  }

  send(to: string | null, signal: PeerSignal) {
    this.hub.relay(this, to, signal);
  }

  onMessage(callback: (message: IncomingMessage) => void) {
    this.callback = callback;
  }

  onClose() {}

  close() {
    this.hub.exit(this);
  }
}
