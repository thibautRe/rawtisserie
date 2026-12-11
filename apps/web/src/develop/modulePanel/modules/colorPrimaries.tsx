/**
 * Colour primaries: its controls in the module panel (`ModulePanel.tsx`, see `panel.ts`).
 * Its control colours (roadmap 4.21: Ansel's six by default, any up to twelve) are
 * swatches by their place on the hue circle; the selected one's sliders show below. One
 * is added in the widest gap (+) or picked from the image (the pipette).
 */
import { Box, Button, HStack, IconButton, Text } from '@chakra-ui/react';
import { type ControlColor, MAX_CONTROL_COLORS, type Primary, controlColor } from '@rawtisserie/pipeline';
import { ChevronDown, ChevronRight, Pipette, Plus, Trash2 } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { ParamSlider, fmt } from '../../ParamSlider.tsx';
import { tracks } from '../../slider.ts';
import { shiftDegrees } from '../mixer.ts';
import {
  HUE_SHIFT_180,
  PRIMARY_BRIGHTNESS,
  PRIMARY_CONTRAST,
  PRIMARY_SATURATION,
  controlColorName,
  controlColorSwatch,
} from '../curves.ts';
import { type ControlsProps, usePanel } from '../panel.ts';

const edited = (p: Primary) =>
  p.hue !== 0 || p.saturation !== 0 || p.brightness !== 0 || p.contrast !== 0 || p.split !== 0;
const DEFAULT_EDIT: Primary = controlColor(0);
const signedPercent = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(1)} %`;
const wrap = (v: number) => ((v % 360) + 360) % 360;

/** Where a new control colour goes: in the middle of the widest gap between them. */
function placeForNew(colors: readonly ControlColor[]): number {
  const at = colors.map((c) => wrap(c.position)).sort((a, b) => a - b);
  if (!at.length) return 0;
  let best = { from: at.at(-1)!, gap: at[0]! + 360 - at.at(-1)! };
  for (let i = 1; i < at.length; i++)
    if (at[i]! - at[i - 1]! > best.gap) best = { from: at[i - 1]!, gap: at[i]! - at[i - 1]! };
  return Math.round(wrap(best.from + best.gap / 2) * 10) / 10;
}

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
      minW="2"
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
  const colors = e.values.colors;
  // The selected control colour, by its index in the list (the first when it's gone).
  const index = Number(e.view.primary) < colors.length ? Number(e.view.primary) : 0;
  const selected: ControlColor | undefined = colors[index];
  const cssHue = selected?.position ?? 0;
  const sliderKey = `color-${index}`;
  const picking = e.pick?.kind === 'controlColor';
  const full = colors.length >= MAX_CONTROL_COLORS;
  const select = (i: number) => e.setView({ primary: `${i}` });

  // A colour just added (by + or picked) is the one shown.
  const count = useRef(colors.length);
  useEffect(() => {
    if (colors.length > count.current) select(colors.length - 1);
    count.current = colors.length;
  }, [colors.length]); // eslint-disable-line react-hooks/exhaustive-deps

  /** The selected colour, changed: placed by hand when moved (A no longer re-reads it). */
  const withSelected = (change: Partial<ControlColor>) => {
    const now = e.current().colors;
    return e.edit({
      colors: now.map((c, i) =>
        i === index ? { ...c, ...change, ...('position' in change ? { area: null } : {}) } : c,
      ),
    });
  };

  /** Props for a slider bound to one field of the selected control colour. */
  function bind(key: keyof Primary | 'position') {
    const with_ = (v: number) => withSelected({ [key]: v });
    return {
      value: selected?.[key] ?? 0,
      // Moved back to the nearest named place on the circle.
      defaultValue: key === 'position' ? Math.round(wrap(selected?.position ?? 0) / 30) * 30 : DEFAULT_EDIT[key],
      onChange: (v: number) => latest.current.onChange(with_(v)),
      onCommit: (v: number) => latest.current.onCommit(with_(v)),
    };
  }

  // Swatches by place on the circle, whatever the list's order.
  const order = colors.map((c, i) => ({ c, i })).sort((a, b) => wrap(a.c.position) - wrap(b.c.position));

  return (
    <>
      <HStack gap="1" justify="space-between">
        <HStack gap="1" flex="1" role="radiogroup" aria-label="Control colors" minH="5">
          {order.map(({ c, i }) => (
            <Swatch
              key={i}
              label={`${controlColorName(c.position)} (${c.position.toFixed(0)}°)`}
              bg={controlColorSwatch(c.position)}
              selected={index === i}
              dot={edited(c)}
              onSelect={() => select(i)}
            />
          ))}
          {!colors.length && (
            <Text fontSize="xs" color="fg.muted">
              No colors: add one
            </Text>
          )}
        </HStack>
        <IconButton
          aria-label="Add a color"
          title={full ? `${MAX_CONTROL_COLORS} colors at most` : 'Add a color, in the widest gap between them'}
          size="2xs"
          variant="ghost"
          color="fg.muted"
          disabled={full}
          onClick={() => {
            const now = e.current().colors;
            e.set({ colors: [...now, controlColor(placeForNew(now))] });
          }}
        >
          <Plus />
        </IconButton>
        <IconButton
          aria-label="Pick a color from the image"
          title={
            full
              ? `${MAX_CONTROL_COLORS} colors at most`
              : picking
                ? 'Click or drag over a color to add it (Esc to stop)'
                : 'Pick a color from the image, to edit it (an orange, a skin tone)'
          }
          size="2xs"
          variant={picking ? 'solid' : 'ghost'}
          color={picking ? undefined : 'fg.muted'}
          colorPalette={picking ? 'orange' : undefined}
          aria-pressed={picking}
          disabled={full && !picking}
          onClick={() => latest.current.onShapeUi({ pick: picking ? null : { kind: 'controlColor', id: e.id } })}
        >
          <Pipette />
        </IconButton>
        <IconButton
          aria-label="Remove this color"
          title="Remove this color"
          size="2xs"
          variant="ghost"
          color="fg.muted"
          disabled={!selected}
          onClick={() => {
            e.set({ colors: e.current().colors.filter((_, i) => i !== index) });
            select(Math.max(0, index - 1));
          }}
        >
          <Trash2 />
        </IconButton>
      </HStack>
      {selected && (
        <>
          <ParamSlider
            key={`${sliderKey}-position`}
            label="Position"
            min={0}
            max={360}
            step={0.1}
            track={tracks.hue(180)}
            format={(v) => `${v.toFixed(1)}°`}
            {...bind('position')}
          />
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
            hardMin={-200}
            hardMax={200}
            step={0.1}
            curve={PRIMARY_CONTRAST}
            format={signedPercent}
            {...bind('contrast')}
          />
          <ParamSlider
            key={`${sliderKey}-split`}
            label="Hue split"
            min={0}
            max={100}
            step={0.5}
            format={(v) => `${v.toFixed(1)} %`}
            {...bind('split')}
          />
        </>
      )}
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
