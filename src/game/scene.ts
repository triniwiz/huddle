import './patches';
import { CylinderGeometry, DirectionalLight, Material3D, Mesh3D, PointLight, SphereGeometry, TorusGeometry, View3D, Container3D } from '@pixi/3d';
import { Application, Text } from 'pixi.js';
import type { Canvas } from '@nativescript/canvas';
import { ARENA_RADIUS, ORB_RADIUS } from './sim';
import type { GameView } from './session';

export interface GameScene {
  resize(width: number, height: number): void;
  destroy(): void;
}

interface OrbNode {
  body: Mesh3D;
  glow: PointLight;
  label: Text;
}

/**
 * The iOS Simulator's Metal can't run PixiJS's WebGPU draws (no base vertex), and its OpenGL ES
 * manages a frame or two a second, so it gets WebGL with less to draw.
 */
const simulator = __APPLE__ && !!NSProcessInfo.processInfo.environment.objectForKey('SIMULATOR_DEVICE_NAME');

/** Draws whatever `view()` returns each frame. */
export async function createScene(canvas: Canvas, width: number, height: number, resolution: number, view: () => GameView | null): Promise<GameScene> {
  const app = new Application();
  await app.init({
    canvas: canvas as never,
    width,
    height,
    resolution: simulator ? Math.min(resolution, 2) : resolution,
    antialias: !simulator,
    background: 0x020617,
    preference: __APPLE__ && !simulator ? 'webgpu' : 'webgl',
  });

  const view3d = new View3D({
    autoResize: true,
    width: app.screen.width,
    height: app.screen.height,
    shadowQuality: simulator ? 'low' : 'medium',
    toneMapping: 'aces',
    environment: { skyColor: 0x818cf8, groundColor: 0x0f172a, intensity: 0.8 },
  });
  app.stage.addChild(view3d);
  view3d.camera.fov = 45;

  const world = new Container3D();
  view3d.root.addChild(world);

  const sun = new DirectionalLight({ intensity: 2.6, castShadow: true, position: { x: -6, y: 12, z: 6 } });
  sun.lookAt({ x: 0, y: 0, z: 0 });
  world.addChild(sun);

  const floor = new Mesh3D({
    geometry: new CylinderGeometry({ radiusTop: ARENA_RADIUS, radiusBottom: ARENA_RADIUS * 0.92, height: 0.8, radialSegments: 64 }),
    material: new Material3D({ baseColor: 0x1e293b, roughness: 0.55, metallic: 0.2 }),
    position: { x: 0, y: -0.4, z: 0 },
    receiveShadow: true,
    castShadow: false,
  });
  const rim = new Mesh3D({
    geometry: new TorusGeometry({ radius: ARENA_RADIUS, tube: 0.09, radialSegments: 12, tubularSegments: 96 }),
    material: new Material3D({ baseColor: 0x6366f1, emissive: { color: 0x818cf8, strength: 2.5 } }),
    position: { x: 0, y: 0.02, z: 0 },
    castShadow: false,
  });
  const core = new Mesh3D({
    geometry: new CylinderGeometry({ radiusTop: 1.2, radiusBottom: 1.2, height: 0.02, radialSegments: 48 }),
    material: new Material3D({ baseColor: 0x312e81, emissive: { color: 0x4f46e5, strength: 0.6 } }),
    position: { x: 0, y: 0.011, z: 0 },
    castShadow: false,
  });
  world.addChild(floor, rim, core);

  const orbGeometry = new SphereGeometry({ radius: ORB_RADIUS, widthSegments: 32, heightSegments: 16 });
  const nodes = new Map<string, OrbNode>();

  function orbNode(id: string, color: number, name: string) {
    let node = nodes.get(id);
    if (node) return node;
    const body = new Mesh3D({
      geometry: orbGeometry,
      material: new Material3D({ baseColor: color, roughness: 0.25, metallic: 0.1, emissive: { color, strength: 0.7 } }),
      castShadow: true,
    });
    const glow = new PointLight({ color, intensity: 6, range: 4 });
    const label = new Text({ text: name, style: { fill: 0xffffff, fontSize: 14, fontWeight: '600' } });
    label.anchor.set(0.5, 1);
    world.addChild(body);
    if (!simulator) world.addChild(glow);
    app.stage.addChild(label);
    node = { body, glow, label };
    nodes.set(id, node);
    return node;
  }

  function frame() {
    const state = view();
    if (!state) return;
    const scale = state.radius / ARENA_RADIUS;
    floor.scale.set(scale, 1, scale);
    rim.scale.set(scale, 1, scale);

    const seen = new Set<string>();
    for (const orb of state.orbs) {
      seen.add(orb.id);
      const node = orbNode(orb.id, orb.color, orb.self ? 'You' : orb.name);
      node.body.position.set(orb.x, orb.y + ORB_RADIUS, orb.z);
      node.glow.position.set(orb.x, orb.y + ORB_RADIUS + 0.4, orb.z);
      node.glow.intensity = orb.falling ? 0 : 6;
      const screen = view3d.worldToScreen({ x: orb.x, y: orb.y + ORB_RADIUS * 2.4, z: orb.z });
      if (screen) node.label.position.set(screen.x, screen.y);
      node.label.visible = !!screen && !orb.falling;
    }
    for (const [id, node] of nodes) {
      if (seen.has(id)) continue;
      node.body.destroy();
      node.glow.destroy();
      node.label.destroy();
      nodes.delete(id);
    }
  }

  // Far enough back that the whole arena fits across and down the screen, looking down at 55°.
  function aim(w: number, h: number) {
    const tan = Math.tan((view3d.camera.fov * Math.PI) / 360);
    const distance = Math.max((ARENA_RADIUS * 1.12) / (tan * (w / h)), (ARENA_RADIUS * 1.4) / tan);
    const pitch = (55 * Math.PI) / 180;
    view3d.camera.position.set(0, Math.sin(pitch) * distance, Math.cos(pitch) * distance + 0.6);
    view3d.camera.lookAt({ x: 0, y: 0, z: 0.6 });
  }

  aim(width, height);
  app.ticker.add(frame);

  return {
    resize(w, h) {
      app.renderer.resize(w, h);
      aim(w, h);
    },
    destroy() {
      app.ticker.remove(frame);
      app.destroy(false, { children: true });
    },
  };
}
