/**
 * Diffuse on the GPU against the CPU (`perf/gpuDiffuse.check.ts`): each built-in diffuse
 * preset on one photo, its step diffused by `diffusePlane` (one thread, as a pool worker
 * does a channel) and by `GpuDiffuser`, then rendered by the developer both ways.
 */
import init, { Developer, diffusePlane } from '@rawtisserie/pipeline/wasm';
import { BUILTIN_PRESETS, type EditParams, type ModuleInstance, defaultRecipe } from '@rawtisserie/pipeline';
import { GpuDiffuser, type GpuDiffuseStep } from '../../src/develop/gpu/diffuse.ts';

export interface DiffuseOutcome {
  name: string;
  width: number;
  height: number;
  iterations: number;
  bands: number;
  /** Largest difference of a diffused value, relative to the plane's largest value. */
  relative: number;
  /** 8-bit output pixels (channels) that differ, and by how much at most. */
  differing: number;
  pixels: number;
  max: number;
  /** Most an 8-bit value moves when the CPU's own planes are handed over (`provideDiffuse`). */
  handOver: number;
  cpuMs: number;
  gpuMs: number;
}

declare global {
  interface Window {
    diffuseParity: (
      rawUrl: string,
      width: number,
      height: number,
    ) => Promise<{ gpu: string; outcomes: DiffuseOutcome[] }>;
  }
}

window.diffuseParity = async (rawUrl, width, height) => {
  await init();
  const bytes = new Uint8Array(await (await fetch(rawUrl)).arrayBuffer());
  const cpuDev = new Developer(bytes);
  const gpuDev = new Developer(bytes);
  // Given the CPU's own planes: what the hand-over alone changes.
  const viaDev = new Developer(bytes);
  const start = defaultRecipe(JSON.parse(cpuDev.metadata()));
  const gpu = (await GpuDiffuser.describe()) ?? 'none';
  const diffuser = await GpuDiffuser.create();
  if (!diffuser) return { gpu, outcomes: [] };
  const outcomes: DiffuseOutcome[] = [];
  const presets = BUILTIN_PRESETS.filter((p) => p.type === 'module' && p.moduleKind === 'diffuse');
  for (const preset of presets) {
    const instance = {
      id: 'diffuse',
      kind: 'diffuse',
      enabled: true,
      params: { ...start.modules.find((m) => m.kind === 'diffuse')?.params, ...preset.payload.params },
    } as ModuleInstance;
    const params: EditParams = {
      ...start,
      modules: [...start.modules.filter((m) => m.kind !== 'diffuse'), instance],
    };
    const json = JSON.stringify(params);
    const via = viaDev.nextDiffuseJob(json, width, height);
    const job = gpuDev.nextDiffuseJob(json, width, height);
    if (!job) continue;
    const step = JSON.parse(job.gpu) as GpuDiffuseStep;
    const mask = job.mask;
    const planes = [0, 1, 2].map((c) => job.takePlane(c));
    let t = performance.now();
    const cpu = planes.map((p) => diffusePlane(job.params, job.scale, job.width, job.height, p.slice(), mask));
    const cpuMs = performance.now() - t;
    // Once to compile and warm up, then timed.
    await diffuser.run(
      step,
      job.width,
      job.height,
      planes.map((p) => p.slice()),
      mask,
    );
    t = performance.now();
    const out = await diffuser.run(
      step,
      job.width,
      job.height,
      planes.map((p) => p.slice()),
      mask,
    );
    const gpuMs = performance.now() - t;
    let relative = 0;
    for (let c = 0; c < 3; c++) {
      let peak = 0;
      for (const v of cpu[c]!) peak = Math.max(peak, Math.abs(v));
      for (let i = 0; i < cpu[c]!.length; i++)
        relative = Math.max(relative, Math.abs(cpu[c]![i]! - out[c]![i]!) / (peak || 1));
    }
    gpuDev.provideDiffuse(job.key, job.width, job.height, out[0]!, out[1]!, out[2]!);
    if (via) {
      viaDev.provideDiffuse(via.key, via.width, via.height, cpu[0]!, cpu[1]!, cpu[2]!);
      via.free();
    }
    const iterations = step.iterations;
    const bands = step.bands.length;
    const [w, h] = [job.width, job.height];
    job.free();
    // At final quality: interactive renders go through filmic's table or not by what
    // came before (exactly on its settings' first render), a level or more apart.
    const final = (dev: Developer) => dev.renderFinal(json, width, height);
    const [a, b, v] = [final(cpuDev), final(gpuDev), final(viaDev)];
    const [da, db, dv] = [a.takeData(), b.takeData(), v.takeData()];
    a.free();
    b.free();
    v.free();
    let handOver = 0;
    for (let i = 0; i < da.length; i++) handOver = Math.max(handOver, Math.abs(da[i]! - dv[i]!));
    let differing = 0;
    let max = 0;
    for (let i = 0; i < da.length; i++) {
      if (i % 4 === 3) continue;
      const d = Math.abs(da[i]! - db[i]!);
      if (d) differing++;
      max = Math.max(max, d);
    }
    outcomes.push({
      name: preset.name,
      width: w,
      height: h,
      iterations,
      bands,
      relative,
      differing,
      pixels: (da.length / 4) * 3,
      max,
      handOver,
      cpuMs,
      gpuMs,
    });
  }
  cpuDev.free();
  gpuDev.free();
  viaDev.free();
  return { gpu, outcomes };
};
