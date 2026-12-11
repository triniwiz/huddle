import { isLinux, isWindows } from '@nativescript/core';
import type { Canvas } from '@nativescript/canvas';
import { TNSRTCMediaDevices, TNSRTCMediaStreamConstraints, WebRTC } from '@triniwiz/nativescript-webrtc';
import type { TNSMediaDevicesInfo, TNSRTCMediaStream, TNSRTCMediaStreamTrack } from '@triniwiz/nativescript-webrtc';
import { FilterPipeline } from './filters';
import type { FilterId } from './filters';

export const isDesktop = isWindows || isLinux;

export interface Devices {
  cameras: TNSMediaDevicesInfo[];
  microphones: TNSMediaDevicesInfo[];
}

export function describeError(e: any): string {
  const name = e?.name && e.name !== 'Error' ? `${e.name}: ` : '';
  return name + (e?.message ?? String(e));
}

export async function listDevices(): Promise<Devices> {
  try {
    const all = await TNSRTCMediaDevices.enumerateDevices();
    return {
      cameras: all.filter((d) => d.kind === 'videoinput'),
      microphones: all.filter((d) => d.kind === 'audioinput'),
    };
  } catch {
    return { cameras: [], microphones: [] };
  }
}

/**
 * The tracks this side sends. On desktop the camera (or screen) goes through the WebGL filter
 * pipeline and peers receive its output; on mobile the camera track is sent as is.
 */
export class LocalMedia {
  pipeline: FilterPipeline | null = null;
  camera: TNSRTCMediaStream | null = null;
  microphone: TNSRTCMediaStream | null = null;
  screen: TNSRTCMediaStream | null = null;
  cameraId: string | undefined;
  microphoneId: string | undefined;
  errors: string[] = [];
  onScreenShareEnded?: () => void;

  get videoTrack(): TNSRTCMediaStreamTrack | null {
    return this.pipeline?.output ?? this.camera?.videoTracks[0] ?? null;
  }

  get audioTrack(): TNSRTCMediaStreamTrack | null {
    return this.microphone?.audioTracks[0] ?? null;
  }

  get sharingScreen() {
    return !!this.screen;
  }

  async start(canvas: Canvas | null, cameraId?: string, microphoneId?: string) {
    this.errors = [];
    await WebRTC.requestPermissions().catch((e) => this.errors.push(`Permissions: ${describeError(e)}`));
    if (isDesktop && canvas) {
      try {
        this.pipeline = new FilterPipeline(canvas);
      } catch (e) {
        this.errors.push(`Filters unavailable (${describeError(e)})`);
      }
    }
    await Promise.all([this.openCamera(cameraId), this.openMicrophone(microphoneId)]);
  }

  async openCamera(deviceId?: string) {
    try {
      const stream = await TNSRTCMediaDevices.getUserMedia(new TNSRTCMediaStreamConstraints(false, isDesktop ? { deviceId, width: 1280, height: 720, frameRate: 30 } : { facingMode: 'user' }));
      this.stopStream(this.camera);
      this.camera = stream;
      this.cameraId = deviceId;
      if (this.pipeline && !this.screen) this.pipeline.input = stream.videoTracks[0] ?? null;
    } catch (e) {
      this.errors.push(`Camera: ${describeError(e)}`);
    }
  }

  async openMicrophone(deviceId?: string) {
    try {
      const stream = await TNSRTCMediaDevices.getUserMedia(new TNSRTCMediaStreamConstraints(isDesktop && deviceId ? { deviceId } : true, false));
      const enabled = this.audioTrack?.enabled ?? true;
      this.stopStream(this.microphone);
      this.microphone = stream;
      this.microphoneId = deviceId;
      if (this.audioTrack) this.audioTrack.enabled = enabled;
    } catch (e) {
      this.errors.push(`Microphone: ${describeError(e)}`);
    }
  }

  async startScreenShare() {
    if (!this.pipeline) throw new Error('Screen sharing needs the desktop pipeline');
    const stream = await TNSRTCMediaDevices.getDisplayMedia(new TNSRTCMediaStreamConstraints(false, true));
    this.screen = stream;
    const track = stream.videoTracks[0];
    track.onEnded?.(() => {
      if (this.screen === stream) {
        this.stopScreenShare();
        this.onScreenShareEnded?.();
      }
    });
    this.pipeline.input = track;
    this.pipeline.mirror = false;
  }

  stopScreenShare() {
    if (!this.screen) return;
    this.stopStream(this.screen);
    this.screen = null;
    if (this.pipeline) {
      this.pipeline.input = this.camera?.videoTracks[0] ?? null;
      this.pipeline.mirror = true;
    }
  }

  setFilter(filter: FilterId, amount = 1) {
    if (!this.pipeline) return;
    this.pipeline.filter = filter;
    this.pipeline.amount = amount;
  }

  set cameraEnabled(enabled: boolean) {
    const track = this.videoTrack;
    if (track) track.enabled = enabled;
  }

  get cameraEnabled() {
    return this.videoTrack?.enabled ?? false;
  }

  set microphoneEnabled(enabled: boolean) {
    const track = this.audioTrack;
    if (track) track.enabled = enabled;
  }

  get microphoneEnabled() {
    return this.audioTrack?.enabled ?? false;
  }

  dispose() {
    this.pipeline?.dispose();
    this.pipeline = null;
    this.stopStream(this.screen);
    this.stopStream(this.camera);
    this.stopStream(this.microphone);
    this.screen = this.camera = this.microphone = null;
  }

  private stopStream(stream: TNSRTCMediaStream | null) {
    stream?.tracks.forEach((track) => track.stop());
  }
}
