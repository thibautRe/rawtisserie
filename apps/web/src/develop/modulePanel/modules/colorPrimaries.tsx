/**
 * Colour primaries: its controls in the module panel (`ModulePanel.tsx`, see `panel.ts`).
 * The six primaries and the hues of its own (roadmap 4.21) are swatches; the selected
 * one's sliders show below. A hue of its own is picked from the image (the pipette).
 */
import { Box, Button, HStack, IconButton } from '@chakra-ui/react';
import {
  MAX_OWN_HUES,
  type OwnHue,
  PRIMARIES,
  type Primary,
  type PrimaryName,
  defaultModuleParams,
} from '@rawtisserie/pipeline';
import { ChevronDown, ChevronRight, Pipette, Trash2 } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { ParamSlider, fmt } from '../../ParamSlider.tsx';
import { tracks } from '../../slider.ts';
import { ownHueIndex, ownHueView } from '../chrome.tsx';
import { shiftDegrees } from '../mixer.ts';
import {
  HUE_SHIFT_180,
  PRIMARY_BRIGHTNESS,
  PRIMARY_CONTRAST,
  PRIMARY_HUES,
  PRIMARY_SATURATION,
  PRIMARY_SWATCHES,
  ownHueSwatch,
} from '../curves.ts';
import { type ControlsProps, usePanel } from '../panel.ts';

const edited = (p: Primary) => p.hue !== 0 || p.saturation !== 0 || p.brightness !== 0 || p.contrast !== 0;
const DEFAULT_EDIT = defaultModuleParams.colorPrimaries.red;
const signedPercent = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(1)} %`;

/** A control colour's swatch: selected or not, with a dot when it's edited. */
function Swatch({
  label,
  bg,
  selected,
  dot,
  onSelect,
}: {
  label: string;
  bg: string;
  selected: boolean;
  dot: boolean;
  onSelect: () => void;
}) {
  return (
    <Box
      as="button"
      role="radio"
      aria-checked={selected}
      aria-label={label}
      title={label}
      flex="1"
      minW="3"
      h="5"
      borderRadius="sm"
      bg={bg}
      cursor="pointer"
      position="relative"
      outline={selected ? '2px solid' : 'none'}
      outlineColor="fg"
      outlineOffset="1px"
      onClick={onSelect}
    >
      {dot && <Box position="absolute" top="1" right="1" boxSize="1.5" borderRadius="full" bg="white" boxShadow="xs" />}
    </Box>
  );
}

export function ColorPrimariesControls({ e }: ControlsProps<'colorPrimaries'>) {
  const { latest } = usePanel();
  const hues = e.values.hues;
  // The selected control colour: a primary, or an own hue that's still there.
  const own = ownHueIndex(e.view.primary);
  const ownHue: OwnHue | undefined = own === null ? undefined : hues[own];
  const primary: PrimaryName = own === null ? (e.view.primary as PrimaryName) : 'red';
  const selected: Primary = ownHue ?? e.values[primary];
  const cssHue = ownHue ? ownHueSwatch(ownHue.color).hue : PRIMARY_HUES[primary];
  const sliderKey = ownHue ? `own-${own}` : primary;
  const picking = e.pick?.kind === 'ownHue';

  // A hue just picked is the one shown.
  const count = useRef(hues.length);
  useEffect(() => {
    if (hues.length > count.current) e.setView({ primary: ownHueView(hues.length - 1) });
    count.current = hues.length;
  }, [hues.length]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Props for a slider bound to one field of the selected control colour. */
  function bind(key: keyof Primary) {
    const with_ = (v: number) => {
      const now = e.current();
      if (own === null || !now.hues[own]) return e.edit({ [primary]: { ...now[primary], [key]: v } });
      return e.edit({ hues: now.hues.map((h, i) => (i === own ? { ...h, [key]: v } : h)) });
    };
    return {
      value: selected[key],
      defaultValue: DEFAULT_EDIT[key],
      onChange: (v: number) => latest.current.onChange(with_(v)),
      onCommit: (v: number) => latest.current.onCommit(with_(v)),
    };
  }

  return (
    <>
      <HStack gap="1" justify="space-between">
        <HStack gap="1" flex="1" role="radiogroup" aria-label="Primary">
          {PRIMARIES.map((name) => (
            <Swatch
              key={name}
              label={name}
              bg={PRIMARY_SWATCHES[name]}
              selected={!ownHue && primary === name}
              dot={edited(e.values[name])}
              onSelect={() => e.setView({ primary: name })}
            />
          ))}
          {hues.map((h, i) => (
            <Swatch
              key={i}
              label={`Hue of its own ${i + 1}`}
              bg={ownHueSwatch(h.color).css}
              selected={own === i}
              dot={edited(h)}
              onSelect={() => e.setView({ primary: ownHueView(i) })}
            />
          ))}
        </HStack>
        <IconButton
          aria-label="Pick a hue of its own"
          title={
            hues.length >= MAX_OWN_HUES
              ? `${MAX_OWN_HUES} hues of its own at most`
              : picking
                ? 'Click or drag over a colour to edit it on its own (Esc to stop)'
                : 'Pick a colour from the image, to edit it beside the six (an orange, a skin tone)'
          }
          size="2xs"
          variant={picking ? 'solid' : 'outline'}
          colorPalette={picking ? 'orange' : undefined}
          aria-pressed={picking}
          disabled={hues.length >= MAX_OWN_HUES && !picking}
          onClick={() => latest.current.onShapeUi({ pick: picking ? null : { kind: 'ownHue', id: e.id } })}
        >
          <Pipette />
        </IconButton>
        {ownHue && (
          <IconButton
            aria-label="Remove this hue"
            title="Remove this hue of its own"
            size="2xs"
            variant="ghost"
            color="fg.muted"
            onClick={() => {
              e.set({ hues: e.current().hues.filter((_, i) => i !== own) });
              e.setView({ primary: 'red' });
            }}
          >
            <Trash2 />
          </IconButton>
        )}
      </HStack>
      <ParamSlider
        key={`${sliderKey}-hue`}
        label="Hue"
        min={-180}
        max={180}
        step={0.1}
        curve={HUE_SHIFT_180}
        track={tracks.hueShift(cssHue, 180, HUE_SHIFT_180)}
        format={shiftDegrees}
        {...bind('hue')}
      />
      <ParamSlider
        key={`${sliderKey}-saturation`}
        label="Saturation"
        min={-100}
        max={100}
        step={0.1}
        curve={PRIMARY_SATURATION}
        track={tracks.saturation(cssHue)}
        format={signedPercent}
        {...bind('saturation')}
      />
      <ParamSlider
        key={`${sliderKey}-brightness`}
        label="Brightness"
        min={-0.25}
        max={0.25}
        hardMin={-1}
        hardMax={1}
        step={0.001}
        scale={100}
        curve={PRIMARY_BRIGHTNESS}
        track={tracks.brightness(cssHue)}
        format={(v) => `${v > 0 ? '+' : ''}${(v * 100).toFixed(1)} %`}
        {...bind('brightness')}
      />
      <ParamSlider
        key={`${sliderKey}-contrast`}
        label="Hue contrast"
        min={-100}
        max={100}
        step={0.1}
        curve={PRIMARY_CONTRAST}
        format={signedPercent}
        {...bind('contrast')}
      />
      <Button
        size="2xs"
        variant="ghost"
        alignSelf="start"
        px="0"
        onClick={() => e.setView({ primariesAdvanced: !e.view.primariesAdvanced })}
      >
        {e.view.primariesAdvanced ? <ChevronDown /> : <ChevronRight />} Gamut and smoothing
      </Button>
      {e.view.primariesAdvanced && (
        <>
          <ParamSlider label="White level" min={-2} max={16} step={0.05} format={fmt.ev} {...e.bind('whiteLevel')} />
          <ParamSlider
            label="Gamut coverage"
            min={0}
            max={100}
            step={0.5}
            format={(v) => `${v.toFixed(1)} %`}
            {...e.bind('gamutCoverage')}
          />
          <ParamSlider
            label="Neutral protection"
            min={0}
            max={2}
            step={0.01}
            format={fmt.fixed2}
            {...e.bind('neutralProtection')}
          />
          <ParamSlider
            label="Brightness smoothing"
            min={1}
            max={100}
            step={0.5}
            format={(v) => `${v.toFixed(1)} %`}
            {...e.bind('brightnessSmoothing')}
          />
          <ParamSlider
            label="Saturation smoothing"
            min={0.01}
            max={2}
            step={0.01}
            format={fmt.fixed2}
            {...e.bind('saturationSmoothing')}
          />
          <ParamSlider
            label="Hue smoothing"
            min={0.01}
            max={6.28}
            step={0.01}
            scale={180 / Math.PI}
            format={(v) => `${((v * 180) / Math.PI).toFixed(0)}°`}
            {...e.bind('hueSmoothing')}
          />
        </>
      )}
    </>
  );
}
