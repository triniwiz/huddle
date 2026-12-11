<script lang="ts" setup>
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef } from 'nativescript-vue';
import type { Canvas } from '@nativescript/canvas';
import type { TNSRTCMediaStream } from '@triniwiz/nativescript-webrtc';
import { Call } from '../lib/call';
import type { CallState, PeerMessage } from '../lib/call';
import { FILTERS } from '../lib/filters';
import type { FilterId } from '../lib/filters';
import { describeError, isDesktop, listDevices, LocalMedia } from '../lib/media';
import type { Devices } from '../lib/media';
import type { Session } from '../lib/session';
import { loopbackPair, WebSocketSignaling } from '../lib/signaling';

const props = defineProps<{ session: Session }>();
const emit = defineEmits<{ leave: [] }>();

interface ChatLine {
  id: number;
  from: 'me' | 'peer' | 'system';
  text: string;
}

const media = new LocalMedia();
let call: Call | null = null;
let echo: Call | null = null;
let lineIds = 0;

const canvasRef = ref<any>(null);
const state = ref<CallState | 'starting'>('starting');
const peerName = ref('');
const peerFilter = ref('none');
const localStream = shallowRef<TNSRTCMediaStream | null>(null);
const remoteStream = shallowRef<TNSRTCMediaStream | null>(null);
const micOn = ref(true);
const cameraOn = ref(true);
const sharing = ref(false);
const filter = ref<FilterId>('none');
const amount = ref(100);
const stats = ref({ fps: 0, width: 0, height: 0 });
const errors = ref<string[]>([]);
const chatOpen = ref(false);
const unread = ref(0);
const lines = ref<ChatLine[]>([]);
const draft = ref('');
const reactions = ref<{ id: number; emoji: string; left: number; mine: boolean }[]>([]);
const devicesOpen = ref(false);
const devices = shallowRef<Devices>({ cameras: [], microphones: [] });
const cameraId = ref<string | undefined>();
const microphoneId = ref<string | undefined>();

const usesPipeline = computed(() => isDesktop && !!media.pipeline);
const previewAspect = computed(() => (stats.value.width && stats.value.height ? stats.value.width / stats.value.height : 16 / 9));
const stateLabel = computed(() => ({ starting: 'Starting', waiting: 'Waiting', connecting: 'Connecting', connected: 'Connected', reconnecting: 'Reconnecting', ended: 'Ended' })[state.value]);
const filterLabel = (id: string) => FILTERS.find((f) => f.id === id)?.label ?? id;
const statusText = computed(() => {
  switch (state.value) {
    case 'starting':
      return 'Starting camera…';
    case 'waiting':
      return props.session.mode === 'loopback' ? 'Connecting to yourself…' : `Waiting for someone to join “${props.session.room}”`;
    case 'connecting':
      return `Connecting${peerName.value ? ` to ${peerName.value}` : ''}…`;
    case 'reconnecting':
      return 'Reconnecting…';
    case 'ended':
      return 'Call ended';
    default:
      return '';
  }
});

function addLine(from: ChatLine['from'], text: string) {
  lines.value = [...lines.value.slice(-199), { id: ++lineIds, from, text }];
  if (from !== 'me' && !chatOpen.value) unread.value++;
}

function showReaction(emoji: string, mine: boolean) {
  const id = ++lineIds;
  reactions.value = [...reactions.value, { id, emoji, mine, left: 10 + Math.round(Math.random() * 70) }];
  setTimeout(() => (reactions.value = reactions.value.filter((r) => r.id !== id)), 2600);
}

function onPeerMessage(message: PeerMessage) {
  switch (message.type) {
    case 'hello':
      peerName.value = message.name;
      peerFilter.value = message.filter;
      break;
    case 'chat':
      addLine('peer', message.text);
      break;
    case 'reaction':
      showReaction(message.emoji, false);
      break;
    case 'filter':
      peerFilter.value = message.filter;
      break;
  }
}

function wire(target: Call, showRemote: boolean) {
  target.onStateChange = (next) => {
    state.value = next;
    peerName.value = target.peerName || peerName.value;
    if (next === 'waiting') peerFilter.value = 'none';
  };
  target.onSystemMessage = (text) => addLine('system', text);
  target.onError = (message) => errors.value.push(message);
  if (showRemote) target.onRemoteStream = (stream) => (remoteStream.value = stream);
  target.onPeerMessage = onPeerMessage;
}

onMounted(async () => {
  await nextTick();
  const canvas: Canvas | null = isDesktop ? (canvasRef.value?.nativeView ?? null) : null;
  await media.start(canvas);
  errors.value.push(...media.errors);
  media.onScreenShareEnded = () => (sharing.value = false);
  if (media.pipeline) media.pipeline.onStats = (s) => (stats.value = s);
  localStream.value = media.camera;
  cameraId.value = media.cameraId;
  microphoneId.value = media.microphoneId;
  devices.value = await listDevices();

  const options = { name: props.session.name, audio: media.audioTrack, video: media.videoTrack, filter: filter.value };
  try {
    if (props.session.mode === 'loopback') {
      const [mine, theirs] = loopbackPair();
      // Video only: the echo peer would otherwise play your microphone straight back.
      call = new Call(mine, { ...options, audio: null });
      echo = new Call(theirs, { name: 'Echo', echo: true });
      wire(call, false);
      // The stage shows what the echo peer received: the full encode, send and decode round trip.
      echo.onRemoteStream = (stream) => (remoteStream.value = stream);
      echo.onPeerMessage = (message) => message.type === 'reaction' && setTimeout(() => echo?.send({ type: 'reaction', emoji: message.emoji }), 300);
      peerName.value = 'Echo';
      state.value = 'waiting';
      await call.offer();
    } else {
      const signaling = await WebSocketSignaling.connect(props.session.server);
      call = new Call(signaling, options);
      wire(call, true);
      state.value = 'waiting';
      signaling.join(props.session.room, props.session.name);
    }
  } catch (e) {
    errors.value.push(describeError(e));
    state.value = 'ended';
  }
});

onUnmounted(() => {
  call?.hangUp();
  echo?.hangUp();
  media.dispose();
});

function toggleMic() {
  micOn.value = !micOn.value;
  media.microphoneEnabled = micOn.value;
}

function toggleCamera() {
  cameraOn.value = !cameraOn.value;
  media.cameraEnabled = cameraOn.value;
}

async function toggleScreenShare() {
  try {
    if (media.sharingScreen) media.stopScreenShare();
    else await media.startScreenShare();
  } catch (e) {
    errors.value.push(`Screen sharing: ${describeError(e)}`);
  }
  sharing.value = media.sharingScreen;
}

function chooseFilter(id: FilterId) {
  filter.value = id;
  media.setFilter(id, amount.value / 100);
  call?.setFilter(id);
}

function setAmount(value: string | number) {
  amount.value = Number(value);
  media.setFilter(filter.value, amount.value / 100);
}

async function chooseCamera(deviceId: string) {
  await media.openCamera(deviceId);
  cameraId.value = media.cameraId;
  localStream.value = media.camera;
  if (!usesPipeline.value) call?.replaceTrack('video', media.videoTrack);
  if (media.videoTrack) media.videoTrack.enabled = cameraOn.value;
  flushMediaErrors();
}

async function chooseMicrophone(deviceId: string) {
  await media.openMicrophone(deviceId);
  microphoneId.value = media.microphoneId;
  call?.replaceTrack('audio', media.audioTrack);
  flushMediaErrors();
}

function flushMediaErrors() {
  if (media.errors.length) {
    errors.value.push(...media.errors);
    media.errors = [];
  }
}

function sendChat() {
  const text = draft.value.trim();
  if (!text) return;
  if (call?.send({ type: 'chat', text })) {
    addLine('me', text);
    draft.value = '';
  } else {
    errors.value.push('Chat connects once the other side joins.');
  }
}

function react(emoji: string) {
  call?.send({ type: 'reaction', emoji });
  showReaction(emoji, true);
}

function openChat() {
  chatOpen.value = !chatOpen.value;
  unread.value = 0;
}

function leave() {
  emit('leave');
}
</script>

<template>
  <div class="flex h-full w-full flex-row bg-slate-950">
    <div class="flex flex-1 flex-col">
      <header class="flex flex-row items-center gap-3 px-5 py-3">
        <span class="text-lg font-bold text-white" :class="session.mode === 'room' ? 'font-mono' : ''">{{ session.mode === 'loopback' ? 'Loopback' : `#${session.room}` }}</span>
        <span class="rounded-full px-3 py-1 text-xs font-semibold" :class="state === 'connected' ? 'bg-emerald-500/20 text-emerald-300' : 'bg-amber-500/20 text-amber-300'">{{ stateLabel }}</span>
        <span v-if="peerName && state === 'connected'" class="text-sm text-slate-300">with {{ peerName }}</span>
        <div class="flex-1" />
        <span v-if="usesPipeline && stats.fps" class="text-xs text-slate-500">{{ stats.width }}×{{ stats.height }} · {{ stats.fps }} fps</span>
      </header>

      <section class="relative mx-4 flex-1 overflow-hidden rounded-3xl bg-slate-900">
        <WebRTCView v-if="remoteStream" class="absolute inset-0" :srcObject="remoteStream" scaling="fit" />
        <div v-else class="absolute inset-0 flex flex-col items-center justify-center gap-2 p-6">
          <span class="text-center text-base text-slate-300">{{ statusText }}</span>
          <span v-if="session.mode === 'room' && state === 'waiting'" class="text-center text-sm text-slate-500">Open the app on another device and join the same room.</span>
        </div>

        <span v-if="remoteStream && peerFilter !== 'none'" class="absolute left-4 top-4 rounded-full bg-black/50 px-3 py-1 text-xs text-white">{{ peerName }} · {{ filterLabel(peerFilter) }}</span>

        <span v-for="r in reactions" :key="r.id" class="reaction absolute text-5xl" :style="{ left: `${r.left}%`, bottom: r.mine ? '30%' : '12%' }">{{ r.emoji }}</span>

        <div class="absolute bottom-4 right-4 w-[30%] min-w-[160] max-w-[320] overflow-hidden rounded-2xl border-2 border-white/20 bg-black" :style="{ aspectRatio: previewAspect }">
          <Canvas v-if="isDesktop" ref="canvasRef" class="h-full w-full" />
          <WebRTCView v-else-if="localStream" class="h-full w-full" :srcObject="localStream" :mirror="true" scaling="fill" />
          <div v-if="!cameraOn" class="absolute inset-0 flex items-center justify-center bg-slate-800">
            <span class="text-sm text-slate-300">Camera off</span>
          </div>
          <span v-if="!micOn" class="absolute left-2 top-2 rounded-full bg-rose-500 px-2 py-1 text-xs text-white">Muted</span>
          <span v-if="sharing" class="absolute left-2 bottom-2 rounded-full bg-indigo-500 px-2 py-1 text-xs text-white">Sharing screen</span>
        </div>
      </section>

      <div v-for="(error, index) in errors" :key="index" class="mx-4 mt-2 flex flex-row items-center gap-3 rounded-2xl bg-rose-500/15 px-4 py-2">
        <span class="flex-1 text-sm text-rose-200">{{ error }}</span>
        <button class="text-sm text-rose-200" @tap="errors.splice(index, 1)">Dismiss</button>
      </div>

      <section v-if="usesPipeline" class="flex flex-col gap-2 px-4 pt-3">
        <Scroll scrollDirection="horizontal">
          <div class="flex flex-row gap-2">
            <button v-for="f in FILTERS" :key="f.id" class="chip" :class="filter === f.id ? 'bg-indigo-500 text-white' : 'bg-slate-800 text-slate-200'" @tap="chooseFilter(f.id)">{{ f.label }}</button>
          </div>
        </Scroll>
        <div v-if="filter !== 'none'" class="flex flex-row items-center gap-3">
          <span class="text-xs text-slate-400">Strength</span>
          <input type="range" min="0" max="100" class="flex-1" :value="String(amount)" @input="setAmount($event.target.value)" />
          <span class="w-10 text-xs text-slate-400">{{ amount }}%</span>
        </div>
      </section>

      <section v-if="devicesOpen" class="mx-4 mt-3 flex flex-col gap-3 rounded-2xl bg-slate-900 p-4">
        <div class="flex flex-col gap-2">
          <span class="field-label text-slate-400">Camera</span>
          <div class="flex flex-row flex-wrap gap-2">
            <button v-for="d in devices.cameras" :key="d.deviceId" class="chip" :class="cameraId === d.deviceId ? 'bg-indigo-500 text-white' : 'bg-slate-800 text-slate-200'" @tap="chooseCamera(d.deviceId)">{{ d.label || 'Camera' }}</button>
            <span v-if="!devices.cameras.length" class="text-sm text-slate-500">No cameras found</span>
          </div>
        </div>
        <div class="flex flex-col gap-2">
          <span class="field-label text-slate-400">Microphone</span>
          <div class="flex flex-row flex-wrap gap-2">
            <button v-for="d in devices.microphones" :key="d.deviceId" class="chip" :class="microphoneId === d.deviceId ? 'bg-indigo-500 text-white' : 'bg-slate-800 text-slate-200'" @tap="chooseMicrophone(d.deviceId)">{{ d.label || 'Microphone' }}</button>
            <span v-if="!devices.microphones.length" class="text-sm text-slate-500">No microphones found</span>
          </div>
        </div>
      </section>

      <footer class="flex flex-row flex-wrap items-center justify-center gap-2 px-4 py-4">
        <button class="control" :class="micOn ? 'bg-slate-800' : 'bg-rose-500'" @tap="toggleMic">{{ micOn ? 'Mute' : 'Unmute' }}</button>
        <button class="control" :class="cameraOn ? 'bg-slate-800' : 'bg-rose-500'" @tap="toggleCamera">{{ cameraOn ? 'Stop video' : 'Start video' }}</button>
        <button v-if="usesPipeline" class="control" :class="sharing ? 'bg-indigo-500' : 'bg-slate-800'" @tap="toggleScreenShare">{{ sharing ? 'Stop sharing' : 'Share screen' }}</button>
        <button v-if="isDesktop" class="control" :class="devicesOpen ? 'bg-indigo-500' : 'bg-slate-800'" @tap="devicesOpen = !devicesOpen">Devices</button>
        <button class="control" :class="chatOpen ? 'bg-indigo-500' : 'bg-slate-800'" @tap="openChat">{{ unread ? `Chat (${unread})` : 'Chat' }}</button>
        <button v-for="emoji in ['👍', '🎉', '❤️', '😂']" :key="emoji" class="control bg-slate-800" @tap="react(emoji)">{{ emoji }}</button>
        <button class="control bg-rose-600" @tap="leave">Leave</button>
      </footer>
    </div>

    <aside v-if="chatOpen" class="flex w-[320] flex-col border-l border-slate-800 bg-slate-900">
      <div class="flex flex-row items-center px-4 py-3">
        <span class="flex-1 text-base font-semibold text-white">Chat</span>
        <button class="text-sm text-slate-400" @tap="chatOpen = false">Close</button>
      </div>
      <Scroll class="flex-1">
        <div class="flex flex-col gap-2 px-4 pb-4">
          <div v-for="line in lines" :key="line.id" class="flex flex-row" :class="line.from === 'me' ? 'justify-end' : line.from === 'system' ? 'justify-center' : 'justify-start'">
            <span v-if="line.from === 'system'" class="text-xs text-slate-500">{{ line.text }}</span>
            <span v-else class="max-w-[240] rounded-2xl px-3 py-2 text-sm" :class="line.from === 'me' ? 'bg-indigo-500 text-white' : 'bg-slate-800 text-slate-100'">{{ line.text }}</span>
          </div>
        </div>
      </Scroll>
      <div class="flex flex-row gap-2 p-3">
        <input :value="draft" @input="draft = $event.target.value" class="field flex-1" placeholder="Message" accessibilityLabel="Chat message" @change="sendChat" />
        <button class="btn bg-indigo-500 px-4 text-white" @tap="sendChat">Send</button>
      </div>
    </aside>
  </div>
</template>
