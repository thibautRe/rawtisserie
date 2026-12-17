/**
 * What the WebGPU compute stages share (roadmap 2.8: `diffuse.ts`, `equalizer.ts`,
 * `glow.ts`): buffer flags and compiling a shader's entry points.
 */

/** `GPUBufferUsage`'s flags (TypeScript's DOM types lack the constants). */
export const USAGE = { MAP_READ: 0x1, COPY_SRC: 0x4, COPY_DST: 0x8, UNIFORM: 0x40, STORAGE: 0x80 } as const;
/** `GPUMapMode.READ`. */
export const MAP_READ_MODE = 0x1;

/** `code`'s compute pipelines by entry point, or null if it doesn't compile. */
export async function compile(
  device: GPUDevice,
  label: string,
  code: string,
  entryPoints: string[],
): Promise<GPUComputePipeline[] | null> {
  const module = device.createShaderModule({ label, code });
  const errors = (await module.getCompilationInfo()).messages.filter((m) => m.type === 'error');
  if (errors.length) {
    console.error(`${label} shaders:`, errors.map((m) => `${m.lineNum}:${m.linePos} ${m.message}`).join('\n'));
    return null;
  }
  return Promise.all(
    entryPoints.map((entryPoint) =>
      device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint } }),
    ),
  );
}

/** Buffers made for one run, destroyed together. */
export class Buffers {
  private readonly made: GPUBuffer[] = [];
  private readonly device: GPUDevice;

  constructor(device: GPUDevice) {
    this.device = device;
  }

  make(size: number, usage: number): GPUBuffer {
    // WebGPU refuses empty buffers.
    const b = this.device.createBuffer({ size: Math.max(4, Math.ceil(size / 4) * 4), usage });
    this.made.push(b);
    return b;
  }

  /** A uniform buffer holding `data`. */
  uniform(data: ArrayBuffer): GPUBuffer {
    const b = this.make(data.byteLength, USAGE.UNIFORM | USAGE.COPY_DST);
    this.device.queue.writeBuffer(b, 0, data);
    return b;
  }

  /** A storage buffer holding `data`. */
  storage(data: Float32Array, extraUsage = 0): GPUBuffer {
    const b = this.make(data.byteLength, USAGE.STORAGE | USAGE.COPY_DST | extraUsage);
    if (data.length) this.device.queue.writeBuffer(b, 0, data as Float32Array<ArrayBuffer>);
    return b;
  }

  destroy() {
    for (const b of this.made) b.destroy();
  }
}

/** Copies `buffer`'s first `bytes` back from the GPU, after `encoder`'s work. */
export async function readBack(
  device: GPUDevice,
  encoder: GPUCommandEncoder,
  buffers: Buffers,
  buffer: GPUBuffer,
  bytes: number,
): Promise<Float32Array> {
  const readback = buffers.make(bytes, USAGE.MAP_READ | USAGE.COPY_DST);
  if (bytes) encoder.copyBufferToBuffer(buffer, 0, readback, 0, bytes);
  device.queue.submit([encoder.finish()]);
  if (!bytes) return new Float32Array(0);
  await readback.mapAsync(MAP_READ_MODE);
  const values = new Float32Array(readback.getMappedRange().slice(0));
  readback.unmap();
  return values;
}

/** A bind group of `pipeline`'s group 0, binding `i` to `buffers[i]` (skipping nulls). */
export function bind(device: GPUDevice, pipeline: GPUComputePipeline, buffers: (GPUBuffer | null)[]): GPUBindGroup {
  return device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: buffers.flatMap((buffer, binding) => (buffer ? [{ binding, resource: { buffer } }] : [])),
  });
}
