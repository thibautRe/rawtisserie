/**
 * Whether this GPU renders the point pass right: a few known pixels through a recipe's own
 * pass, on the GPU and on the CPU (`GpuPass.renderOnCpu`), before a frame of it is shown.
 * `perf/gpu.check.ts` requires the CPU's bytes on the GPUs we have; a driver we don't may
 * compile the same shader to other colours without any error (an AMD R9 200 through
 * Direct3D 11 showed photos pink). `GpuPointPass.render` then leaves the GPU for good.
 */
import type { Description, TableRef } from './description.ts';
import { programKey } from './shader.ts';

export const CHECK_WIDTH = 64;
export const CHECK_HEIGHT = 16;

/** Levels a channel may be off by: GPUs that fuse multiply-adds are one or two off. */
const MAX_LEVELS = 6;
/** The share of pixels that may be further off (one on the edge of a hue or a table). */
const MAX_SHARE = 0.02;

/**
 * What's checked: linear RGB from deep shadows to highlights (2⁻⁸ … 2³), a quarter of it
 * greys, the rest of any hue. The same everywhere, so that reports can be compared.
 */
export const CHECK_PIXELS = (() => {
  let seed = 7;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const pixels = new Float32Array(CHECK_WIDTH * CHECK_HEIGHT * 3);
  for (let i = 0; i < pixels.length; i += 3) {
    const light = 2 ** (random() * 11 - 8);
    const spread = i % 4 === 0 ? 0 : 3;
    for (let c = 0; c < 3; c++) pixels[i + c] = light * 2 ** (-spread * random());
  }
  return pixels;
})();

/** Numbers that choose a branch of the shader, kept as they are in `checkKey`. */
const SWITCHES = new Set(['compression', 'mode', 'norm', 'interpolation', 'baked']);
/** A mask's tables: there (an offset) or not (-1). */
const OFFSETS = new Set(['luminance', 'hue']);

const isTable = (v: unknown): v is TableRef => !!v && typeof v === 'object' && 'name' in v && 'key' in v;

/**
 * The program and the branches of it that a pass takes, without its values: a slider's
 * drag keeps it, so that a pass is checked once, not every frame.
 */
export function checkKey(d: Description): string {
  const branches = JSON.stringify(d, (key, v: unknown) => {
    if (isTable(v)) return 1;
    if (key === 'channels' && Array.isArray(v)) return v.map((at) => (at < 0 ? 'none' : 'some'));
    if (typeof v !== 'number' || SWITCHES.has(key)) return v;
    return OFFSETS.has(key) && v < 0 ? -1 : 0;
  });
  return `${programKey(d)} ${branches}`;
}

/** What's wrong with the GPU's `got` (RGBA8 of `CHECK_PIXELS`), or null: `want` is the CPU's. */
export function gpuFault(d: Description, got: Uint8Array, want: Uint8Array): string | null {
  const pixels = CHECK_WIDTH * CHECK_HEIGHT;
  const off = Array.from({ length: pixels }, (_, i) => {
    const by = [0, 1, 2].map((c) => Math.abs(got[4 * i + c]! - want[4 * i + c]!));
    return { i, by: Math.max(...by) };
  }).filter((p) => p.by > MAX_LEVELS);
  if (off.length <= pixels * MAX_SHARE) return null;
  off.sort((a, b) => b.by - a.by);
  const rgb = (bytes: Uint8Array, i: number) => Array.from(bytes.subarray(4 * i, 4 * i + 3)).join(',');
  const worst = off.slice(0, 3).map(({ i }) => {
    const input = Array.from(CHECK_PIXELS.subarray(3 * i, 3 * i + 3), (v) => v.toPrecision(3)).join(',');
    return `${input} → ${rgb(got, i)} for ${rgb(want, i)}`;
  });
  return `${off.length} of ${pixels} pixels wrong, by up to ${off[0]!.by} levels (${programKey(d)}): ${worst.join('; ')}`;
}
