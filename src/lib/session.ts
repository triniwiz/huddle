import { ApplicationSettings, isAndroid } from '@nativescript/core';

export interface Session {
  id: number;
  mode: 'room' | 'loopback';
  name: string;
  room: string;
  server: string;
}

// The Android emulator reaches the host machine at 10.0.2.2.
const defaultServer = isAndroid ? 'ws://10.0.2.2:8787' : 'ws://localhost:8787';

export function loadSettings() {
  return {
    name: ApplicationSettings.getString('name', '') ?? '',
    room: ApplicationSettings.getString('room', 'demo') ?? 'demo',
    server: ApplicationSettings.getString('server', defaultServer) ?? defaultServer,
  };
}

export function saveSettings(settings: { name: string; room: string; server: string }) {
  ApplicationSettings.setString('name', settings.name);
  ApplicationSettings.setString('room', settings.room);
  ApplicationSettings.setString('server', settings.server);
}
