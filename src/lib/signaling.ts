import './websocket';

export type SignalMessage =
  | { type: 'joined'; room: string; peers: string[] }
  | { type: 'peer-joined'; name: string }
  | { type: 'peer-left'; name?: string }
  | { type: 'full' }
  | { type: 'error'; message: string }
  | { type: 'offer' | 'answer'; sdp: string; name?: string }
  | { type: 'candidate'; candidate: string; sdpMid: string | null; sdpMLineIndex: number }
  | { type: 'bye' };

export interface Signaling {
  send(message: SignalMessage): void;
  onMessage(callback: (message: SignalMessage) => void): void;
  onClose(callback: (reason: string) => void): void;
  close(): void;
}

export class WebSocketSignaling implements Signaling {
  private socket: WebSocket;
  private messageCallback?: (message: SignalMessage) => void;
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

  send(message: SignalMessage | { type: 'join'; room: string; name: string } | { type: 'leave' }) {
    if (this.socket.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  join(room: string, name: string) {
    this.send({ type: 'join', room, name });
  }

  onMessage(callback: (message: SignalMessage) => void) {
    this.messageCallback = callback;
  }

  onClose(callback: (reason: string) => void) {
    this.closeCallback = callback;
  }

  close() {
    this.closedByUs = true;
    this.send({ type: 'leave' });
    this.socket.close();
  }
}

class LoopbackEnd implements Signaling {
  peer: LoopbackEnd | null = null;
  private callback?: (message: SignalMessage) => void;

  deliver(message: SignalMessage) {
    setTimeout(() => this.callback?.(JSON.parse(JSON.stringify(message))), 0);
  }

  send(message: SignalMessage) {
    this.peer?.deliver(message);
  }

  onMessage(callback: (message: SignalMessage) => void) {
    this.callback = callback;
  }

  onClose() {}

  close() {
    this.peer?.deliver({ type: 'peer-left' });
    this.peer = null;
  }
}

/** Two ends wired to each other in memory, for a call with yourself. */
export function loopbackPair(): [Signaling, Signaling] {
  const a = new LoopbackEnd();
  const b = new LoopbackEnd();
  a.peer = b;
  b.peer = a;
  return [a, b];
}
