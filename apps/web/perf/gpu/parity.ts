/**
 * The GPU point pass against the CPU (`perf/gpu.check.ts`): renders recipes on one photo
 * both ways, as the developer does (filmic through its table, once its settings stay),
 * and counts the bytes that differ.
 */
import init, { Developer } from '@rawtisserie/pipeline/wasm';
import {
  BLEND_MODES,
  type EditParams,
  type Mask,
  type MaskPart,
  type MaskRange,
  RANGE_KINDS,
  type RangeKind,
  maskPart,
  type ModuleInstance,
  defaultMask,
  defaultModuleParams,
  defaultRecipe,
} from '@rawtisserie/pipeline';
import type { DisplaySpace } from '../../src/develop/displaySpace.ts';
import type { Overlays } from '../../src/develop/protocol.ts';
import { GpuPointPass } from '../../src/develop/gpu/gpuPointPass.ts';
import { sampleStep } from '../../src/develop/scopes.ts';

export interface Case {
  name: string;
  params: EditParams;
  width: number;
  height: number;
  region?: [number, number, number, number];
  display?: DisplaySpace;
  /** Filmic evaluated exactly, as while its settings change (no 3D table yet). */
  exact?: boolean;
  /** Overlays (`Overlays`) to paint over the frame: on the CPU, and by the GPU. */
  overlays?: Overlays;
}

export interface Outcome {
  name: string;
  refusal: string | null;
  pixels: number;
  differing: number;
  max: number;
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
    /** What a GPU that swaps red and blue gives: whether it rendered, is used, and its fault. */
    wrongGpu: (rawUrl: string) => Promise<{ rendered: boolean; usable: boolean; fault: string | null }>;
  }
}

/** The starting recipe with exposure `ev` EV brighter. */
function brighter(params: EditParams, ev: number): EditParams {
  const modules = params.modules.map((m) =>
    m.kind === 'exposure' ? ({ ...m, params: { ...m.params, ev: m.params.ev + ev } } as ModuleInstance) : m,
  );
  return { ...params, modules };
}

type Params<K extends ModuleInstance['kind']> = Extract<ModuleInstance, { kind: K }>['params'];

/** `params` with its instance of `kind` changed by `change` (added if there's none). */
function tweak<K extends 'colorCalibration' | 'colorBalance'>(
  params: EditParams,
  kind: K,
  change: (p: Params<K>) => Partial<Params<K>>,
): EditParams {
  const modules = params.modules.map((m) =>
    m.kind === kind ? ({ ...m, params: { ...m.params, ...change(m.params as Params<K>) } } as ModuleInstance) : m,
  );
  if (!modules.some((m) => m.kind === kind)) throw new Error(`no ${kind} in the starting recipe`);
  return { ...params, modules };
}

/** Each part of colour calibration and colour balance the shader mirrors, one at a time. */
export function mixerCases(start: EditParams): Case[] {
  const cal = (change: (p: Params<'colorCalibration'>) => Partial<Params<'colorCalibration'>>) =>
    tweak(start, 'colorCalibration', change);
  const bal = (change: (p: Params<'colorBalance'>) => Partial<Params<'colorBalance'>>) =>
    tweak(start, 'colorBalance', change);
  const balanced = bal((p) => ({
    hueShift: 25,
    vibrance: 0.4,
    chroma: [0.3, -0.2, 0.5],
    shadows: { ...p.shadows, temperature: 4500, green: [0.2, 0.8, 0], logMix: 1 },
    midtones: { ...p.midtones, red: [1.2, -0.2, 0], logMix: 0.5 },
    highlights: { ...p.highlights, temperature: 8000, blue: [0, 0.1, 0.9], logMix: 0 },
    strength: 0.6,
  }));
  const all = tweak(balanced, 'colorCalibration', () => ({
    red: [1.3, -0.3, 0],
    blue: [0, -0.1, 1.1],
    logMix: 0.7,
    gamut: 2,
    colorfulness: [0.2, 0, -0.1],
  }));
  const cases: [string, EditParams][] = [
    ['calibration, log mix', cal(() => ({ red: [1.3, -0.3, 0], green: [0.1, 0.9, 0], logMix: 1 }))],
    ['calibration, linear mix', cal(() => ({ red: [1.3, -0.3, 0], logMix: 0 }))],
    ['calibration, gamut table', cal(() => ({ gamut: 3 }))],
    ['calibration, no gamut compression', cal(() => ({ gamut: 0 }))],
    ['calibration, grey', cal(() => ({ grey: [0.3, 0.6, 0.1] }))],
    [
      'calibration, colourfulness and brightness',
      cal(() => ({ colorfulness: [0.2, 0, -0.1], brightness: [0, 0.1, 0] })),
    ],
    ['calibration, not clipping', cal(() => ({ clip: false, gamut: 2 }))],
    ['colour balance, a linear mixer', bal((p) => ({ midtones: { ...p.midtones, red: [1.2, -0.2, 0], logMix: 0 } }))],
    ['colour balance, log mixers', bal((p) => ({ shadows: { ...p.shadows, green: [0.2, 0.8, 0], logMix: 1 } }))],
    ['colour balance, a temperature', bal((p) => ({ highlights: { ...p.highlights, temperature: 4000 } }))],
    [
      'colour balance, hue, chroma and vibrance',
      bal(() => ({ hueShift: 40, chroma: [0.4, -0.3, 0.2], vibrance: -0.5 })),
    ],
    ['colour balance, strength', bal(() => ({ strength: 1.6, saturation: [0.3, 0.2, -0.2] }))],
    [
      'colour balance, mixers alone',
      bal((p) => ({ saturation: [0, 0, 0], brilliance: [0, 0, 0], shadows: { ...p.shadows, temperature: 3500 } })),
    ],
    ['calibration and colour balance, everything', all],
    ['calibration and colour balance, everything, +4 EV', brighter(all, 4)],
  ];
  return cases.map(([name, params]) => ({ name, params, width: 1344, height: 896 }));
}

/** `params` with an enabled instance of `kind` set by `change`: its first, or a new one. */
function withModule<K extends 'colorPrimaries' | 'toneCurve'>(
  params: EditParams,
  kind: K,
  change: (p: Params<K>) => Partial<Params<K>>,
): EditParams {
  const at = params.modules.findIndex((m) => m.kind === kind);
  const base = (at >= 0 ? params.modules[at]!.params : structuredClone(defaultModuleParams[kind])) as Params<K>;
  const module = {
    id: `gpu-${kind}`,
    label: null,
    ...params.modules[at],
    enabled: true,
    kind,
    params: { ...base, ...change(base) },
  } as unknown as ModuleInstance;
  const modules = at >= 0 ? params.modules.with(at, module) : [...params.modules, module];
  return { ...params, modules };
}

/** A mask's settings, with its ranges as fields: they become intersected parts, after `parts`. */
type MaskSpec = Partial<Mask> & Partial<Record<RangeKind, MaskRange>>;

function toMask(spec: MaskSpec): Mask {
  const { parts = [], ...rest } = spec;
  const ranges: MaskPart[] = RANGE_KINDS.flatMap((kind) => {
    const range = spec[kind];
    return range ? [maskPart({ kind, range })] : [];
  });
  const settings = Object.fromEntries(Object.entries(rest).filter(([k]) => !RANGE_KINDS.includes(k as RangeKind)));
  return { ...structuredClone(defaultMask), ...settings, parts: [...parts, ...ranges] };
}

/** `params` with a mask on its instance `id`, or on a new exposure of +1 EV without `id`. */
function masked(params: EditParams, mask: MaskSpec, id?: string): EditParams {
  const full = toMask(mask);
  if (id === undefined) {
    const exposure = {
      id: `gpu-masked-${params.modules.length}`,
      label: null,
      enabled: true,
      kind: 'exposure',
      params: { ...structuredClone(defaultModuleParams.exposure), ev: 1 },
      mask: full,
    } as unknown as ModuleInstance;
    return { ...params, modules: [...params.modules, exposure] };
  }
  if (!params.modules.some((m) => m.id === id)) throw new Error(`no instance ${id}`);
  return { ...params, modules: params.modules.map((m) => (m.id === id ? { ...m, mask: full } : m)) };
}

/** Each part of a mask the shader mirrors, every blend mode, and masks on each kind. */
function maskCases(start: EditParams): Case[] {
  const size = { width: 1344, height: 896 };
  const idOf = (kind: ModuleInstance['kind'], p: EditParams) => p.modules.find((m) => m.kind === kind)!.id;
  const primaries = withModule(start, 'colorPrimaries', (p) => ({
    colors: p.colors.map((c, i) => (i === 0 ? { ...c, hue: 20, saturation: 30 } : c)),
  }));
  const curve = withModule(start, 'toneCurve', () => ({
    rgb: [0.3, 0.1, -0.2, 0, 0.4, 0, -0.3, 0.2, -0.5],
    preserveDetail: false,
  }));
  const cases: Case[] = [
    { name: 'mask: luminance', params: masked(start, { luminance: [-5, -2, 0.5, 3] }), ...size },
    {
      name: 'mask: red, green and blue',
      params: masked(start, { red: [-6, -3, 1, 4], green: [-4, -1, 2, 5], blue: [-8, -5, 0, 2] }),
      ...size,
    },
    { name: 'mask: saturation', params: masked(start, { saturation: [0.05, 0.2, 0.6, 1.5] }), ...size },
    { name: 'mask: hue', params: masked(start, { hue: [300, 20, 60, 110] }), ...size },
    {
      name: 'mask: every range, inverted, at 60 %',
      params: masked(start, {
        luminance: [-6, -3, 1, 4],
        saturation: [0, 0.1, 0.8, 2],
        hue: [180, 220, 280, 330],
        green: [-5, -2, 2, 5],
        invert: true,
        opacity: 0.6,
      }),
      ...size,
    },
    { name: 'mask: feathered whole', params: masked(start, { luminance: [-4, -1, 1, 4], feather: 30 }), ...size },
    {
      name: 'mask: parts inverted and faded',
      params: masked(start, {
        parts: [
          { ...maskPart({ kind: 'luminance', range: [-5, -2, 0.5, 3] }), invert: true, opacity: 0.7 },
          { ...maskPart({ kind: 'red', range: [-6, -3, 1, 4] }), opacity: 0.5 },
          maskPart({ kind: 'hue', range: [300, 20, 60, 110] }),
        ],
      }),
      ...size,
    },
    {
      name: 'mask: ranges united, measured whole',
      params: masked(start, {
        parts: [
          maskPart({ kind: 'luminance', range: [-5, -2, 0.5, 3] }),
          maskPart({ kind: 'saturation', range: [0.05, 0.2, 0.6, 1.5] }, 'union'),
        ],
      }),
      ...size,
    },
    {
      name: 'mask: two exposures, one inverted',
      params: masked(masked(start, { luminance: [-3, -1, 1, 3] }), { luminance: [-3, -1, 1, 3], invert: true }),
      ...size,
    },
    {
      name: 'mask: on colour calibration',
      params: masked(start, { hue: [20, 40, 80, 120] }, idOf('colorCalibration', start)),
      ...size,
    },
    {
      name: 'mask: on colour balance, multiply',
      params: masked(
        start,
        { luminance: [-2, 0, 2, 4], blend: 'multiply', blendFulcrum: 1 },
        idOf('colorBalance', start),
      ),
      ...size,
    },
    {
      name: 'mask: on colour primaries',
      params: masked(primaries, { saturation: [0.1, 0.3, 1, 2] }, idOf('colorPrimaries', primaries)),
      ...size,
    },
    {
      name: 'mask: on the tone curve, a region',
      params: masked(curve, { luminance: [-6, -2, 0, 3] }, idOf('toneCurve', curve)),
      width: 2688,
      height: 1792,
      region: [700, 500, 640, 480],
    },
  ];
  for (const blend of BLEND_MODES) {
    cases.push({
      name: `mask: blend ${blend}`,
      params: masked(start, { luminance: [-7, -3, 1, 5], opacity: 0.8, blend, blendFulcrum: -0.5 }),
      ...size,
    });
  }
  return cases;
}

/** The tone curve preserving detail (its mask's statistics as planes), each norm. */
function tonePlaneCases(start: EditParams): Case[] {
  const size = { width: 1344, height: 896 };
  const curve = (change: Partial<Params<'toneCurve'>>) =>
    withModule(start, 'toneCurve', () => ({
      rgb: [0.4, 0.3, 0.1, -0.1, 0, 0, -0.2, -0.3, -0.4],
      preserveDetail: true,
      ...change,
    }));
  return [
    { name: 'tone planes: luminance', params: curve({ preserveColors: 'luminance' }), ...size },
    { name: 'tone planes: max', params: curve({ preserveColors: 'max' }), ...size },
    {
      name: 'tone planes: power, sharp edges',
      params: curve({ preserveColors: 'power', edgeRefinement: 0.9 }),
      ...size,
    },
    { name: 'tone planes: smooth, half strength', params: curve({ smoothing: 0.08, strength: 0.5 }), ...size },
    {
      name: 'tone planes: masked, a region',
      params: masked(curve({}), { luminance: [-6, -2, 1, 4] }, 'gpu-toneCurve'),
      width: 2688,
      height: 1792,
      region: [700, 500, 640, 480],
    },
  ];
}

/**
 * Many instances: three colour balances, two colour primaries and two tone curves, masks
 * on some. One table texture each would need more samplers than Metal allows (16).
 */
function manyInstancesCase(start: EditParams, everything: EditParams): Case {
  const copy = (m: ModuleInstance, n: number, change: (p: never) => object, mask?: MaskSpec) =>
    ({
      ...m,
      id: `${m.id}-copy-${n}`,
      params: { ...m.params, ...change(m.params as never) },
      ...(mask ? { mask: toMask(mask) } : {}),
    }) as ModuleInstance;
  const of = (kind: ModuleInstance['kind']) => everything.modules.find((m) => m.kind === kind)!;
  const extra = [
    copy(of('colorBalance'), 1, () => ({ hueShift: -20, vibrance: 0.2 }), { hue: [200, 220, 260, 300] }),
    copy(of('colorBalance'), 2, () => ({ chroma: [0.2, 0.1, -0.3] }), { luminance: [-6, -3, 0, 2], blend: 'overlay' }),
    copy(of('colorPrimaries'), 1, (p: { colors: { hue: number }[] }) => ({
      colors: p.colors.map((c, i) => (i === 3 ? { ...c, hue: -25 } : c)),
    })),
    copy(of('toneCurve'), 1, () => ({ rgb: [0, 0.1, 0.2, 0.1, 0, -0.1, -0.2, -0.1, 0], preserveDetail: true })),
  ];
  return {
    name: 'many instances',
    params: masked({ ...everything, modules: [...everything.modules, ...extra] }, { saturation: [0, 0.1, 0.5, 1] }),
    width: 1344,
    height: 896,
  };
}

/** A 17³ `.cube` (16-bit nodes once read), warming highlights and cooling shadows. */
function cube(): string {
  const n = 17;
  const lines = [`LUT_3D_SIZE ${n}`];
  for (let b = 0; b < n; b++)
    for (let g = 0; g < n; g++)
      for (let r = 0; r < n; r++) {
        const [x, y, z] = [r / (n - 1), g / (n - 1), b / (n - 1)];
        const l = (x + y + z) / 3;
        const v = [x + 0.08 * l * (1 - x), y + 0.02 * (l - 0.5), z * (0.85 + 0.25 * (1 - l))];
        lines.push(v.map((c) => Math.min(Math.max(c, 0), 1).toFixed(6)).join(' '));
      }
  return lines.join('\n') + '\n';
}

/** Creative LUTs: `luts` are ids the developer has, the first two built in, then `cube()`. */
function lutCases(start: EditParams, luts: string[]): Case[] {
  const size = { width: 1344, height: 896 };
  const [vivid, sunlit, warm] = luts as [string, string, string];
  let n = 0;
  const lut = (id: string, change: Record<string, unknown> = {}, mask?: MaskSpec): ModuleInstance =>
    ({
      id: `gpu-lut-${n++}`,
      label: null,
      enabled: true,
      kind: 'lut',
      params: { lut: { id, name: 'test' }, interpolation: 'tetrahedral', strength: 1, ...change },
      ...(mask && { mask: toMask(mask) }),
    }) as unknown as ModuleInstance;
  const withLuts = (...instances: ModuleInstance[]): EditParams => ({
    ...start,
    modules: [...start.modules, ...instances],
  });
  const withoutFilmic = (p: EditParams): EditParams => ({
    ...p,
    modules: p.modules.map((m) => (m.kind === 'filmic' ? { ...m, enabled: false } : m)),
  });
  const one = withLuts(lut(vivid));
  const masked = withLuts(lut(vivid, {}, { luminance: [-6, -3, 0, 3] }), lut(sunlit, { strength: 0.7 }));
  return [
    { name: 'LUT, baked into filmic’s table', params: one, ...size },
    { name: 'LUT, Display P3', params: one, display: 'displayP3', ...size },
    { name: 'LUT, filmic exactly', params: one, exact: true, ...size },
    {
      name: 'LUT, 16-bit, trilinear at 60 %',
      params: withLuts(lut(warm, { interpolation: 'trilinear', strength: 0.6 })),
      ...size,
    },
    { name: 'LUT, 16-bit, pyramid', params: withLuts(lut(warm, { interpolation: 'pyramid' })), ...size },
    { name: 'LUT, masked by luminance, then another', params: masked, ...size },
    { name: 'LUT, masked by luminance, Display P3', params: masked, display: 'displayP3', ...size },
    {
      name: 'LUT, at 50 % opacity in overlay mode, baked, then one masked',
      params: withLuts(lut(sunlit, {}, { opacity: 0.5, blend: 'overlay' }), lut(warm, {}, { hue: [20, 40, 80, 120] })),
      ...size,
    },
    {
      name: 'LUT, masked feathered whole (a plane)',
      params: withLuts(lut(vivid, {}, { luminance: [-5, -2, 1, 4], feather: 30 })),
      ...size,
    },
    { name: 'LUT, without filmic', params: withoutFilmic(masked), ...size },
    { name: 'LUT, a region', params: masked, width: 2688, height: 1792, region: [700, 500, 640, 480] },
  ];
}

/** RGBA8 of a bitmap, drawn into a canvas of its space. */
function bitmapBytes(bitmap: ImageBitmap, space: DisplaySpace): Uint8Array {
  const colorSpace = space === 'displayP3' ? 'display-p3' : 'srgb';
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = canvas.getContext('2d', { colorSpace })!;
  ctx.drawImage(bitmap, 0, 0);
  const data = ctx.getImageData(0, 0, bitmap.width, bitmap.height, { colorSpace }).data;
  return new Uint8Array(data.buffer, data.byteOffset, data.length);
}

/** Clipping indicators, painted only into the presented bitmap. */
function clippingCases(start: EditParams): Case[] {
  const size = { width: 1344, height: 896 };
  const bright = brighter(start, 2);
  const display = (mode: 'anyChannel' | 'luminance' | 'saturation') => ({ mode });
  return [
    { name: 'clipping: any channel, solid', params: bright, overlays: { display: display('anyChannel') }, ...size },
    {
      name: 'clipping: luminance, stripes',
      params: bright,
      overlays: { display: display('luminance'), stripes: 6 },
      ...size,
    },
    {
      name: 'clipping: saturation, stripes',
      params: bright,
      overlays: { display: display('saturation'), stripes: 6 },
      ...size,
    },
    { name: 'clipping: sensor', params: brighter(start, 3), overlays: { sensor: true, stripes: 0 }, ...size },
    {
      name: 'clipping: display and sensor, fractional stripes, Display P3',
      params: bright,
      overlays: { display: display('anyChannel'), sensor: true, stripes: 5.3 },
      display: 'displayP3',
      ...size,
    },
    {
      name: 'clipping: display and sensor, a region',
      params: bright,
      overlays: { display: display('anyChannel'), sensor: true, stripes: 7 },
      width: 2688,
      height: 1792,
      region: [700, 500, 640, 480],
    },
    {
      name: 'clipping: with a mask overlay',
      params: masked(bright, { luminance: [-5, -2, 1, 4] }),
      overlays: { display: display('anyChannel'), stripes: 4, mask: 'gpu-masked-' + bright.modules.length },
      ...size,
    },
  ];
}

/** Every overlay that reads an instance's input, painted by the GPU over its frame. */
function overlayCases(start: EditParams): Case[] {
  const size = { width: 1344, height: 896 };
  const balance = start.modules.find((m) => m.kind === 'colorBalance')!.id;
  const withMask = masked(
    start,
    { luminance: [-5, -2, 1, 4], saturation: [0.02, 0.1, 0.8, 1.5], hue: [10, 40, 90, 140], opacity: 0.8 },
    balance,
  );
  const curve = (change: Partial<Params<'toneCurve'>>) =>
    withModule(withMask, 'toneCurve', () => ({
      rgb: [0.4, 0.3, 0.1, -0.1, 0, 0, -0.2, -0.3, -0.4],
      red: [0, 0.2, 0, 0, 0.3, 0, 0, 0, 0],
      ...change,
    }));
  const parts = ['luminance', 'saturation', 'hue', 'red', 'green', 'blue'] as const;
  const cases: Case[] = [
    { name: 'overlay: mask', params: withMask, overlays: { mask: balance }, ...size },
    {
      name: 'overlay: the mask without its ranges',
      params: masked(start, { opacity: 1 }, balance),
      overlays: { mask: balance },
      ...size,
    },
    ...parts.map((part) => ({
      name: `overlay: mask ${part} alone`,
      params: withMask,
      overlays: { mask: balance, maskView: { part, values: false } },
      ...size,
    })),
    {
      name: 'overlay: the second luminance part alone',
      params: masked(
        start,
        {
          parts: [
            maskPart({ kind: 'luminance', range: [-5, -2, 1, 4] }),
            { ...maskPart({ kind: 'luminance', range: [-8, -6, -3, -1] }), invert: true },
          ],
        },
        balance,
      ),
      overlays: { mask: balance, maskView: { part: 'luminance', values: false, index: 1 } },
      ...size,
    },
    ...parts.map((part) => ({
      name: `overlay: ${part} values`,
      params: withMask,
      overlays: { mask: balance, maskView: { part, values: true } },
      ...size,
    })),
    ...[0, 1, 2].map((range) => ({
      name: `overlay: colour balance range ${range}`,
      params: withMask,
      overlays: { toneRange: { id: balance, range } },
      ...size,
    })),
  ];
  const curves: [string, Partial<Params<'toneCurve'>>][] = [
    ['linked', { channels: 'linked', preserveColors: 'none', preserveDetail: false }],
    ['a norm', { channels: 'linked', preserveColors: 'power', preserveDetail: false }],
    ['independent', { channels: 'independent', preserveDetail: false }],
    ['preserving detail', { preserveDetail: true }],
  ];
  for (const [name, change] of curves) {
    const params = curve(change);
    cases.push({
      name: `overlay: tone curve ${name}`,
      params,
      overlays: { toneCurve: { id: 'gpu-toneCurve', channel: 1, node: 4 } },
      ...size,
    });
  }
  cases.push({
    name: 'overlay: tone curve, a region',
    params: curve({ preserveDetail: true }),
    overlays: { toneCurve: { id: 'gpu-toneCurve', channel: 0, node: null } },
    width: 2688,
    height: 1792,
    region: [700, 500, 640, 480],
  });
  return cases;
}

/** `params` with filmic's contrast a little different (another filmic stage). */
export function nudged(params: EditParams): EditParams {
  const modules = params.modules.map((m) =>
    m.kind === 'filmic' ? ({ ...m, params: { ...m.params, contrast: m.params.contrast + 0.01 } } as ModuleInstance) : m,
  );
  return { ...params, modules };
}

/** `params` with filmic changed by `change`. */
function withFilmic(params: EditParams, change: Partial<Params<'filmic'>>): EditParams {
  const modules = params.modules.map((m) =>
    m.kind === 'filmic' ? ({ ...m, params: { ...m.params, ...change } } as ModuleInstance) : m,
  );
  return { ...params, modules };
}

/** Filmic exactly (its drags), and the output without it. */
function filmicCases(start: EditParams, everything: EditParams): Case[] {
  const size = { width: 1344, height: 896 };
  const noFilmic = { ...start, modules: start.modules.filter((m) => m.kind !== 'filmic') };
  return [
    { name: 'filmic exactly', params: start, exact: true, ...size },
    { name: 'filmic exactly, Display P3', params: start, exact: true, display: 'displayP3', ...size },
    { name: 'filmic exactly, +5 EV', params: brighter(start, 5), exact: true, ...size },
    { name: 'filmic exactly, −4 EV', params: brighter(start, -4), exact: true, ...size },
    {
      name: 'filmic exactly, contrast, toe, shoulder, bleach and hue preservation',
      params: withFilmic(start, { contrast: 1.6, toe: 0.3, shoulder: 0.6, bleach: 'high', huePreservation: -40 }),
      exact: true,
      ...size,
    },
    { name: 'filmic exactly, after everything', params: everything, exact: true, ...size },
    {
      name: 'filmic exactly, a region',
      params: start,
      exact: true,
      width: 2688,
      height: 1792,
      region: [700, 500, 640, 480],
    },
    { name: 'without filmic', params: noFilmic, ...size },
    { name: 'without filmic, Display P3', params: noFilmic, display: 'displayP3', ...size },
  ];
}

/** Colour primaries and the tone curve, each way they run. */
export function curveCases(start: EditParams, all: EditParams): Case[] {
  const primaries = (change: (p: Params<'colorPrimaries'>) => Partial<Params<'colorPrimaries'>>) =>
    withModule(start, 'colorPrimaries', change);
  const edited = (p: Params<'colorPrimaries'>) => ({
    colors: p.colors.map((c, i) =>
      i === 0
        ? { ...c, hue: 20, saturation: 30 }
        : i === 2
          ? { ...c, saturation: -40, brightness: 0.1 }
          : i === 4
            ? { ...c, contrast: 60 }
            : c,
    ),
  });
  const curve = (change: Partial<Params<'toneCurve'>>) =>
    withModule(start, 'toneCurve', () => ({
      rgb: [0.3, 0.1, -0.2, 0, 0.4, 0, -0.3, 0.2, -0.5],
      red: [0, 0.2, 0, 0, 0.3, 0, 0, 0, 0],
      green: [0, 0, 0, -0.2, 0, 0, 0.1, 0, 0],
      blue: [0.2, 0, 0, 0, 0, -0.3, 0, 0, 0.4],
      preserveDetail: false,
      ...change,
    }));
  const everything = withModule(withModule(all, 'colorPrimaries', edited), 'toneCurve', () => ({
    rgb: [0, 0.2, 0, -0.1, 0.3, 0, 0, -0.2, 0],
    preserveColors: 'power' as const,
    preserveDetail: false,
  }));
  const cases: [string, EditParams][] = [
    ['colour primaries', primaries(edited)],
    ['colour primaries, white level −2 EV (past the cube)', primaries((p) => ({ ...edited(p), whiteLevel: -2 }))],
    [
      'colour primaries, hue contrast and neutral protection',
      primaries((p) => ({ colors: p.colors.map((c) => ({ ...c, contrast: -40 })), neutralProtection: 0.3 })),
    ],
    ['tone curve, linked at the luminance', curve({ channels: 'linked', preserveColors: 'luminance' })],
    ['tone curve, linked at the max', curve({ channels: 'linked', preserveColors: 'max' })],
    ['tone curve, linked at the average', curve({ channels: 'linked', preserveColors: 'average' })],
    ['tone curve, linked at the norm', curve({ channels: 'linked', preserveColors: 'norm' })],
    ['tone curve, linked at the power norm', curve({ channels: 'linked', preserveColors: 'power' })],
    ['tone curve, linked on each channel', curve({ channels: 'linked', preserveColors: 'none' })],
    ['tone curve, a curve per channel', curve({ channels: 'independent', strength: 1.5 })],
    ['tone curve and colour primaries, everything', everything],
    ['tone curve and colour primaries, everything, +4 EV', brighter(everything, 4)],
  ];
  return cases.map(([name, params]) => ({ name, params, width: 1344, height: 896 }));
}

const SYNTHETIC_SIZE = 512;

/**
 * Linear RGB over 22 stops (2⁻¹⁴ … 2⁸), a few negative channels, and greys, pairs of
 * equal channels and zeros: what clipped highlights and black borders make.
 */
const SYNTHETIC = (() => {
  let seed = 1;
  const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const pixels = new Float32Array(SYNTHETIC_SIZE * SYNTHETIC_SIZE * 3);
  for (let i = 0; i < pixels.length; i += 3) {
    const px = [0, 1, 2].map(() => {
      const v = 2 ** (random() * 22 - 14);
      return random() < 0.03 ? -0.1 * v : v;
    });
    const shape = Math.floor(random() * 6);
    if (shape === 0) px[1] = px[2] = px[0]!;
    else if (shape === 1) px[1] = px[0]!;
    else if (shape === 2) px[2] = px[1]!;
    else if (shape === 3) px[Math.floor(random() * 3)] = 0;
    pixels.set(px, i);
  }
  return pixels;
})();

/** How many RGBA8 pixels differ, and by how much at most. */
function compare(got: Uint8Array, want: Uint8Array) {
  if (got.length !== want.length) throw new Error('sizes differ');
  let differing = 0;
  let max = 0;
  for (let i = 0; i < got.length; i += 4) {
    let d = 0;
    for (let k = 0; k < 4; k++) d = Math.max(d, Math.abs(got[i + k]! - want[i + k]!));
    if (d) differing++;
    max = Math.max(max, d);
  }
  return { pixels: got.length / 4, differing, max };
}

window.parity = async (rawUrl, golden) => {
  await init();
  const bytes = new Uint8Array(await (await fetch(rawUrl)).arrayBuffer());
  const dev = new Developer(bytes);
  const start = defaultRecipe(JSON.parse(dev.metadata()));
  const luts = [
    ...(await Promise.all(
      [
        '4d39476280268f3fad4722247aa9b1852d37f28a14f3d1ca173ba4968f26843a',
        '25ebaf427c7fbc693954d910a7e28e1a7c70976f5521d26cfd7c6f325d86307d',
      ].map(async (id) => {
        const url = new URL(`../../../../packages/pipeline/luts/${id}.clut`, import.meta.url);
        return dev.loadLut(new Uint8Array(await (await fetch(url)).arrayBuffer()));
      }),
    )),
    dev.loadLut(new TextEncoder().encode(cube())),
  ];
  const cases: Case[] = [
    { name: 'starting recipe', params: start, width: 1344, height: 896 },
    { name: 'starting recipe, Display P3', params: start, width: 1344, height: 896, display: 'displayP3' },
    { name: 'starting recipe, a region', params: start, width: 2688, height: 1792, region: [700, 500, 640, 480] },
    { name: 'starting recipe, +8 EV (past filmic’s table)', params: brighter(start, 8), width: 1344, height: 896 },
    ...mixerCases(start),
    ...curveCases(start, mixerCases(start).find((c) => c.name.endsWith('everything'))!.params),
    ...maskCases(start),
    ...tonePlaneCases(start),
    ...overlayCases(start),
    ...lutCases(start, luts),
    ...clippingCases(start),
    manyInstancesCase(
      start,
      curveCases(start, mixerCases(start).find((c) => c.name.endsWith('everything'))!.params).find((c) =>
        c.name.endsWith('everything'),
      )!.params,
    ),
    ...filmicCases(
      start,
      curveCases(start, mixerCases(start).find((c) => c.name.endsWith('everything'))!.params).find((c) =>
        c.name.endsWith('everything'),
      )!.params,
    ),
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
    // The developer builds filmic's table once the same settings come a second time
    // (they may have come with the case before): a render of other settings first keeps
    // filmic exact, on the CPU and then on the GPU.
    const reset = () => dev.render(JSON.stringify(nudged(c.params)), c.width, c.height, '{}', region).free();
    if (c.exact) reset();
    const overlays = c.overlays && JSON.stringify(c.overlays);
    for (let i = 0; i < (c.exact ? 1 : 3); i++) {
      const t = performance.now();
      const img = dev.render(json, c.width, c.height, overlays ?? '{}', region);
      cpuMs = performance.now() - t;
      cpu = img.takeData();
      img.free();
    }
    if (c.exact) reset();
    // Drawn into a bitmap as the developer shows it, clipping and all, read back here
    // through a canvas in its space.
    const clips = !!(c.overlays?.display || c.overlays?.sensor);
    const space = c.display ?? 'srgb';
    const shown = gpu.render(dev, json, c.width, c.height, region, overlays, {
      space,
      clipping: clips ? overlays : undefined,
      scope: true,
    });
    if (!shown?.bitmap) {
      outcomes.push({
        name: `${c.name} (presented)`,
        refusal: gpu.lastRefusal ?? 'failed',
        pixels: 0,
        differing: 0,
        max: 0,
        cpuMs,
        gpuMs: 0,
      });
      continue;
    }
    outcomes.push({
      name: `${c.name} (presented)`,
      refusal: null,
      ...compare(bitmapBytes(shown.bitmap, space), cpu!),
      cpuMs,
      gpuMs: 0,
    });
    if (!overlays && shown.samples) {
      const { data, width } = shown.samples;
      const step = sampleStep(shown.width, shown.height);
      const want = new Uint8Array(data.length);
      for (let i = 0; i < data.length / 4; i++) {
        const [x, y] = [(i % width) * step, Math.floor(i / width) * step];
        want.set(cpu!.subarray((y * shown.width + x) * 4, (y * shown.width + x) * 4 + 4), i * 4);
      }
      outcomes.push({ name: `${c.name} (scope samples)`, refusal: null, ...compare(data, want), cpuMs, gpuMs: 0 });
    }
    // Clipping is painted only into the bitmap.
    if (clips) continue;
    if (c.exact) reset();
    const t = performance.now();
    const frame = gpu.render(dev, json, c.width, c.height, region, overlays);
    const gpuMs = performance.now() - t;
    if (!frame || (overlays && !frame.overlaid)) {
      outcomes.push({
        name: c.name,
        refusal: frame ? 'the overlay on the CPU' : (gpu.lastRefusal ?? 'failed'),
        pixels: 0,
        differing: 0,
        max: 0,
        cpuMs,
        gpuMs,
      });
      continue;
    }
    outcomes.push({ name: c.name, refusal: null, ...compare(frame.data!, cpu!), cpuMs, gpuMs });
    // Overlays aren't in the pass's own render.
    if (overlays) continue;

    // The same pass on synthetic pixels, which reach what photos rarely do (the gamut's
    // edges, greys, zeros, negatives): a constant off in its last bit showed only there.
    if (c.exact) reset();
    const pass = dev.gpuPass(json);
    try {
      const t = performance.now();
      const got = gpu.renderPixels(pass, SYNTHETIC, SYNTHETIC_SIZE, SYNTHETIC_SIZE);
      const gpuMs = performance.now() - t;
      const t2 = performance.now();
      const want = pass.renderOnCpu(SYNTHETIC, SYNTHETIC_SIZE);
      const cpuMs = performance.now() - t2;
      if (!got) throw new Error(`${c.name}: the GPU couldn't render synthetic pixels`);
      outcomes.push({ name: `${c.name} (synthetic)`, refusal: null, ...compare(got, want), cpuMs, gpuMs });
    } finally {
      pass.free();
    }
  }
  if (gpu.fault) throw new Error(gpu.fault);
  const gl = new OffscreenCanvas(1, 1).getContext('webgl2')!;
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const renderer = String(info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
  dev.free();
  return { renderer, outcomes };
};

window.wrongGpu = async (rawUrl) => {
  await init();
  const dev = new Developer(new Uint8Array(await (await fetch(rawUrl)).arrayBuffer()));
  const params = JSON.stringify(defaultRecipe(JSON.parse(dev.metadata())));
  const proto = WebGL2RenderingContext.prototype;
  // eslint-disable-next-line @typescript-eslint/unbound-method -- called on the context below
  const { shaderSource } = proto;
  proto.shaderSource = function (shader, source) {
    shaderSource.call(this, shader, source.replace('outColor = o_output(c);', 'outColor = o_output(c).bgra;'));
  };
  try {
    const gpu = GpuPointPass.create()!;
    const rendered = !!gpu.render(dev, params, 300, 200);
    return { rendered, usable: gpu.usable, fault: gpu.fault };
  } finally {
    proto.shaderSource = shaderSource;
    dev.free();
  }
};
