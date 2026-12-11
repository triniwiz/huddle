<script lang="ts" setup>
import { shallowRef } from 'nativescript-vue';
import Lobby from './Lobby.vue';
import CallRoom from './CallRoom.vue';
import type { Session } from '../lib/session';

const session = shallowRef<Session | null>(null);
let sessions = 0;

function start(next: Omit<Session, 'id'>) {
  session.value = { ...next, id: ++sessions };
}
</script>

<template>
  <Frame>
    <Page actionBarHidden="true">
      <CallRoom v-if="session" :key="session.id" :session="session" @leave="session = null" />
      <Lobby v-else @start="start" />
    </Page>
  </Frame>
</template>
