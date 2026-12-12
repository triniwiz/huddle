/** Gaps between @nativescript/canvas and a browser's WebGL 2 that PixiJS and @pixi/3d hit (from triniwiz/pixijs-3d). */
import '@nativescript/canvas-pixi';
import { GPUAdapter } from '@nativescript/canvas';

const ACTIVE_UNIFORM_BLOCKS = 0x8a36;
const INVALID_INDEX = 0xffffffff;
const BLOCK_DECLARATION = /\buniform\s+([A-Za-z_]\w*)\s*\{/g;
const COLOR_BUFFER_FLOAT = 'EXT_color_buffer_float';

const MAX_LIMITS = [
  'maxTextureDimension1D',
  'maxTextureDimension2D',
  'maxTextureDimension3D',
  'maxTextureArrayLayers',
  'maxBindGroups',
  'maxBindingsPerBindGroup',
  'maxDynamicUniformBuffersPerPipelineLayout',
  'maxDynamicStorageBuffersPerPipelineLayout',
  'maxSampledTexturesPerShaderStage',
  'maxSamplersPerShaderStage',
  'maxStorageBuffersPerShaderStage',
  'maxStorageTexturesPerShaderStage',
  'maxUniformBuffersPerShaderStage',
  'maxUniformBufferBindingSize',
  'maxStorageBufferBindingSize',
  'maxVertexBuffers',
  'maxBufferSize',
  'maxVertexAttributes',
  'maxVertexBufferArrayStride',
  'maxInterStageShaderVariables',
  'maxColorAttachments',
  'maxColorAttachmentBytesPerSample',
  'maxComputeWorkgroupStorageSize',
  'maxComputeInvocationsPerWorkgroup',
  'maxComputeWorkgroupSizeX',
  'maxComputeWorkgroupSizeY',
  'maxComputeWorkgroupSizeZ',
  'maxComputeWorkgroupsPerDimension',
] as const;
const MIN_LIMITS = ['minUniformBufferOffsetAlignment', 'minStorageBufferOffsetAlignment'] as const;

/** Unnamed `requiredLimits` default to wgpu's, which the iOS Simulator can't meet (maxInterStageShaderVariables 16 > 15). */
function clampDeviceLimits(): void {
  const proto = (GPUAdapter as any)?.prototype;

  if (!proto || proto.__pixi3dClamped) return;

  const requestDevice = proto.requestDevice;

  proto.requestDevice = function (this: GPUAdapter, desc?: GPUDeviceDescriptor) {
    const named = (desc?.requiredLimits ?? null) as Record<string, number> | null;

    if (!named || named.constructor?.name === 'GPUSupportedLimits') return requestDevice.call(this, desc);

    const adapter = this.limits as unknown as Record<string, number>;
    const defaults = new (globalThis as any).CanvasModule.GPUSupportedLimits() as Record<string, number>;
    const limits: Record<string, number> = {};

    for (const key of MAX_LIMITS) {
      if (typeof adapter[key] === 'number' && typeof defaults[key] === 'number') {
        limits[key] = Math.min(defaults[key], adapter[key]);
      }
    }
    for (const key of MIN_LIMITS) {
      if (typeof adapter[key] === 'number' && typeof defaults[key] === 'number') {
        limits[key] = Math.max(defaults[key], adapter[key]);
      }
    }

    return requestDevice.call(this, { ...desc, requiredLimits: { ...limits, ...named } });
  };
  proto.__pixi3dClamped = true;
}

/** WebGL2 overloads with `srcOffset`/`length` ignore them: pass a `subarray` view of the range instead. */
function webgl2SourceOffsets(): void {
  const ctor = (globalThis as any).WebGL2RenderingContext;
  const proto = ctor?.prototype;

  if (!proto || proto.__pixi3dOffsets) return;

  const isView = (value: unknown): value is ArrayBufferView & { subarray(a: number, b?: number): ArrayBufferView } =>
    ArrayBuffer.isView(value) && typeof (value as any).subarray === 'function';

  function offsetOverload(name: string, viewAt: number, offsetAt: number, hasLength: boolean): void {
    const original = proto[name];

    if (typeof original !== 'function') return;
    proto[name] = function (this: unknown, ...args: any[]) {
      const data = args[viewAt];

      if (args.length > offsetAt && isView(data)) {
        const offset = args[offsetAt] ?? 0;
        const length = hasLength ? (args[offsetAt + 1] ?? 0) : 0;

        args[viewAt] = offset || length ? data.subarray(offset, length ? offset + length : undefined) : data;
        args.length = offsetAt;
      }

      return original.apply(this, args);
    };
  }

  offsetOverload('texImage2D', 8, 9, false);
  offsetOverload('texSubImage2D', 8, 9, false);
  offsetOverload('texImage3D', 9, 10, false);
  offsetOverload('texSubImage3D', 10, 11, false);
  // bufferData(target, srcData, usage, srcOffset, length): the usage stays.
  offsetOverload('bufferData', 1, 3, true);
  offsetOverload('bufferSubData', 2, 3, true);
  offsetOverload('readPixels', 6, 7, false);
  for (const name of ['uniform1fv', 'uniform2fv', 'uniform3fv', 'uniform4fv', 'uniform1iv', 'uniform2iv', 'uniform3iv', 'uniform4iv', 'uniform1uiv', 'uniform2uiv', 'uniform3uiv', 'uniform4uiv']) {
    offsetOverload(name, 1, 2, true);
  }
  for (const name of ['uniformMatrix2fv', 'uniformMatrix3fv', 'uniformMatrix4fv', 'uniformMatrix2x3fv', 'uniformMatrix2x4fv', 'uniformMatrix3x2fv', 'uniformMatrix3x4fv', 'uniformMatrix4x2fv', 'uniformMatrix4x3fv']) {
    offsetOverload(name, 2, 3, true);
  }
  proto.__pixi3dOffsets = true;
}

/** ACTIVE_UNIFORM_BLOCKS reads null and getActiveUniformBlockName crashes: derive the blocks from the GLSL source. */
function webgl2UniformBlocks(): void {
  const proto = (globalThis as any).WebGL2RenderingContext?.prototype;

  if (!proto || proto.__pixi3dBlocks) return;

  const sources = new WeakMap<object, string>();
  const attached = new WeakMap<object, object[]>();
  const blocks = new WeakMap<object, string[]>();
  const { shaderSource, attachShader, linkProgram, getProgramParameter } = proto;

  proto.shaderSource = function (this: unknown, shader: object, source: string) {
    sources.set(shader, source);

    return shaderSource.call(this, shader, source);
  };
  proto.attachShader = function (this: unknown, program: object, shader: object) {
    const list = attached.get(program) ?? [];

    list.push(shader);
    attached.set(program, list);

    return attachShader.call(this, program, shader);
  };
  proto.linkProgram = function (this: unknown, program: object) {
    blocks.delete(program);

    return linkProgram.call(this, program);
  };

  function activeBlocks(gl: any, program: object): string[] {
    let names = blocks.get(program);

    if (names) return names;

    const declared = new Set<string>();

    for (const shader of attached.get(program) ?? []) {
      for (const match of (sources.get(shader) ?? '').matchAll(BLOCK_DECLARATION)) declared.add(match[1]);
    }
    names = [...declared]
      .map((name) => ({ name, index: gl.getUniformBlockIndex(program, name) as number }))
      .filter(({ index }) => typeof index === 'number' && index !== INVALID_INDEX && index >= 0)
      .sort((a, b) => a.index - b.index)
      .map(({ name }) => name);
    blocks.set(program, names);

    return names;
  }

  proto.getProgramParameter = function (this: any, program: object, pname: number) {
    const value = getProgramParameter.call(this, program, pname);

    if ((value === null || value === undefined) && pname === ACTIVE_UNIFORM_BLOCKS) return activeBlocks(this, program).length;

    return value;
  };
  proto.getActiveUniformBlockName = function (this: any, program: object, index: number) {
    return activeBlocks(this, program)[index] ?? null;
  };
  proto.__pixi3dBlocks = true;
}

/** Mobile WebGL never offers EXT_color_buffer_float: offer it when float framebuffers actually complete. */
function webgl2ColorBufferFloat(): void {
  const proto = (globalThis as any).WebGL2RenderingContext?.prototype;

  if (!proto || proto.__pixi3dFloat) return;

  const { getExtension, getSupportedExtensions } = proto;
  const support = new WeakMap<object, boolean>();

  function floatRenderable(gl: any): boolean {
    if (support.has(gl)) return support.get(gl)!;

    const fbo = gl.createFramebuffer();
    const previousFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING);
    const previousTexture = gl.getParameter(gl.TEXTURE_BINDING_2D);
    let complete = true;

    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    for (const internalFormat of [gl.RGBA16F, gl.R11F_G11F_B10F]) {
      const texture = gl.createTexture();

      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texStorage2D(gl.TEXTURE_2D, 1, internalFormat, 4, 4);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      complete &&= gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      // Deleting the texture detaches it (the canvas' framebufferTexture2D won't take null).
      gl.deleteTexture(texture);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, previousFbo);
    gl.bindTexture(gl.TEXTURE_2D, previousTexture);
    gl.deleteFramebuffer(fbo);
    // Clear the INVALID_ENUM an unsupported format leaves behind.
    while (gl.getError() !== gl.NO_ERROR);
    support.set(gl, complete);

    return complete;
  }

  proto.getExtension = function (this: any, name: string) {
    const extension = getExtension.call(this, name);

    if (extension || name !== COLOR_BUFFER_FLOAT || !floatRenderable(this)) return extension;

    return (this.__pixi3dColorBufferFloat ??= {});
  };
  proto.getSupportedExtensions = function (this: any) {
    const list: string[] | null = getSupportedExtensions.call(this);

    if (!list || list.includes(COLOR_BUFFER_FLOAT) || !floatRenderable(this)) return list;

    return [...list, COLOR_BUFFER_FLOAT];
  };
  proto.__pixi3dFloat = true;
}

/** NativeScript's console lacks `groupCollapsed`, which PixiJS uses to report shader errors. */
function consoleGroups(): void {
  const c = console as any;

  c.group ??= (...args: unknown[]) => args.length && console.log(...args);
  c.groupCollapsed ??= c.group;
  c.groupEnd ??= () => {};
}

consoleGroups();
clampDeviceLimits();
webgl2SourceOffsets();
webgl2UniformBlocks();
webgl2ColorBufferFloat();
