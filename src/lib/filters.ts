import type { Canvas, WebGLBuffer, WebGLFramebuffer, WebGLProgram, WebGLRenderingContext, WebGLTexture, WebGLUniformLocation } from '@nativescript/canvas';
import { TNSRTCVideoFrameReader, TNSRTCVideoSource, toMediaStreamTrack, toTNSRTCMediaStreamTrack } from '@triniwiz/nativescript-webrtc';
import type { MediaStreamTrack, TNSRTCVideoFrame } from '@triniwiz/nativescript-webrtc';

export const FILTERS = [
  { id: 'none', label: 'Original', glsl: 'return texture2D(u_tex, uv).rgb;' },
  { id: 'mono', label: 'Mono', glsl: 'return vec3(luma(texture2D(u_tex, uv).rgb));' },
  {
    id: 'sepia',
    label: 'Sepia',
    glsl: `vec3 c = texture2D(u_tex, uv).rgb;
      return clamp(vec3(dot(c, vec3(0.393, 0.769, 0.189)), dot(c, vec3(0.349, 0.686, 0.168)), dot(c, vec3(0.272, 0.534, 0.131))), 0.0, 1.0);`,
  },
  {
    id: 'vintage',
    label: 'Vintage',
    glsl: `vec3 c = texture2D(u_tex, uv).rgb;
      c = mix(c, vec3(luma(c)) * vec3(1.08, 0.94, 0.74), 0.7);
      c = (c - 0.5) * 0.9 + 0.52;
      c += (rand(uv * 913.0 + u_time) - 0.5) * 0.08;
      return c * vignette(uv, 0.95);`,
  },
  {
    id: 'thermal',
    label: 'Thermal',
    glsl: `float l = luma(texture2D(u_tex, uv).rgb);
      vec3 a = mix(vec3(0.05, 0.0, 0.3), vec3(0.7, 0.0, 0.7), smoothstep(0.0, 0.3, l));
      vec3 b = mix(vec3(1.0, 0.1, 0.0), vec3(1.0, 0.95, 0.2), smoothstep(0.55, 0.85, l));
      return mix(mix(a, b, smoothstep(0.3, 0.55, l)), vec3(1.0), smoothstep(0.85, 1.0, l));`,
  },
  {
    id: 'sketch',
    label: 'Sketch',
    glsl: `float e = edge(uv, 1.5);
      return vec3(0.98, 0.97, 0.93) * (1.0 - smoothstep(0.08, 0.4, e));`,
  },
  {
    id: 'comic',
    label: 'Comic',
    glsl: `vec3 c = floor(texture2D(u_tex, uv).rgb * 4.0 + 0.5) / 4.0;
      return c * (1.0 - smoothstep(0.2, 0.45, edge(uv, 1.0)));`,
  },
  {
    id: 'pixel',
    label: 'Pixel',
    glsl: `vec2 block = u_texel * 14.0;
      return texture2D(u_tex, (floor(uv / block) + 0.5) * block).rgb;`,
  },
  {
    id: 'glitch',
    label: 'Glitch',
    glsl: `float band = step(0.92, rand(vec2(floor(uv.y * 24.0), floor(u_time * 8.0))));
      vec2 shift = vec2((0.004 + band * 0.03) * sin(u_time * 3.0 + uv.y * 40.0), 0.0);
      vec3 c = vec3(texture2D(u_tex, uv + shift).r, texture2D(u_tex, uv).g, texture2D(u_tex, uv - shift).b);
      return c * (0.92 + 0.08 * sin(uv.y / u_texel.y * 3.14159));`,
  },
  {
    id: 'night',
    label: 'Night vision',
    glsl: `float l = luma(texture2D(u_tex, uv).rgb) * 1.6 + (rand(uv * 731.0 + u_time) - 0.5) * 0.18;
      return vec3(0.1, 1.0, 0.25) * l * vignette(uv, 0.8);`,
  },
  { id: 'invert', label: 'Invert', glsl: 'return 1.0 - texture2D(u_tex, uv).rgb;' },
] as const;

export type FilterId = (typeof FILTERS)[number]['id'];

const VERTEX = `attribute vec2 a_pos;
uniform vec2 u_flip;
varying vec2 v_uv;
void main() {
  v_uv = (a_pos * u_flip) * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

const PRELUDE = `precision mediump float;
varying vec2 v_uv;
uniform sampler2D u_tex;
uniform vec2 u_texel;
uniform float u_time;
uniform float u_amount;
float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }
float rand(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
float vignette(vec2 uv, float strength) { vec2 d = uv - 0.5; return 1.0 - dot(d, d) * strength * 1.6; }
float edge(vec2 uv, float r) {
  vec2 t = u_texel * r;
  float tl = luma(texture2D(u_tex, uv + vec2(-t.x, -t.y)).rgb), tc = luma(texture2D(u_tex, uv + vec2(0.0, -t.y)).rgb), tr = luma(texture2D(u_tex, uv + vec2(t.x, -t.y)).rgb);
  float ml = luma(texture2D(u_tex, uv + vec2(-t.x, 0.0)).rgb), mr = luma(texture2D(u_tex, uv + vec2(t.x, 0.0)).rgb);
  float bl = luma(texture2D(u_tex, uv + vec2(-t.x, t.y)).rgb), bc = luma(texture2D(u_tex, uv + vec2(0.0, t.y)).rgb), br = luma(texture2D(u_tex, uv + vec2(t.x, t.y)).rgb);
  float gx = -tl - 2.0 * ml - bl + tr + 2.0 * mr + br;
  float gy = -tl - 2.0 * tc - tr + bl + 2.0 * bc + br;
  return sqrt(gx * gx + gy * gy);
}`;

const fragment = (body: string) => `${PRELUDE}
vec3 apply(vec2 uv) {
  ${body}
}
void main() {
  vec3 src = texture2D(u_tex, v_uv).rgb;
  gl_FragColor = vec4(mix(src, apply(v_uv), u_amount), 1.0);
}`;

interface Program {
  program: WebGLProgram;
  pos: number;
  flip: WebGLUniformLocation | null;
  texel: WebGLUniformLocation | null;
  time: WebGLUniformLocation | null;
  amount: WebGLUniformLocation | null;
}

/**
 * Track frames -> WebGL filter -> a new local track. The canvas shows the filtered preview; the
 * readback feeds `output`, which is what peers receive.
 */
export class FilterPipeline {
  readonly output: MediaStreamTrack;
  filter: FilterId = 'none';
  amount = 1;
  mirror = true;
  onStats?: (stats: { fps: number; width: number; height: number }) => void;

  private gl: WebGLRenderingContext;
  private reader = new TNSRTCVideoFrameReader();
  private source = new TNSRTCVideoSource(640, 480);
  private inputTrack: MediaStreamTrack | null = null;
  private programs = new Map<string, Program>();
  private quad: WebGLBuffer;
  private inputTexture: WebGLTexture;
  private outputTexture: WebGLTexture;
  private framebuffer: WebGLFramebuffer;
  private width = 0;
  private height = 0;
  private pixels = new Uint8Array(0);
  private startedAt = Date.now();
  private frames = 0;
  private statsAt = Date.now();

  constructor(private canvas: Canvas, private maxWidth = 1280) {
    const gl = canvas.getContext('webgl', { threaded: false, alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: false }) as WebGLRenderingContext | null;
    if (!gl) throw new Error('WebGL is not available');
    this.gl = gl;
    this.quad = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.PACK_ALIGNMENT, 1);
    this.inputTexture = this.texture();
    this.outputTexture = this.texture();
    this.framebuffer = gl.createFramebuffer()!;
    // The bridge functions are typed with the desktop layer's TNSRTC* classes.
    this.output = toMediaStreamTrack(this.source.createTrack('filtered') as any);
    this.reader.onFrame((frame) => this.render(frame));
  }

  get input(): MediaStreamTrack | null {
    return this.inputTrack;
  }

  set input(track: MediaStreamTrack | null) {
    this.inputTrack = track;
    this.reader.track = track ? (toTNSRTCMediaStreamTrack(track) as any) : null;
  }

  dispose() {
    this.reader.dispose();
    this.output.stop();
    const gl = this.gl;
    for (const { program } of this.programs.values()) gl.deleteProgram(program);
    this.programs.clear();
    gl.deleteTexture(this.inputTexture);
    gl.deleteTexture(this.outputTexture);
    gl.deleteFramebuffer(this.framebuffer);
    gl.deleteBuffer(this.quad);
  }

  private texture() {
    const gl = this.gl;
    const texture = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return texture;
  }

  private program(id: string): Program {
    let entry = this.programs.get(id);
    if (entry) return entry;
    const gl = this.gl;
    const body = id === 'copy' ? 'return texture2D(u_tex, uv).rgb;' : FILTERS.find((f) => f.id === id)!.glsl;
    const compile = (type: number, source: string) => {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(`${id}: ${gl.getShaderInfoLog(shader)}`);
      return shader;
    };
    const program = gl.createProgram()!;
    const vs = compile(gl.VERTEX_SHADER, VERTEX);
    const fs = compile(gl.FRAGMENT_SHADER, fragment(body));
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(`${id}: ${gl.getProgramInfoLog(program)}`);
    entry = {
      program,
      pos: gl.getAttribLocation(program, 'a_pos'),
      flip: gl.getUniformLocation(program, 'u_flip'),
      texel: gl.getUniformLocation(program, 'u_texel'),
      time: gl.getUniformLocation(program, 'u_time'),
      amount: gl.getUniformLocation(program, 'u_amount'),
    };
    this.programs.set(id, entry);
    return entry;
  }

  private draw(program: Program, texture: WebGLTexture, flipX: number, flipY: number, texelW: number, texelH: number, amount: number) {
    const gl = this.gl;
    gl.useProgram(program.program);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.enableVertexAttribArray(program.pos);
    gl.vertexAttribPointer(program.pos, 2, gl.FLOAT, false, 0, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    // Uniforms a shader doesn't use are compiled out and have no location.
    if (program.flip) gl.uniform2f(program.flip, flipX, flipY);
    if (program.texel) gl.uniform2f(program.texel, 1 / texelW, 1 / texelH);
    if (program.time) gl.uniform1f(program.time, (Date.now() - this.startedAt) / 1000);
    if (program.amount) gl.uniform1f(program.amount, amount);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private resize(frame: TNSRTCVideoFrame) {
    const scale = Math.min(1, this.maxWidth / frame.width);
    const width = Math.max(2, Math.round((frame.width * scale) / 2) * 2);
    const height = Math.max(2, Math.round((frame.height * scale) / 2) * 2);
    if (width === this.width && height === this.height) return;
    const gl = this.gl;
    this.width = width;
    this.height = height;
    this.pixels = new Uint8Array(width * height * 4);
    gl.bindTexture(gl.TEXTURE_2D, this.outputTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null as any);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.outputTexture, 0);
    this.canvas.width = width;
    this.canvas.height = height;
  }

  private render(frame: TNSRTCVideoFrame) {
    const gl = this.gl;
    try {
      this.resize(frame);
      gl.bindTexture(gl.TEXTURE_2D, this.inputTexture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, frame.width, frame.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, frame.data);

      // Rows land top-down in the framebuffer, which is the order readPixels returns them in.
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
      gl.viewport(0, 0, this.width, this.height);
      this.draw(this.program(this.filter), this.inputTexture, 1, 1, frame.width, frame.height, this.amount);
      gl.readPixels(0, 0, this.width, this.height, gl.RGBA, gl.UNSIGNED_BYTE, this.pixels);
      this.source.pushRgba(this.pixels, this.width, this.height);

      gl.bindFramebuffer(gl.FRAMEBUFFER, null as any);
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
      this.draw(this.program('copy'), this.outputTexture, this.mirror ? -1 : 1, -1, this.width, this.height, 1);
    } catch (e) {
      console.error('filter pipeline:', e);
      this.filter = 'none';
    }

    this.frames++;
    const now = Date.now();
    if (now - this.statsAt >= 1000) {
      this.onStats?.({ fps: Math.round((this.frames * 1000) / (now - this.statsAt)), width: this.width, height: this.height });
      this.frames = 0;
      this.statsAt = now;
    }
  }
}
