<script lang="ts" setup>
import { computed, onUnmounted, ref, shallowRef } from 'nativescript-vue';
import { Screen } from '@nativescript/core';
import type { Canvas } from '@nativescript/canvas';
import { getGamepads } from '@nativescript/canvas-gamepad';
import type { GameSession, GameView } from '../game/session';
import type { GameScene } from '../game/scene';
import '../game/globals';

const props = defineProps<{ session: GameSession }>();
const emit = defineEmits<{ close: [] }>();

const STICK = 140;
const KNOB = 56;
const DEAD_ZONE = 0.2;
/** Standard mapping: A and the right trigger dash, Menu leaves. */
const DASH_BUTTONS = [0, 7];
const MENU_BUTTON = 9;
/** On Xbox the controller is the only input, and its A would also press whatever button has focus. */
const xbox = typeof __XBOX__ !== 'undefined' && __XBOX__;

const hud = shallowRef<GameView | null>(null);
const feed = ref<{ id: number; text: string }[]>([]);
const knob = ref({ x: 0, y: 0 });
const failed = ref('');
const padActive = ref(xbox);
let scene: GameScene | null = null;
let starting = false;
let feedIds = 0;

const ranked = computed(() => [...(hud.value?.orbs ?? [])].sort((a, b) => b.score - a.score));
const me = computed(() => hud.value?.orbs.find((o) => o.self));
const banner = computed(() => {
  const view = hud.value;
  if (!view) return 'Waiting for the host…';
  if (view.phase === 'countdown') return `${Math.ceil(view.timeLeft)}`;
  if (view.phase === 'results') {
    const best = ranked.value[0]?.score ?? 0;
    const winners = ranked.value.filter((o) => o.score === best).map((o) => (o.self ? 'You' : o.name));
    return winners.length === 1 ? `${winners[0]} ${winners[0] === 'You' ? 'win' : 'wins'}!` : `Draw: ${winners.join(' & ')}`;
  }
  return '';
});
const clock = computed(() => {
  const left = Math.ceil(hud.value?.timeLeft ?? 0);
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
});
const hex = (color: number) => `#${color.toString(16).padStart(6, '0')}`;

props.session.onFeed = (text) => {
  const id = ++feedIds;
  feed.value = [...feed.value.slice(-2), { id, text }];
  setTimeout(() => (feed.value = feed.value.filter((f) => f.id !== id)), 3500);
};

const hudTimer = setInterval(() => {
  hud.value = props.session.view();
  checkSize();
}, 100);

let padDash = false;
let padMenu = false;
let padSteering = false;
const padTimer = setInterval(() => {
  let pads: ReturnType<typeof getGamepads> = [];
  try {
    pads = getGamepads();
  } catch {
    return;
  }
  const pad = pads.find((p) => p?.connected);
  if (!pad) return;
  const [ax = 0, ay = 0] = pad.axes;
  const steering = Math.hypot(ax, ay) > DEAD_ZONE;
  if (steering || padSteering) {
    props.session.setStick(steering ? ax : 0, steering ? ay : 0);
    knob.value = steering ? { x: (ax * STICK) / 2, y: (ay * STICK) / 2 } : { x: 0, y: 0 };
    padSteering = steering;
  }
  const dash = DASH_BUTTONS.some((i) => pad.buttons[i]?.pressed);
  if (dash && !padDash) props.session.dash();
  padDash = dash;
  const menu = !!pad.buttons[MENU_BUTTON]?.pressed;
  if (menu && !padMenu) leave();
  padMenu = menu;
  if (steering || dash) padActive.value = true;
}, 1000 / 60);

let canvas: Canvas | null = null;
let size = { width: 0, height: 0 };

function onLoaded(args: any) {
  canvas = args.object as Canvas;
  checkSize();
}

/** Starts the scene once the canvas has a size, then follows it (polled from the HUD timer). */
function checkSize() {
  if (!canvas) return;
  // In DIPs, as createScene and resize expect.
  const { width, height } = canvas.getActualSize();
  if (!width || !height || (width === size.width && height === size.height)) return;
  size = { width, height };
  if (scene) scene.resize(width, height);
  else if (!starting) start(canvas, width, height);
}

async function start(canvas: Canvas, width: number, height: number) {
  starting = true;
  try {
    const { createScene } = await import('../game/scene');
    scene = await createScene(canvas, width, height, Screen.mainScreen.scale, () => props.session.view());
  } catch (e: any) {
    failed.value = e?.message ?? String(e);
    console.error('Bumper Orbs', e);
  }
}

function onStick(args: any) {
  if (args.action === 'up' || args.action === 'cancel') {
    knob.value = { x: 0, y: 0 };
    props.session.setStick(0, 0);
    return;
  }
  const radius = STICK / 2;
  let dx = args.getX() - radius;
  let dy = args.getY() - radius;
  const length = Math.hypot(dx, dy);
  if (length > radius) {
    dx *= radius / length;
    dy *= radius / length;
  }
  knob.value = { x: dx, y: dy };
  props.session.setStick(dx / radius, dy / radius);
}

function leave() {
  props.session.leave();
  emit('close');
}

onUnmounted(() => {
  clearInterval(hudTimer);
  clearInterval(padTimer);
  props.session.onFeed = undefined;
  scene?.destroy();
  scene = null;
});
</script>

<template>
  <div class="absolute inset-0 bg-slate-950">
    <Canvas class="absolute inset-0 h-full w-full" @loaded="onLoaded" />

    <div class="absolute left-0 top-0 flex w-full flex-row items-start gap-3 px-4 pt-4">
      <div class="flex flex-1 flex-row flex-wrap gap-2">
        <div v-for="orb in ranked" :key="orb.id" class="flex flex-row items-center gap-2 rounded-full bg-black/50 px-3 py-1">
          <div class="h-3 w-3 rounded-full" :style="{ backgroundColor: hex(orb.color) }" />
          <span class="text-sm font-semibold text-white">{{ orb.self ? 'You' : orb.name }}</span>
          <span class="text-sm font-bold text-white">{{ orb.score }}</span>
        </div>
      </div>
      <span v-if="hud?.phase === 'play'" class="rounded-full bg-black/50 px-3 py-1 font-mono text-base font-bold text-white">{{ clock }}</span>
      <button v-if="!xbox" class="rounded-full bg-rose-600 px-4 py-1 text-sm font-semibold text-white" @tap="leave">{{ session.isHost ? 'End game' : 'Leave' }}</button>
    </div>

    <div v-if="banner" class="absolute left-0 top-1/3 flex w-full flex-col items-center gap-2">
      <span class="text-5xl font-bold text-white">{{ banner }}</span>
      <span v-if="hud?.phase === 'countdown'" class="text-base text-slate-300">Bump the others off the edge</span>
      <span v-if="hud?.phase === 'results'" class="text-base text-slate-300">Next round soon</span>
    </div>

    <div class="absolute left-0 top-20 flex w-full flex-col items-center gap-1">
      <span v-for="line in feed" :key="line.id" class="rounded-full bg-black/50 px-3 py-1 text-sm text-white">{{ line.text }}</span>
    </div>

    <div v-if="failed" class="absolute bottom-48 left-4 right-4 rounded-2xl bg-rose-950/90 px-4 py-3">
      <span class="text-sm text-rose-100">The game couldn’t start: {{ failed }}</span>
    </div>

    <span v-if="padActive" class="absolute bottom-6 left-0 w-full text-center text-base text-slate-300">Left stick to move · Ⓐ to dash · ☰ to {{ session.isHost ? 'end the game' : 'leave' }}</span>

    <div v-if="!padActive" class="absolute bottom-6 left-6 rounded-full border-2 border-white/20 bg-white/10" :style="{ width: STICK, height: STICK }" @touch="onStick">
      <div
        class="absolute rounded-full bg-white/70"
        :style="{ width: KNOB, height: KNOB, left: (STICK - KNOB) / 2 + knob.x, top: (STICK - KNOB) / 2 + knob.y }"
      />
    </div>

    <button
      v-if="!padActive"
      class="absolute bottom-10 right-8 h-24 w-24 rounded-full text-lg font-bold text-white"
      :class="me && me.cooldown > 0 ? 'bg-slate-700' : 'bg-indigo-500'"
      @tap="session.dash()"
    >
      {{ me && me.cooldown > 0 ? me.cooldown.toFixed(1) : 'Dash' }}
    </button>
  </div>
</template>
