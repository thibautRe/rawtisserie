/**
 * The point pass on the GPU (roadmap 2.8), from inside the pipeline worker: what the
 * pool does (`pointPool.ts`), with a WebGL 2 shader over the developer's cached spatial
 * image. The developer compiles the stages (`Developer.gpuPass`); this keeps the spatial
 * image on the GPU (re-uploaded when its id changes, as the pool's strips are) and the
 * tables (when their keys change), draws, and reads the frame back as RGBA8, the same
 * bytes the CPU renders (`perf/gpu.check.ts`).
 *
 * A render it can't do returns null and the caller renders on the pool: a pass the
 * shaders don't cover yet (`GpuPass.refusal`), no WebGL 2, a lost context. Anything
 * that throws turns it off for good, and so do wrong colours: each kind of pass is first
 * checked against the CPU on a few pixels (`check.ts`).
 */
import { mark } from '../timings.ts';
import type { Developer, GpuPass, MaskJob } from '@rawtisserie/pipeline/wasm';
import type { Description, MaskInputDescription, OverlayDescription, TableRef } from './description.ts';
import { PRESENT, SAMPLES, STRIPE_ROW, bindPresent, stripeTable, type ClippingParts } from './present.ts';
import { sampleStep } from '../scopes.ts';
import { CHECK_HEIGHT, CHECK_PIXELS, CHECK_WIDTH, checkKey, gpuFault } from './check.ts';
import {
  type BindContext,
  PLANES_UNIT,
  ROW_WIDTH,
  type RowsKind,
  type TableKind,
  UNUSED_UINT3D_UNIT,
  VERTEX,
  bind,
  bindMaskInput,
  bindOverlay,
  fragmentSource,
  maskInputFragmentSource,
  maskInputProgramKey,
  overlayFragmentSource,
  overlayProgramKey,
  programKey,
} from './shader.ts';

interface Program {
  program: WebGLProgram;
  uniforms: Map<string, WebGLUniformLocation | null>;
}

/** A render's RGBA8 pixels, as `PointPool.render` gives them. */
export type GpuFrame = {
  width: number;
  height: number;
  /** Whether the overlays that read an instance's input are painted on it already. */
  overlaid: boolean;
} & (
  | { data: Uint8Array; bitmap?: undefined }
  | {
      /** The frame, never read back: with every overlay asked for, clipping included. */
      bitmap: ImageBitmap;
      data?: undefined;
      /** Every `sampleStep`-th pixel both ways, before any overlay, RGBA8. */
      samples?: { data: Uint8Array; width: number; height: number };
    }
);

/** What `render` draws into an `ImageBitmap` rather than reads back (`present`). */
export interface PresentRequest {
  /** The display's space, the bitmap's colour space. */
  space: 'srgb' | 'displayP3';
  /** `Overlays` JSON with clipping to paint (`display`, `sensor`, `stripes`), if any. */
  clipping?: string;
  /** Whether a scope is drawn: its samples come back (`sampleStep` of the frame). */
  scope?: boolean;
}

/** The shared textures of 1D tables (`BindContext.rows`): 0 is the spatial image. */
const ROWS_UNITS: Record<RowsKind, number> = { r32f: 1, rgb32fRows: 2 };
/** The first texture unit for 3D tables. */
const FIRST_TABLE_UNIT = 3;
/** Where render targets' textures are bound when made (never sampled there). */
const TARGET_UNIT = 15;
/** The main frame, under the overlay's draw (`u_frame`). */
const FRAME_UNIT = 12;

/**
 * What draws: the frame, its overlay over it, or a mask feathered whole's measure. Each
 * keeps its tables and target.
 */
type Slot = 'main' | 'overlay' | 'mask';
/** Render targets: the slots', and the scope's samples. */
type TargetSlot = Slot | 'samples';

/** What gives a draw's tables by name: a `GpuPass` or a `GpuOverlay`. */
interface Tables {
  table(name: string): Uint8Array | undefined;
}

interface Target {
  texture: WebGLTexture;
  framebuffer: WebGLFramebuffer;
  width: number;
  height: number;
}

type RowTextures = Record<RowsKind, { texture: WebGLTexture; content: string } | null>;

const emptyRowTextures = (): Record<Slot, RowTextures> => ({
  main: { r32f: null, rgb32fRows: null },
  overlay: { r32f: null, rgb32fRows: null },
  mask: { r32f: null, rgb32fRows: null },
});

const emptyTargets = (): Record<TargetSlot, Target | null> => ({
  main: null,
  overlay: null,
  samples: null,
  mask: null,
});

/** A mask feathered whole, measured (`MaskJob`): what `Developer.provideMask` takes. */
export interface MeasuredMask {
  values: Float32Array;
  /** Empty when feathering reads no guide. */
  guide: Float32Array;
}

/** More tables than units for them: this frame renders on the CPU, the next may not. */
class TooManyTables extends Error {}

export class GpuPointPass {
  private gl: WebGL2RenderingContext;
  private lost = false;
  private failed = false;
  private programs = new Map<string, Program>();
  private tables = new Map<string, { key: string; texture: WebGLTexture; unit: number }>();
  /** 1D tables' values by name, while their key stays. */
  private rowValues = new Map<string, { key: string; values: Float32Array }>();
  /** The shared textures of 1D tables, and what's in them (names and keys, in order). */
  private rowTextures = emptyRowTextures();
  /** `id` changes with the image or its planes, `imageId` with the image alone. */
  private spatial: { id: number; imageId: number; texture: WebGLTexture; width: number; height: number } | null = null;
  /** The masks' planes that came with the spatial image (`PLANES_UNIT`): their layers by id. */
  private planes: { texture: WebGLTexture; layers: Map<string, number> } | null = null;
  /** Where each slot draws: the frame, and the frame with its overlay. */
  private targets: Record<TargetSlot, Target | null> = emptyTargets();
  /** What masks feathered whole are measured from (`measureMask`), by its key and size. */
  private maskImage: { key: string; texture: WebGLTexture } | null = null;
  /** The planes their input reads, by job. */
  private maskPlanes: { texture: WebGLTexture; layers: Map<string, number> } | null = null;
  /** Whether float targets can be drawn into and read (`EXT_color_buffer_float`). */
  private floatTargets: boolean;
  /** The context's own canvas, which `present` draws into. */
  private canvas: OffscreenCanvas;
  /** Sensor clipping's mask over the spatial image, by its image id and size. */
  private sensor: { key: string; texture: WebGLTexture } | null = null;
  /** Clipping's stripes by diagonal (`stripeTable`), by their width and the render's size. */
  private stripes: { key: string; texture: WebGLTexture } | null = null;
  private quad: WebGLBuffer;
  /** Why the last render didn't run on the GPU, for whoever's curious (tests, logs). */
  lastRefusal: string | null = null;
  /** The passes checked against the CPU for this photo (`checkKey`). */
  private checked = new Set<string>();
  private checkImage: WebGLTexture | null = null;
  /** Whether a pass came out right here: until then, nothing it makes is to be kept. */
  trusted = false;
  /** How this GPU's colours were wrong, once they were (it's off from then on). */
  fault: string | null = null;

  /** A GPU pass, or null where WebGL 2 isn't available. */
  static create(): GpuPointPass | null {
    if (typeof OffscreenCanvas === 'undefined') return null;
    const canvas = new OffscreenCanvas(1, 1);
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      powerPreference: 'high-performance',
    });
    if (!gl) return null;
    return new GpuPointPass(canvas, gl);
  }

  private constructor(canvas: OffscreenCanvas, gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.canvas = canvas;
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.lost = true;
    });
    canvas.addEventListener('webglcontextrestored', () => {
      // Everything on the GPU went with the context.
      this.programs.clear();
      this.tables.clear();
      this.rowTextures = emptyRowTextures();
      this.spatial = null;
      this.planes = null;
      this.targets = emptyTargets();
      this.maskImage = null;
      this.maskPlanes = null;
      this.sensor = null;
      this.stripes = null;
      this.checked.clear();
      this.checkImage = null;
      this.quad = this.makeQuad();
      this.unusedTables();
      this.lost = false;
    });
    this.floatTargets = !!gl.getExtension('EXT_color_buffer_float');
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.PACK_ALIGNMENT, 1);
    this.quad = this.makeQuad();
    this.unusedTables();
  }

  /** What samplers without a table point at, of their own types (`UNUSED_UINT3D_UNIT`). */
  private unusedTables() {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + UNUSED_UINT3D_UNIT);
    newTexture(gl, gl.TEXTURE_3D);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB16UI, 1, 1, 1, 0, gl.RGB_INTEGER, gl.UNSIGNED_SHORT, new Uint16Array(3));
    this.planes = null;
    this.setPlanes(new Float32Array(0), [], 1, 1);
  }

  /**
   * Another photo is loaded: what's uploaded is the last one's (its textures stay, to be
   * filled again). Its ids are unique in the worker anyway, as a new developer's are.
   */
  invalidate() {
    if (this.spatial) this.spatial = { ...this.spatial, id: Number.NaN, imageId: Number.NaN };
    if (this.sensor) this.sensor = { ...this.sensor, key: '' };
    this.checked.clear();
  }

  /** Whether it can render at all now. */
  get usable() {
    return !this.lost && !this.failed;
  }

  /**
   * Interactive render of `params` (JSON) within `maxWidth × maxHeight` (only `region` of
   * it, as `[x, y, width, height]`, if given), to RGBA8; null when the GPU can't.
   * `overlays` (`Overlays` JSON): those that read an instance's input are painted over it
   * too when the GPU can (`overlaid`); the rest, and those it can't, are the caller's.
   */
  render(
    dev: Developer,
    params: string,
    maxWidth: number,
    maxHeight: number,
    region?: Uint32Array,
    overlays?: string,
    present?: PresentRequest,
  ): GpuFrame | null {
    if (!this.usable) return null;
    const pass = dev.gpuPass(params);
    mark('point ops');
    try {
      const refusal = pass.refusal;
      this.lastRefusal = refusal ?? null;
      if (refusal) return null;
      const description = describe(pass);
      if (!this.check(pass, description)) return null;
      const [id, width, height, imageId] = dev.spatialInfo(params, maxWidth, maxHeight, region) as unknown as [
        number,
        number,
        number,
        number,
      ];
      mark('spatial image');
      this.uploadSpatial(dev, params, maxWidth, maxHeight, region, id, imageId, width, height);
      mark('upload');
      if (!this.paintPass('main', pass, description, width, height)) return null;
      const overlay = overlays ? this.paintOverlay(dev, params, overlays, width, height) : 'refused';
      mark('draw');
      const source = overlay === 'painted' ? 'overlay' : 'main';
      const overlaid = overlay !== 'refused';
      // Drawn into a bitmap when the GPU paints every overlay asked for: else the caller
      // paints those it couldn't over the frame's bytes.
      if (present && (!overlays || overlaid)) {
        const json = present.clipping && dev.clippingGpu(params, maxWidth, maxHeight, present.clipping, region);
        const clipping = json ? (JSON.parse(json) as ClippingParts) : null;
        if (clipping?.sensor) this.uploadSensor(dev, params, maxWidth, maxHeight, region, imageId, width, height);
        mark('clipping');
        const samples = present.scope ? this.readSamples(width, height, sampleStep(width, height)) : undefined;
        if (present.scope && !samples) return null;
        mark('samples');
        const bitmap = this.present(source, clipping, width, height, present.space);
        mark('present');
        return bitmap && { width, height, bitmap, samples, overlaid };
      }
      const data = this.readBack(source, width, height);
      mark('readBack');
      return data && { width, height, data, overlaid };
    } catch (err) {
      if (err instanceof TooManyTables) {
        this.lastRefusal = err.message;
        return null;
      }
      console.warn('The GPU point pass failed: rendering on the CPU from now on', err);
      this.failed = true;
      return null;
    } finally {
      pass.free();
    }
  }

  /**
   * Whether `pass` gives the CPU's colours here, on a few pixels: checked once per kind of
   * pass and photo, with the program and tables the frame then uses. If not, this GPU
   * isn't used any more (`fault`).
   */
  private check(pass: GpuPass, d: Description): boolean {
    const key = checkKey(d);
    if (this.checked.has(key)) return true;
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    if (this.checkImage) gl.bindTexture(gl.TEXTURE_2D, this.checkImage);
    else {
      this.checkImage = newTexture(gl);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB32F, CHECK_WIDTH, CHECK_HEIGHT, 0, gl.RGB, gl.FLOAT, CHECK_PIXELS);
    }
    // Without planes, as `renderOnCpu`: steps that read one leave the pixels alone.
    if (!this.paintPass('main', pass, d, CHECK_WIDTH, CHECK_HEIGHT, null)) return false;
    const got = this.readBack('main', CHECK_WIDTH, CHECK_HEIGHT);
    if (!got) return false;
    this.fault = gpuFault(d, got, pass.renderOnCpu(CHECK_PIXELS, CHECK_WIDTH));
    mark('check');
    if (this.fault) {
      console.warn('The GPU renders wrong colours: rendering on the CPU from now on.', this.fault);
      this.lastRefusal = this.fault;
      this.failed = true;
      return false;
    }
    this.checked.add(key);
    this.trusted = true;
    return true;
  }

  /**
   * The overlays of `overlays` that read an instance's input, painted over the main
   * target into the overlay one; `nothing` when they paint nothing there (the main
   * target is the frame), `refused` when the GPU can't (the caller paints them then).
   */
  private paintOverlay(
    dev: Developer,
    params: string,
    overlays: string,
    width: number,
    height: number,
  ): 'painted' | 'nothing' | 'refused' {
    const overlay = dev.gpuOverlay(params, overlays);
    try {
      if (overlay.refusal) return 'refused';
      const json = overlay.description();
      if (!json) return 'nothing';
      const d = JSON.parse(json) as OverlayDescription;
      if (d.overlay.kind === 'none') return 'nothing';
      const frame = this.targets.main!.texture;
      const program = this.program(overlayProgramKey(d), () => overlayFragmentSource(d));
      const painted = this.paint('overlay', overlay, program, width, height, (ctx) => {
        const gl = this.gl;
        gl.activeTexture(gl.TEXTURE0 + FRAME_UNIT);
        gl.bindTexture(gl.TEXTURE_2D, frame);
        bindOverlay(ctx, d, FRAME_UNIT);
      });
      return painted ? 'painted' : 'refused';
    } catch (err) {
      if (err instanceof TooManyTables) return 'refused';
      throw err;
    } finally {
      overlay.free();
    }
  }

  /**
   * `pass` on `pixels` (linear RGB, `width × height`) instead of a developer's spatial
   * image: what tests compare with `GpuPass.renderOnCpu`. Null when the GPU can't.
   */
  renderPixels(pass: GpuPass, pixels: Float32Array, width: number, height: number): Uint8Array | null {
    if (!this.usable || pass.refusal) return null;
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    const texture = this.spatial?.texture ?? newTexture(gl);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB32F, width, height, 0, gl.RGB, gl.FLOAT, pixels);
    // No developer's image: the next render uploads its own. No planes either: steps
    // that read one leave the pixels alone, as the CPU's render does without them.
    this.spatial = { id: Number.NaN, imageId: Number.NaN, texture, width, height };
    this.setPlanes(new Float32Array(0), [], width, height);
    return this.paintPass('main', pass, describe(pass), width, height) ? this.readBack('main', width, height) : null;
  }

  /**
   * A mask feathered whole measured on its instance's input (`Developer.nextMaskJob`):
   * the steps before it over `Developer.maskJobImage` (uploaded when its key changes),
   * then its selection and the guide, read back for the CPU to feather. Null when the
   * GPU can't (no float targets, a lost context, too many tables).
   */
  measureMask(dev: Developer, job: MaskJob): MeasuredMask | null {
    if (!this.usable || !this.floatTargets) return null;
    const gl = this.gl;
    const { width, height } = job;
    const d = JSON.parse(job.description()) as MaskInputDescription;
    try {
      // Its image and planes stand in for the spatial image's while it draws.
      gl.activeTexture(gl.TEXTURE0);
      const imageKey = `${job.imageKey} ${width}×${height}`;
      const image = this.maskImage?.texture ?? newTexture(gl);
      gl.bindTexture(gl.TEXTURE_2D, image);
      if (this.maskImage?.key !== imageKey) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB32F, width, height, 0, gl.RGB, gl.FLOAT, dev.maskJobImage());
        this.maskImage = { key: imageKey, texture: image };
      }
      mark('mask upload');
      const ids = JSON.parse(job.planeIds()) as string[];
      gl.activeTexture(gl.TEXTURE0 + PLANES_UNIT);
      const planes = this.maskPlanes?.texture ?? newTexture(gl, gl.TEXTURE_2D_ARRAY);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, planes);
      if (ids.length)
        gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.R32F, width, height, ids.length, 0, gl.RED, gl.FLOAT, job.planes());
      else gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.R32F, 1, 1, 1, 0, gl.RED, gl.FLOAT, new Float32Array(1));
      this.maskPlanes = { texture: planes, layers: new Map(ids.map((id, i) => [id, i])) };
      const program = this.program(maskInputProgramKey(d), () => maskInputFragmentSource(d));
      const tables = { table: (name: string) => job.table(name) };
      const drawn = this.paint('mask', tables, program, width, height, (ctx) => bindMaskInput(ctx, d), this.maskPlanes);
      if (!drawn) return null;
      mark('mask draw');
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.targets.mask!.framebuffer);
      const rgba = new Float32Array(width * height * 4);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, rgba);
      if (this.lost || gl.isContextLost()) return null;
      const error = gl.getError();
      if (error !== gl.NO_ERROR) throw new Error(`GPU mask measure: WebGL error ${error}`);
      mark('mask readBack');
      const n = width * height;
      const values = new Float32Array(n);
      const guide = new Float32Array(d.guide.read ? n : 0);
      for (let k = 0; k < n; k++) values[k] = rgba[4 * k]!;
      if (d.guide.read) for (let k = 0; k < n; k++) guide[k] = rgba[4 * k + 1]!;
      return { values, guide };
    } catch (err) {
      if (err instanceof TooManyTables) return null;
      throw err;
    } finally {
      // The frame's draws read the spatial image's again.
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.spatial?.texture ?? null);
      gl.activeTexture(gl.TEXTURE0 + PLANES_UNIT);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.planes?.texture ?? null);
    }
  }

  /** A pass's point operations over the spatial image bound, into `slot`'s target. */
  private paintPass(
    slot: Slot,
    pass: GpuPass,
    d: Description,
    width: number,
    height: number,
    planes = this.planes,
  ): boolean {
    const program = this.program(programKey(d), () => fragmentSource(d));
    return this.paint(slot, pass, program, width, height, (ctx) => bind(ctx, d), planes);
  }

  /**
   * Draws `program` into `slot`'s target over the image bound on unit 0 (`width ×
   * height`), `bindAll` setting its uniforms and tables (`pass` gives them), with the
   * planes on `PLANES_UNIT` (`planes`: their layers). False when the context was lost.
   */
  private paint(
    slot: Slot,
    pass: Tables,
    program: Program,
    width: number,
    height: number,
    bindAll: (ctx: BindContext) => void,
    planes = this.planes,
  ): boolean {
    const gl = this.gl;
    gl.useProgram(program.program);
    let nextUnit = FIRST_TABLE_UNIT;
    const rows: Record<RowsKind, { refs: TableRef[]; values: Float32Array[]; length: number }> = {
      r32f: { refs: [], values: [], length: 0 },
      rgb32fRows: { refs: [], values: [], length: 0 },
    };
    const ctx: BindContext = {
      gl,
      uniform: (name) => {
        if (!program.uniforms.has(name)) program.uniforms.set(name, gl.getUniformLocation(program.program, name));
        return program.uniforms.get(name)!;
      },
      table: (ref, kind, size) => {
        if (nextUnit >= FRAME_UNIT) throw new TooManyTables('more tables than texture units');
        return this.table(slot, pass, ref, kind, size, nextUnit++);
      },
      rows: (ref, kind) => {
        const values = this.rowsOf(slot, pass, ref);
        const shared = rows[kind];
        const at = shared.length;
        shared.refs.push(ref);
        shared.values.push(values);
        shared.length += kind === 'r32f' ? values.length : values.length / 3;
        return at;
      },
      plane: (id) => planes?.layers.get(id) ?? -1,
    };
    gl.uniform1i(ctx.uniform('u_spatial'), 0);
    bindAll(ctx);
    for (const kind of ['r32f', 'rgb32fRows'] as const) {
      this.uploadRows(slot, kind, rows[kind].refs, rows[kind].values);
      gl.uniform1i(ctx.uniform(kind === 'r32f' ? 'u_f32' : 'u_rgb'), ROWS_UNITS[kind]);
    }
    if (this.lost) return false;

    const target = this.renderTarget(slot, width, height, slot === 'mask' ? gl.RGBA32F : gl.RGBA8);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
    gl.viewport(0, 0, width, height);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    const pos = gl.getAttribLocation(program.program, 'a_pos');
    gl.enableVertexAttribArray(pos);
    gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return !this.lost;
  }

  /**
   * `slot`'s target into the canvas, flipped (its first row is the image's last), with
   * `clipping` painted, as an `ImageBitmap` tagged `space`: the frame never comes back
   * to the CPU. Null when the context was lost.
   */
  private present(
    slot: Slot,
    clipping: ClippingParts | null,
    width: number,
    height: number,
    space: PresentRequest['space'],
  ): ImageBitmap | null {
    const gl = this.gl;
    if (this.canvas.width !== width) this.canvas.width = width;
    if (this.canvas.height !== height) this.canvas.height = height;
    const tagged = gl as WebGL2RenderingContext & { drawingBufferColorSpace?: PredefinedColorSpace };
    if ('drawingBufferColorSpace' in tagged)
      tagged.drawingBufferColorSpace = space === 'displayP3' ? 'display-p3' : 'srgb';
    const program = this.program('present', () => PRESENT);
    gl.useProgram(program.program);
    const uniform = this.uniforms(program);
    gl.activeTexture(gl.TEXTURE0 + FRAME_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, this.targets[slot]!.texture);
    gl.uniform1i(uniform('p_source'), FRAME_UNIT);
    // Targets are only bound there while made: the sensor's mask (or anything, unread).
    gl.activeTexture(gl.TEXTURE0 + TARGET_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, clipping?.sensor ? this.sensor!.texture : this.targets[slot]!.texture);
    gl.uniform1i(uniform('p_sensor'), TARGET_UNIT);
    // A 2D texture on the planes' unit, whose 2D array stays bound for the other programs.
    gl.activeTexture(gl.TEXTURE0 + PLANES_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, this.stripeTexture(clipping));
    gl.uniform1i(uniform('p_stripeTable'), PLANES_UNIT);
    bindPresent(gl, uniform, clipping, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.drawQuad(program, width, height);
    if (this.lost || gl.isContextLost()) return null;
    const error = gl.getError();
    if (error !== gl.NO_ERROR) throw new Error(`GPU point pass: WebGL error ${error}`);
    return this.canvas.transferToImageBitmap();
  }

  /** Every `step`-th pixel both ways of the main target, read back (what scopes read). */
  private readSamples(width: number, height: number, step: number) {
    const gl = this.gl;
    const [w, h] = [Math.ceil(width / step), Math.ceil(height / step)];
    const target = this.renderTarget('samples', w, h);
    const program = this.program('samples', () => SAMPLES);
    gl.useProgram(program.program);
    const uniform = this.uniforms(program);
    gl.activeTexture(gl.TEXTURE0 + FRAME_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, this.targets.main!.texture);
    gl.uniform1i(uniform('s_source'), FRAME_UNIT);
    gl.uniform1i(uniform('s_step'), step);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
    this.drawQuad(program, w, h);
    const data = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, data);
    if (this.lost || gl.isContextLost()) return undefined;
    return { data, width: w, height: h };
  }

  /** `stripeTable` of `clipping` (or anything, unread), uploaded when it changes. */
  private stripeTexture(clipping: ClippingParts | null): WebGLTexture {
    const gl = this.gl;
    const key = clipping ? `${clipping.stripes} ${clipping.frameWidth}×${clipping.frameHeight}` : '';
    if (this.stripes && (this.stripes.key === key || !clipping || clipping.stripes <= 0)) return this.stripes.texture;
    const table = clipping && clipping.stripes > 0 ? stripeTable(clipping) : new Uint8Array(STRIPE_ROW);
    const texture = this.stripes?.texture ?? newTexture(gl);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, STRIPE_ROW, table.length / STRIPE_ROW, 0, gl.RED, gl.UNSIGNED_BYTE, table);
    this.stripes = { key: clipping && clipping.stripes > 0 ? key : '', texture };
    return texture;
  }

  /** Sensor clipping's mask, uploaded when the spatial image (`imageId`) changes. */
  private uploadSensor(
    dev: Developer,
    params: string,
    maxWidth: number,
    maxHeight: number,
    region: Uint32Array | undefined,
    imageId: number,
    width: number,
    height: number,
  ) {
    const key = `${imageId} ${width}×${height}`;
    if (this.sensor?.key === key) return;
    const gl = this.gl;
    const plane = dev.sensorClipPlane(params, maxWidth, maxHeight, region);
    gl.activeTexture(gl.TEXTURE0 + TARGET_UNIT);
    const texture = this.sensor?.texture ?? newTexture(gl);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, width, height, 0, gl.RED, gl.UNSIGNED_BYTE, plane);
    this.sensor = { key, texture };
  }

  private uniforms(program: Program) {
    const gl = this.gl;
    return (name: string) => {
      if (!program.uniforms.has(name)) program.uniforms.set(name, gl.getUniformLocation(program.program, name));
      return program.uniforms.get(name)!;
    };
  }

  /** `program` (in use) over the whole of the bound framebuffer, `width × height`. */
  private drawQuad(program: Program, width: number, height: number) {
    const gl = this.gl;
    gl.viewport(0, 0, width, height);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    const pos = gl.getAttribLocation(program.program, 'a_pos');
    gl.enableVertexAttribArray(pos);
    gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  /** `slot`'s target, read back as RGBA8; null when the context was lost. */
  private readBack(slot: Slot, width: number, height: number): Uint8Array | null {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.targets[slot]!.framebuffer);
    const data = new Uint8Array(width * height * 4);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, data);
    if (this.lost || gl.isContextLost()) return null;
    // A draw that failed (two samplers of different types on one unit, say) leaves
    // whatever was there: never show it.
    const error = gl.getError();
    if (error !== gl.NO_ERROR) throw new Error(`GPU point pass: WebGL error ${error}`);
    return data;
  }

  private program(key: string, makeSource: () => string): Program {
    const known = this.programs.get(key);
    if (known) return known;
    const gl = this.gl;
    const source = makeSource();
    // Compilers refuse more samplers than units (Metal: 16; SwiftShader takes more):
    // such a recipe renders on the CPU, without turning the GPU off.
    const samplers = source.match(/^uniform \w*sampler\w+ /gm)?.length ?? 0;
    if (samplers > (gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS) as number))
      throw new TooManyTables(`${samplers} samplers, more than the GPU has`);
    const shader = (type: number, source: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, source);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost())
        throw new Error(`GPU point pass (${key}): ${gl.getShaderInfoLog(s)}`);
      return s;
    };
    const program = gl.createProgram();
    gl.attachShader(program, shader(gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, shader(gl.FRAGMENT_SHADER, source));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost())
      throw new Error(`GPU point pass (${key}): ${gl.getProgramInfoLog(program)}`);
    const made = { program, uniforms: new Map() };
    this.programs.set(key, made);
    return made;
  }

  private uploadSpatial(
    dev: Developer,
    params: string,
    maxWidth: number,
    maxHeight: number,
    region: Uint32Array | undefined,
    id: number,
    imageId: number,
    width: number,
    height: number,
  ) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    const known = this.spatial?.width === width && this.spatial.height === height ? this.spatial : null;
    const texture = this.spatial?.texture ?? newTexture(gl);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    // When only the planes changed (an earlier point module, under a tone curve
    // preserving detail, say), the image stays.
    if (known?.imageId !== imageId) {
      const pixels = dev.spatialRows(params, maxWidth, maxHeight, 0, height, region);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB32F, width, height, 0, gl.RGB, gl.FLOAT, pixels);
    }
    if (known?.id === id) return;
    this.spatial = { id, imageId, texture, width, height };
    const ids = JSON.parse(dev.spatialMaskIds(params, maxWidth, maxHeight, region)) as string[];
    const planes = ids.length
      ? dev.spatialMaskRows(params, maxWidth, maxHeight, 0, height, region)
      : new Float32Array(0);
    this.setPlanes(planes, ids, width, height);
  }

  /** The planes `ids` (one after the other in `values`, `width × height` each) on `PLANES_UNIT`. */
  private setPlanes(values: Float32Array, ids: string[], width: number, height: number) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + PLANES_UNIT);
    const texture = this.planes?.texture ?? newTexture(gl, gl.TEXTURE_2D_ARRAY);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, texture);
    if (ids.length)
      gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.R32F, width, height, ids.length, 0, gl.RED, gl.FLOAT, values);
    // Something of the sampler's type, never read.
    else gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.R32F, 1, 1, 1, 0, gl.RED, gl.FLOAT, new Float32Array(1));
    this.planes = { texture, layers: new Map(ids.map((id, i) => [id, i])) };
  }

  /** A 1D table's values, from the pass when its key changed. */
  private rowsOf(slot: Slot, pass: Tables, ref: TableRef): Float32Array {
    const name = `${slot}:${ref.name}`;
    const known = this.rowValues.get(name);
    if (known?.key === ref.key) return known.values;
    const bytes = pass.table(ref.name);
    if (!bytes) throw new Error(`GPU point pass: no table ${ref.name}`);
    const values = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4).slice();
    this.rowValues.set(name, { key: ref.key, values });
    return values;
  }

  /** The 1D tables of `kind`, one after the other in rows of `ROW_WIDTH`, on their unit. */
  private uploadRows(slot: Slot, kind: RowsKind, refs: TableRef[], values: Float32Array[]) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + ROWS_UNITS[kind]);
    const content = refs.map((r) => `${r.name}:${r.key}`).join(' ');
    const known = this.rowTextures[slot][kind];
    const texture = known?.texture ?? newTexture(gl);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    if (known?.content === content) return;
    const channels = kind === 'r32f' ? 1 : 3;
    const texels = Math.max(1, values.reduce((n, v) => n + v.length, 0) / channels);
    const height = Math.ceil(texels / ROW_WIDTH);
    const data = new Float32Array(ROW_WIDTH * height * channels);
    let at = 0;
    for (const v of values) {
      data.set(v, at);
      at += v.length;
    }
    if (kind === 'r32f') gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, ROW_WIDTH, height, 0, gl.RED, gl.FLOAT, data);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB32F, ROW_WIDTH, height, 0, gl.RGB, gl.FLOAT, data);
    this.rowTextures[slot][kind] = { texture, content };
  }

  private table(
    slot: Slot,
    pass: Tables,
    ref: TableRef,
    kind: TableKind,
    size: number | undefined,
    unit: number,
  ): number {
    const gl = this.gl;
    const name = `${slot}:${ref.name}`;
    const known = this.tables.get(name);
    gl.activeTexture(gl.TEXTURE0 + unit);
    if (known?.key === ref.key) {
      gl.bindTexture(kind.endsWith('3d') ? gl.TEXTURE_3D : gl.TEXTURE_2D, known.texture);
      return unit;
    }
    const bytes = pass.table(ref.name);
    if (!bytes) throw new Error(`GPU point pass: no table ${ref.name}`);
    const texture = known?.texture ?? newTexture(gl, kind.endsWith('3d') ? gl.TEXTURE_3D : gl.TEXTURE_2D);
    if (kind === 'rgb16ui3d') {
      const n = size!;
      gl.bindTexture(gl.TEXTURE_3D, texture);
      const data = new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2);
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB16UI, n, n, n, 0, gl.RGB_INTEGER, gl.UNSIGNED_SHORT, data);
    } else {
      // n × n, as deep as the tables are (colour primaries' are two, along red).
      const n = size!;
      gl.bindTexture(gl.TEXTURE_3D, texture);
      const data = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB32F, n, n, data.length / 3 / (n * n), 0, gl.RGB, gl.FLOAT, data);
    }
    this.tables.set(name, { key: ref.key, texture, unit });
    return unit;
  }

  private renderTarget(slot: TargetSlot, width: number, height: number, format: number = this.gl.RGBA8): Target {
    const gl = this.gl;
    const known = this.targets[slot];
    if (known?.width === width && known.height === height) return known;
    if (known) {
      gl.deleteTexture(known.texture);
      gl.deleteFramebuffer(known.framebuffer);
    }
    // On a unit of its own: creating it mustn't unbind a table.
    gl.activeTexture(gl.TEXTURE0 + TARGET_UNIT);
    const texture = newTexture(gl);
    gl.texStorage2D(gl.TEXTURE_2D, 1, format, width, height);
    const framebuffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    const target = { texture, framebuffer, width, height };
    this.targets[slot] = target;
    return target;
  }

  private makeQuad() {
    const gl = this.gl;
    const quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    return quad;
  }
}

/** A texture read with `texelFetch` only: never filtered, never mipmapped. */
function newTexture(gl: WebGL2RenderingContext, target: number = gl.TEXTURE_2D) {
  const texture = gl.createTexture();
  gl.bindTexture(target, texture);
  gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  return texture;
}

const describe = (pass: GpuPass) => JSON.parse(pass.description()!) as Description;
