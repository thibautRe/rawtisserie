/**
 * Raw denoise's nets on the GPU against the CPU (`perf/gpuDenoise.check.ts`): for each
 * model, a crop of a real tile's input through each of its nets (`DenoiseRunner.forward`
 * on the CPU, `GpuDenoiser.forward`), then, with `tiles`, that many whole tiles both
 * ways (`DenoiseRunner.run`, and `start` with the GPU's nets) and the photo rendered
 * from each (the other tiles the GPU's in both: the CPU takes long).
 */
import init, { DenoiseRunner, Developer } from '@rawtisserie/pipeline/wasm';
import { type EditParams, type ModuleInstance, defaultModuleParams, defaultRecipe } from '@rawtisserie/pipeline';
import { GpuDenoiser, type GpuModel } from '../../src/develop/gpu/denoise.ts';

export interface NetOutcome {
  model: string;
  net: 'fine' | 'coarse';
  width: number;
  height: number;
  /** Largest difference of a head value, relative to the head's largest value. */
  relative: number;
  /** Values that differ at all. */
  differing: number;
  values: number;
  cpuMs: number;
  gpuMs: number;
}

export interface TileOutcome {
  model: string;
  /** Tiles compared, and in all. */
  tiles: number;
  total: number;
  /** Largest difference of a denoised photosite, relative to the tile's largest value. */
  relative: number;
  /** 8-bit output values that differ, and by how much at most. */
  differing: number;
  pixels: number;
  max: number;
  /** Per tile. */
  cpuMs: number;
  gpuMs: number;
}

declare global {
  interface Window {
    denoiseParity: (
      rawUrl: string,
      models: { id: string; url: string }[],
      crop: number,
      tiles: number,
    ) => Promise<{ gpu: string; nets: NetOutcome[]; tiles: TileOutcome[] }>;
  }
}

function compare(cpu: Float32Array, gpu: Float32Array) {
  let peak = 0;
  for (const v of cpu) peak = Math.max(peak, Math.abs(v));
  let relative = 0;
  let differing = 0;
  for (let i = 0; i < cpu.length; i++) {
    const d = Math.abs(cpu[i]! - gpu[i]!);
    if (d) differing++;
    relative = Math.max(relative, d / (peak || 1));
  }
  return { relative, differing };
}

/** `channels` planes of `planes` (each `n × n`), cropped to `size × size` at the centre. */
function cropPlanes(planes: Float32Array, n: number, channels: number[], size: number): Float32Array {
  const out = new Float32Array(channels.length * size * size);
  const o = (n - size) >> 1;
  channels.forEach((c, i) => {
    for (let y = 0; y < size; y++)
      out.set(planes.subarray(c * n * n + (o + y) * n + o, c * n * n + (o + y) * n + o + size), (i * size + y) * size);
  });
  return out;
}

function withDenoise(start: EditParams, id: string): EditParams {
  const [, size, variant, version] = /^denoise-(\w+)-(\w+)-v(\d+)$/.exec(id)!;
  const instance = {
    id: 'rawDenoise',
    kind: 'rawDenoise',
    enabled: true,
    params: {
      ...defaultModuleParams.rawDenoise,
      model: { version: Number(version), size, variant },
    },
  } as ModuleInstance;
  return { ...start, modules: [instance, ...start.modules.filter((m) => m.kind !== 'rawDenoise')] };
}

window.denoiseParity = async (rawUrl, models, crop, compared) => {
  await init();
  const bytes = new Uint8Array(await (await fetch(rawUrl)).arrayBuffer());
  const describe = async () => {
    const adapter = await (navigator as Navigator & { gpu?: GPU }).gpu?.requestAdapter();
    return adapter ? `${adapter.info.vendor} ${adapter.info.architecture} ${adapter.info.description}`.trim() : 'none';
  };
  const gpu = await describe();
  const denoiser = await GpuDenoiser.create();
  const nets: NetOutcome[] = [];
  const tiles: TileOutcome[] = [];
  if (!denoiser) return { gpu, nets, tiles };
  for (const { id, url } of models) {
    const modelBytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
    const runner = new DenoiseRunner(modelBytes);
    const description = JSON.parse(runner.gpu) as GpuModel;
    denoiser.load(id, description, runner.weights);
    const probe = new Developer(bytes);
    const start = defaultRecipe(JSON.parse(probe.metadata()));
    const json = JSON.stringify(withDenoise(start, id));
    probe.loadDenoiseModel(id, modelBytes);
    const tile = probe.nextDenoiseTile(json, 0.5, 0.5)!;
    const n = tile.size;
    const planes = tile.takePlanes();
    tile.free();
    probe.free();

    // Each net on a crop: the fine one on the tile's planes (the mosaic again for the
    // coarse guide's), the coarse one on R, G, B and σ made of them.
    const cases: { net: 'fine' | 'coarse'; input: Float32Array; size: number }[] = [
      {
        net: 'fine',
        size: crop,
        input: cropPlanes(planes, n, description.fine.inCh === 8 ? [0, 1, 2, 3, 4, 0, 0, 0] : [0, 1, 2, 3, 4], crop),
      },
    ];
    if (description.coarse) {
      const size = crop / 2;
      cases.push({ net: 'coarse', size, input: cropPlanes(planes, n, [0, 0, 0, 4, 4, 4], size) });
    }
    for (const c of cases) {
      let t = performance.now();
      const cpu = runner.forward(c.net === 'coarse', c.input, c.size, c.size);
      const cpuMs = performance.now() - t;
      await denoiser.forward(c.net === 'coarse', c.input, c.size, c.size);
      t = performance.now();
      const out = await denoiser.forward(c.net === 'coarse', c.input, c.size, c.size);
      const gpuMs = performance.now() - t;
      nets.push({
        model: id,
        net: c.net,
        width: c.size,
        height: c.size,
        ...compare(cpu, out),
        values: cpu.length,
        cpuMs,
        gpuMs,
      });
    }

    if (compared) {
      // Whole tiles both ways, then the photo rendered from each.
      const cpuDev = new Developer(bytes);
      const gpuDev = new Developer(bytes);
      cpuDev.loadDenoiseModel(id, modelBytes);
      gpuDev.loadDenoiseModel(id, modelBytes);
      let cpuMs = 0;
      let gpuMs = 0;
      let relative = 0;
      let count = 0;
      let total = 0;
      for (; ; total++) {
        const a = cpuDev.nextDenoiseTile(json, 0.5, 0.5);
        const b = gpuDev.nextDenoiseTile(json, 0.5, 0.5);
        if (!a || !b) break;
        const job = [a.core, a.size, a.xtrans, a.noise] as const;
        const input = a.takePlanes();
        let t = performance.now();
        const steps = runner.start(...job, count < compared ? input.slice() : input);
        for (let next = steps.next(); next; next = steps.next()) {
          const [coarse, w, h] = next;
          steps.give(await denoiser.forward(coarse === 1, steps.input(), w!, h!));
        }
        const out = steps.finish();
        gpuMs += performance.now() - t;
        let cpu = out;
        if (count < compared) {
          t = performance.now();
          cpu = runner.run(...job, input);
          cpuMs += performance.now() - t;
          relative = Math.max(relative, compare(cpu, out).relative);
          count++;
        }
        cpuDev.provideDenoiseTile(a.key, a.core, cpu);
        gpuDev.provideDenoiseTile(b.key, b.core, out);
        a.free();
        b.free();
      }
      const [w, h] = [1024, 1024];
      const ra = cpuDev.renderFinal(json, w, h);
      const rb = gpuDev.renderFinal(json, w, h);
      const [da, db] = [ra.takeData(), rb.takeData()];
      ra.free();
      rb.free();
      let differing = 0;
      let max = 0;
      for (let i = 0; i < da.length; i++) {
        if (i % 4 === 3) continue;
        const d = Math.abs(da[i]! - db[i]!);
        if (d) differing++;
        max = Math.max(max, d);
      }
      tiles.push({
        model: id,
        tiles: count,
        total,
        relative,
        differing,
        pixels: (da.length / 4) * 3,
        max,
        cpuMs: cpuMs / (count || 1),
        gpuMs: gpuMs / (total || 1),
      });
      cpuDev.free();
      gpuDev.free();
    }
    runner.free();
  }
  return { gpu, nets, tiles };
};
