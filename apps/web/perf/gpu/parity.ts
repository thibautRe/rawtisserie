/**
 * The GPU point pass against the CPU (`perf/gpu.check.ts`): renders recipes on one photo
 * both ways, as the developer does (filmic through its table, once its settings stay),
 * and counts the bytes that differ.
 */
import init, { Developer } from '@rawtisserie/pipeline/wasm';
import { type EditParams, type ModuleInstance, defaultRecipe } from '@rawtisserie/pipeline';
import type { DisplaySpace } from '../../src/develop/displaySpace.ts';
import { GpuPointPass } from '../../src/develop/gpu/gpuPointPass.ts';

export interface Case {
  name: string;
  params: EditParams;
  width: number;
  height: number;
  region?: [number, number, number, number];
  display?: DisplaySpace;
}

export interface Outcome {
  name: string;
  refusal: string | null;
  pixels: number;
  differing: number;
  max: number;
  patched: number;
  cpuMs: number;
  gpuMs: number;
}

declare global {
  interface Window {
    parity: (
      rawUrl: string,
      golden: { name: string; recipe: unknown; size: number }[],
    ) => Promise<{
      renderer: string;
      outcomes: Outcome[];
    }>;
  }
}

/** The starting recipe with exposure `ev` EV brighter. */
function brighter(params: EditParams, ev: number): EditParams {
  const modules = params.modules.map((m) =>
    m.kind === 'exposure' ? ({ ...m, params: { ...m.params, ev: m.params.ev + ev } } as ModuleInstance) : m,
  );
  return { ...params, modules };
}

window.parity = async (rawUrl, golden) => {
  await init();
  const bytes = new Uint8Array(await (await fetch(rawUrl)).arrayBuffer());
  const dev = new Developer(bytes);
  const start = defaultRecipe(JSON.parse(dev.metadata()));
  const cases: Case[] = [
    { name: 'starting recipe', params: start, width: 1344, height: 896 },
    { name: 'starting recipe, Display P3', params: start, width: 1344, height: 896, display: 'displayP3' },
    { name: 'starting recipe, a region', params: start, width: 2688, height: 1792, region: [700, 500, 640, 480] },
    { name: 'starting recipe, +8 EV (past filmic’s table)', params: brighter(start, 8), width: 1344, height: 896 },
    ...golden.map((g) => ({
      name: `golden ${g.name}`,
      params: g.recipe as EditParams,
      width: g.size,
      height: g.size,
    })),
  ];
  const gpu = GpuPointPass.create();
  if (!gpu) throw new Error('No WebGL 2');
  const outcomes: Outcome[] = [];
  for (const c of cases) {
    dev.setDisplay(c.display ?? 'srgb');
    const json = JSON.stringify(c.params);
    const region = c.region && new Uint32Array(c.region);
    // Filmic's table is built once the same settings render a third time: what drags
    // of any other slider render with.
    let cpu: Uint8Array | null = null;
    let cpuMs = 0;
    for (let i = 0; i < 3; i++) {
      const t = performance.now();
      const img = dev.render(json, c.width, c.height, '{}', region);
      cpuMs = performance.now() - t;
      cpu = img.takeData();
      img.free();
    }
    const t = performance.now();
    const frame = gpu.render(dev, json, c.width, c.height, region);
    const gpuMs = performance.now() - t;
    if (!frame) {
      outcomes.push({
        name: c.name,
        refusal: gpu.lastRefusal ?? 'failed',
        pixels: 0,
        differing: 0,
        max: 0,
        patched: 0,
        cpuMs,
        gpuMs,
      });
      continue;
    }
    let differing = 0;
    let max = 0;
    for (let i = 0; i < frame.data.length; i += 4) {
      const d = Math.max(
        Math.abs(frame.data[i]! - cpu![i]!),
        Math.abs(frame.data[i + 1]! - cpu![i + 1]!),
        Math.abs(frame.data[i + 2]! - cpu![i + 2]!),
        Math.abs(frame.data[i + 3]! - cpu![i + 3]!),
      );
      if (d) differing++;
      max = Math.max(max, d);
    }
    const pixels = frame.width * frame.height;
    if (cpu!.length !== frame.data.length) throw new Error(`${c.name}: sizes differ`);
    outcomes.push({ name: c.name, refusal: null, pixels, differing, max, patched: frame.patched, cpuMs, gpuMs });
  }
  const gl = new OffscreenCanvas(1, 1).getContext('webgl2')!;
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const renderer = String(info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
  dev.free();
  return { renderer, outcomes };
};
