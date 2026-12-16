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
 * that throws turns it off for good.
 */
import type { Developer, GpuPass } from '@rawtisserie/pipeline/wasm';
import type { Description, TableRef } from './description.ts';
import {
  type BindContext,
  PLANES_UNIT,
  ROW_WIDTH,
  type RowsKind,
  type TableKind,
  UNUSED_UINT3D_UNIT,
  VERTEX,
  bind,
  fragmentSource,
  programKey,
} from './shader.ts';

interface Program {
  program: WebGLProgram;
  uniforms: Map<string, WebGLUniformLocation | null>;
}

/** A render's RGBA8 pixels, as `PointPool.render` gives them. */
export interface GpuFrame {
  width: number;
  height: number;
  data: Uint8Array;
}

/** The shared textures of 1D tables (`BindContext.rows`): 0 is the spatial image. */
const ROWS_UNITS: Record<RowsKind, number> = { r32f: 1, rgb32fRows: 2 };
/** The first texture unit for 3D tables. */
const FIRST_TABLE_UNIT = 3;
/** Where the render target's texture is bound (never sampled). */
const TARGET_UNIT = 15;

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
  private rowTextures: Record<RowsKind, { texture: WebGLTexture; content: string } | null> = {
    r32f: null,
    rgb32fRows: null,
  };
  private spatial: { id: number; texture: WebGLTexture; width: number; height: number } | null = null;
  /** The masks' planes that came with the spatial image (`PLANES_UNIT`): their layers by id. */
  private planes: { texture: WebGLTexture; layers: Map<string, number> } | null = null;
  private target: { texture: WebGLTexture; framebuffer: WebGLFramebuffer; width: number; height: number } | null = null;
  private quad: WebGLBuffer;
  /** Why the last render didn't run on the GPU, for whoever's curious (tests, logs). */
  lastRefusal: string | null = null;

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
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.lost = true;
    });
    canvas.addEventListener('webglcontextrestored', () => {
      // Everything on the GPU went with the context.
      this.programs.clear();
      this.tables.clear();
      this.rowTextures = { r32f: null, rgb32fRows: null };
      this.spatial = null;
      this.planes = null;
      this.target = null;
      this.quad = this.makeQuad();
      this.unusedTables();
      this.lost = false;
    });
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

  /** Whether it can render at all now. */
  get usable() {
    return !this.lost && !this.failed;
  }

  /**
   * Interactive render of `params` (JSON) within `maxWidth × maxHeight` (only `region` of
   * it, as `[x, y, width, height]`, if given), to RGBA8; null when the GPU can't.
   */
  render(dev: Developer, params: string, maxWidth: number, maxHeight: number, region?: Uint32Array): GpuFrame | null {
    if (!this.usable) return null;
    const pass = dev.gpuPass(params);
    try {
      const refusal = pass.refusal;
      this.lastRefusal = refusal ?? null;
      if (refusal) return null;
      return this.draw(dev, pass, params, maxWidth, maxHeight, region);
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

  private draw(
    dev: Developer,
    pass: GpuPass,
    params: string,
    maxWidth: number,
    maxHeight: number,
    region: Uint32Array | undefined,
  ): GpuFrame | null {
    const [id, width, height] = dev.spatialInfo(params, maxWidth, maxHeight, region) as unknown as [
      number,
      number,
      number,
    ];
    this.uploadSpatial(dev, params, maxWidth, maxHeight, region, id, width, height);
    const data = this.paint(pass, width, height);
    return data && { width, height, data };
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
    this.spatial = { id: Number.NaN, texture, width, height };
    this.setPlanes(new Float32Array(0), [], width, height);
    return this.paint(pass, width, height);
  }

  /** Draws `pass` over the spatial image bound (`width × height`), and reads it back. */
  private paint(pass: GpuPass, width: number, height: number): Uint8Array | null {
    const gl = this.gl;
    const description = JSON.parse(pass.description()!) as Description;
    const program = this.program(description);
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
        if (nextUnit >= PLANES_UNIT) throw new TooManyTables('more tables than texture units');
        return this.table(pass, ref, kind, size, nextUnit++);
      },
      rows: (ref, kind) => {
        const values = this.rowsOf(pass, ref);
        const shared = rows[kind];
        const at = shared.length;
        shared.refs.push(ref);
        shared.values.push(values);
        shared.length += kind === 'r32f' ? values.length : values.length / 3;
        return at;
      },
      plane: (id) => this.planes?.layers.get(id) ?? -1,
    };
    gl.uniform1i(ctx.uniform('u_spatial'), 0);
    bind(ctx, description);
    for (const kind of ['r32f', 'rgb32fRows'] as const) {
      this.uploadRows(kind, rows[kind].refs, rows[kind].values);
      gl.uniform1i(ctx.uniform(kind === 'r32f' ? 'u_f32' : 'u_rgb'), ROWS_UNITS[kind]);
    }
    if (this.lost) return null;

    const target = this.renderTarget(width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
    gl.viewport(0, 0, width, height);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    const pos = gl.getAttribLocation(program.program, 'a_pos');
    gl.enableVertexAttribArray(pos);
    gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    const data = new Uint8Array(width * height * 4);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, data);
    if (this.lost || gl.isContextLost()) return null;
    // A draw that failed (two samplers of different types on one unit, say) leaves
    // whatever was there: never show it.
    const error = gl.getError();
    if (error !== gl.NO_ERROR) throw new Error(`GPU point pass: WebGL error ${error}`);
    return data;
  }

  private program(d: Description): Program {
    const key = programKey(d);
    const known = this.programs.get(key);
    if (known) return known;
    const gl = this.gl;
    const source = fragmentSource(d);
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
    width: number,
    height: number,
  ) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    if (this.spatial?.id === id && this.spatial.width === width && this.spatial.height === height) {
      gl.bindTexture(gl.TEXTURE_2D, this.spatial.texture);
      return;
    }
    const pixels = dev.spatialRows(params, maxWidth, maxHeight, 0, height, region);
    const texture = this.spatial?.texture ?? newTexture(gl);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB32F, width, height, 0, gl.RGB, gl.FLOAT, pixels);
    this.spatial = { id, texture, width, height };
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
  private rowsOf(pass: GpuPass, ref: TableRef): Float32Array {
    const known = this.rowValues.get(ref.name);
    if (known?.key === ref.key) return known.values;
    const bytes = pass.table(ref.name);
    if (!bytes) throw new Error(`GPU point pass: no table ${ref.name}`);
    const values = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4).slice();
    this.rowValues.set(ref.name, { key: ref.key, values });
    return values;
  }

  /** The 1D tables of `kind`, one after the other in rows of `ROW_WIDTH`, on their unit. */
  private uploadRows(kind: RowsKind, refs: TableRef[], values: Float32Array[]) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + ROWS_UNITS[kind]);
    const content = refs.map((r) => `${r.name}:${r.key}`).join(' ');
    const known = this.rowTextures[kind];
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
    this.rowTextures[kind] = { texture, content };
  }

  private table(pass: GpuPass, ref: TableRef, kind: TableKind, size: number | undefined, unit: number): number {
    const gl = this.gl;
    const known = this.tables.get(ref.name);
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
    this.tables.set(ref.name, { key: ref.key, texture, unit });
    return unit;
  }

  private renderTarget(width: number, height: number) {
    const gl = this.gl;
    if (this.target?.width === width && this.target.height === height) return this.target;
    if (this.target) {
      gl.deleteTexture(this.target.texture);
      gl.deleteFramebuffer(this.target.framebuffer);
    }
    // On a unit of its own: creating it mustn't unbind a table.
    gl.activeTexture(gl.TEXTURE0 + TARGET_UNIT);
    const texture = newTexture(gl);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height);
    const framebuffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    this.target = { texture, framebuffer, width, height };
    return this.target;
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
