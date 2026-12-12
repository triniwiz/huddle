/**
 * Bumper Orbs: orbs on a round arena, bumping each other off the edge. Runs on the host only; everyone
 * else draws its snapshots.
 */

export const ARENA_RADIUS = 8;
export const ORB_RADIUS = 0.6;
export const ROUND_SECONDS = 90;
export const SHRINK_SECONDS = 30;
export const MIN_ARENA_RADIUS = 4.5;
export const COUNTDOWN_SECONDS = 3;
export const RESULTS_SECONDS = 8;
export const DASH_COOLDOWN = 2.5;

const ACCEL = 26;
const FRICTION = 1.8;
const MAX_SPEED = 8;
const DASH_SPEED = 15;
const BOUNCE = 1.35;
const FALL_SECONDS = 1.4;
const CREDIT_SECONDS = 4;
const GRAVITY = 24;

export type Phase = 'countdown' | 'play' | 'results';

export interface Input {
  x: number;
  z: number;
  dash: boolean;
}

export interface Orb {
  id: string;
  name: string;
  color: number;
  bot: boolean;
  x: number;
  z: number;
  y: number;
  vx: number;
  vz: number;
  vy: number;
  score: number;
  knockouts: number;
  falling: number;
  dashReady: number;
  lastHitBy: string | null;
  lastHitAt: number;
  input: Input;
}

export const COLORS = [0x818cf8, 0xf472b6, 0x34d399, 0xfbbf24, 0x38bdf8, 0xf87171];

export class Sim {
  phase: Phase = 'countdown';
  phaseEnds = COUNTDOWN_SECONDS;
  time = 0;
  radius = ARENA_RADIUS;
  orbs = new Map<string, Orb>();
  events: { kind: 'knockout' | 'fell' | 'bump'; id: string; by?: string; strength?: number }[] = [];

  add(id: string, name: string, bot = false) {
    if (this.orbs.has(id)) return this.orbs.get(id)!;
    const used = new Set([...this.orbs.values()].map((o) => o.color));
    const color = COLORS.find((c) => !used.has(c)) ?? COLORS[this.orbs.size % COLORS.length];
    const orb: Orb = {
      id,
      name,
      color,
      bot,
      x: 0,
      z: 0,
      y: 0,
      vx: 0,
      vz: 0,
      vy: 0,
      score: 0,
      knockouts: 0,
      falling: 0,
      dashReady: 0,
      lastHitBy: null,
      lastHitAt: -Infinity,
      input: { x: 0, z: 0, dash: false },
    };
    this.orbs.set(id, orb);
    this.spawn(orb);
    return orb;
  }

  remove(id: string) {
    this.orbs.delete(id);
  }

  setInput(id: string, input: Input) {
    const orb = this.orbs.get(id);
    if (!orb) return;
    const length = Math.hypot(input.x, input.z);
    const scale = length > 1 ? 1 / length : 1;
    orb.input = { x: input.x * scale, z: input.z * scale, dash: orb.input.dash || input.dash };
  }

  restart() {
    this.phase = 'countdown';
    this.phaseEnds = this.time + COUNTDOWN_SECONDS;
    this.radius = ARENA_RADIUS;
    for (const orb of this.orbs.values()) {
      orb.score = 0;
      orb.knockouts = 0;
      this.spawn(orb);
    }
  }

  get timeLeft() {
    return Math.max(0, this.phaseEnds - this.time);
  }

  get winners(): Orb[] {
    const best = Math.max(...[...this.orbs.values()].map((o) => o.score));
    return [...this.orbs.values()].filter((o) => o.score === best);
  }

  step(dt: number) {
    this.time += dt;
    if (this.time >= this.phaseEnds) this.nextPhase();

    if (this.phase === 'play') {
      const shrinkFrom = this.phaseEnds - SHRINK_SECONDS;
      const t = Math.min(1, Math.max(0, (this.time - shrinkFrom) / SHRINK_SECONDS));
      this.radius = ARENA_RADIUS + (MIN_ARENA_RADIUS - ARENA_RADIUS) * t;
    }

    const orbs = [...this.orbs.values()];
    for (const orb of orbs) this.move(orb, dt);
    for (let i = 0; i < orbs.length; i++) {
      for (let j = i + 1; j < orbs.length; j++) this.collide(orbs[i], orbs[j]);
    }
    for (const orb of orbs) this.checkEdge(orb);
  }

  private nextPhase() {
    if (this.phase === 'countdown') {
      this.phase = 'play';
      this.phaseEnds = this.time + ROUND_SECONDS;
    } else if (this.phase === 'play') {
      this.phase = 'results';
      this.phaseEnds = this.time + RESULTS_SECONDS;
    } else {
      this.restart();
    }
  }

  private move(orb: Orb, dt: number) {
    if (orb.falling > 0) {
      orb.falling += dt;
      orb.vy -= GRAVITY * dt;
      orb.y += orb.vy * dt;
      orb.x += orb.vx * dt;
      orb.z += orb.vz * dt;
      if (orb.falling > FALL_SECONDS) this.spawn(orb);
      return;
    }
    const canMove = this.phase !== 'countdown';
    const { x, z, dash } = orb.input;
    orb.input.dash = false;
    if (canMove) {
      orb.vx += x * ACCEL * dt;
      orb.vz += z * ACCEL * dt;
      if (dash && this.time >= orb.dashReady) {
        const length = Math.hypot(x, z) || Math.hypot(orb.vx, orb.vz) || 1;
        const dx = (x || orb.vx) / length;
        const dz = (z || orb.vz) / length;
        orb.vx = dx * DASH_SPEED;
        orb.vz = dz * DASH_SPEED;
        orb.dashReady = this.time + DASH_COOLDOWN;
      }
    }
    const damping = Math.exp(-FRICTION * dt);
    orb.vx *= damping;
    orb.vz *= damping;
    const speed = Math.hypot(orb.vx, orb.vz);
    const cap = this.time < orb.dashReady - DASH_COOLDOWN + 0.35 ? DASH_SPEED : MAX_SPEED;
    if (speed > cap) {
      orb.vx *= cap / speed;
      orb.vz *= cap / speed;
    }
    orb.x += orb.vx * dt;
    orb.z += orb.vz * dt;
  }

  private collide(a: Orb, b: Orb) {
    if (a.falling || b.falling) return;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const distance = Math.hypot(dx, dz);
    const min = ORB_RADIUS * 2;
    if (distance >= min || distance === 0) return;
    const nx = dx / distance;
    const nz = dz / distance;
    const overlap = (min - distance) / 2;
    a.x -= nx * overlap;
    a.z -= nz * overlap;
    b.x += nx * overlap;
    b.z += nz * overlap;

    const closing = (a.vx - b.vx) * nx + (a.vz - b.vz) * nz;
    if (closing <= 0) return;
    const impulse = closing * BOUNCE;
    a.vx -= impulse * nx;
    a.vz -= impulse * nz;
    b.vx += impulse * nx;
    b.vz += impulse * nz;

    a.lastHitBy = b.id;
    a.lastHitAt = this.time;
    b.lastHitBy = a.id;
    b.lastHitAt = this.time;
    this.events.push({ kind: 'bump', id: a.id, by: b.id, strength: closing });
  }

  private checkEdge(orb: Orb) {
    if (orb.falling || Math.hypot(orb.x, orb.z) <= this.radius) return;
    orb.falling = 1e-6;
    orb.vy = 2;
    if (this.phase !== 'play') return;
    const by = orb.lastHitBy && this.time - orb.lastHitAt < CREDIT_SECONDS ? this.orbs.get(orb.lastHitBy) : undefined;
    if (by) {
      by.score += 1;
      by.knockouts += 1;
      this.events.push({ kind: 'knockout', id: orb.id, by: by.id });
    } else {
      orb.score = Math.max(0, orb.score - 1);
      this.events.push({ kind: 'fell', id: orb.id });
    }
  }

  private spawn(orb: Orb) {
    const others = [...this.orbs.values()].filter((o) => o !== orb && !o.falling);
    let best = { x: 0, z: 0, room: -1 };
    for (let i = 0; i < 12; i++) {
      const angle = (i / 12) * Math.PI * 2 + Math.random() * 0.3;
      const x = Math.cos(angle) * this.radius * 0.55;
      const z = Math.sin(angle) * this.radius * 0.55;
      const room = Math.min(Infinity, ...others.map((o) => Math.hypot(o.x - x, o.z - z)));
      if (room > best.room) best = { x, z, room };
    }
    Object.assign(orb, { x: best.x, z: best.z, y: 0, vx: 0, vz: 0, vy: 0, falling: 0, lastHitBy: null, lastHitAt: -Infinity });
  }
}

/** Steers at the nearest orb, back from the edge, and dashes when lined up. */
export function botInput(sim: Sim, orb: Orb): Input {
  const fromCenter = Math.hypot(orb.x, orb.z);
  let target: Orb | null = null;
  let best = Infinity;
  for (const other of sim.orbs.values()) {
    if (other === orb || other.falling) continue;
    const d = Math.hypot(other.x - orb.x, other.z - orb.z);
    if (d < best) {
      best = d;
      target = other;
    }
  }
  let x = target ? target.x - orb.x : -orb.x;
  let z = target ? target.z - orb.z : -orb.z;
  const length = Math.hypot(x, z) || 1;
  x /= length;
  z /= length;

  const edge = fromCenter / sim.radius;
  if (edge > 0.7) {
    const pull = (edge - 0.7) * 4;
    x -= (orb.x / fromCenter) * pull;
    z -= (orb.z / fromCenter) * pull;
  }
  const wobble = Math.sin(sim.time * 1.7 + orb.color) * 0.35;
  const aimed = target && best < 3.2 && edge < 0.75;
  return { x: x + wobble * z, z: z - wobble * x, dash: !!aimed && Math.random() < 0.04 };
}
