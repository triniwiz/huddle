<script lang="ts" setup>
import { computed } from 'nativescript-vue';
import type { TNSRTCMediaStream } from '@triniwiz/nativescript-webrtc';
import { avatarColor, initials } from '../lib/layout';

const props = defineProps<{
  name: string;
  stream: TNSRTCMediaStream | null;
  camera: boolean;
  mic: boolean;
  status?: string;
  tag?: string;
  reactions: { id: number; emoji: string; left: number }[];
}>();

const showVideo = computed(() => !!props.stream && props.camera);
</script>

<template>
  <div class="relative h-full w-full overflow-hidden rounded-3xl bg-slate-900">
    <WebRTCView v-if="showVideo" class="absolute inset-0" :srcObject="stream" scaling="fit" />
    <div v-else class="absolute inset-0 flex flex-col items-center justify-center gap-3">
      <div class="flex h-20 w-20 items-center justify-center rounded-full" :class="avatarColor(name)">
        <span class="text-2xl font-bold text-white">{{ initials(name) }}</span>
      </div>
      <span v-if="status" class="text-sm text-slate-400">{{ status }}</span>
    </div>

    <span v-for="r in reactions" :key="r.id" class="reaction absolute bottom-[18%] text-5xl" :style="{ left: `${r.left}%` }">{{ r.emoji }}</span>

    <div class="absolute bottom-3 left-3 flex flex-row items-center gap-2 rounded-full bg-black/55 px-3 py-1">
      <span v-if="!mic" class="text-xs">🔇</span>
      <span class="shrink-0 text-xs font-semibold text-white">{{ name }}</span>
      <span v-if="tag" class="text-xs text-slate-300">· {{ tag }}</span>
    </div>
  </div>
</template>
