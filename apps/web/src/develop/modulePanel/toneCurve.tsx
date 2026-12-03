import { type RgbNorm, TONE_CURVE_MAX_OFFSET, TONE_CURVE_NODES, TONE_HISTOGRAM_RANGE } from '@rawtisserie/pipeline';
import { CurveMarks } from '../CurveEditor.tsx';
import { useModuleReads } from '../picker.ts';

/** The colour picker's marks over the tone curve (roadmap 2.7): what it reads under the pointer. Reads the sample store itself. */
export function ToneMarks({
  id,
  range,
  values,
  channel,
}: {
  id: string;
  range: readonly [number, number] | readonly number[];
  values: readonly number[];
  /** Independent curves: the channel shown. */
  channel: number | null;
}) {
  const reads = useModuleReads(id);
  if (!reads.length) return null;
  const [lo, hi] = [range[0]!, range[1]!];
  const at = (v: number) => (v - lo) / (hi - lo);
  const colors = TONE_CHANNELS.map((c) => TONE_CHANNEL_COLORS[c]);
  const marks = reads.flatMap(({ value: ev, pin }) =>
    ev.length === 1
      ? [{ at: at(ev[0]!), color: 'var(--chakra-colors-fg)', pin }]
      : channel !== null
        ? [{ at: at(ev[channel]!), color: colors[channel]!, pin }]
        : ev.map((v, k) => ({ at: at(v), color: colors[k]!, pin })),
  );
  return <CurveMarks values={values} marks={marks} />;
}

/** What an instance's section shows, which isn't part of the recipe. */
export type ToneChannel = 'red' | 'green' | 'blue';
export const TONE_CHANNELS: readonly ToneChannel[] = ['red', 'green', 'blue'];
export const TONE_CHANNEL_COLORS: Record<ToneChannel, string> = { red: '#e5484d', green: '#30a46c', blue: '#3e63dd' };

export const RGB_NORM_LABELS: Record<RgbNorm, string> = {
  none: 'None (each channel)',
  luminance: 'Luminance',
  max: 'Max RGB',
  average: 'Average RGB',
  norm: 'Norm RGB',
  power: 'Power',
};

/** A tone curve node's offset (EV) as the curve editor's 0 … 1, and back. */
export const toneToUnit = (offsets: readonly number[]) =>
  offsets.map(
    (v) => 0.5 + Math.min(TONE_CURVE_MAX_OFFSET, Math.max(-TONE_CURVE_MAX_OFFSET, v)) / (2 * TONE_CURVE_MAX_OFFSET),
  );
export const toneFromUnit = (values: readonly number[]) =>
  values.map((v) => Math.round((v - 0.5) * 2 * TONE_CURVE_MAX_OFFSET * 1000) / 1000);
/** Input exposure of tone curve node `i` with the nodes over `[lo, hi]`, EV relative to middle grey. */
export const toneNodeEv = (i: number, [lo, hi]: readonly [number, number]) =>
  lo + ((hi - lo) * i) / (TONE_CURVE_NODES - 1);
/**
 * A tone curve's input histogram over `[lo, hi]`, for `CurveEditor`: the fullest bin
 * under each sample, square-rooted so that small counts show.
 */
export function toneHistogram(bins: readonly number[], [lo, hi]: readonly [number, number]): number[] {
  const [a, b] = TONE_HISTOGRAM_RANGE;
  const n = bins.length;
  const bin = (ev: number) => Math.floor(((ev - a) / (b - a)) * n);
  const samples = 96;
  const step = (hi - lo) / samples;
  return Array.from({ length: samples + 1 }, (_, k) => {
    const ev = lo + step * k;
    let top = 0;
    for (let i = Math.max(0, bin(ev - step / 2)); i <= Math.min(n - 1, bin(ev + step / 2)); i++) {
      top = Math.max(top, bins[i]!);
    }
    return Math.sqrt(top) * 0.9;
  });
}
export const signedEv = (v: number) =>
  `${v > 0 ? '+' : v < 0 ? '−' : '±'}${Math.abs(v)
    .toFixed(2)
    .replace(/\.?0+$/, '')} EV`;
export const TONE_FLAT = toneToUnit(Array<number>(TONE_CURVE_NODES).fill(0));
