/** Colour balance: its controls in the module panel (`ModulePanel.tsx`, see `panel.ts`). */
import { Box, Button, ButtonGroup, HStack, Stack, Text } from '@chakra-ui/react';
import { CompactTab, CompactTabs } from '../../../components/CompactTabs.tsx';
import {
  type MixerRows,
  RGB_WHITE,
  NEUTRAL_TEMPERATURE,
  TONE_RANGES,
  type ToneRange,
  TEMPERATURE_MAX,
  TEMPERATURE_MIN,
} from '@rawtisserie/pipeline';
import { ParamSlider, fmt } from '../../ParamSlider.tsx';
import {
  BALANCE_GRADING,
  BALANCE_PAGE_LABELS,
  BALANCE_PAGES,
  GRADING_LABELS,
  RANGE_LABELS,
} from '../../panelCatalog.ts';
import { tracks } from '../../slider.ts';
import { PageTabs } from '../chrome.tsx';
import { TEMPERATURE_SOFT, TEMPERATURE_TRACK } from '../calibration.ts';
import { shiftDegrees, type MixerTarget } from '../mixer.ts';
import {
  BALANCE_PAGE_KEYS,
  BALANCE_PAGE_TITLES,
  GRADING_COLOR_TRACKS,
  GRADING_GREY_TRACKS,
  GRADING_HARD,
  RANGE_COLORS,
  RangeGraph,
  mean3,
  sameValues,
} from '../colorBalance.tsx';
import { HUE_SHIFT_180 } from '../curves.ts';
import { type ControlsProps, type Editor, type ModulePanelProps, usePanel } from '../panel.ts';
import { useRef } from 'react';

type BalanceEditor = Editor<'colorBalance'>;

/** Colour balance's colour grading, as its switch names it (`BALANCE_GRADING` explains each). */
const COLOR_MODES = [
  { key: 'saturation', title: 'Saturation', hint: 'Perceptual saturation (darktable UCS): the default' },
  { key: 'chroma', title: 'Chroma', hint: 'Linear chroma (Filmlight Yrg): its values move over when switched' },
] as const;
import { MixerControls } from '../MixerControls.tsx';

export function ColorBalanceControls({
  e,
  rangeView,
}: ControlsProps<'colorBalance', Pick<ModulePanelProps, 'rangeView'>>) {
  const { latest } = usePanel();
  // A Global slider being dragged: the ranges it started from (see `bindGrading`).
  const globalDrag = useRef<{ id: string; key: string; from: number[]; wrote: readonly number[] } | null>(null);
  /** Props for a slider bound to one entry of a colour balance grading array. */
  /**
   * Props for colour balance grading slider `i` of `GRADING_LABELS`. Global shows the
   * ranges' average and moves all three by as much (the weights add up to 1, so that's
   * the same as the global value v7 had); a range moving moves it by a third as much.
   */
  function bindGrading(e: BalanceEditor, key: 'chroma' | 'saturation' | 'brilliance', i: number) {
    if (i > 0) {
      const with_ = (v: number) => e.edit({ [key]: e.current()[key].map((c, j) => (j === i - 1 ? v : c)) });
      return {
        value: e.values[key][i - 1]!,
        defaultValue: e.defaults[key][i - 1]!,
        onChange: (v: number) => latest.current.onChange(with_(v)),
        onCommit: (v: number) => latest.current.onCommit(with_(v)),
      };
    }
    // Shifted from where the ranges were when the drag started, so that one that hits
    // the limit gets back to where it was when the others come back.
    const with_ = (v: number) => {
      const current = e.current()[key];
      let o = globalDrag.current;
      if (!o || o.id !== e.id || o.key !== key || !sameValues(current, o.wrote))
        o = globalDrag.current = { id: e.id, key, from: [...current], wrote: current };
      const shift = v - mean3(o.from);
      const clamp = (x: number) => Math.min(GRADING_HARD, Math.max(-GRADING_HARD, x));
      o.wrote = o.from.map((x) => Math.round(clamp(x + shift) * 1e4) / 1e4);
      return e.edit({ [key]: o.wrote });
    };
    return {
      value: mean3(e.values[key]),
      defaultValue: mean3(e.defaults[key]),
      onChange: (v: number) => latest.current.onChange(with_(v)),
      onCommit: (v: number) => {
        const p = with_(v);
        globalDrag.current = null;
        latest.current.onCommit(p);
      },
    };
  }

  /** Props for the temperature slider of a colour balance range's mixer. */
  function bindRangeTemperature(e: BalanceEditor, range: ToneRange) {
    const with_ = (temperature: number) => e.edit({ [range]: { ...e.current()[range], temperature } });
    return {
      value: e.values[range].temperature,
      defaultValue: NEUTRAL_TEMPERATURE,
      onChange: (v: number) => latest.current.onChange(with_(v)),
      onCommit: (v: number) => latest.current.onCommit(with_(v)),
    };
  }

  /** One of colour balance's ranges' mixer, in linear Rec.2020. */
  function balanceMixer(e: Editor<'colorBalance'>, range: ToneRange): MixerTarget {
    const edit = (rows: Partial<MixerRows>) => e.edit({ [range]: { ...e.current()[range], ...rows } });
    return {
      id: `${e.id}.${range}`,
      keyPrefix: `${range}-`,
      // A grade tints its range's white much more than a calibration would.
      whitePurity: { max: 0.5, hardMax: 10 },
      white: RGB_WHITE,
      values: e.values[range],
      current: () => ({ white: RGB_WHITE, rows: e.current()[range] }),
      edit,
      set: (rows) => latest.current.onCommit(edit(rows)),
    };
  }

  const page = e.view.balance;
  const range = e.view.balanceRange;
  const v = e.values;
  const differs = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);
  const shown = rangeView?.id === e.id ? rangeView.range : null;
  // Chroma and saturation do much the same: one shows, with a switch between them that
  // moves the values over. A recipe using both shows both (no switch).
  const chromaSet = differs(v.chroma, e.defaults.chroma);
  const saturationSet = differs(v.saturation, e.defaults.saturation);
  const bothColors = chromaSet && saturationSet;
  const colorMode = chromaSet ? 'chroma' : saturationSet ? 'saturation' : e.view.balanceColor;
  const shownGroup = (key: (typeof BALANCE_GRADING)[number]['key']) =>
    key === 'brilliance' || bothColors || key === colorMode;
  const switchColor = (to: 'saturation' | 'chroma') => {
    e.setView({ balanceColor: to });
    if (to === colorMode || !(chromaSet || saturationSet)) return;
    const now = e.current();
    latest.current.onCommit(e.edit({ [to]: [...now[colorMode]], [colorMode]: [...e.defaults[colorMode]] }));
  };
  return (
    <>
      {/* How much of the whole module applies: past 100 %, the change goes further. */}
      <ParamSlider
        label="Strength"
        min={0}
        max={2}
        origin={1}
        step={0.01}
        scale={100}
        format={(s) => `${(s * 100).toFixed(0)} %`}
        {...e.bind('strength')}
      />
      <PageTabs
        label="Color balance tabs"
        pages={BALANCE_PAGES}
        labels={BALANCE_PAGE_LABELS}
        titles={BALANCE_PAGE_TITLES}
        value={page}
        modified={(p) => BALANCE_PAGE_KEYS[p].some((k) => differs(v[k], e.defaults[k]))}
        onChange={(balance) => e.setView({ balance })}
      />
      {page === 'master' && (
        <>
          <ParamSlider
            label="Hue shift"
            min={-180}
            max={180}
            step={0.1}
            curve={HUE_SHIFT_180}
            track={tracks.hueShift(0, 180, HUE_SHIFT_180)}
            format={shiftDegrees}
            {...e.bind('hueShift')}
          />
          <ParamSlider label="Vibrance" min={-1} max={1} step={0.01} {...e.bind('vibrance')} />
          {BALANCE_GRADING.map((g) => (
            // The group not shown stays in the page, hidden: the spotlight counts groups there.
            <Stack key={g.key} gap="1.5" display={shownGroup(g.key) ? 'flex' : 'none'}>
              <HStack justify="space-between" pt="2">
                <Text
                  textStyle="xs"
                  fontFamily="label"
                  fontWeight="medium"
                  textTransform="uppercase"
                  letterSpacing="wider"
                  color="fg.subtle"
                  title={g.hint}
                >
                  {/* With the switch, it names the group: the switch says which. */}
                  {!bothColors && g.key !== 'brilliance' ? 'Color' : g.title}
                </Text>
                {!bothColors && g.key !== 'brilliance' && (
                  <CompactTabs label="Color grading" value={colorMode} onChange={switchColor}>
                    {COLOR_MODES.map((m) => (
                      <CompactTab key={m.key} value={m.key} title={m.hint}>
                        {m.title}
                      </CompactTab>
                    ))}
                  </CompactTabs>
                )}
              </HStack>
              {GRADING_LABELS.map((label, i) => (
                <ParamSlider
                  key={`${g.key}-${i}`}
                  label={label}
                  min={-1}
                  max={1}
                  hardMin={-GRADING_HARD}
                  hardMax={GRADING_HARD}
                  step={0.01}
                  track={(g.key === 'brilliance' ? GRADING_GREY_TRACKS : GRADING_COLOR_TRACKS)[i]}
                  {...bindGrading(e, g.key, i)}
                />
              ))}
            </Stack>
          ))}
        </>
      )}
      {page === 'mixer' && (
        <>
          <HStack gap="2" alignItems="baseline">
            <Text textStyle="2xs" color="fg.subtle" flexShrink={0}>
              Range
            </Text>
            <CompactTabs label="Range" value={range} onChange={(r) => e.setView({ balanceRange: r })}>
              {TONE_RANGES.map((r) => (
                <CompactTab key={r} value={r} position="relative">
                  {RANGE_LABELS[r]}
                  {differs(v[r], e.defaults[r]) && (
                    <Box
                      position="absolute"
                      top="0.5"
                      right="0"
                      boxSize="1"
                      borderRadius="full"
                      bg="orange.solid"
                      aria-label="modified"
                    />
                  )}
                </CompactTab>
              ))}
            </CompactTabs>
          </HStack>
          <ParamSlider
            key={`${range}-temperature`}
            label="Temperature"
            min={TEMPERATURE_SOFT[0]}
            max={TEMPERATURE_SOFT[1]}
            hardMin={TEMPERATURE_MIN}
            hardMax={TEMPERATURE_MAX}
            step={10}
            track={TEMPERATURE_TRACK}
            format={(t) => `${t.toFixed(0)} K`}
            {...bindRangeTemperature(e, range)}
          />
          {<MixerControls t={balanceMixer(e, range)} view={e.view.mixer} setView={(mixer) => e.setView({ mixer })} />}
        </>
      )}
      {page === 'settings' && (
        <>
          <RangeGraph id={e.id} p={v} />
          {/* The graph's legend, and toggles for the overlay. */}
          <ButtonGroup size="2xs" variant="outline" attached w="full">
            {TONE_RANGES.map((r, i) => (
              <Button
                key={r}
                flex="1"
                minW="0"
                px="1"
                gap="1"
                variant={shown === i ? 'solid' : 'outline'}
                colorPalette={shown === i ? 'orange' : 'gray'}
                aria-pressed={shown === i}
                disabled={!e.enabled}
                title={`Show where the ${RANGE_LABELS[r].toLowerCase()} are over the image (on the module's input)`}
                onClick={() => latest.current.onRangeView(shown === i ? null : { id: e.id, range: i })}
              >
                <Box boxSize="2" borderRadius="full" bg={RANGE_COLORS[r]} />
                {RANGE_LABELS[r]}
              </Button>
            ))}
          </ButtonGroup>
          <ParamSlider
            label="Fulcrum"
            min={-4}
            max={4}
            hardMin={-10}
            hardMax={10}
            step={0.05}
            format={fmt.ev}
            {...e.bind('fulcrum')}
          />
          <ParamSlider
            label="Mid-tones range"
            min={0}
            max={8}
            hardMax={16}
            step={0.05}
            format={(r) => `${r.toFixed(2)} EV`}
            {...e.bind('midtonesRange')}
          />
          <ParamSlider
            label="Shadows fall-off"
            min={0.1}
            max={6}
            hardMin={0.01}
            hardMax={12}
            step={0.05}
            format={(r) => `${r.toFixed(2)} EV`}
            {...e.bind('shadowsFalloff')}
          />
          <ParamSlider
            label="Highlights fall-off"
            min={0.1}
            max={6}
            hardMin={0.01}
            hardMax={12}
            step={0.05}
            format={(r) => `${r.toFixed(2)} EV`}
            {...e.bind('highlightsFalloff')}
          />
          <ParamSlider
            label="White fulcrum"
            min={0}
            max={8}
            hardMin={-6}
            hardMax={16}
            step={0.05}
            format={fmt.ev}
            {...e.bind('whiteFulcrum')}
          />
        </>
      )}
    </>
  );
}
