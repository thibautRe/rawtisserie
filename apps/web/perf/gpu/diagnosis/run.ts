/**
 * Runs a point pass on this GPU as the app does (`GpuPointPass`), its probes and variants,
 * on `CHECK_PIXELS`: shared by what makes the references (`capture.ts`) and the page that
 * compares with them (`page.ts`).
 */
import type { GpuPass } from '@rawtisserie/pipeline/wasm';
import { CHECK_HEIGHT, CHECK_PIXELS, CHECK_WIDTH } from '../../../src/develop/gpu/check.ts';
import type { Description } from '../../../src/develop/gpu/description.ts';
import { GpuPointPass } from '../../../src/develop/gpu/gpuPointPass.ts';
import { type BindContext, bind, fragmentSource, programKey } from '../../../src/develop/gpu/shader.ts';
import { BASICS, type Variant, basicSource } from './probes.ts';

/** A recipe's compiled pass and what it must give, without the photo or the pipeline. */
export interface Chain {
  name: string;
  /** `GpuPass.description`. */
  description: string;
  tables: Record<string, Uint8Array>;
  /** What the CPU gives, RGBA8. */
  want: Uint8Array;
  /** Each probe's values where the CPU's bytes are matched (SwiftShader), null unreached. */
  probes: (Float32Array | null)[];
}

export interface Reference {
  chains: Chain[];
  basics: Float32Array[];
}

/** Rows of the target read for a probe: enough to compare, and a page of a few MB. */
const PROBE_ROWS = 4;
export const PROBE_PIXELS = CHECK_WIDTH * PROBE_ROWS;

/** What the diagnosis uses of `GpuPointPass` beside its public methods. */
interface Internals {
  gl: WebGL2RenderingContext;
  program: (key: string, source: () => string) => object;
  paint: (
    slot: 'mask',
    tables: { table: (name: string) => Uint8Array | undefined },
    program: object,
    width: number,
    height: number,
    bindAll: (ctx: BindContext) => void,
  ) => boolean;
  present: (slot: 'main', clipping: null, width: number, height: number, space: 'srgb') => ImageBitmap | null;
  targets: { mask: { framebuffer: WebGLFramebuffer } | null };
}

const pointPass = (c: Chain) =>
  ({ refusal: undefined, description: () => c.description, table: (n: string) => c.tables[n] }) as unknown as GpuPass;

export class Runner {
  private gpu: GpuPointPass;
  private inner: Internals;

  constructor(variant?: Variant) {
    const gpu = GpuPointPass.create();
    if (!gpu) throw new Error('no WebGL 2');
    this.gpu = gpu;
    this.inner = gpu as unknown as Internals;
    const { gl } = this.inner;
    if (variant?.change) {
      const program = this.inner.program.bind(gpu);
      this.inner.program = (key, source) =>
        program(key, () => (key === 'present' ? source() : variant.change!(source())));
    }
    if (variant?.rgba) {
      const upload = gl.texImage2D.bind(gl) as (...args: unknown[]) => void;
      gl.texImage2D = ((...a: unknown[]) => {
        if (a[2] !== gl.RGB32F) return upload(...a);
        const rgb = a[8] as Float32Array;
        const rgba = new Float32Array((rgb.length / 3) * 4);
        for (let i = 0; i < rgb.length / 3; i++) rgba.set(rgb.subarray(3 * i, 3 * i + 3), 4 * i);
        upload(a[0], a[1], gl.RGBA32F, a[3], a[4], a[5], gl.RGBA, a[7], rgba);
      }) as typeof gl.texImage2D;
    }
  }

  get gl() {
    return this.inner.gl;
  }

  /** The frame, RGBA8, with each pixel of `CHECK_PIXELS` repeated over `across × down` tiles. */
  frame(c: Chain, across = 1, down = 1): Uint8Array {
    const [w, h] = [CHECK_WIDTH * across, CHECK_HEIGHT * down];
    const pixels = new Float32Array(w * h * 3);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < across; x++) {
        const from = (y % CHECK_HEIGHT) * CHECK_WIDTH * 3;
        pixels.set(CHECK_PIXELS.subarray(from, from + CHECK_WIDTH * 3), (y * w + x * CHECK_WIDTH) * 3);
      }
    const data = this.gpu.renderPixels(pointPass(c), pixels, w, h);
    if (!data) throw new Error('nothing rendered');
    return data;
  }

  /** The last `frame`, as the page gets it: through the canvas, an `ImageBitmap` and a 2D canvas. */
  presented(): Uint8Array {
    const bitmap = this.inner.present('main', null, CHECK_WIDTH, CHECK_HEIGHT, 'srgb');
    if (!bitmap) throw new Error('nothing presented');
    const ctx = new OffscreenCanvas(CHECK_WIDTH, CHECK_HEIGHT).getContext('2d')!;
    ctx.drawImage(bitmap, 0, 0);
    return new Uint8Array(ctx.getImageData(0, 0, CHECK_WIDTH, CHECK_HEIGHT).data.buffer);
  }

  /** Its `at`th probe's target: RGBA f32 of the first `PROBE_PIXELS`. After `frame`, whose image it reads. */
  probe(c: Chain, at: number, source: string): Float32Array {
    const d = JSON.parse(c.description) as Description;
    // Recipes of the same steps share the program.
    return this.floats(c.tables, `${programKey(d)} ${at}`, source, (ctx) => bind(ctx, d));
  }

  /** `BASICS[at]`, likewise. */
  basic(at: number): Float32Array {
    const header = fragmentSource({ steps: [], masks: null, output: { kind: 'linear' } } as unknown as Description);
    const source = basicSource(header.slice(0, header.indexOf('uniform mat3 l_toOutput')), BASICS[at]![1]);
    const ramp = (n: number) => Float32Array.from({ length: n }, (_, i) => Math.fround(Math.sin(i) + i / 7));
    const shorts = Uint16Array.from({ length: 9 ** 3 * 3 }, (_, i) => (i * 40503) % 65536);
    const bytes = (a: Float32Array | Uint16Array) => new Uint8Array(a.buffer);
    const tables: Record<string, Uint8Array> = {
      rows: bytes(ramp(5000)),
      rgb: bytes(ramp(9000)),
      nodes: bytes(shorts),
      floats: bytes(ramp(9 ** 3 * 3)),
    };
    const ref = (name: string) => ({ name, key: `basic ${name}` });
    return this.floats(tables, `basic ${at}`, source, ({ gl, uniform, table, rows }) => {
      gl.uniformMatrix3fv(uniform('b_n'), false, new Float32Array([1.2, -0.1, -0.1, 0.1, 0.8, 0.1, 0.3, 0.3, 0.4]));
      gl.uniformMatrix3fv(uniform('b_m'), false, new Float32Array([0.7, 0.2, 0.1, 0.05, 0.9, 0.05, 0.02, 0.18, 0.8]));
      gl.uniform1f(uniform('b_zero'), 0);
      gl.uniform1i(uniform('b_t'), table(ref('nodes'), 'rgb16ui3d', 9));
      gl.uniform1i(uniform('b_f'), table(ref('floats'), 'rgb32f3d', 9));
      rows(ref('rows'), 'r32f');
      rows(ref('rgb'), 'rgb32fRows');
    });
  }

  private floats(
    tables: Record<string, Uint8Array>,
    key: string,
    source: string,
    bindAll: (ctx: BindContext) => void,
  ): Float32Array {
    const { gl } = this.inner;
    const program = this.inner.program(`diagnosis ${key}`, () => source);
    const table = (name: string) => tables[name];
    if (!this.inner.paint('mask', { table }, program, CHECK_WIDTH, CHECK_HEIGHT, bindAll))
      throw new Error('nothing drawn');
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.inner.targets.mask!.framebuffer);
    const out = new Float32Array(PROBE_PIXELS * 4);
    gl.readPixels(0, 0, CHECK_WIDTH, PROBE_ROWS, gl.RGBA, gl.FLOAT, out);
    const error = gl.getError();
    if (error) throw new Error(`WebGL error ${error}`);
    return out;
  }
}
