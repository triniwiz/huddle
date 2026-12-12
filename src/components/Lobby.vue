<script lang="ts" setup>
import { computed, ref } from 'nativescript-vue';
import { Device } from '@nativescript/core';
import { loadSettings, saveSettings } from '../lib/session';
import type { Session } from '../lib/session';
import { isDesktop } from '../lib/media';
import { FILTERS } from '../lib/filters';
import { randomRoomName } from '../lib/layout';

const emit = defineEmits<{ start: [session: Omit<Session, 'id'>] }>();

const settings = loadSettings();
const platform = typeof __XBOX__ !== 'undefined' && __XBOX__ ? 'Xbox' : Device.os;
const name = ref(settings.name || `${platform} guest`);
const room = ref(settings.room);
const server = ref(settings.server);

const canJoin = computed(() => !!room.value.trim() && /^wss?:\/\//.test(server.value.trim()));

function start(mode: Session['mode']) {
  const values = { name: name.value.trim() || 'Guest', room: room.value.trim().toLowerCase(), server: server.value.trim() };
  saveSettings(values);
  emit('start', { mode, ...values });
}

const features = [
  { icon: '👥', title: 'Group calls', body: 'Up to 4 people, each connected straight to everyone else.' },
  { icon: '✨', title: 'Live effects', body: isDesktop ? `${FILTERS.length - 1} WebGL filters on @nativescript/canvas. Everyone sees what your preview shows.` : 'WebGL filters on Linux, Windows and Xbox.' },
  { icon: '🖥️', title: 'Screen sharing', body: isDesktop ? 'Share your screen, with effects still applied.' : 'On Linux and Windows.' },
  { icon: '💬', title: 'Chat and reactions', body: 'Text and emoji over RTCDataChannel, with no server in between.' },
];
</script>

<template>
  <Scroll>
    <main class="mx-auto flex w-full max-w-3xl flex-col gap-6 px-5 py-8">
      <header class="flex flex-row items-center gap-4">
        <div class="flex h-14 w-14 items-center justify-center rounded-2xl bg-indigo-500">
          <span class="text-3xl font-bold text-white">H</span>
        </div>
        <div class="flex flex-1 flex-col gap-1">
          <h1 class="text-3xl font-bold text-slate-900 dark:text-white">Huddle</h1>
          <span class="font-mono text-sm text-slate-500 dark:text-slate-400">@triniwiz/nativescript-webrtc on {{ platform }}</span>
        </div>
      </header>

      <section class="flex flex-col gap-5 rounded-3xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
        <div class="flex flex-col gap-1">
          <h2 class="text-xl font-semibold text-slate-900 dark:text-white">Start a call</h2>
          <span class="text-sm text-slate-500 dark:text-slate-400">Join a room from up to four devices, or call yourself to try it on this one.</span>
        </div>

        <div class="flex flex-row flex-wrap gap-4">
          <label class="flex flex-1 basis-48 flex-col gap-1">
            <span class="field-label">Your name</span>
            <input :value="name" @input="name = $event.target.value" class="field" placeholder="Guest" />
          </label>
          <label class="flex flex-1 basis-48 flex-col gap-1">
            <span class="field-label">Room</span>
            <div class="flex flex-row gap-2">
              <input :value="room" @input="room = $event.target.value" class="field flex-1 font-mono" placeholder="demo" />
              <button class="rounded-xl bg-slate-100 px-3 text-sm font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-200" @tap="room = randomRoomName()">New</button>
            </div>
          </label>
        </div>

        <label class="flex flex-col gap-1">
          <span class="field-label">Signaling server</span>
          <input :value="server" @input="server = $event.target.value" class="field font-mono" placeholder="ws://localhost:8787" />
          <span class="text-xs text-slate-500 dark:text-slate-400">Run <code>npm run server</code> on a machine every device can reach.</span>
        </label>

        <div class="flex flex-row flex-wrap gap-3">
          <button class="btn bg-indigo-500 text-white active:bg-indigo-600" :class="canJoin ? '' : 'opacity-50'" :isEnabled="canJoin" @tap="start('room')">Join room</button>
          <button class="btn bg-slate-100 text-slate-800 active:bg-slate-200 dark:bg-slate-800 dark:text-slate-100 dark:active:bg-slate-700" @tap="start('loopback')">Call yourself</button>
        </div>
      </section>

      <section class="flex flex-row flex-wrap gap-3">
        <div v-for="feature in features" :key="feature.title" class="flex flex-1 basis-56 flex-col gap-2 rounded-3xl bg-slate-100 p-5 dark:bg-slate-900/60">
          <span class="text-2xl">{{ feature.icon }}</span>
          <span class="text-base font-semibold text-slate-900 dark:text-white">{{ feature.title }}</span>
          <span class="text-sm text-slate-600 dark:text-slate-400">{{ feature.body }}</span>
        </div>
      </section>
    </main>
  </Scroll>
</template>
