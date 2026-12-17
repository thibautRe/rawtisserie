import { HStack, Stack, Text } from '@chakra-ui/react';
import { TONE_RANGES, type ToneRange, toneRangeWeights, type ModuleParams, PRESET_GROUPS } from '@rawtisserie/pipeline';
import { memo } from 'react';
import { useModuleReads } from '../picker.ts';
import { BALANCE_PAGES, type BalancePage } from '../panelCatalog.ts';

type Balance = ModuleParams['colorBalance'];

export const BALANCE_PAGE_TITLES: Record<BalancePage, string> = {
  master: 'Hue, chroma, saturation and brilliance, everywhere and by range',
  mixer: 'A light correction and channel mix for each range (split-toning)',
  settings: 'Where the shadows, mid-tones and highlights are',
};
/** The parameters each tab edits (the preset groups), to mark the tabs that differ from the defaults. */
export const BALANCE_PAGE_KEYS = Object.fromEntries(
  BALANCE_PAGES.map((page) => [page, PRESET_GROUPS.colorBalance![page]!.keys]),
) as Record<BalancePage, readonly (keyof Balance)[]>;
/** The ranges' colours in the weights graph. */
export const RANGE_COLORS: Record<ToneRange, string> = {
  shadows: '#3e63dd',
  midtones: '#8d8d8d',
  highlights: '#f5a524',
};
export { GRADING_COLOR_TRACKS, GRADING_GREY_TRACKS, GRADING_HARD, mean3, sameValues } from './sliderSpecs.ts';
/** The luminances the weights graph spans, EV relative to middle grey. */
const RANGE_GRAPH_EV = [-10, 8] as const;

/**
 * The weights of colour balance's ranges along the luminance, as set. Memoised on the
 * settings it draws.
 */
export const RangeGraph = memo(
  ({
    id,
    p,
  }: {
    id: string;
    p: Pick<Balance, 'fulcrum' | 'midtonesRange' | 'shadowsFalloff' | 'highlightsFalloff'>;
  }) => {
    const [lo, hi] = RANGE_GRAPH_EV;
    const [width, height, n] = [240, 48, 96];
    const x = (ev: number) => ((ev - lo) / (hi - lo)) * width;
    const path = (k: number) =>
      Array.from({ length: n + 1 }, (_, i) => {
        const ev = lo + ((hi - lo) * i) / n;
        const y = 2 + (1 - toneRangeWeights(p, ev)[k]!) * (height - 4);
        return `${i ? 'L' : 'M'}${x(ev).toFixed(1)},${y.toFixed(1)}`;
      }).join('');
    return (
      <Stack gap="0.5" position="relative">
        <RangeMark id={id} p={p} width={width} height={height} />
        <svg
          viewBox={`0 0 ${width} ${height}`}
          width="100%"
          height={height}
          preserveAspectRatio="none"
          role="img"
          aria-label="Weights of the shadows, mid-tones and highlights along the luminance"
        >
          <rect x="0" y="0" width={width} height={height} fill="none" stroke="var(--chakra-colors-border)" />
          <line x1={x(0)} x2={x(0)} y1="0" y2={height} stroke="var(--chakra-colors-fg-subtle)" strokeDasharray="2 3" />
          {TONE_RANGES.map((r, k) => (
            <path
              key={r}
              d={path(k)}
              fill="none"
              stroke={RANGE_COLORS[r]}
              strokeWidth="1.5"
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </svg>
        <HStack justify="space-between" textStyle="2xs" color="fg.subtle">
          <Text>{lo} EV</Text>
          <Text>middle gray</Text>
          <Text>+{hi} EV</Text>
        </HStack>
      </Stack>
    );
  },
  (a, b) =>
    a.id === b.id &&
    a.p.fulcrum === b.p.fulcrum &&
    a.p.midtonesRange === b.p.midtonesRange &&
    a.p.shadowsFalloff === b.p.shadowsFalloff &&
    a.p.highlightsFalloff === b.p.highlightsFalloff,
);

/**
 * The colour picker over colour balance's range graph (roadmap 2.7): the input luminance
 * of the pixel under the pointer, and the weights there. Reads the sample store itself.
 */
function RangeMark({
  id,
  p,
  width,
  height,
}: {
  id: string;
  p: Pick<Balance, 'fulcrum' | 'midtonesRange' | 'shadowsFalloff' | 'highlightsFalloff'>;
  width: number;
  height: number;
}) {
  const reads = useModuleReads(id);
  if (!reads.length) return null;
  const [lo, hi] = RANGE_GRAPH_EV;
  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      width="100%"
      height={height}
      preserveAspectRatio="none"
      style={{ position: 'absolute', top: 0, left: 0, pointerEvents: 'none' }}
      aria-hidden
      data-range-mark
    >
      {reads.map(({ value, pin }, n) => {
        const ev = Math.min(hi, Math.max(lo, value[0]!));
        const x = ((ev - lo) / (hi - lo)) * width;
        const weights = toneRangeWeights(p, ev);
        return (
          <g key={n}>
            <line
              x1={x}
              x2={x}
              y1={0}
              y2={height}
              stroke="var(--chakra-colors-fg)"
              strokeOpacity={pin ? 0.4 : 0.7}
              strokeDasharray={pin ? '2 2' : undefined}
              vectorEffect="non-scaling-stroke"
            />
            {TONE_RANGES.map((r, k) => (
              <line
                key={r}
                x1={x}
                x2={x}
                y1={2 + (1 - weights[k]!) * (height - 4) - 0.01}
                y2={2 + (1 - weights[k]!) * (height - 4) + 0.01}
                stroke={RANGE_COLORS[r]}
                strokeWidth={pin ? 4 : 6}
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
            ))}
          </g>
        );
      })}
    </svg>
  );
}
