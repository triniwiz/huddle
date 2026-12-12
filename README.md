# Huddle

A WebRTC video calling demo for NativeScript, built on
[@triniwiz/nativescript-webrtc](https://github.com/triniwiz/nativescript-plugins/tree/main/packages/nativescript-webrtc)
and running on Linux, Windows, Xbox, iOS and Android. Calls use the plugin's browser WebRTC API
(`RTCPeerConnection`, `mediaDevices.getUserMedia`, `RTCDataChannel`), so `src/lib/room.ts` reads like
web code. The UI uses NativeScript-Vue,
[MasonKit](https://github.com/triniwiz/nativescript-mason) and Tailwind CSS v4.

<p>
  <img src="docs/ios-lobby.png" width="220" alt="The Huddle lobby on iOS: name, room and signaling server fields, with Join room and Call yourself buttons">
  <img src="docs/ios-group.png" width="220" alt="A four-person call on iOS: three echo peers and your own tile in a grid, with the control bar below">
  <img src="docs/ios-chat.png" width="220" alt="The chat panel on iOS, with each echo peer replying to a message">
</p>
<img src="docs/windows-lobby.png" width="680" alt="The Huddle lobby on Windows">

- Group calls of up to four people in a named room. Everyone connects directly to everyone else, through a small WebSocket signaling server.
- “Call yourself” runs the same call inside the app, with no server. Echo peers can join it (up to three): each tile shows the video that peer received from you, and the peer replies to chat and reactions.
- Camera and microphone selection, mute, and stopping video.
- Chat and emoji reactions over an `RTCDataChannel`.
- Bumper Orbs, a 3D party game for everyone in the call, rendered with [@pixi/3d](https://github.com/jnsmalm/pixi3d) and played over the same data channel.
- Linux and Windows only:
  - Live filters written as WebGL shaders on [@nativescript/canvas](https://github.com/NativeScript/canvas). The filtered video is what the other person receives.
  - Screen sharing, which goes through the filters too.

## Running it

```bash
git clone https://github.com/triniwiz/huddle
cd huddle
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
| `server/index.mjs` | Signaling: assigns each peer an id, tells everyone who joins and leaves, and relays offers, answers and ICE candidates to the peer they are for. Rooms hold up to `MAX_PEERS` (default 4). |
| `src/lib/signaling.ts` | The WebSocket client, plus `LoopbackHub`, an in-memory server with the same protocol for “Call yourself”. |
| `src/lib/room.ts` | One peer connection per participant: negotiation, ICE candidate queueing, the data channel for chat, reactions and media state. |
| `src/lib/layout.ts` | Where each video tile goes on the stage. |
| `src/lib/media.ts` | Camera, microphone and screen tracks. |
| `src/lib/filters.ts` | The filter pipeline and its shaders. |
| `src/components/CallRoom.vue` | The call screen, with `VideoTile.vue` for each person. |
| `src/game/sim.ts` | The Bumper Orbs simulation and its bots. |
| `src/game/session.ts` | Runs a game over the call: the host simulates, everyone else sends input and draws snapshots. |
| `src/game/scene.ts` | The 3D arena. |
| `src/components/GameView.vue` | The game screen: scores, clock, joystick, dash button and gamepad input. |

When someone joins a room, the server sends them the people already in it, and they send each of
those people an offer. Everyone else just answers, so no two peers ever offer to each other at once.

The filter pipeline on desktop:

1. `TNSRTCVideoFrameReader` hands each camera (or screen) frame to JS as RGBA.
2. The frame is uploaded to a WebGL texture.
3. The selected filter's fragment shader renders it into a framebuffer at up to 1280 pixels wide.
4. `readPixels` reads the result back and `TNSRTCVideoSource.pushRgba` sends it as the outgoing video track.
   `toMediaStreamTrack` and `toTNSRTCMediaStreamTrack` convert between the web tracks the call uses and
   the `TNSRTC*` tracks the frame reader and video source take.
5. The same framebuffer is drawn, mirrored, into the preview canvas.

To add a filter, add an entry to `FILTERS` with a GLSL body that returns a `vec3`. It can use:
- the uniforms `u_tex`, `u_texel`, `u_time` and `u_amount`;
- the helpers `luma`, `rand`, `vignette` and `edge`.

## Bumper Orbs

<img src="docs/xbox-game.png" width="680" alt="Bumper Orbs on Xbox: four orbs on a round arena, with scores, the clock and the knockout feed">

Press 🎮 Play in a call to start a 90-second round for everyone in it. Each person is an orb on a
round platform: push the others off the edge, and dash to hit harder. A knockout scores a point for
whoever hit that orb in the 4 seconds before it fell; falling off on your own costs one. The
platform shrinks over the last 30 seconds. In “Call yourself”, the echo peers play as bots.

- **Controls:** the on-screen joystick and Dash button on touch screens, or a gamepad's left stick, with Ⓐ or RT to dash (☰ ends the game).
- **Networking:** whoever presses Play hosts. The host runs the simulation at 60 Hz and sends a snapshot of every orb 20 times a second. Everyone else sends their stick and dash input 20 times a second, and draws the snapshots 100 ms behind, interpolating between them. If the host leaves, the game ends.

## Limitations

- **iOS and Android:** the camera is sent unfiltered, and screen sharing isn't available. The iOS simulator has no camera, so test calls on a device.
- **Xbox:** there is no camera, so only audio, chat and screen-free calls work.
- **Group size:** every person sends their video to every other person, so each extra person adds an upload. Four is the default limit; set `MAX_PEERS` on the server to change it.
- **Network:** there is no TURN server, so peers need to reach each other directly or through STUN. That works on the same network and on most home networks. To add TURN, pass `{ iceServers: [...] }` with your TURN servers to `new RTCPeerConnection()` in `Room.createPeer` in `src/lib/room.ts`.
