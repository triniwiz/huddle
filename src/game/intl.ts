// The iOS runtime is built without Intl. PixiJS and canvas-pixi only check for Intl.Segmenter.
(globalThis as any).Intl ??= {};
