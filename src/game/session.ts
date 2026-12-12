import { Sim, botInput } from './sim';
import type { Input, Phase } from './sim';

export type GameMessage =
  | { kind: 'start' }
  | { kind: 'roster'; orbs: RosterEntry[] }
  | { kind: 'state'; phase: Phase; left: number; radius: number; orbs: OrbState[]; feed?: string[] }
  | { kind: 'input'; x: number; z: number; dash: boolean }
  | { kind: 'leave' }
  | { kind: 'end' };

export interface RosterEntry {
  id: string;
  name: string;
  color: number;
  bot: boolean;
}

/** id, x, z, y, score, dash cooldown left, falling (0 or 1) */
type OrbState = [string, number, number, number, number, number, number];

export interface ViewOrb extends RosterEntry {
  x: number;
  z: number;
  y: number;
  score: number;
  cooldown: number;
  falling: boolean;
  self: boolean;
}

export interface GameView {
  phase: Phase;
  timeLeft: number;
  radius: number;
  orbs: ViewOrb[];
}

export interface GameTransport {
  selfId: string;
  send(to: string | null, message: GameMessage): void;
}

const STEP = 1 / 60;
const SNAPSHOT_EVERY = 3;
const INPUT_INTERVAL = 50;
const RENDER_DELAY = 100;

interface Snapshot {
  at: number;
  state: Extract<GameMessage, { kind: 'state' }>;
}

const round = (n: number) => Math.round(n * 100) / 100;

/**
 * One player's side of a game. The host runs the simulation and sends snapshots; everyone else
 * sends their stick and draws the snapshots a moment late, between the two either side of then.
 */
export class GameSession {
  readonly isHost: boolean;
  onFeed?: (text: string) => void;
  onEnd?: (reason: string) => void;

  private sim: Sim | null = null;
  private roster = new Map<string, RosterEntry>();
  private snapshots: Snapshot[] = [];
  private input: Input = { x: 0, z: 0, dash: false };
  private sentInput = '';
  private lastSentAt = 0;
  private timer: ReturnType<typeof setInterval> | undefined;
  private steps = 0;
  private last = 0;
  private ended = false;

  constructor(private transport: GameTransport, readonly hostId: string, selfName: string) {
    this.isHost = hostId === transport.selfId;
    if (this.isHost) {
      this.sim = new Sim();
      this.addPlayer(transport.selfId, selfName);
      this.last = now();
      this.timer = setInterval(() => this.hostTick(), 1000 / 60);
    } else {
      this.timer = setInterval(() => this.sendInput(false), INPUT_INTERVAL);
    }
  }

  addPlayer(id: string, name: string, bot = false) {
    if (!this.sim || this.sim.orbs.has(id)) return;
    this.sim.add(id, name, bot);
    this.publishRoster();
  }

  removePlayer(id: string) {
    if (!this.sim?.orbs.has(id)) return;
    const name = this.sim.orbs.get(id)!.name;
    this.sim.remove(id);
    this.publishRoster();
    this.feed(`${name} left the game`);
  }

  has(id: string) {
    return this.roster.has(id);
  }

  players() {
    return [...this.roster.keys()];
  }

  setStick(x: number, z: number) {
    this.input.x = x;
    this.input.z = z;
    if (this.sim) this.sim.setInput(this.transport.selfId, this.input);
  }

  dash() {
    if (this.sim) this.sim.setInput(this.transport.selfId, { ...this.input, dash: true });
    else this.sendInput(true);
  }

  receive(from: string, message: GameMessage) {
    if (this.ended) return;
    switch (message.kind) {
      case 'input':
        if (this.sim?.orbs.has(from)) this.sim.setInput(from, message);
        break;
      case 'leave':
        if (this.isHost) this.removePlayer(from);
        break;
      case 'roster':
        if (from === this.hostId) this.roster = new Map(message.orbs.map((o) => [o.id, o]));
        break;
      case 'state':
        if (from !== this.hostId) return;
        this.snapshots.push({ at: now(), state: message });
        if (this.snapshots.length > 30) this.snapshots.shift();
        message.feed?.forEach((text) => this.onFeed?.(text));
        break;
      case 'end':
        if (from === this.hostId) this.finish('The host ended the game');
        break;
    }
  }

  /** The host left the call: there is no one to run the game. */
  hostGone() {
    this.finish('The host left');
  }

  leave() {
    if (this.ended) return;
    this.transport.send(this.isHost ? null : this.hostId, { kind: this.isHost ? 'end' : 'leave' });
    this.dispose();
  }

  dispose() {
    this.ended = true;
    clearInterval(this.timer);
  }

  view(): GameView | null {
    if (this.sim) {
      const sim = this.sim;
      return {
        phase: sim.phase,
        timeLeft: sim.timeLeft,
        radius: sim.radius,
        orbs: [...sim.orbs.values()].map((o) => ({
          id: o.id,
          name: o.name,
          color: o.color,
          bot: o.bot,
          x: o.x,
          z: o.z,
          y: o.y,
          score: o.score,
          cooldown: Math.max(0, o.dashReady - sim.time),
          falling: o.falling > 0,
          self: o.id === this.transport.selfId,
        })),
      };
    }
    return this.interpolated();
  }

  private interpolated(): GameView | null {
    const list = this.snapshots;
    if (!list.length) return null;
    const at = now() - RENDER_DELAY;
    let older = list[0];
    let newer = list[0];
    for (let i = list.length - 1; i > 0; i--) {
      if (list[i - 1].at <= at) {
        older = list[i - 1];
        newer = list[i];
        break;
      }
    }
    const span = newer.at - older.at;
    const t = span > 0 ? Math.min(1, Math.max(0, (at - older.at) / span)) : 1;
    const before = new Map(older.state.orbs.map((o) => [o[0], o]));
    const state = newer.state;
    return {
      phase: state.phase,
      timeLeft: Math.max(0, state.left - (now() - newer.at) / 1000),
      radius: older.state.radius + (state.radius - older.state.radius) * t,
      orbs: state.orbs.map((o) => {
        const from = before.get(o[0]);
        const respawned = !from || (from[6] && !o[6]);
        const lerp = (i: 1 | 2 | 3) => (respawned ? o[i] : from![i] + (o[i] - from![i]) * t);
        const entry = this.roster.get(o[0]) ?? { id: o[0], name: '', color: 0xffffff, bot: false };
        return {
          ...entry,
          x: lerp(1),
          z: lerp(2),
          y: lerp(3),
          score: o[4],
          cooldown: o[5],
          falling: !!o[6],
          self: o[0] === this.transport.selfId,
        };
      }),
    };
  }

  private hostTick() {
    const sim = this.sim!;
    const time = now();
    let steps = Math.min(10, Math.floor((time - this.last) / 1000 / STEP));
    this.last += steps * STEP * 1000;
    if (steps === 10) this.last = time;
    const feed: string[] = [];
    while (steps-- > 0) {
      for (const orb of sim.orbs.values()) if (orb.bot) sim.setInput(orb.id, botInput(sim, orb));
      sim.step(STEP);
      for (const event of sim.events) {
        const who = sim.orbs.get(event.id)?.name;
        const by = event.by ? sim.orbs.get(event.by)?.name : undefined;
        if (event.kind === 'knockout') feed.push(`${by} knocked out ${who}`);
        else if (event.kind === 'fell') feed.push(`${who} fell off`);
      }
      sim.events = [];
      if (++this.steps % SNAPSHOT_EVERY === 0) this.publishState(feed.splice(0));
    }
    feed.forEach((text) => this.onFeed?.(text));
  }

  private publishState(feed: string[]) {
    const sim = this.sim!;
    feed.forEach((text) => this.onFeed?.(text));
    this.transport.send(null, {
      kind: 'state',
      phase: sim.phase,
      left: round(sim.timeLeft),
      radius: round(sim.radius),
      orbs: [...sim.orbs.values()].map((o) => [o.id, round(o.x), round(o.z), round(o.y), o.score, round(Math.max(0, o.dashReady - sim.time)), o.falling > 0 ? 1 : 0]),
      feed: feed.length ? feed : undefined,
    });
  }

  private publishRoster() {
    const orbs = [...this.sim!.orbs.values()].map(({ id, name, color, bot }) => ({ id, name, color, bot }));
    this.roster = new Map(orbs.map((o) => [o.id, o]));
    this.transport.send(null, { kind: 'roster', orbs });
  }

  private sendInput(dash: boolean) {
    const message = { kind: 'input' as const, x: round(this.input.x), z: round(this.input.z), dash };
    const key = `${message.x},${message.z}`;
    const time = now();
    if (!dash && key === this.sentInput && time - this.lastSentAt < 500) return;
    this.sentInput = key;
    this.lastSentAt = time;
    this.transport.send(this.hostId, message);
  }

  private feed(text: string) {
    this.onFeed?.(text);
    this.transport.send(null, { kind: 'state', ...this.lastState(), feed: [text] });
  }

  private lastState() {
    const sim = this.sim!;
    return {
      phase: sim.phase,
      left: round(sim.timeLeft),
      radius: round(sim.radius),
      orbs: [...sim.orbs.values()].map((o) => [o.id, round(o.x), round(o.z), round(o.y), o.score, 0, o.falling > 0 ? 1 : 0] as OrbState),
    };
  }

  private finish(reason: string) {
    if (this.ended) return;
    this.dispose();
    this.onEnd?.(reason);
  }
}

function now() {
  return globalThis.performance?.now?.() ?? Date.now();
}
