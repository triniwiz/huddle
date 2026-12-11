<script lang="ts" setup>
import { computed, ref } from 'nativescript-vue';
import { Device } from '@nativescript/core';
import { loadSettings, saveSettings } from '../lib/session';
import type { Session } from '../lib/session';
import { isDesktop } from '../lib/media';
import { FILTERS } from '../lib/filters';

const emit = defineEmits<{ start: [session: Omit<Session, 'id'>] }>();

const settings = loadSettings();
const name = ref(settings.name || `${Device.os} guest`);
const room = ref(settings.room);
const server = ref(settings.server);

const canJoin = computed(() => !!room.value.trim() && /^wss?:\/\//.test(server.value.trim()));

function start(mode: Session['mode']) {
  const values = { name: name.value.trim() || 'Guest', room: room.value.trim().toLowerCase(), server: server.value.trim() };
  saveSettings(values);
  emit('start', { mode, ...values });
}

const features = [
  { title: 'Video and audio', body: 'Peer-to-peer calls on libwebrtc, with camera and microphone selection.' },
  { title: 'Live filters', body: isDesktop ? `${FILTERS.length - 1} WebGL filters on @nativescript/canvas. Peers see exactly what your preview shows.` : 'Filters run on Linux, Windows and Xbox.' },
  { title: 'Screen sharing', body: isDesktop ? 'Share your screen, with the filters still applied.' : 'Available on Linux and Windows.' },
  { title: 'Chat and reactions', body: 'Text and emoji over an RTCDataChannel, straight between the peers.' },
];
</script>

<template>
  <Scroll>
    <main class="mx-auto flex w-full max-w-2xl flex-col gap-8 px-5 py-6">
      <header class="flex flex-col gap-1">
        <h1 class="text-3xl font-bold text-slate-900 dark:text-white">Start a call</h1>
        <span class="font-mono text-sm text-slate-500 dark:text-slate-400">@triniwiz/nativescript-webrtc on {{ Device.os }}</span>
      </header>

      <section class="flex flex-col gap-4">
        <div class="flex flex-row flex-wrap gap-4">
          <label class="flex flex-1 basis-48 flex-col gap-1">
            <span class="field-label">Your name</span>
            <input :value="name" @input="name = $event.target.value" class="field" placeholder="Guest" />
          </label>
          <label class="flex flex-1 basis-48 flex-col gap-1">
            <span class="field-label">Room</span>
            <input :value="room" @input="room = $event.target.value" class="field font-mono" placeholder="demo" />
          </label>
        </div>
        <label class="flex flex-col gap-1">
          <span class="field-label">Signaling server</span>
          <input :value="server" @input="server = $event.target.value" class="field font-mono" placeholder="ws://localhost:8787" />
          <span class="text-sm text-slate-500 dark:text-slate-400">Run <code>npm run server</code> on a machine both devices can reach.</span>
        </label>
        <div class="flex flex-row flex-wrap gap-3 pt-1">
          <button class="btn bg-indigo-500 text-white active:bg-indigo-600" :class="canJoin ? '' : 'opacity-50'" :isEnabled="canJoin" @tap="start('room')">Join room</button>
          <button class="btn bg-slate-200 text-slate-800 active:bg-slate-300 dark:bg-slate-800 dark:text-slate-100 dark:active:bg-slate-700" @tap="start('loopback')">Call yourself</button>
        </div>
        <span class="text-sm text-slate-500 dark:text-slate-400">Call yourself connects two peers inside this app, so you can try it without a server.</span>
      </section>

      <section class="flex flex-col">
        <h2 class="pb-2 text-base font-semibold text-slate-900 dark:text-white">On {{ Device.os }}</h2>
        <div v-for="feature in features" :key="feature.title" class="flex flex-col gap-1 border-t border-slate-200 py-3 dark:border-slate-800">
          <span class="text-base font-medium text-slate-900 dark:text-white">{{ feature.title }}</span>
          <span class="text-sm text-slate-600 dark:text-slate-400">{{ feature.body }}</span>
        </div>
      </section>
    </main>
  </Scroll>
</template>
