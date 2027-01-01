/**
 * Draws the war room with plain WebGL2. It owns the graphics card's things and
 * nothing else: what stands where comes from Battle, what the wall screen says
 * comes from a canvas.
 */
import { type Battle, type Frame, MACHINE, SHOT_COLOURS, SHOT_STRIDE } from './battle';
import { CORNER_BYTES, MODELS, type Model, type ModelName, SKINS, SKIN_SIZE } from './models';
import { Effects, MAX_SPRITES, SPRITE_STRIDE } from './effects';
import { type Scatter, THING_STRIDE } from './scatter';
import type { Share } from './share';
import * as F from './surface';
import { FIELD_HEIGHT, FIELD_WIDTH, Territory } from './territory';
import { LAND_EDGE, DEPTH, type LandMesh, PLACE_COUNT, type Vec3, clamp, fortSize, heightAt, road, spots } from './land';
import { ROOMS } from './rooms';
import * as S from './shaders';
import { CREWS, baseModel, fortHeight, hasGuns } from './units';
import { WALL_HEIGHT, WALL_LOW, WALL_WIDTH } from './wallScreen';

/** d: normal panels, w: very wide ones */
export type Format = 'd' | 'w';
type Matrix = readonly (readonly number[])[];
/** Where things are in a picture of the room. Blender writes it beside the picture. */
export interface Room {
  aspect: number;
  /** The camera that rendered it */
  P: Matrix;
  eye: Vec3;
  /** The glass: half its width, half its depth, its height */
  table: Vec3;
  /** The code screen: a piece of a cylinder. half = degrees, back = where the middle of its circle is */
  screen: { radius: number; bottom: number; top: number; half: number; back: number };
  /** How the camera of the battle frames a target here */
  frame: Frame;
}
/** How high the hologram goes over the glass: the tower of the last target, seen from close by, is 2.39 high */
const TOP = 2.6;
/** How high the beam over a taken base goes */
const BEAM = 0.95;
const MAX_SHOTS = 1024;
/** The picture with the tracks of the machines and the burnt places */
const TRACKS: [number, number] = [2048, 1024];

/** One machine or base as it stands at this moment */
interface Placed {
  model: Model;
  at: Vec3;
  size: number;
  turn: number;
  /** Turn of its moving part */
  part: number;
  lean: number;
  /** The place of a base, or -1 */
  slot: number;
  colour: Vec3;
}

/** Squad colours: coder, qa, cto, one for shots that go wrong, scout. In the order of SHOT_COLOURS. */
export const SQUAD_COLOURS: Vec3[] = [[0.1, 0.78, 1], [0.95, 0.98, 1], [0.62, 0.3, 1], [1, 0.16, 0.42], [0.62, 1, 0.12]];

export interface Quality {
  /** The largest number of pixels to draw */
  pixels: number;
  /** Samples per pixel for the hologram's edges */
  samples: number;
  /** The picture that the key lamp sees */
  shadow: number;
  /** The surfaces of machines and bases. They take the most memory of all. */
  skins: number;
  /** Dark corners, real trees in the shadows, and scenery in the glass */
  rich: boolean;
}
/** What there is room and time for while a model is on the same card, or none is. `most`: the pixels this card keeps up with */
export const quality = ({ tight, spare }: Share, most = Infinity): Quality => ({
  // how large things are only depends on the memory: it stays the same when the model starts and stops writing
  pixels: Math.min(tight ? 5.2e6 : 8.4e6, most),
  samples: tight ? 4 : 8,
  shadow: tight ? 2048 : 4096,
  skins: tight ? SKIN_SIZE / 2 : SKIN_SIZE,
  rich: !spare,
});

interface Program { program: WebGLProgram; u: (name: string) => WebGLUniformLocation | null }
interface Target { frame: WebGLFramebuffer; texture: WebGLTexture | null; /** Its depth, when others have to read it */ depth: WebGLTexture | null; buffers: WebGLRenderbuffer[]; w: number; h: number }
/** Many of the same thing on the land */
interface Things { model: Model; name: ModelName; array: WebGLVertexArrayObject; buffer: WebGLBuffer; all: Float32Array; shown: Float32Array; count: number }
interface Mesh { array: WebGLVertexArrayObject; buffer: WebGLBuffer; index: WebGLBuffer | null; count: number }
type Rect = [number, number, number, number];

const mix = (a: number, b: number, k: number) => a + (b - a) * k;
const list = (n: number, name: (i: number) => string) => Array.from({ length: n }, (_, i) => `/room/${name(i)}.avif`);
const columns = (m: Matrix) => [0, 1, 2, 3].flatMap((c) => m.map((r) => r[c]));

/** The inverse of a 4 by 4 matrix (Gauss-Jordan with pivots) */
export function invert(m: Matrix): number[][] {
  const a = m.map((row, i) => [...row, ...[0, 1, 2, 3].map((j) => Number(i === j))]);
  for (let i = 0; i < 4; i++) {
    let p = i;
    for (let r = i + 1; r < 4; r++) if (Math.abs(a[r][i]) > Math.abs(a[p][i])) p = r;
    [a[i], a[p]] = [a[p], a[i]];
    const d = a[i][i];
    for (let c = 0; c < 8; c++) a[i][c] /= d;
    for (let r = 0; r < 4; r++) {
      if (r === i) continue;
      const f = a[r][i];
      for (let c = 0; c < 8; c++) a[r][c] -= f * a[i][c];
    }
  }
  return a.map((r) => r.slice(4));
}

/** Every base stands a little differently, with its gate towards the road */
const baseTurn = (slot: number) => {
  const p = spots[slot];
  const [x, y] = road(p.s);
  return Math.atan2(y - p.y, x - p.x) + ((slot * 2.4) % 0.5) - 0.25;
};
const SEA = heightAt(0.3, -0.5);

export class WarRoomRenderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly programs: Record<'land' | 'unit' | 'thing' | 'shot' | 'dome' | 'ray' | 'dust' | 'film' | 'spark' | 'trail' | 'rut' | 'scorch' | 'unitShadow' | 'thingShadow' | 'open' | 'shade' | 'room' | 'down' | 'up' | 'post', Program>;
  private readonly rooms = new Map<Format, WebGLTexture[]>();
  private readonly none: WebGLVertexArrayObject;
  private readonly shots: Mesh;
  private readonly glyphs: WebGLTexture;
  private readonly wall: WebGLTexture;
  private landMesh: Mesh | null = null;
  private scatter: Scatter | null = null;
  private things: Things[] = [];
  /** All models in one list of corners, and the pictures of all surfaces: colour and normal of the models and of the ground, and the films of fire */
  private units: { array: WebGLVertexArrayObject; corners: WebGLBuffer; skins: WebGLTexture[]; grounds: WebGLTexture[]; films: WebGLTexture } | null = null;
  private readonly effects = new Effects();
  private readonly sprites: Mesh;
  private shadow: { frame: WebGLFramebuffer; texture: WebGLTexture; size: number } | null = null;
  private readonly tracks: { frame: WebGLFramebuffer; texture: WebGLTexture };
  /** Where each machine was when its last piece of track was drawn */
  private readonly trail = new WeakMap<object, [number, number]>();
  private fading = 0;
  private faded = 0;
  private cuts = 0;
  /** Letters that have all arrived long ago */
  private readonly landed = new Float32Array(MAX_SHOTS * SHOT_STRIDE);
  private lightBox: Rect = [0, 0, 1, 1];
  private nextShot = 0;
  private stat = new Float32Array(PLACE_COUNT * 4);
  private readonly territory = new Territory();
  private readonly ground: WebGLTexture;
  private format: Format = 'd';
  private targets: Target[] = [];
  private holo: { drawn: Target; smooth: Target; open: Target; done: Target; mirror: Target } | null = null;
  private box: Rect = [0, 0, 1, 1];
  private view: Rect = [0, 0, 1, 1];
  private width = 0;
  private height = 0;
  private samples = 4;
  private rich = true;
  /** How dark the corners are, from 0 to 1: it comes and goes softly */
  private corner = 1;
  /** Where the camera was when the glass was drawn last, and how many pictures ago. A new window size draws it again. */
  private mirrored = { x: 9, y: 9, zoom: 1, age: 9 };
  /** How large the surfaces are, and whether larger ones are on their way */
  private skins = { here: SKIN_SIZE, coming: false };
  private glow = 0.1;
  /** How many lines of the wall screen's picture this panel has room for */
  wallHeight = WALL_HEIGHT;
  private gone = false;

  constructor(readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, powerPreference: 'high-performance' });
    if (!gl) throw new Error('This browser has no WebGL2');
    if (!gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float')) {
      throw new Error('This graphics card cannot draw into light pictures');
    }
    this.gl = gl;
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    this.programs = {
      land: this.program(F.LAND_VERTEX, F.LAND_FRAGMENT),
      unit: this.program(F.UNIT_VERTEX, F.UNIT_FRAGMENT),
      thing: this.program(F.THING_VERTEX, F.UNIT_FRAGMENT),
      shot: this.program(S.SHOT_VERTEX, S.SHOT_FRAGMENT),
      dome: this.program(S.DOME_VERTEX, S.DOME_FRAGMENT),
      ray: this.program(S.RAY_VERTEX, S.RAY_FRAGMENT),
      dust: this.program(S.DUST_VERTEX, S.DUST_FRAGMENT),
      film: this.program(S.FILM_VERTEX, S.FILM_FRAGMENT),
      spark: this.program(S.SPARK_VERTEX, S.SPARK_FRAGMENT),
      trail: this.program(S.TRAIL_VERTEX, S.TRAIL_FRAGMENT),
      rut: this.program(S.RUT_VERTEX, S.RUT_FRAGMENT),
      scorch: this.program(S.SCORCH_VERTEX, S.SCORCH_FRAGMENT),
      unitShadow: this.program(F.UNIT_SHADOW_VERTEX, S.SHADOW_FRAGMENT),
      thingShadow: this.program(F.THING_SHADOW_VERTEX, S.SHADOW_FRAGMENT),
      open: this.program(S.SCREEN_VERTEX, S.OPEN_FRAGMENT),
      shade: this.program(S.SCREEN_VERTEX, S.SHADE_FRAGMENT),
      room: this.program(S.SCREEN_VERTEX, S.ROOM_FRAGMENT),
      down: this.program(S.SCREEN_VERTEX, S.DOWN_FRAGMENT),
      up: this.program(S.SCREEN_VERTEX, S.UP_FRAGMENT),
      post: this.program(S.SCREEN_VERTEX, S.POST_FRAGMENT),
    };
    this.none = gl.createVertexArray();
    for (let i = 0; i < MAX_SHOTS; i++) {
      this.landed[i * SHOT_STRIDE + 3] = -99;
      this.landed[i * SHOT_STRIDE + 7] = 1;
    }
    this.shots = this.mesh(this.landed, [4, 4, 4], undefined, true);
    this.glyphs = this.canvasTexture(drawGlyphs());
    this.ground = this.texture();
    this.sprites = this.mesh(new Float32Array(MAX_SPRITES * SPRITE_STRIDE), [4, 4, 4], undefined, true);
    const tracks = this.texture();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG8, ...TRACKS, 0, gl.RG, gl.UNSIGNED_BYTE, null);
    this.tracks = { texture: tracks, frame: gl.createFramebuffer() };
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.tracks.frame);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tracks, 0);
    this.wall = this.texture();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, WALL_WIDTH, WALL_HEIGHT, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  }

  // ---------- small helpers
  private program(vertex: string, fragment: string): Program {
    const gl = this.gl;
    const program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) {
        throw new Error(`War room shader: ${gl.getShaderInfoLog(shader)}`);
      }
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
      throw new Error(`War room shader: ${gl.getProgramInfoLog(program)}`);
    }
    const places = new Map<string, WebGLUniformLocation | null>();
    return {
      program,
      u: (name) => {
        if (!places.has(name)) places.set(name, gl.getUniformLocation(program, name));
        return places.get(name) ?? null;
      },
    };
  }

  private bind(unit: number, texture: WebGLTexture | null) {
    this.gl.activeTexture(this.gl.TEXTURE0 + unit);
    this.gl.bindTexture(this.gl.TEXTURE_2D, texture);
  }

  /** A new texture, bound to the unit that is used for making things */
  private texture() {
    const gl = this.gl;
    const t = gl.createTexture();
    this.bind(15, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  /** Room for many pictures of one size. It stays bound. */
  private stack(size: number, count: number, format: number, repeat: boolean) {
    const gl = this.gl;
    const t = gl.createTexture();
    this.bindArray(15, t);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, Math.round(Math.log2(size)) + 1, format, size, size, count);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    for (const way of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D_ARRAY, way, repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE);
    const slanted = gl.getExtension('EXT_texture_filter_anisotropic');
    if (slanted) gl.texParameterf(gl.TEXTURE_2D_ARRAY, slanted.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(slanted.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
    return t;
  }

  /** Several pictures of the same size in one texture. They come in one by one, as soon as each is read */
  private async pictures(urls: string[], size: number, format: number, repeat: boolean) {
    const gl = this.gl;
    const t = this.stack(size, urls.length, format, repeat);
    const bind = () => this.bindArray(15, t);
    await Promise.all(
      urls.map(async (url, layer) => {
        const answer = await fetch(url);
        if (!answer.ok) throw new Error(`${url}: ${answer.status}`);
        const picture = await createImageBitmap(await answer.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
        if (!this.gone) {
          bind();
          gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, size, size, 1, gl.RGBA, gl.UNSIGNED_BYTE, picture);
        }
        picture.close();
      }),
    );
    if (!this.gone) {
      bind();
      gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
    }
    return t;
  }

  private bindArray(unit: number, texture: WebGLTexture) {
    this.gl.activeTexture(this.gl.TEXTURE0 + unit);
    this.gl.bindTexture(this.gl.TEXTURE_2D_ARRAY, texture);
  }

  private canvasTexture(canvas: HTMLCanvasElement) {
    const gl = this.gl;
    const t = this.texture();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    return t;
  }

  private mesh(data: Float32Array, parts: number[], indices?: Uint32Array, instanced = false): Mesh {
    const gl = this.gl;
    const stride = parts.reduce((a, b) => a + b);
    const array = gl.createVertexArray();
    const buffer = gl.createBuffer();
    gl.bindVertexArray(array);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, instanced ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
    let offset = 0;
    parts.forEach((n, i) => {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, n, gl.FLOAT, false, stride * 4, offset * 4);
      if (instanced) gl.vertexAttribDivisor(i, 1);
      offset += n;
    });
    let index: WebGLBuffer | null = null;
    if (indices) {
      index = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, index);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    }
    gl.bindVertexArray(null);
    return { array, buffer, index, count: indices ? indices.length : data.length / stride };
  }

  private target(w: number, h: number, options: { samples?: number; depth?: boolean | 'read'; format?: number } = {}): Target {
    const gl = this.gl;
    const { samples = 0, depth = false, format = gl.RGBA16F } = options;
    const frame = gl.createFramebuffer();
    const buffers: WebGLRenderbuffer[] = [];
    let texture: WebGLTexture | null = null;
    if (!samples) {
      texture = this.texture();
      gl.texStorage2D(gl.TEXTURE_2D, 1, format, w, h);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
    const store = (format: number, place: number) => {
      const b = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, b);
      if (samples) gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, format, w, h);
      else gl.renderbufferStorage(gl.RENDERBUFFER, format, w, h);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, place, gl.RENDERBUFFER, b);
      buffers.push(b);
    };
    if (texture) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    else store(gl.RGBA16F, gl.COLOR_ATTACHMENT0);
    let read: WebGLTexture | null = null;
    if (depth === 'read') {
      read = this.texture();
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, w, h);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, read, 0);
    } else if (depth) store(gl.DEPTH_COMPONENT24, gl.DEPTH_ATTACHMENT);
    return { frame, texture, depth: read, buffers, w, h };
  }

  private drop(t: Target) {
    this.gl.deleteFramebuffer(t.frame);
    this.gl.deleteTexture(t.texture);
    this.gl.deleteTexture(t.depth);
    for (const b of t.buffers) this.gl.deleteRenderbuffer(b);
  }

  // ---------- loading
  setLand(land: LandMesh, things: Scatter) {
    if (this.gone) return;
    this.landMesh ??= this.mesh(land.vertices, [3, 3, 2, 3], land.indices);
    this.scatter = things;
    this.plant();
  }

  /** Puts the things on the land, as soon as both are here */
  private plant() {
    if (!this.scatter || !this.units || this.things.length) return;
    const gl = this.gl;
    for (const [name, all] of Object.entries(this.scatter) as [ModelName, Float32Array][]) {
      const buffer = gl.createBuffer();
      const array = this.corners(this.units.corners);
      gl.bindVertexArray(array);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, all.byteLength, gl.DYNAMIC_DRAW);
      for (const i of [0, 1]) {
        gl.enableVertexAttribArray(4 + i);
        gl.vertexAttribPointer(4 + i, 4, gl.FLOAT, false, THING_STRIDE * 4, i * 16);
        gl.vertexAttribDivisor(4 + i, 1);
      }
      gl.bindVertexArray(null);
      this.things.push({ name, model: MODELS[name], array, buffer, all, shown: new Float32Array(all.length), count: 0 });
    }
  }

  private corners(buffer: WebGLBuffer) {
    const gl = this.gl;
    const array = gl.createVertexArray();
    gl.bindVertexArray(array);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    const parts = [[4, gl.SHORT, 0], [2, gl.UNSIGNED_SHORT, 8], [4, gl.BYTE, 12], [4, gl.UNSIGNED_SHORT, 16]] as const;
    parts.forEach(([n, type, offset], i) => {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, n, type, true, CORNER_BYTES, offset);
    });
    gl.bindVertexArray(null);
    return array;
  }

  private fetchSkins() {
    const names = (kind: string) => list(SKINS, (i) => `skin-${String(i).padStart(2, '0')}-${kind}`);
    return [this.pictures(names('c'), SKIN_SIZE, this.gl.SRGB8_ALPHA8, false), this.pictures(names('n'), SKIN_SIZE, this.gl.RGBA8, false)];
  }

  /** Makes room for a model at once, and takes it back when the model is gone */
  private useSkins(size: number) {
    const { skins, units, gl } = this;
    if (!units || skins.coming || skins.here === size) return;
    if (size < skins.here) {
      // the small ones are in the large ones already
      units.skins = units.skins.map((large, i) => this.half(large, i ? gl.RGBA8 : gl.SRGB8_ALPHA8, skins.here / 2));
      skins.here /= 2;
      return;
    }
    skins.coming = true;
    Promise.all(this.fetchSkins()).then(
      (large) => {
        skins.coming = false;
        if (this.gone) return;
        units.skins.forEach((t) => gl.deleteTexture(t));
        units.skins = large;
        skins.here = SKIN_SIZE;
      },
      // without them everything still works, only less sharp; it is not tried again for every picture
      () => undefined,
    );
  }

  /** The same pictures without their largest size */
  private half(from: WebGLTexture, format: number, size: number) {
    const gl = this.gl;
    const to = this.stack(size, SKINS, format, false);
    const frame = gl.createFramebuffer();
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, frame);
    for (let level = 0; size >> level; level++)
      for (let layer = 0; layer < SKINS; layer++) {
        gl.framebufferTextureLayer(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, from, level + 1, layer);
        gl.copyTexSubImage3D(gl.TEXTURE_2D_ARRAY, level, 0, 0, layer, 0, 0, size >> level, size >> level);
      }
    gl.deleteFramebuffer(frame);
    gl.deleteTexture(from);
    return to;
  }

  /** Loads the machines, the bases, the ground and the films of fire */
  async loadModels() {
    const gl = this.gl;
    const [data, ...pictures] = await Promise.all([
      fetch('/room/models.bin').then((a) => {
        if (!a.ok || !a.body) throw new Error(`models.bin: ${a.status}`);
        return new Response(a.body.pipeThrough(new DecompressionStream('deflate'))).arrayBuffer();
      }),
      ...this.fetchSkins(),
      this.pictures(list(F.GROUNDS.length, (i) => `ground-${i}-c`), 1024, gl.SRGB8_ALPHA8, true),
      this.pictures(list(F.GROUNDS.length, (i) => `ground-${i}-n`), 1024, gl.RGBA8, true),
      this.pictures(list(4, (i) => `film-${i}`), 2048, gl.RGBA8, false),
    ]);
    if (this.gone) return;
    const corners = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, corners);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    this.units = { array: this.corners(corners), corners, skins: pictures.slice(0, 2), grounds: pictures.slice(2, 4), films: pictures[4] };
    this.plant();
  }

  /** Loads the pictures of the room for a format; the old one stays until they are here */
  async loadRoom(format: Format) {
    if (!this.rooms.has(format)) {
      const pictures = await Promise.all(
        ['base', 'holo', 'mask'].map(async (name) => {
          const url = `/room/${format}-${name}.webp`;
          const answer = await fetch(url);
          if (!answer.ok) throw new Error(`${url}: ${answer.status}`);
          // the numbers in the picture are light, so nobody may correct its colours
          return createImageBitmap(await answer.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
        }),
      );
      if (this.gone) return pictures.forEach((p) => p.close());
      const gl = this.gl;
      this.rooms.set(
        format,
        pictures.map((p) => {
          const t = this.texture();
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, p);
          p.close();
          return t;
        }),
      );
    }
    this.format = format;
    this.width = 0; // the window onto the picture has to be worked out again
  }

  get ready() {
    return this.landMesh !== null && this.units !== null && this.rooms.has(this.format);
  }

  static formatFor(width: number, height: number): Format {
    return width / height > 2.05 ? 'w' : 'd';
  }

  /** Fits the drawing to the panel. cssWidth and cssHeight are the panel's size on the page. */
  resize(cssWidth: number, cssHeight: number, dpr: number, quality: Quality) {
    const scale = Math.min(dpr, Math.sqrt(quality.pixels / Math.max(1, cssWidth * cssHeight)));
    const w = Math.max(16, Math.round(cssWidth * scale));
    const h = Math.max(16, Math.round(cssHeight * scale));
    this.useShadow(quality.shadow);
    this.useSkins(quality.skins);
    this.rich = quality.rich;
    if (w === this.width && h === this.height && quality.samples === this.samples) return;
    this.width = this.canvas.width = w;
    this.height = this.canvas.height = h;
    this.samples = Math.min(quality.samples, this.gl.getParameter(this.gl.MAX_SAMPLES));

    // the window onto the picture: fill the panel, keep the table and the wall screen
    const picture = ROOMS[this.format].aspect;
    const panel = w / h;
    let vw = 0.985;
    let vh = 0.985;
    if (panel < picture) vw *= panel / picture;
    else vh *= picture / panel;
    const edge = 0.0075;
    this.view = [clamp((1 - vw) / 2, edge, 1 - edge - vw), clamp((1 - vh) / 2, edge, 1 - edge - vh), vw, vh];

    for (const t of this.targets) this.drop(t);
    this.targets = [this.target(w, h)];
    for (let i = 1; i < 8; i++) this.targets.push(this.target(Math.max(2, w >> i), Math.max(2, h >> i)));

    // the hologram has its own, smooth-edged picture, just as large as it needs to be
    const xs: number[] = [];
    const ys: number[] = [];
    for (let i = 0; i < 48; i++) {
      const a = (i / 48) * Math.PI * 2;
      for (const z of [this.glass - 0.02, this.glass + TOP + 0.02]) {
        const p = this.onPanel([Math.cos(a) * this.map * 1.07, Math.sin(a) * this.map * 1.07 * DEPTH, z]);
        xs.push(p[0]);
        ys.push(p[1]);
      }
    }
    const x0 = clamp(Math.min(...xs));
    const y0 = clamp(Math.min(...ys));
    this.box = [x0, y0, Math.max(0.01, clamp(Math.max(...xs)) - x0), Math.max(0.01, clamp(Math.max(...ys)) - y0)];
    const bw = Math.max(8, Math.round(this.box[2] * w));
    const bh = Math.max(8, Math.round(this.box[3] * h));
    if (this.holo) Object.values(this.holo).forEach((t) => this.drop(t));
    this.mirrored.age = 9;
    this.holo = {
      drawn: this.target(bw, bh, { samples: this.samples, depth: true }),
      smooth: this.target(bw, bh, { depth: 'read' }),
      open: this.target(Math.max(4, bw >> 1), Math.max(4, bh >> 1), { format: this.gl.RGBA8 }),
      done: this.target(bw, bh),
      mirror: this.target(Math.max(4, bw >> 1), Math.max(4, bh >> 1), { depth: true }),
    };
  }

  /** The picture that the key lamp sees, in the size that this quality asks for */
  private useShadow(size: number) {
    if (this.shadow?.size === size) return;
    const gl = this.gl;
    if (this.shadow) {
      gl.deleteTexture(this.shadow.texture);
      gl.deleteFramebuffer(this.shadow.frame);
    }
    const texture = this.texture();
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, size, size);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    const frame = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, texture, 0);
    gl.drawBuffers([gl.NONE]);
    gl.readBuffer(gl.NONE);
    this.shadow = { frame, texture, size };
  }

  // ---------- from the land to the panel and back
  private get room(): Room {
    return ROOMS[this.format];
  }
  private get glass() {
    return this.room.table[2];
  }
  /** What 1 in the land's own measure is in the room: the land ends a little inside the glass */
  private get map() {
    return this.room.table[0] * 0.975;
  }
  get frame(): Frame {
    return this.room.frame;
  }

  /** How far the land has to move so that it follows a mouse that moved by this much of the panel */
  drag(battle: Battle, dx: number, dy: number): [number, number] {
    const at = (x: number, y: number) => this.onPanel([x * this.map, y * this.map, this.glass]);
    const middle = at(0, 0);
    return [-dx / (at(1, 0)[0] - middle[0]) / battle.camera.zoom, -dy / ((at(0, 0.1)[1] - middle[1]) * 10) / battle.camera.zoom];
  }

  private onPanel(w: Vec3): [number, number, number] {
    const c = ROOMS[this.format].P.map((r) => r[0] * w[0] + r[1] * w[1] + r[2] * w[2] + r[3]);
    const x = (c[0] / c[3]) * 0.5 + 0.5;
    const y = 0.5 - (0.5 * c[1]) / c[3];
    return [(x - this.view[0]) / this.view[2], (y - this.view[1]) / this.view[3], c[3]];
  }

  private inRoom(battle: Battle, x: number, y: number, z: number): Vec3 {
    const { turn, zoom, ...at } = battle.camera;
    const u = (x - at.x) * zoom;
    const v = (y - at.y) * zoom;
    const c = Math.cos(turn);
    const s = Math.sin(turn);
    return [(u * c - v * s) * this.map, (u * s + v * c) * this.map, (z - at.z) * zoom * this.map + this.glass + 0.012];
  }

  /** Where the top of a fortress is on the panel (0 to 1), or null if it is off the table */
  label(battle: Battle, slot: number): [number, number] | null {
    const task = battle.tasks.get(slot);
    if (!task) return null;
    const p = spots[slot];
    const w = this.inRoom(battle, p.x, p.y, p.z + fortSize(task.level, slot) * fortHeight(task.level));
    if (Math.hypot(w[0], w[1] / DEPTH) > this.map * 1.05 || w[2] > this.glass + TOP || w[2] < this.glass) return null;
    const [x, y] = this.onPanel(w);
    return [x, y];
  }

  /** The fortress at this place of the panel (0 to 1), or -1 */
  pick(battle: Battle, x: number, y: number): number {
    const aspect = this.width / this.height;
    let best = -1;
    let nearest = 1;
    for (const [slot, task] of battle.tasks) {
      const p = spots[slot];
      const size = fortSize(task.level, slot);
      const w = this.inRoom(battle, p.x, p.y, p.z + size * fortHeight(task.level) * 0.42);
      if (Math.hypot(w[0], w[1] / DEPTH) > this.map * 1.03 || w[2] < this.glass - 0.02) continue;
      const [u, v, depth] = this.onPanel(w);
      const scale = (Math.hypot(...ROOMS[this.format].P[1].slice(0, 3)) * 0.5) / depth / this.view[3];
      const reach = Math.max(0.024, size * battle.camera.zoom * this.map * scale * 1.7);
      const d = Math.hypot((x - u) * aspect, y - v) / reach + depth * 0.01;
      if (d < nearest) {
        nearest = d;
        best = slot;
      }
    }
    return best;
  }

  overTable(x: number, y: number) {
    const [bx, by, bw, bh] = this.box;
    return x > bx && x < bx + bw && y > by && y < by + bh;
  }

  // ---------- drawing
  setWall(canvas: HTMLCanvasElement) {
    const gl = this.gl;
    this.bind(15, this.wall);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    gl.generateMipmap(gl.TEXTURE_2D);
  }

  draw(battle: Battle, dt: number, wallBrightness: number) {
    const gl = this.gl;
    if (this.gone || !this.ready || !this.holo || gl.isContextLost()) return;
    this.effects.update(battle, dt);
    this.corner = clamp(this.corner + (this.rich ? 2 : -2) * dt);
    if (this.cuts !== battle.cuts) {
      // another moment: the letters in the air belong to the old one
      gl.bindBuffer(gl.ARRAY_BUFFER, this.shots.buffer);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.landed);
    }
    if (battle.shots.length) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.shots.buffer);
      const fresh = new Float32Array(battle.shots.slice(-MAX_SHOTS * SHOT_STRIDE));
      for (let i = 0; i < fresh.length; i += SHOT_STRIDE) {
        gl.bufferSubData(gl.ARRAY_BUFFER, this.nextShot * SHOT_STRIDE * 4, fresh, i, SHOT_STRIDE);
        this.nextShot = (this.nextShot + 1) % MAX_SHOTS;
      }
      battle.shots.length = 0;
    }
    battle.places.forEach((p, i) => this.stat.set([p.taken, p.lost, p.hit + (i === battle.hovered ? 0.5 : 0), p.up], i * 4));
    if (this.territory.paint(this.stat)) {
      this.bind(15, this.ground);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, FIELD_WIDTH, FIELD_HEIGHT, 0, gl.RGBA, gl.FLOAT, this.territory.pixels);
    }

    const placed = this.placed(battle);
    this.drawTracks(battle, dt);
    this.show(battle);
    this.drawShadow(battle, placed);
    const { drawn, smooth, open, done, mirror } = this.holo;
    const { x, y, zoom } = battle.camera;
    const moved = Math.abs(x - this.mirrored.x) + Math.abs(y - this.mirrored.y) + Math.abs(zoom / this.mirrored.zoom - 1) > 0.0005;
    // while the card is needed elsewhere, the image in the glass may be a tenth of a second old
    const again = this.rich || moved || ++this.mirrored.age > 2;
    if (again) {
      this.mirrored = { x, y, zoom, age: 0 };
      this.solid(battle, placed, mirror, 1);
      this.shine(battle, mirror, 1);
      this.bind(15, mirror.texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.generateMipmap(gl.TEXTURE_2D);
    }
    this.solid(battle, placed, drawn, 0);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, drawn.frame);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, smooth.frame);
    for (const what of [gl.COLOR_BUFFER_BIT, gl.DEPTH_BUFFER_BIT]) gl.blitFramebuffer(0, 0, drawn.w, drawn.h, 0, 0, drawn.w, drawn.h, what, gl.NEAREST);
    gl.invalidateFramebuffer(gl.READ_FRAMEBUFFER, [gl.COLOR_ATTACHMENT0, gl.DEPTH_ATTACHMENT]);
    this.darken(battle, smooth, open, done);
    this.shine(battle, done, 0);

    this.glow += (wallBrightness - this.glow) * (1 - Math.exp(-dt * 5));
    this.drawRoom(battle);
    this.finish(battle);
  }

  /** How large a machine is drawn: from far away larger than it is, or nobody would see it */
  private machine(battle: Battle) {
    return MACHINE * mix(1.55, 1, clamp(battle.camera.zoom / this.frame.overview - 1));
  }

  /** Every base and machine on the land */
  private placed(battle: Battle): Placed[] {
    const { clock } = battle;
    const all: Placed[] = [];
    for (const [slot, task] of battle.tasks) {
      const spot = spots[slot];
      const turn = baseTurn(slot);
      let part = clock * 0.7 + slot;
      if (hasGuns(task.level)) {
        const enemy = [...battle.squads.values()].find((q) => q.slot === slot)?.tanks[0];
        part = enemy ? Math.atan2(enemy.y - spot.y, enemy.x - spot.x) - turn : Math.sin(clock * 0.2 + slot) * 0.8;
      }
      all.push({ model: baseModel(task.level), at: [spot.x, spot.y, spot.z - 0.0005], size: fortSize(task.level, slot), turn, part, lean: 0, slot, colour: [0, 0, 0] });
    }
    for (const squad of battle.squads.values()) {
      const crew = CREWS[squad.kind];
      const size = this.machine(battle) * crew.size;
      const colour = SQUAD_COLOURS[SHOT_COLOURS[squad.kind]];
      squad.tanks.forEach((q, i) => {
        const back = q.kick * 0.0016;
        const part = crew.part === 'aim' ? q.aim : clock * 22 * Math.min(1, squad.air * 1.5) + i;
        const lean = squad.air * (0.05 + Math.min(0.2, Math.abs(squad.v) * 0.09));
        all.push({ model: MODELS[crew.model], at: [q.x - Math.cos(q.heading) * back, q.y - Math.sin(q.heading) * back, q.z], size, turn: q.heading, part, lean, slot: -1, colour });
      });
    }
    // two ships watch the coast
    for (const [x, y, way] of [[0.16, -0.462, 1], [0.36, -0.438, -1]] as const) {
      const go = clock * 0.016 * way + x * 9;
      const at: Vec3 = [x + Math.sin(go) * 0.07, y + Math.cos(go) * 0.006, SEA + Math.sin(clock * 0.9 + x * 20) * 0.0004];
      all.push({ model: MODELS.ship, at, size: 0.02, turn: Math.cos(go) * way > 0 ? 0.06 * Math.cos(go) : Math.PI, part: clock * 1.1, lean: 0, slot: -1, colour: [0.5, 0.72, 0.85] });
    }
    return all;
  }

  private put(p: Program, one: Placed) {
    const { gl } = this;
    const { model: m, at, turn, part } = one;
    gl.uniform4f(p.u('AT'), at[0], at[1], at[2], one.size);
    gl.uniform4f(p.u('TU'), Math.cos(turn), Math.sin(turn), Math.cos(part), Math.sin(part));
    gl.uniform4f(p.u('PV'), m.pivot[0], m.pivot[1], m.scale, one.lean);
    gl.drawArrays(gl.TRIANGLES, m.first, m.count);
  }

  /** Which of the many things are on the table right now */
  private show(battle: Battle) {
    const gl = this.gl;
    const { x, y, zoom } = battle.camera;
    const near = zoom / this.frame.overview;
    for (const t of this.things) {
      // from far away nobody sees the grass
      const all = t.name === 'grass' && near < 1.35 ? 0 : t.name === 'bush' && near < 1.15 ? 0 : t.all.length;
      let n = 0;
      for (let i = 0; i < all; i += THING_STRIDE) {
        if (Math.hypot((t.all[i] - x) * zoom, ((t.all[i + 1] - y) * zoom) / DEPTH) > 1.13) continue;
        for (let k = 0; k < THING_STRIDE; k++) t.shown[n + k] = t.all[i + k];
        n += THING_STRIDE;
      }
      t.count = n / THING_STRIDE;
      if (!n) continue;
      gl.bindBuffer(gl.ARRAY_BUFFER, t.buffer);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, t.shown, 0, n);
    }
  }

  /** Draws them. A wood seen from far away needs fewer needles */
  /** `plain`: with the simple trees, where nobody can tell them apart */
  private drawThings(p: Program, battle: Battle, plain: boolean, skip: (name: ModelName) => boolean) {
    const gl = this.gl;
    const far = plain || battle.camera.zoom / this.frame.overview < 1.45;
    for (const t of this.things) {
      if (!t.count || skip(t.name)) continue;
      const m: Model = far && t.name.startsWith('pine') ? MODELS.far1 : t.model;
      gl.uniform4f(p.u('PV'), 0, 0, m.scale, 0);
      gl.uniform1f(p.u('LY'), m.layer);
      gl.uniform1f(p.u('TOP'), m.height);
      gl.bindVertexArray(t.array);
      gl.drawArraysInstanced(gl.TRIANGLES, m.first, m.count, t.count);
    }
  }

  /** What the key light sees of the part of the land that is on the table: whoever is not in this picture stands in a shadow */
  private drawShadow(battle: Battle, placed: Placed[]) {
    const gl = this.gl;
    const { unitShadow, thingShadow } = this.programs;
    const { camera: cam } = battle;
    const { frame, size } = this.shadow!;
    const at: Vec3 = [cam.x, cam.y, cam.z];
    const along = (v: readonly number[]) => v[0] * at[0] + v[1] * at[1] + v[2] * at[2];
    const w = 0.86 / cam.zoom;
    const h = 0.56 / cam.zoom + 0.1;
    // in whole dots, or the edges of the shadows would crawl when the camera moves
    const whole = (x: number, half: number) => Math.round((x * size) / (2 * half)) * ((2 * half) / size);
    this.lightBox = [whole(along(S.KEY_RIGHT), w), whole(along(S.KEY_UP), h), w, h];
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
    gl.viewport(0, 0, size, size);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(1.5, 2);
    gl.useProgram(thingShadow.program);
    gl.uniform4f(thingShadow.u('LB'), ...this.lightBox);
    gl.uniform1f(thingShadow.u('T'), battle.clock % 600);
    this.drawThings(thingShadow, battle, !this.rich, (name) => name === 'grass');
    gl.useProgram(unitShadow.program);
    gl.uniform4f(unitShadow.u('LB'), ...this.lightBox);
    gl.bindVertexArray(this.units!.array);
    for (const one of placed) {
      gl.uniform1f(unitShadow.u('UP'), one.slot < 0 ? 99 : battle.places[one.slot].up * one.model.height * 1.03);
      this.put(unitShadow, one);
    }
    gl.disable(gl.POLYGON_OFFSET_FILL);
  }

  /** Machines leave tracks where they drive, and after a minute and a half the tracks are gone. Burnt places stay three times as long */
  private drawTracks(battle: Battle, dt: number) {
    const gl = this.gl;
    const p = this.programs.rut;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.tracks.frame);
    gl.viewport(0, 0, ...TRACKS);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.useProgram(p.program);
    gl.bindVertexArray(this.none);
    if (this.cuts !== battle.cuts) {
      // another moment: nobody has driven there yet
      this.cuts = battle.cuts;
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    this.fading += dt;
    if (this.fading > 0.35) {
      this.fading = 0;
      this.faded++;
      gl.blendEquation(gl.FUNC_REVERSE_SUBTRACT);
      gl.uniform4f(p.u('FT'), -LAND_EDGE, 0, LAND_EDGE, 0);
      gl.uniform1f(p.u('HALF'), LAND_EDGE);
      gl.uniform2f(p.u('K'), 1 / 255, this.faded % 3 ? 0 : 1 / 255);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    gl.blendEquation(gl.MAX);
    gl.uniform2f(p.u('K'), 0, 0);
    for (const squad of battle.squads.values()) {
      const size = this.machine(battle) * CREWS[squad.kind].size;
      for (const q of squad.tanks) {
        const last = this.trail.get(q);
        const far = last ? Math.hypot(q.x - last[0], q.y - last[1]) : 9;
        if (last && far < 0.0015) continue;
        this.trail.set(q, [q.x, q.y]);
        // one that flies leaves none, and one that was put somewhere else did not drive there
        if (!last || far > 0.12 || squad.air > 0.35) continue;
        gl.uniform4f(p.u('FT'), last[0], last[1], q.x, q.y);
        gl.uniform1f(p.u('HALF'), size * 0.72);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
    }
    const burnt = this.programs.scorch;
    if (this.effects.scorches.length) gl.useProgram(burnt.program);
    for (const s of this.effects.scorches) {
      gl.uniform4f(burnt.u('AT'), s.x, s.y, s.size, s.k);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    this.effects.scorches.length = 0;
    gl.blendEquation(gl.FUNC_ADD);
    gl.disable(gl.BLEND);
  }

  /** Makes a program draw into a picture of the hologram */
  private use(p: Program, battle: Battle, t: Target, mirror: 0 | 1) {
    const gl = this.gl;
    const { camera: cam, clock } = battle;
    const { eye, P } = this.room;
    gl.useProgram(p.program);
    gl.uniformMatrix4fv(p.u('P'), false, columns(P));
    gl.uniform4f(p.u('V'), ...this.view);
    gl.uniform4f(p.u('BX'), ...this.box);
    gl.uniform4f(p.u('FO'), cam.x, cam.y, cam.z, cam.zoom);
    gl.uniform2f(p.u('RO'), Math.cos(cam.turn), Math.sin(cam.turn));
    gl.uniform4f(p.u('TB'), this.map, this.glass, this.glass + 0.012, this.glass + TOP);
    gl.uniform1f(p.u('MIR'), mirror);
    gl.uniform1f(p.u('T'), clock % 600);
    gl.uniform3f(p.u('EYE'), eye[0], eye[1], mirror ? 2 * this.glass - eye[2] : eye[2]);
    gl.uniform4fv(p.u('DZ'), this.distance(mirror ? 0 : 1 / t.w));
    gl.uniform1i(p.u('DEP'), 7);
    const hover = battle.tasks.has(battle.hovered) ? spots[battle.hovered] : null;
    if (p.u('WV')) gl.uniform4fv(p.u('WV'), [0, 1, 2].flatMap((i) => (battle.waves[i] ? [battle.waves[i].x, battle.waves[i].y, battle.waves[i].r, battle.waves[i].k] : [0, 0, 9, 0])));
    gl.uniform4f(p.u('HV'), hover?.x ?? 9, hover?.y ?? 9, hover ? fortSize(battle.tasks.get(battle.hovered)!.level, battle.hovered) * 2.1 : 0, hover ? 1 : 0);
    return p;
  }

  /** The two numbers that make a distance out of a depth */
  private distance(read: number): [number, number, number, number] {
    const [far, near] = [this.room.P[2], this.room.P[3]];
    const i = [0, 1, 2].reduce((a, b) => (Math.abs(near[b]) > Math.abs(near[a]) ? b : a));
    const a = far[i] / near[i];
    return [a, far[3] - a * near[3], read, 0];
  }

  private useLit(p: Program, battle: Battle, t: Target, mirror: 0 | 1) {
    const gl = this.gl;
    this.use(p, battle, t, mirror);
    gl.uniform1i(p.u('SDW'), 1);
    gl.uniform4f(p.u('LB'), ...this.lightBox);
    gl.uniform1i(p.u('MAP'), 0);
    gl.uniform4fv(p.u('PL'), this.effects.lights);
    gl.uniform3fv(p.u('PC'), this.effects.lightColours);
    gl.uniform1i(p.u('PN'), this.effects.lit);
    return p;
  }

  /** Everything solid: the land, what stands on it, and who drives there */
  private solid(battle: Battle, placed: Placed[], t: Target, mirror: 0 | 1) {
    const gl = this.gl;
    const { land, unit, thing } = this.programs;
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.frame);
    gl.viewport(0, 0, t.w, t.h);
    gl.clearColor(0, 0, 0, 0);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    this.bind(0, this.ground);
    this.bind(1, this.shadow!.texture);
    this.bind(2, this.tracks.texture);
    const { grounds, skins } = this.units!;
    [...grounds, ...skins].forEach((a, i) => this.bindArray(3 + i, a));
    this.bind(7, null);

    // what stands on the land first: then the ground behind it costs nothing
    let p = this.useLit(unit, battle, t, mirror);
    gl.uniform1i(p.u('SKC'), 5);
    gl.uniform1i(p.u('SKN'), 6);
    gl.bindVertexArray(this.units!.array);
    for (const one of placed) {
      if (one.slot < 0) gl.uniform4f(p.u('ST'), 0, 0, 0, 1);
      else gl.uniform4fv(p.u('ST'), this.stat, one.slot * 4, 4);
      gl.uniform4f(p.u('TC'), ...one.colour, one.slot < 0 ? 1 : 0);
      gl.uniform1f(p.u('TOP'), one.slot < 0 ? 1 : one.model.height);
      gl.uniform1f(p.u('LY'), one.model.layer);
      this.put(p, one);
    }
    p = this.useLit(thing, battle, t, mirror);
    gl.uniform1i(p.u('SKC'), 5);
    gl.uniform1i(p.u('SKN'), 6);
    gl.uniform4f(p.u('ST'), 0, 0, 0, 1);
    gl.uniform4f(p.u('TC'), 0, 0, 0, 2);
    // the image in the glass is blurred; while the model needs the card it shows the bases and machines only
    if (!mirror || this.rich) this.drawThings(p, battle, mirror === 1, (name) => mirror === 1 && !name.startsWith('pine') && !name.startsWith('crystal'));

    p = this.useLit(land, battle, t, mirror);
    gl.uniform1i(p.u('TRK'), 2);
    gl.uniform1i(p.u('GC'), 3);
    gl.uniform1i(p.u('GN'), 4);
    gl.uniform1f(p.u('SW'), (battle.clock * 0.55) % (Math.PI * 2));
    gl.bindVertexArray(this.landMesh!.array);
    gl.drawElements(gl.TRIANGLES, this.landMesh!.count, gl.UNSIGNED_INT, 0);
  }

  /** Corners and the feet of things are darker. What comes out is the picture that light and smoke are drawn on */
  private darken(battle: Battle, from: Target, open: Target, to: Target) {
    const gl = this.gl;
    const { open: p, shade: q } = this.programs;
    const { P, eye } = this.room;
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    this.bind(0, from.texture);
    this.bind(7, from.depth);
    const strong = this.corner;
    if (strong > 0) {
      // from this part of the screen back to the room: what place() in the shaders does, the other way round
      const [vx, vy, vw, vh] = this.view;
      const [bx, by, bw, bh] = this.box;
      const row = (r: readonly number[], k: number, o: number) => r.map((v, i) => v * k + P[3][i] * o);
      const there = [row(P[0], 1 / (vw * bw), (((0.5 - vx) / vw - bx) / bw) * 2 - 1), row(P[1], 1 / (vh * bh), 1 - 2 * (((0.5 - vy) / vh - by) / bh)), [...P[2]], [...P[3]]];
      gl.useProgram(p.program);
      gl.bindFramebuffer(gl.FRAMEBUFFER, open.frame);
      gl.viewport(0, 0, open.w, open.h);
      gl.uniform1i(p.u('DEP'), 7);
      gl.uniformMatrix4fv(p.u('INV'), false, columns(invert(there)));
      gl.uniform2f(p.u('R'), open.w, open.h);
      gl.uniform3f(p.u('EYE'), ...eye);
      gl.uniform1f(p.u('REACH'), 0.02 * battle.camera.zoom * this.map);
      this.triangle();
    }
    gl.useProgram(q.program);
    gl.bindFramebuffer(gl.FRAMEBUFFER, to.frame);
    gl.viewport(0, 0, to.w, to.h);
    this.bind(1, open.texture);
    gl.uniform1i(q.u('A'), 0);
    gl.uniform1i(q.u('B1'), 1);
    gl.uniform1i(q.u('DEP'), 7);
    gl.uniform4fv(q.u('DZ'), this.distance(1));
    gl.uniform2f(q.u('R'), to.w, to.h);
    gl.uniform1f(q.u('K'), strong);
    this.triangle();
  }

  /** Shields, fire, smoke, sparks and letters. Light adds up (its alpha is 0), smoke covers what is behind it */
  private shine(battle: Battle, t: Target, mirror: 0 | 1) {
    const gl = this.gl;
    const { shot, dome, ray, dust, film, spark, trail } = this.programs;
    const { camera: cam, clock } = battle;
    const aspect = t.w / t.h;
    const use = (p: Program) => this.use(p, battle, t, mirror);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.frame);
    gl.viewport(0, 0, t.w, t.h);
    // the picture has no depth of its own, its shaders look it up; the image in the glass has one
    if (mirror) gl.enable(gl.DEPTH_TEST);
    else {
      gl.disable(gl.DEPTH_TEST);
      this.bind(7, this.holo!.smooth.depth);
    }
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindVertexArray(this.none);
    let p = dome;
    if (battle.shields.size) p = use(dome);
    for (const [slot, s] of battle.shields) {
      if (s.k < 0.01) continue;
      const at = spots[slot];
      const u = fortSize(battle.tasks.get(slot)?.level ?? at.level, slot);
      gl.uniform4f(p.u('AT'), at.x, at.y, at.z, u * (1.95 + s.burst * (1 - s.k) * 1.2));
      gl.uniform3f(p.u('SH'), s.k, s.bad, s.burst * s.k * 0.8);
      gl.uniform4fv(p.u('HT'), Array.from({ length: 8 }, (_, i) => {
        const h = s.hits[i];
        return h ? [...h.dir, clamp((clock - h.at) / 0.5)] : [0, 0, 1, 1];
      }).flat());
      gl.drawArrays(gl.TRIANGLES, 0, S.DOME_VERTICES);
    }
    if (battle.rays.length) p = use(ray);
    for (const r of battle.rays) {
      const at = spots[r.slot];
      gl.uniform4f(p.u('AT'), at.x, at.y, at.z, 0);
      gl.uniform2f(p.u('WH'), 0.3 * Math.sqrt(cam.zoom), BEAM);
      gl.uniform1f(p.u('ASP'), aspect);
      gl.uniform4f(p.u('RC'), ...r.colour, Math.min(1, r.t * 5) * clamp((5 - r.t) / 3) * 0.9);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    if (!mirror) {
      p = use(dust);
      gl.uniform1f(p.u('PX'), Math.max(1, t.h / 520));
      gl.drawArrays(gl.POINTS, 0, S.DUST_COUNT);
    }
    // dust and exhaust of whoever drives
    p = use(trail);
    gl.uniform1f(p.u('PX'), t.h / 2);
    for (const squad of battle.squads.values()) {
      const speed = clamp((Math.abs(squad.v) - 0.03) * 2.5);
      if (speed <= 0 || battle.calm) continue;
      const size = this.machine(battle) * CREWS[squad.kind].size;
      for (const q of squad.tanks) {
        gl.uniform4f(p.u('AT'), q.x, q.y, q.z, size);
        gl.uniform4f(p.u('TU'), Math.cos(q.heading), Math.sin(q.heading), 0, 0);
        for (const hot of squad.air > 0.35 ? [1] : [0, 1]) {
          gl.uniform1f(p.u('HOT'), hot);
          gl.uniform3f(p.u('SC'), ...(hot ? [0.5 * speed, 0.2 * speed, 0.05 * speed] : [0.16 * speed, 0.125 * speed, 0.09 * speed]) as Vec3);
          gl.drawArrays(gl.POINTS, 0, S.TRAIL_COUNT);
        }
      }
    }
    const { sprites, count, bursts } = this.effects;
    if (count) {
      p = use(film);
      this.bindArray(8, this.units!.films);
      gl.uniform1i(p.u('FILM'), 8);
      gl.uniform1f(p.u('ASP'), aspect);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.sprites.buffer);
      if (mirror) gl.bufferSubData(gl.ARRAY_BUFFER, 0, sprites, 0, count * SPRITE_STRIDE);
      gl.bindVertexArray(this.sprites.array);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
      gl.bindVertexArray(this.none);
    }
    if (bursts.length) p = use(spark);
    for (const b of bursts) {
      gl.uniform4f(p.u('AT'), b.x, b.y, b.z, b.size);
      gl.uniform3f(p.u('AG'), clock - b.at, b.long, b.chance);
      gl.uniform1f(p.u('ASP'), aspect);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, S.SPARKS);
    }
    p = use(shot);
    gl.uniform1f(p.u('NOW'), clock);
    // light adds up: many letters at once are drawn darker, or they would melt into one white spot
    gl.uniform1f(p.u('DIM'), Math.max(0.2, Math.min(0.85, 12 / Math.max(1, battle.inFlight))));
    gl.uniform1f(p.u('SZ'), 0.5 * Math.min(1.2, cam.zoom / 2.1));
    gl.uniform1f(p.u('ASP'), aspect);
    gl.uniform3fv(p.u('SC'), SQUAD_COLOURS.flat());
    this.bind(0, this.glyphs);
    gl.uniform1i(p.u('GL'), 0);
    gl.bindVertexArray(this.shots.array);
    for (const tail of [1, 0]) {
      gl.uniform1f(p.u('TAIL'), tail);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, MAX_SHOTS);
    }
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    gl.disable(gl.DEPTH_TEST);
  }

  /** The part of the curved wall that the text gets: as much as the panel shows, in the text's own shape */
  private wallWindow(): [number, number, number] {
    const SCREEN = this.room.screen;
    const middle = (SCREEN.bottom + SCREEN.top) / 2;
    const at = (deg: number, z = middle) =>
      this.onPanel([SCREEN.radius * Math.sin((deg * Math.PI) / 180), SCREEN.back + SCREEN.radius * Math.cos((deg * Math.PI) / 180), z]);
    let z = SCREEN.top - 0.04;
    while (z > SCREEN.bottom + 0.4 && at(0, z)[1] < 0.035) z -= 0.01;
    let a = -SCREEN.half;
    let b = SCREEN.half;
    while (a < b && at(a)[0] < 0.02) a += 0.5;
    while (b > a && at(b)[0] > 0.98) b -= 0.5;
    const centre = (a + b) / 2;
    const metres = ((b - a) * Math.PI * SCREEN.radius) / 180;
    this.wallHeight = Math.round(clamp((WALL_WIDTH * (z - SCREEN.bottom)) / metres, WALL_LOW, WALL_HEIGHT));
    const half = Math.min((b - a) / 2, (((WALL_WIDTH / this.wallHeight) * (z - SCREEN.bottom)) / SCREEN.radius) * (90 / Math.PI));
    const height = (2 * half * Math.PI * SCREEN.radius * this.wallHeight) / WALL_WIDTH / 180;
    return [((centre - half) * Math.PI) / 180, ((centre + half) * Math.PI) / 180, Math.min(z, SCREEN.bottom + height)];
  }

  private drawRoom(battle: Battle) {
    const gl = this.gl;
    const p = this.programs.room;
    const [base, holo, mask] = this.rooms.get(this.format)!;
    gl.useProgram(p.program);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.targets[0].frame);
    gl.viewport(0, 0, this.width, this.height);
    const pictures: [string, WebGLTexture | null][] = [
      ['A', base], ['B', holo], ['MAP', mask], ['HOLO', this.holo!.done.texture], ['MIRR', this.holo!.mirror.texture], ['WALL', this.wall],
    ];
    pictures.forEach(([name, t], i) => {
      this.bind(i, t);
      gl.uniform1i(p.u(name), i);
    });
    gl.uniform2f(p.u('R'), this.width, this.height);
    gl.uniform4f(p.u('V'), ...this.view);
    gl.uniform4f(p.u('BX'), ...this.box);
    gl.uniform1f(p.u('T'), battle.clock % 600);
    gl.uniformMatrix4fv(p.u('IP'), false, columns(invert(ROOMS[this.format].P)));
    gl.uniform3f(p.u('EYE'), ...this.room.eye);
    const { radius, bottom, top, back } = this.room.screen;
    gl.uniform4f(p.u('SC'), radius, bottom, top, back);
    gl.uniform4f(p.u('SW'), ...this.wallWindow(), this.wallHeight / WALL_HEIGHT);
    const { ripple } = battle;
    if (ripple.slot >= 0 && ripple.t < 1.3) {
      const s = spots[ripple.slot];
      const [x, y] = this.onPanel(this.inRoom(battle, s.x, s.y, s.z));
      gl.uniform4f(p.u('RP'), this.view[0] + x * this.view[2], this.view[1] + y * this.view[3], 0.06 + ripple.t * 1.05, clamp(1.3 - ripple.t) * 0.8);
    } else gl.uniform4f(p.u('RP'), 0, 0, 0, 0);

    // the lamps: the hologram colours the room, from amber to mint as fortresses fall; a loss is a red alarm
    let won = 0;
    for (const t of battle.tasks.values()) if (t.phase === 'taken') won++;
    won = battle.tasks.size ? (won / battle.tasks.size) * 0.75 : 0;
    const { alarm, hit } = battle.light;
    const red = alarm * (0.55 + 0.45 * Math.sin(battle.clock * 9));
    const bright = 0.6 + 0.22 * hit;
    const colour = [mix(1.3, 0.22, won), mix(0.52, 0.92, won), mix(0.09, 0.5, won)].map(
      (v, i) => v * bright + [1, 0.03, 0.3][i] * red * 0.8 + [1, 0.9, 0.75][i] * hit * 0.25,
    );
    const beam = [0, 1, 2].map((i) => battle.rays.reduce((sum, r) => sum + r.colour[i] * Math.max(0, 1 - r.t / 3) * 0.5, 0));
    gl.uniform3f(p.u('L0'), 1.25, 0.48, 0.085);
    gl.uniform3f(p.u('L1'), 0.05, 0.42, 0.62);
    gl.uniform3f(p.u('L2'), 0.012 + 2.4 * red, 0.004 + 0.06 * red, 0.85 * red);
    gl.uniform3f(p.u('H0'), colour[0], colour[1], colour[2]);
    gl.uniform3f(p.u('H1'), colour[0] * 0.8 + beam[0], colour[1] * 0.8 + beam[1], colour[2] * 0.8 + beam[2]);
    gl.uniform3f(p.u('H2'), 0.53 * this.glow, 1.49 * this.glow, 2.16 * this.glow);
    this.triangle();
  }

  private triangle() {
    this.gl.bindVertexArray(this.none);
    this.gl.drawArrays(this.gl.TRIANGLES, 0, 3);
  }

  /** Glow (seven pictures, each half as large, added up again) and the film curve */
  private finish(battle: Battle) {
    const gl = this.gl;
    const { down, up, post } = this.programs;
    const t = this.targets;
    gl.useProgram(down.program);
    gl.uniform1i(down.u('A'), 0);
    for (let i = 1; i < t.length; i++) {
      this.bind(0, t[i - 1].texture);
      gl.bindFramebuffer(gl.FRAMEBUFFER, t[i].frame);
      gl.viewport(0, 0, t[i].w, t[i].h);
      gl.uniform2f(down.u('R'), t[i].w, t[i].h);
      gl.uniform1f(down.u('K'), i === 1 ? 1 : 0);
      this.triangle();
    }
    gl.useProgram(up.program);
    gl.uniform1i(up.u('A'), 0);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    for (let i = t.length - 1; i > 1; i--) {
      this.bind(0, t[i].texture);
      gl.bindFramebuffer(gl.FRAMEBUFFER, t[i - 1].frame);
      gl.viewport(0, 0, t[i - 1].w, t[i - 1].h);
      gl.uniform2f(up.u('R'), t[i - 1].w, t[i - 1].h);
      gl.uniform2f(up.u('D'), t[i].w, t[i].h);
      this.triangle();
    }
    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.width, this.height);
    gl.useProgram(post.program);
    this.bind(0, t[0].texture);
    this.bind(1, t[1].texture);
    gl.uniform1i(post.u('A'), 0);
    gl.uniform1i(post.u('B1'), 1);
    gl.uniform2f(post.u('R'), this.width, this.height);
    gl.uniform1f(post.u('T'), battle.clock % 900);
    gl.uniform3f(post.u('G'), 0.16, 1.19, 0);
    this.triangle();
  }

  /** Gives everything back, so that a local model gets the memory again */
  dispose() {
    this.gone = true;
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}

/** The letters that fly: 95 signs, 16 in a row. Red: the letter, green: its glow */
function drawGlyphs() {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 576;
  const c = canvas.getContext('2d')!;
  c.fillStyle = '#000';
  c.fillRect(0, 0, 1024, 576);
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.font = '600 58px "JetBrains Mono", monospace';
  for (let i = 0; i < 95; i++) {
    const x = (i % 16) * 64 + 32;
    const y = Math.floor(i / 16) * 96 + 50;
    const letter = String.fromCharCode(32 + i);
    c.save();
    c.beginPath();
    c.rect(x - 32, y - 50, 64, 96);
    c.clip();
    c.shadowColor = '#0f0';
    c.shadowBlur = 14;
    c.fillStyle = '#0f0';
    c.fillText(letter, x, y);
    c.shadowBlur = 0;
    c.fillStyle = '#ff0';
    c.fillText(letter, x, y);
    c.restore();
  }
  return canvas;
}
