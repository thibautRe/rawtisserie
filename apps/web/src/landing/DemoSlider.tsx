import { HStack, Kbd, Slider, Text } from '@chakra-ui/react';
import { memo } from 'react';
import { InfoTip } from '../components/InfoTip.tsx';
import { LINEAR, type SliderCurve } from '../develop/slider.ts';

interface Props {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  defaultValue: number;
  format: (v: number) => string;
  /** A CSS background for the track (what the value does), instead of the filled range. */
  track?: string;
  /** How the track maps to values (the developer's: finer around 0 for hue shifts). */
  curve?: SliderCurve;
  /** What the control does, in an "i" beside its label. */
  info?: string;
  /** The key speed edit drives it with, shown beside its name (with a mouse only). */
  speedKey?: string;
  disabled?: boolean;
  /** Called while dragging, with the latest value: read the recipe when called. */
  onChange: (v: number) => void;
}

/**
 * The demo's slider: its label and value above a full-width track, with a larger thumb
 * than the developer's `ParamSlider`, plain Chakra so it works with a finger, keys and
 * screen readers. A double-click resets it. Memoised on its value: `onChange` and
 * `format` may be inline.
 */
export const DemoSlider = memo(
  function DemoSlider({
    label,
    value,
    min,
    max,
    step,
    defaultValue,
    format,
    track,
    curve = LINEAR,
    info,
    speedKey,
    disabled,
    onChange,
  }: Props) {
    // The slider works in track positions, the rest in values (as `ParamSlider`).
    const [lo, hi] = [curve.toPosition(min), curve.toPosition(max)];
    const position = Math.min(hi, Math.max(lo, curve.toPosition(value)));
    // Snapped to the step, without float noise (0.1 × 3).
    const snap = (v: number) => Number((Math.round(v / step) * step).toFixed(6));
    return (
      <Slider.Root
        size="md"
        colorPalette="orange"
        min={lo}
        max={hi}
        // Linear: the values' step. Curved: fine positions, values snapped to the step.
        step={curve === LINEAR ? step : (hi - lo) / 1000}
        value={[position]}
        origin={min === -max ? 'center' : 'start'}
        disabled={disabled}
        getAriaValueText={() => format(value)}
        onValueChange={(e) => {
          const p = e.value[0]!;
          let next = snap(curve.toValue(p));
          // A move too small to change the value (an arrow key where the curve is fine)
          // still goes a step.
          if (next === value && p !== position) next = snap(value + Math.sign(p - position) * step);
          next = Math.min(max, Math.max(min, next));
          if (next !== value) onChange(next);
        }}
        onDoubleClick={() => onChange(defaultValue)}
        title="Double-click to reset"
        gap="1"
      >
        <HStack justify="space-between">
          <HStack gap="1">
            <Slider.Label textStyle="sm" color="fg.muted" fontWeight="normal">
              {label}
            </Slider.Label>
            {info && <InfoTip label={`About ${label.toLowerCase()}`}>{info}</InfoTip>}
            {speedKey && (
              <Kbd
                size="sm"
                variant="plain"
                color="fg.subtle"
                fontFamily="numeric"
                title={`Speed edit: hold ${speedKey} and move the mouse`}
                css={{ '@media not ((hover: hover) and (pointer: fine))': { display: 'none' } }}
              >
                {speedKey}
              </Kbd>
            )}
          </HStack>
          <Text
            textStyle="xs"
            fontFamily="numeric"
            fontVariantNumeric="tabular-nums"
            color={value === defaultValue ? 'fg.subtle' : 'fg'}
          >
            {format(value)}
          </Text>
        </HStack>
        {/* A tall control: the thumb is easy to catch with a finger. */}
        <Slider.Control minH="7">
          <Slider.Track h="1.5" style={track ? { background: track } : undefined} bg="bg.emphasized">
            {!track && <Slider.Range />}
          </Slider.Track>
          <Slider.Thumb index={0} boxSize="5" borderWidth="2px" borderColor="orange.solid" bg="white" boxShadow="md">
            <Slider.HiddenInput />
          </Slider.Thumb>
        </Slider.Control>
      </Slider.Root>
    );
  },
  (a, b) =>
    a.value === b.value &&
    a.min === b.min &&
    a.max === b.max &&
    a.disabled === b.disabled &&
    a.defaultValue === b.defaultValue &&
    a.track === b.track &&
    a.curve === b.curve &&
    a.label === b.label &&
    a.info === b.info &&
    a.speedKey === b.speedKey,
);
