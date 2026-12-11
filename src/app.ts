import { createApp, registerElement } from 'nativescript-vue';
import { View } from '@triniwiz/nativescript-masonkit';
import { installMasonKit } from '@triniwiz/nativescript-masonkit/vue';
import { Canvas } from '@nativescript/canvas';
import { WebRTCView } from '@triniwiz/nativescript-webrtc';
import Home from './components/Home.vue';

// Must run before any view is created.
View.preflight = true;

installMasonKit();
registerElement('Canvas', () => Canvas);
registerElement('WebRTCView', () => WebRTCView);

createApp(Home).start();
