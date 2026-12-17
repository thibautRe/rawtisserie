/**
 * The contrast equalizer and glow on the GPU against the CPU (`perf/gpuDetail.check.ts`):
 * each case (built-in presets, and a few settings of our own) rendered by a developer
 * alone and by one whose detail steps run on the GPU (`nextDetailJob` with `gpu`).
 */
import init, { Developer } from '@rawtisserie/pipeline/wasm';
import {
  BUILTIN_PRESETS,
  type EditParams,
  type ModuleInstance,
  type ModuleKind,
  defaultModuleParams,
  defaultRecipe,
} from '@rawtisserie/pipeline';
import { GpuDiffuser } from '../../src/develop/gpu/diffuse.ts';
import { GpuEqualizer, type GpuEqualizerStep } from '../../src/develop/gpu/equalizer.ts';
import { GpuGlow, type GpuGlowStep } from '../../src/develop/gpu/glow.ts';

export interface DetailOutcome {
  name: string;
  /** The jobs the GPU ran, by kind. */
  jobs: string[];
  /** 8-bit output pixels (channels) that differ, and by how much at most. */
  differing: number;
  pixels: number;
  max: number;
  /** The developer's render, alone and with the GPU's jobs (warm, both). */
  cpuMs: number;
  gpuMs: number;
}

declare global {
  interface Window {
    detailParity: (rawUrl: string, size: number) => Promise<{ gpu: string; outcomes: DetailOutcome[] }>;
  }
}

/** A module instance's kind and the parameters it sets (the rest are the defaults). */
interface Added {
  kind: ModuleKind;
  params: Record<string, unknown>;
}

/** The cases: each a module instance (or two) added to the default recipe. */
function cases(): { name: string; modules: Added[]; region?: boolean }[] {
  const preset = (kind: ModuleKind) =>
    BUILTIN_PRESETS.filter((p) => p.type === 'module' && p.moduleKind === kind).map((p) => ({
      name: p.name,
      modules: [{ kind, params: p.payload.params as Record<string, unknown> }],
    }));
  const strong = {
    luma: [0.8, 0.7, 0.65, 0.6, 0.7, 0.75],
    chroma: [0.7, 0.6, 0.6, 0.55, 0.6, 0.7],
    edges: [0.2, 0.3, 0.4, 0.5, 0.6, 0.7],
    lumaDenoise: [0.4, 0.3, 0.2, 0.1, 0.1, 0.2],
    chromaDenoise: [0.5, 0.4, 0.3, 0.2, 0.1, 0.1],
  };
  const glow = { strength: 0.8, threshold: -2, radius: 200, falloff: -0.4, hue: 20, saturation: 0.5 };
  return [
    ...preset('contrastEqualizer'),
    { name: 'Equalizer: every curve', modules: [{ kind: 'contrastEqualizer', params: strong }] },
    ...preset('glow'),
    { name: 'Glow: low threshold, wide', modules: [{ kind: 'glow', params: glow }] },
    {
      name: 'Equalizer and two glows',
      modules: [
        { kind: 'contrastEqualizer', params: strong },
        { kind: 'glow', params: glow },
        { kind: 'glow', params: { strength: 0.5, threshold: 0, radius: 20 } },
      ],
    },
    {
      name: 'Equalizer and glow, zoomed in',
      modules: [
        { kind: 'contrastEqualizer', params: strong },
        { kind: 'glow', params: glow },
      ],
      region: true,
    },
  ];
}

window.detailParity = async (rawUrl, size) => {
  await init();
  const bytes = new Uint8Array(await (await fetch(rawUrl)).arrayBuffer());
  const cpuDev = new Developer(bytes);
  const gpuDev = new Developer(bytes);
  const start = defaultRecipe(JSON.parse(cpuDev.metadata()));
  const gpu = (await GpuDiffuser.describe()) ?? 'none';
  const diffuser = await GpuDiffuser.create();
  if (!diffuser) return { gpu, outcomes: [] };
  const equalizer = await GpuEqualizer.create(diffuser.device);
  const glow = await GpuGlow.create(diffuser.device);
  if (!equalizer || !glow) throw new Error('The shaders don’t compile');
  const outcomes: DetailOutcome[] = [];
  for (const c of cases()) {
    const added = c.modules.map((m, i) => ({
      id: `case-${i}`,
      label: null,
      enabled: true,
      kind: m.kind,
      params: { ...defaultModuleParams[m.kind], ...m.params } as Record<string, number>,
    }));
    const kinds = new Set(added.map((m) => m.kind));
    const recipe = (nudge: number): string => {
      // A spatial setting nudged: the detail pass runs again for each recipe.
      const nudged = added.map((m, i) => {
        if (i) return m;
        const p = m.params;
        return {
          ...m,
          params: m.kind === 'glow' ? { ...p, strength: p.strength! * nudge } : { ...p, mix: p.mix! * nudge },
        };
      });
      const modules = [...start.modules.filter((m) => !kinds.has(m.kind)), ...(nudged as ModuleInstance[])];
      const params: EditParams = { ...start, modules };
      return JSON.stringify(params);
    };
    // Zoomed in: a region of a render four times as large, as the developer's 100 % views.
    const [w, h] = c.region ? [size * 4, size * 4] : [size, size];
    const region = c.region ? new Uint32Array([size, size / 2, size, (size * 2) / 3]) : undefined;
    const render = (dev: Developer, json: string) => {
      const r = dev.renderFinal(json, w, h, region);
      const data = r.takeData();
      r.free();
      return data;
    };
    const jobs: string[] = [];
    const runJobs = async (json: string) => {
      jobs.length = 0;
      for (let job = gpuDev.nextDetailJob(json, w, h, region, true); job;) {
        jobs.push(job.kind);
        if (job.kind === 'equalizer') {
          const step = JSON.parse(job.gpu) as GpuEqualizerStep;
          const values = await equalizer.run(step, job.width, job.height, job.takeValues());
          gpuDev.provideEqualizer(job.key, job.width, job.height, values);
        } else if (job.kind === 'glow') {
          const step = JSON.parse(job.gpu) as GpuGlowStep;
          const bright = job.takeBright();
          const patch = await glow.run(step, bright, job.takeValues());
          gpuDev.provideGlow(job.key, Uint32Array.from(step.patch), patch);
        } else throw new Error(`a ${job.kind} job: the default recipe has no diffuse step`);
        job.free();
        job = gpuDev.nextDetailJob(json, w, h, region, true);
      }
    };
    // Each once to warm up (compiling pipelines, the geometry cached), then timed on a
    // recipe nudged (the equalizer's mix, the glow's strength), so the detail pass runs.
    render(cpuDev, recipe(1));
    await runJobs(recipe(1));
    render(gpuDev, recipe(1));
    const json = recipe(0.98);
    let t = performance.now();
    const want = render(cpuDev, json);
    const cpuMs = performance.now() - t;
    t = performance.now();
    await runJobs(json);
    const got = render(gpuDev, json);
    const gpuMs = performance.now() - t;
    let differing = 0;
    let max = 0;
    for (let i = 0; i < want.length; i++) {
      if (i % 4 === 3) continue;
      const d = Math.abs(want[i]! - got[i]!);
      if (d) differing++;
      max = Math.max(max, d);
    }
    outcomes.push({ name: c.name, jobs: [...jobs], differing, pixels: (want.length / 4) * 3, max, cpuMs, gpuMs });
  }
  cpuDev.free();
  gpuDev.free();
  return { gpu, outcomes };
};
