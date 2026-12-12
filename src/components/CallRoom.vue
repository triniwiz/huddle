<script lang="ts" setup>
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef } from 'nativescript-vue';
import type { Canvas } from '@nativescript/canvas';
import type { TNSRTCMediaStream } from '@triniwiz/nativescript-webrtc';
import { Room } from '../lib/room';
import type { Participant, PeerMessage, RoomState } from '../lib/room';
import { FILTERS } from '../lib/filters';
import type { FilterId } from '../lib/filters';
import { describeError, isDesktop, listDevices, LocalMedia } from '../lib/media';
import type { Devices } from '../lib/media';
import type { Session } from '../lib/session';
import { LoopbackHub, WebSocketSignaling } from '../lib/signaling';
import { avatarColor, formatDuration, initials, stageLayout } from '../lib/layout';
import VideoTile from './VideoTile.vue';
import GameView from './GameView.vue';
import { GameSession } from '../game/session';
import type { GameMessage, GameTransport } from '../game/session';

const props = defineProps<{ session: Session }>();
const emit = defineEmits<{ leave: [] }>();

const MAX_PEOPLE = 4;
const REACTIONS = ['👍', '🎉', '❤️', '😂', '👏', '🔥'];

interface ChatLine {
  id: number;
  from: 'me' | 'peer' | 'system';
  name?: string;
  text: string;
}

interface Reaction {
  id: number;
  emoji: string;
  left: number;
}

const media = new LocalMedia();
let room: Room | null = null;
let hub: LoopbackHub | null = null;
const echoes: Room[] = [];
let lineIds = 0;
let ticker: ReturnType<typeof setInterval> | undefined;

const canvasRef = ref<any>(null);
const state = ref<RoomState | 'starting'>('starting');
const people = shallowRef<Participant[]>([]);
/** In "Call yourself", what each echo peer received from you, keyed by its id. */
const echoStreams = shallowRef<Record<string, TNSRTCMediaStream | null>>({});
const localStream = shallowRef<TNSRTCMediaStream | null>(null);
const micOn = ref(true);
const cameraOn = ref(true);
const sharing = ref(false);
const filter = ref<FilterId>('none');
const amount = ref(100);
const stats = ref({ fps: 0, width: 0, height: 0 });
const errors = ref<string[]>([]);
const panel = ref<'chat' | 'people' | null>(null);
const sheet = ref<'effects' | 'devices' | 'reactions' | null>(null);
const unread = ref(0);
const lines = ref<ChatLine[]>([]);
const draft = ref('');
const reactions = ref<Record<string, Reaction[]>>({});
const devices = shallowRef<Devices>({ cameras: [], microphones: [] });
const cameraId = ref<string | undefined>();
const microphoneId = ref<string | undefined>();
const connectedAt = ref(0);
const elapsed = ref(0);
const game = shallowRef<GameSession | null>(null);
/** The host whose game you left: its snapshots don't reopen it until it starts another. */
let leftGameOf = '';

const loopback = computed(() => props.session.mode === 'loopback');
const usesPipeline = computed(() => isDesktop && !!media.pipeline);
const previewAspect = computed(() => (stats.value.width && stats.value.height ? stats.value.width / stats.value.height : 16 / 9));
const layout = computed(() => stageLayout(people.value.map((p) => p.id), previewAspect.value));
const title = computed(() => (loopback.value ? 'Call yourself' : `#${props.session.room}`));
const subtitle = computed(() => {
  const count = people.value.length + 1;
  const who = `${count} ${count === 1 ? 'person' : 'people'}`;
  return connectedAt.value ? `${who} · ${formatDuration(elapsed.value)}` : who;
});
const stateLabel = computed(
  () => ({ starting: 'Starting', joining: 'Joining', waiting: 'Waiting', connecting: 'Connecting', connected: 'Live', ended: 'Ended' })[state.value],
);
const emptyText = computed(() => {
  if (state.value === 'starting') return 'Starting your camera…';
  if (state.value === 'ended') return 'Call ended';
  return loopback.value ? 'Adding an echo peer…' : `Waiting for others to join “${props.session.room}”`;
});
const filterLabel = (id: string) => (id && id !== 'none' ? (FILTERS.find((f) => f.id === id)?.label ?? id) : '');

function tileStream(p: Participant) {
  return loopback.value ? (echoStreams.value[p.id] ?? null) : p.stream;
}

function tileStatus(p: Participant) {
  if (p.state !== 'connected') return p.state === 'reconnecting' ? 'Reconnecting…' : 'Connecting…';
  if (!p.camera) return 'Camera off';
  return '';
}

function addLine(line: Omit<ChatLine, 'id'>) {
  lines.value = [...lines.value.slice(-199), { id: ++lineIds, ...line }];
  if (line.from === 'peer' && panel.value !== 'chat') unread.value++;
}

function showReaction(owner: string, emoji: string) {
  const id = ++lineIds;
  const list = reactions.value[owner] ?? [];
  reactions.value = { ...reactions.value, [owner]: [...list, { id, emoji, left: 10 + Math.round(Math.random() * 70) }] };
  setTimeout(() => (reactions.value = { ...reactions.value, [owner]: (reactions.value[owner] ?? []).filter((r) => r.id !== id) }), 2600);
}

function onPeerMessage(from: Participant, message: PeerMessage) {
  if (message.type === 'chat') addLine({ from: 'peer', name: from.name, text: message.text });
  if (message.type === 'reaction') showReaction(from.id, message.emoji);
  if (message.type === 'game') onGameMessage(from, message.game);
}

function gameTransport(): GameTransport {
  return {
    selfId: room!.selfId,
    send: (to, game) => (to ? room?.send(to, { type: 'game', game }) : room?.broadcast({ type: 'game', game })),
  };
}

function openGame(hostId: string) {
  const session = new GameSession(gameTransport(), hostId, props.session.name);
  session.onEnd = (reason) => {
    addLine({ from: 'system', text: reason });
    game.value = null;
  };
  game.value = session;
  return session;
}

function startGame() {
  if (!room?.selfId || game.value) return;
  const session = openGame(room.selfId);
  for (const p of people.value) session.addPlayer(p.id, p.name, p.echo || loopback.value);
  room.broadcast({ type: 'game', game: { kind: 'start' } });
}

function onGameMessage(from: Participant, message: GameMessage) {
  if (message.kind === 'start') leftGameOf = '';
  if (!game.value && from.id !== leftGameOf && (message.kind === 'start' || message.kind === 'state')) openGame(from.id);
  const session = game.value;
  if (!session) return;
  if (session.isHost && message.kind === 'input' && !session.has(from.id)) session.addPlayer(from.id, from.name);
  session.receive(from.id, message);
}

function closeGame() {
  if (game.value && !game.value.isHost) leftGameOf = game.value.hostId;
  game.value?.dispose();
  game.value = null;
}

function syncGamePlayers(list: Participant[]) {
  const session = game.value;
  if (!session) return;
  if (!session.isHost) {
    if (!list.some((p) => p.id === session.hostId)) session.hostGone();
    return;
  }
  const present = new Set(list.map((p) => p.id));
  for (const id of session.players()) if (id !== room?.selfId && !present.has(id)) session.removePlayer(id);
  for (const p of list) if (loopback.value && !session.has(p.id)) session.addPlayer(p.id, p.name, true);
}

function watch(target: Room) {
  target.onStateChange = (next) => {
    state.value = next;
    if (next === 'connected' && !connectedAt.value) connectedAt.value = Date.now();
  };
  target.onParticipantsChange = (list) => {
    people.value = list.map((p) => ({ ...p }));
    syncGamePlayers(list);
  };
  target.onSystemMessage = (text) => addLine({ from: 'system', text });
  target.onError = (message) => errors.value.push(message);
  target.onPeerMessage = onPeerMessage;
}

function addEcho() {
  if (!hub || hub.size >= MAX_PEOPLE) return;
  const echo = new Room(hub.connect(), { name: `Echo ${echoes.length + 1}`, echo: true, mic: false, camera: true });
  echo.onParticipantsChange = (list) => {
    const me = list.find((p) => p.id === room?.selfId);
    echoStreams.value = { ...echoStreams.value, [echo.selfId]: me?.stream ?? null };
  };
  echoes.push(echo);
  echo.join('loopback');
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
  ticker = setInterval(() => connectedAt.value && (elapsed.value = Math.round((Date.now() - connectedAt.value) / 1000)), 1000);

  const options = { name: props.session.name, audio: media.audioTrack, video: media.videoTrack, filter: filter.value };
  try {
    if (loopback.value) {
      hub = new LoopbackHub(MAX_PEOPLE);
      // Video only: an echo peer would otherwise play your microphone straight back.
      room = new Room(hub.connect(), { ...options, audio: null, mic: !!media.audioTrack });
      watch(room);
      state.value = 'joining';
      room.join('loopback');
      addEcho();
    } else {
      const signaling = await WebSocketSignaling.connect(props.session.server);
      room = new Room(signaling, options);
      watch(room);
      state.value = 'joining';
      room.join(props.session.room);
    }
  } catch (e) {
    errors.value.push(describeError(e));
    state.value = 'ended';
  }
});

onUnmounted(() => {
  clearInterval(ticker);
  game.value?.leave();
  room?.leave();
  echoes.forEach((echo) => echo.leave());
  media.dispose();
});

function toggleMic() {
  micOn.value = !micOn.value;
  media.microphoneEnabled = micOn.value;
  room?.setMedia(micOn.value, cameraOn.value);
}

function toggleCamera() {
  cameraOn.value = !cameraOn.value;
  media.cameraEnabled = cameraOn.value;
  room?.setMedia(micOn.value, cameraOn.value);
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
  room?.setFilter(id);
}

function setAmount(value: string | number) {
  amount.value = Number(value);
  media.setFilter(filter.value, amount.value / 100);
}

async function chooseCamera(deviceId: string) {
  await media.openCamera(deviceId);
  cameraId.value = media.cameraId;
  localStream.value = media.camera;
  if (!usesPipeline.value) room?.replaceTrack('video', media.videoTrack);
  if (media.videoTrack) media.videoTrack.enabled = cameraOn.value;
  flushMediaErrors();
}

async function chooseMicrophone(deviceId: string) {
  await media.openMicrophone(deviceId);
  microphoneId.value = media.microphoneId;
  if (!loopback.value) room?.replaceTrack('audio', media.audioTrack);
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
  if (room?.broadcast({ type: 'chat', text })) {
    addLine({ from: 'me', text });
    draft.value = '';
  } else {
    errors.value.push('Chat connects once someone else joins.');
  }
}

function react(emoji: string) {
  room?.broadcast({ type: 'reaction', emoji });
  showReaction('self', emoji);
  sheet.value = null;
}

function togglePanel(next: 'chat' | 'people') {
  panel.value = panel.value === next ? null : next;
  if (panel.value === 'chat') unread.value = 0;
}

function toggleSheet(next: 'effects' | 'devices' | 'reactions') {
  sheet.value = sheet.value === next ? null : next;
}
</script>

<template>
  <div class="relative flex h-full w-full flex-row bg-slate-950">
    <div class="flex flex-1 flex-col" :visibility="game ? 'hidden' : 'visible'">
      <header class="flex flex-row items-center gap-3 px-5 pb-3 pt-4">
        <div class="flex flex-1 flex-col">
          <span class="text-lg font-bold text-white" :class="loopback ? '' : 'font-mono'">{{ title }}</span>
          <span class="text-xs text-slate-400">{{ subtitle }}</span>
        </div>
        <span v-if="usesPipeline && stats.fps" class="text-xs text-slate-500">{{ stats.width }}×{{ stats.height }} · {{ stats.fps }} fps</span>
        <div class="flex flex-row items-center gap-2 rounded-full px-3 py-1" :class="state === 'connected' ? 'bg-emerald-500/15' : 'bg-amber-500/15'">
          <div class="h-2 w-2 rounded-full" :class="state === 'connected' ? 'bg-emerald-400' : 'bg-amber-400'" />
          <span class="text-xs font-semibold" :class="state === 'connected' ? 'text-emerald-300' : 'text-amber-300'">{{ stateLabel }}</span>
        </div>
      </header>

      <section class="relative mx-3 flex-1">
        <div v-for="p in people" :key="p.id" class="absolute" :style="layout.tiles[p.id]">
          <VideoTile
            :name="p.name"
            :stream="tileStream(p)"
            :camera="p.camera"
            :mic="loopback ? true : p.mic"
            :status="tileStatus(p)"
            :tag="loopback ? 'round trip' : filterLabel(p.filter)"
            :reactions="reactions[p.id] ?? []"
          />
        </div>

        <div class="absolute" :style="layout.self">
          <div class="relative h-full w-full overflow-hidden rounded-3xl border-2 bg-slate-900" :class="people.length === 1 ? 'border-white/25' : 'border-transparent'">
            <Canvas v-if="isDesktop" ref="canvasRef" class="h-full w-full" />
            <WebRTCView v-else-if="localStream" class="h-full w-full" :srcObject="localStream" :mirror="true" scaling="fill" />
            <div v-if="!cameraOn || (!isDesktop && !localStream)" class="absolute inset-0 flex items-center justify-center bg-slate-800">
              <div class="flex h-16 w-16 items-center justify-center rounded-full" :class="avatarColor(session.name)">
                <span class="text-xl font-bold text-white">{{ initials(session.name) }}</span>
              </div>
            </div>
            <div v-if="!people.length" class="absolute left-0 top-0 flex w-full flex-col items-center gap-1 bg-black/45 px-4 py-3">
              <span class="text-center text-sm font-semibold text-white">{{ emptyText }}</span>
              <span v-if="!loopback && state === 'waiting'" class="text-center text-xs text-slate-300">Share the room name. Up to {{ MAX_PEOPLE }} people can join.</span>
            </div>
            <span v-for="r in reactions.self ?? []" :key="r.id" class="reaction absolute bottom-[18%] text-4xl" :style="{ left: `${r.left}%` }">{{ r.emoji }}</span>
            <div class="absolute bottom-2 left-2 flex flex-row items-center gap-2 rounded-full bg-black/55 px-3 py-1">
              <span v-if="!micOn" class="text-xs">🔇</span>
              <span class="text-xs font-semibold text-white">You</span>
              <span v-if="sharing" class="text-xs text-indigo-300">· sharing screen</span>
              <span v-else-if="filterLabel(filter)" class="text-xs text-slate-300">· {{ filterLabel(filter) }}</span>
            </div>
          </div>
        </div>
      </section>

      <div v-for="(error, index) in errors" :key="index" class="mx-4 mt-2 flex flex-row items-center gap-3 rounded-2xl bg-rose-500/15 px-4 py-2">
        <span class="flex-1 text-sm text-rose-200">{{ error }}</span>
        <button class="text-sm font-semibold text-rose-200" @tap="errors.splice(index, 1)">Dismiss</button>
      </div>

      <section v-if="sheet === 'effects'" class="sheet">
        <div class="flex flex-row flex-wrap gap-2">
          <button v-for="f in FILTERS" :key="f.id" class="chip" :class="filter === f.id ? 'bg-indigo-500 text-white' : 'bg-slate-800 text-slate-200'" @tap="chooseFilter(f.id)">{{ f.label }}</button>
        </div>
        <div v-if="filter !== 'none'" class="flex flex-row items-center gap-3">
          <span class="text-xs text-slate-400">Strength</span>
          <input type="range" min="0" max="100" class="flex-1" :value="String(amount)" @input="setAmount($event.target.value)" />
          <span class="w-10 text-xs text-slate-400">{{ amount }}%</span>
        </div>
      </section>

      <section v-if="sheet === 'devices'" class="sheet">
        <span class="field-label text-slate-400">Camera</span>
        <div class="flex flex-row flex-wrap gap-2">
          <button v-for="d in devices.cameras" :key="d.deviceId" class="chip" :class="cameraId === d.deviceId ? 'bg-indigo-500 text-white' : 'bg-slate-800 text-slate-200'" @tap="chooseCamera(d.deviceId)">{{ d.label || 'Camera' }}</button>
          <span v-if="!devices.cameras.length" class="text-sm text-slate-500">No cameras found</span>
        </div>
        <span class="field-label text-slate-400">Microphone</span>
        <div class="flex flex-row flex-wrap gap-2">
          <button v-for="d in devices.microphones" :key="d.deviceId" class="chip" :class="microphoneId === d.deviceId ? 'bg-indigo-500 text-white' : 'bg-slate-800 text-slate-200'" @tap="chooseMicrophone(d.deviceId)">{{ d.label || 'Microphone' }}</button>
          <span v-if="!devices.microphones.length" class="text-sm text-slate-500">No microphones found</span>
        </div>
      </section>

      <section v-if="sheet === 'reactions'" class="sheet flex-row justify-center">
        <button v-for="emoji in REACTIONS" :key="emoji" class="h-12 w-12 rounded-full bg-slate-800 text-2xl" @tap="react(emoji)">{{ emoji }}</button>
      </section>

      <footer class="flex flex-row justify-center px-3 pb-4 pt-3">
        <div class="flex flex-row flex-wrap items-center justify-center gap-1 rounded-3xl bg-slate-900 px-2 py-2">
          <button class="control" :class="micOn ? '' : 'control-off'" @tap="toggleMic">{{ micOn ? '🎙️ Mute' : '🔇 Unmute' }}</button>
          <button class="control" :class="cameraOn ? '' : 'control-off'" @tap="toggleCamera">{{ cameraOn ? '📹 Stop video' : '📷 Start video' }}</button>
          <button v-if="usesPipeline" class="control" :class="sharing ? 'control-on' : ''" @tap="toggleScreenShare">{{ sharing ? '🖥️ Stop sharing' : '🖥️ Share' }}</button>
          <button v-if="usesPipeline" class="control" :class="sheet === 'effects' ? 'control-on' : ''" @tap="toggleSheet('effects')">✨ Effects</button>
          <button v-if="isDesktop" class="control" :class="sheet === 'devices' ? 'control-on' : ''" @tap="toggleSheet('devices')">⚙️ Devices</button>
          <button class="control" :class="sheet === 'reactions' ? 'control-on' : ''" @tap="toggleSheet('reactions')">😀 React</button>
          <button class="control" :class="panel === 'chat' ? 'control-on' : ''" @tap="togglePanel('chat')">{{ unread ? `💬 Chat · ${unread}` : '💬 Chat' }}</button>
          <button class="control" :class="panel === 'people' ? 'control-on' : ''" @tap="togglePanel('people')">👥 {{ people.length + 1 }}</button>
          <button class="control" @tap="startGame">🎮 Play</button>
          <button class="control bg-rose-600" @tap="emit('leave')">Leave</button>
        </div>
      </footer>
    </div>

    <aside v-if="panel && !game" class="side-panel flex flex-col border-l border-slate-800 bg-slate-900">
      <div class="flex flex-row items-center gap-2 px-4 py-3">
        <button class="chip" :class="panel === 'chat' ? 'bg-slate-700 text-white' : 'text-slate-400'" @tap="togglePanel('chat')">Chat</button>
        <button class="chip" :class="panel === 'people' ? 'bg-slate-700 text-white' : 'text-slate-400'" @tap="togglePanel('people')">People · {{ people.length + 1 }}</button>
        <div class="flex-1" />
        <button class="text-sm text-slate-400" @tap="panel = null">Close</button>
      </div>

      <template v-if="panel === 'chat'">
        <Scroll class="flex-1">
          <div class="flex flex-col gap-2 px-4 pb-4">
            <span v-if="!lines.length" class="py-6 text-center text-sm text-slate-500">Messages go straight to everyone in the call over a data channel.</span>
            <div v-for="line in lines" :key="line.id" class="flex flex-col" :class="line.from === 'me' ? 'items-end' : line.from === 'system' ? 'items-center' : 'items-start'">
              <span v-if="line.from === 'system'" class="text-xs text-slate-500">{{ line.text }}</span>
              <template v-else>
                <span v-if="line.from === 'peer'" class="px-1 pb-1 text-xs text-slate-400">{{ line.name }}</span>
                <span class="max-w-[240] rounded-2xl px-3 py-2 text-sm" :class="line.from === 'me' ? 'bg-indigo-500 text-white' : 'bg-slate-800 text-slate-100'">{{ line.text }}</span>
              </template>
            </div>
          </div>
        </Scroll>
        <div class="flex flex-row gap-2 p-3">
          <input :value="draft" @input="draft = $event.target.value" class="field flex-1 border-slate-700 bg-slate-800 text-white" placeholder="Message everyone" accessibilityLabel="Chat message" @change="sendChat" />
          <button class="btn bg-indigo-500 px-4 text-white" @tap="sendChat">Send</button>
        </div>
      </template>

      <Scroll v-else class="flex-1">
        <div class="flex flex-col gap-1 px-3 pb-4">
          <div class="flex flex-row items-center gap-3 rounded-2xl px-2 py-2">
            <div class="flex h-9 w-9 items-center justify-center rounded-full" :class="avatarColor(session.name)">
              <span class="text-sm font-bold text-white">{{ initials(session.name) }}</span>
            </div>
            <span class="flex-1 text-sm text-white">{{ session.name }} (you)</span>
            <span class="text-xs text-slate-400">{{ micOn ? '' : '🔇' }} {{ cameraOn ? '' : '📷 off' }}</span>
          </div>
          <div v-for="p in people" :key="p.id" class="flex flex-row items-center gap-3 rounded-2xl px-2 py-2">
            <div class="flex h-9 w-9 items-center justify-center rounded-full" :class="avatarColor(p.name)">
              <span class="text-sm font-bold text-white">{{ initials(p.name) }}</span>
            </div>
            <div class="flex flex-1 flex-col">
              <span class="text-sm text-white">{{ p.name }}</span>
              <span class="text-xs" :class="p.state === 'connected' ? 'text-emerald-400' : 'text-amber-400'">{{ p.state === 'connected' ? 'Connected' : p.state === 'reconnecting' ? 'Reconnecting' : 'Connecting' }}</span>
            </div>
            <span class="text-xs text-slate-400">{{ !loopback && !p.mic ? '🔇' : '' }} {{ p.camera ? '' : '📷 off' }}</span>
          </div>
          <button v-if="loopback && people.length + 1 < MAX_PEOPLE" class="btn mt-2 bg-slate-800 text-slate-100" @tap="addEcho">Add an echo peer</button>
          <span v-if="loopback" class="px-2 pt-2 text-xs text-slate-500">Echo peers run in this app and send your own video back, so you can try a group call on one device.</span>
        </div>
      </Scroll>
    </aside>

    <GameView v-if="game" :session="game" @close="closeGame" />
  </div>
</template>
