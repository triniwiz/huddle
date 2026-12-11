# Huddle

A WebRTC video calling demo for NativeScript, built on
[@triniwiz/nativescript-webrtc](https://github.com/triniwiz/nativescript-plugins/tree/main/packages/nativescript-webrtc)
and running on Linux, Windows, iOS and Android. The UI uses NativeScript-Vue,
[MasonKit](https://github.com/triniwiz/nativescript-mason) and Tailwind CSS v4.

<img src="docs/ios-lobby.png" width="300" alt="The Huddle lobby on iOS: name, room and signaling server fields, with Join room and Call yourself buttons">

- Calls between two people in a named room, through a small WebSocket signaling server.
- “Call yourself” connects two peers inside the app, with no server needed.
- Camera and microphone selection, mute, and stopping video.
- Chat and emoji reactions over an `RTCDataChannel`.
- Linux and Windows only:
  - Live filters written as WebGL shaders on [@nativescript/canvas](https://github.com/NativeScript/canvas). The filtered video is what the other person receives.
  - Screen sharing, which goes through the filters too.

## Running it

```bash
git clone https://github.com/triniwiz/nativescript-plugins
git clone https://github.com/triniwiz/huddle

# The demo depends on the plugin's build in ../nativescript-plugins/dist.
cd nativescript-plugins
npm install
npx nx run nativescript-webrtc:build.all

cd ../huddle
npm install --force       # --force on macOS and Windows: @nativescript/linux only declares Linux
npm run server            # signaling on ws://<this machine>:8787
npm run linux             # or: npm run windows / npm run ios / npm run android
```

Then start the app on two devices, enter the server address both of them can reach (the
server prints its LAN addresses) and join the same room. The Android emulator reaches the
host machine at `ws://10.0.2.2:8787`, which is the default there.

The other prerequisites (GTK 4 on Linux; .NET 10 and Developer Mode on Windows) are listed in the
[desktop starter](https://github.com/triniwiz/nativescript-desktop-starter-template-vue#prerequisites).

## How it fits together

| Path | |
| --- | --- |
| `server/index.mjs` | Signaling: rooms of two, relays offers, answers and ICE candidates. |
| `src/lib/signaling.ts` | The WebSocket client, plus an in-memory pair for “Call yourself”. |
| `src/lib/call.ts` | One peer connection: negotiation, ICE candidate queueing, the chat channel, leaving and rejoining. |
| `src/lib/media.ts` | Camera, microphone and screen tracks. |
| `src/lib/filters.ts` | The filter pipeline and its shaders. |
| `src/components/CallRoom.vue` | The call screen. |

The filter pipeline on desktop:

1. `TNSRTCVideoFrameReader` hands each camera (or screen) frame to JS as RGBA.
2. The frame is uploaded to a WebGL texture.
3. The selected filter's fragment shader renders it into a framebuffer at up to 1280 pixels wide.
4. `readPixels` reads the result back and `TNSRTCVideoSource.pushRgba` sends it as the outgoing video track.
5. The same framebuffer is drawn, mirrored, into the preview canvas.

To add a filter, add an entry to `FILTERS` with a GLSL body that returns a `vec3`. It can use:
- the uniforms `u_tex`, `u_texel`, `u_time` and `u_amount`;
- the helpers `luma`, `rand`, `vignette` and `edge`.

## Limitations

- **iOS and Android:** the camera is sent unfiltered, and screen sharing isn't available. The iOS simulator has no camera, so test calls on a device.
- **Xbox:** there is no camera, so only audio, chat and screen-free calls work.
- **Network:** there is no TURN server, so peers need to reach each other directly or through STUN. That works on the same network and on most home networks. To add TURN, pass a `TNSRTCConfiguration` with your TURN servers in `Call.createPeer`.
