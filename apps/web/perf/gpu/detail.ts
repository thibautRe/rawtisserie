/**
 * The contrast equalizer, glow and film grain on the GPU against the CPU (`perf/gpuDetail.check.ts`):
 * each case (built-in presets, and a few settings of our own) rendered by a developer
 * alone and by one whose detail steps run on the GPU (`nextDetailJob` with `gpu`), and
 * whose masks feathered whole are measured there (`nextMaskJob`, WebGL).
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
import { GpuGrain, type GpuGrainStep } from '../../src/develop/gpu/grain.ts';
import { GpuPointPass } from '../../src/develop/gpu/gpuPointPass.ts';

export interface DetailOutcome {
  name: string;
  /** The jobs the GPU ran, by kind. */
  jobs: string[];
  /** 8-bit output pixels (channels) that differ, and by how much at most. */
  differing: number;
  pixels: number;
  max: number;
  /** Levels a GPU that fuses multiply-adds may be off here, if more than the usual. */
  levels?: number;
  /** Levels SwiftShader may be off here (none but for masks feathered whole). */
  swiftshaderLevels?: number;
  /** Masks feathered whole: values the GPU measured unlike the CPU, of how many, by how much at most. */
  masks?: { differing: number; values: number; max: number };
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
  /** Its mask's settings, if it has one (the rest as `mask`'s). */
  mask?: Record<string, unknown>;
}

/** A mask with nothing set: no part, no feather. */
const mask = {
  enabled: true,
  parts: [],
  feather: 0,
  edgeAware: true,
  invert: false,
  opacity: 1,
  blend: 'normal',
  blendFulcrum: 0,
  source: false,
};

/** A range part, intersected. */
const range = (kind: string, r: number[]) => ({ kind, range: r, op: 'intersection', invert: false, opacity: 1 });

/** The cases: each a module instance (or two) added to the default recipe. */
function cases(): {
  name: string;
  modules: Added[];
  region?: boolean;
  levels?: number;
  swiftshaderLevels?: number;
}[] {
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
    { name: 'Grain: fine', modules: [{ kind: 'grain', params: { filling: 0.5 } }] },
    { name: 'Grain: colour', modules: [{ kind: 'grain', params: { mode: 'color', filling: 0.4, size: 2 } }] },
    { name: 'Grain: large (box blur)', modules: [{ kind: 'grain', params: { filling: 0.6, size: 24 } }] },
    {
      name: 'Grain: relative to the output',
      modules: [{ kind: 'grain', params: { filling: 0.6, size: 3, relativeTo: 'output' } }],
    },
    {
      name: 'Grain over a glow, zoomed in',
      modules: [
        { kind: 'grain', params: { mode: 'color', filling: 0.5 } },
        { kind: 'glow', params: glow },
      ],
      region: true,
      // Strong grain multiplies pixels several times over: the level the glow may be off
      // by too.
      levels: 6,
    },
    // Masks feathered whole: measured on the GPU on the point modules before them (the
    // first module, exposure, is what's nudged), feathered by the CPU. Those modules give
    // the CPU's bytes, not quite its floats: at a few pixels a range's table gives the
    // entry beside the CPU's, and a value may end a level off, even on SwiftShader.
    {
      name: 'Mask: blue range, feathered along edges, after a colour balance',
      modules: [
        { kind: 'exposure', params: { ev: 0.5 } },
        { kind: 'colorBalance', params: { saturation: [0.6, 0.35, 0.35] } },
        {
          kind: 'colorBalance',
          params: { brilliance: [-0.5, 0, 0] },
          mask: { parts: [range('blue', [-2, -1, 3, 4])], feather: 60 },
        },
      ],
      swiftshaderLevels: 1,
    },
    {
      name: 'Masks: two feathered, the second over the first, under a glow, zoomed in',
      modules: [
        { kind: 'exposure', params: { ev: 0.5 } },
        { kind: 'glow', params: { strength: 0.5, threshold: 0, radius: 20 } },
        {
          kind: 'colorBalance',
          params: { vibrance: 0.5 },
          mask: { parts: [range('luminance', [-4, -2, 1, 3])], feather: 20, edgeAware: false, invert: true },
        },
        {
          kind: 'colorBalance',
          params: { chroma: [0.3, 0, 0] },
          mask: { parts: [range('red', [-3, -1, 2, 4])], feather: 30 },
        },
      ],
      region: true,
      swiftshaderLevels: 1,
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
  const grain = await GpuGrain.create(diffuser.device);
  if (!equalizer || !glow || !grain) throw new Error('The shaders don’t compile');
  const pointPass = GpuPointPass.create();
  if (!pointPass) throw new Error('No WebGL 2');
  const outcomes: DetailOutcome[] = [];
  for (const c of cases()) {
    const added = c.modules.map((m, i) => ({
      id: `case-${i}`,
      label: null,
      enabled: true,
      kind: m.kind,
      params: { ...defaultModuleParams[m.kind], ...m.params } as Record<string, number>,
      ...(m.mask ? { mask: { ...mask, ...m.mask } } : {}),
    }));
    const kinds = new Set(added.map((m) => m.kind));
    const recipe = (nudge: number): string => {
      // A spatial setting nudged: the detail pass runs again for each recipe.
      const nudged = added.map((m, i) => {
        if (i) return m;
        const p = m.params;
        return {
          ...m,
          params:
            m.kind === 'glow'
              ? { ...p, strength: p.strength! * nudge }
              : m.kind === 'grain'
                ? { ...p, filling: p.filling! * nudge }
                : m.kind === 'exposure'
                  ? { ...p, ev: p.ev! * nudge }
                  : { ...p, mix: p.mix! * nudge },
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
    let masks: DetailOutcome['masks'];
    const runJobs = async (json: string) => {
      jobs.length = 0;
      masks = undefined;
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
        } else if (job.kind === 'grain') {
          const step = JSON.parse(job.gpu) as GpuGrainStep;
          const tiles = job.takeTiles();
          const values = await grain.run(step, tiles, job.takeValues());
          gpuDev.provideGrain(job.key, step.width, step.height, values);
        } else throw new Error(`a ${job.kind} job: the default recipe has no diffuse step`);
        job.free();
        job = gpuDev.nextDetailJob(json, w, h, region, true);
      }
      for (let job = gpuDev.nextMaskJob(json, w, h, region); job; job = gpuDev.nextMaskJob(json, w, h, region)) {
        jobs.push('mask');
        const measured = pointPass.measureMask(gpuDev, job);
        if (!measured) throw new Error('The GPU didn’t measure a mask');
        // The values against the CPU's (`MaskJob::measure_on_cpu`), the guide too.
        const cpu = job.measureOnCpu(gpuDev);
        const got = [...measured.values, ...measured.guide];
        masks ??= { differing: 0, values: 0, max: 0 };
        masks.values += got.length;
        for (let k = 0; k < got.length; k++) {
          const d = Math.abs(cpu[k]! - got[k]!);
          if (d > 1e-5) masks.differing++;
          masks.max = Math.max(masks.max, d);
        }
        gpuDev.provideMask(job.key, measured.values, measured.guide);
        job.free();
      }
    };
    // Each once to warm up (compiling pipelines, the geometry cached), then timed on a
    // recipe nudged (the equalizer's mix, the glow's strength, grain's filling), so the detail pass runs.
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
    const pixels = (want.length / 4) * 3;
    outcomes.push({
      name: c.name,
      jobs: [...jobs],
      differing,
      pixels,
      max,
      levels: c.levels,
      swiftshaderLevels: c.swiftshaderLevels,
      masks,
      cpuMs,
      gpuMs,
    });
  }
  cpuDev.free();
  gpuDev.free();
  return { gpu, outcomes };
};
