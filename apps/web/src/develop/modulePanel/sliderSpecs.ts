/**
 * The ranges and looks of the sliders that speed edit (`speedEdit.ts`) drives too, shared
 * by the module's controls (`modules/`) and the speed edit bar, so that both show the same
 * slider: spread one into a `ParamSlider` with its label and binding.
 */
import { TEMPERATURE_MAX, TEMPERATURE_MIN } from '@rawtisserie/pipeline';
import { type SliderCurve, fmt, tracks } from '../slider.ts';
import { TEMPERATURE_SOFT, TEMPERATURE_TRACK } from './calibration.ts';
import { HUE_SHIFT_180 } from './curves.ts';
import { shiftDegrees } from './mixer.ts';

/** What a `ParamSlider` needs besides its label, value and handlers. */
export interface SliderSpec {
  min: number;
  max: number;
  hardMin?: number;
  hardMax?: number;
  step: number;
  format?: (v: number) => string;
  scale?: number;
  track?: string;
  origin?: number;
  curve?: SliderCurve;
}

/** What a range's grading value can be typed to (dragging stays within ±1). */
export const GRADING_HARD = 2;
/**
 * Tracks of the grading sliders, as `GRADING_LABELS`: the global one plain, the ranges'
 * darker for the shadows and brighter for the highlights. Chroma and saturation: the
 * same OKLCH hue for all three, so they differ in lightness only (HSL's hue drifts to yellow).
 */
export const GRADING_COLOR_TRACKS = [
  undefined,
  tracks.chroma(0.56, 0.15, 48),
  tracks.chroma(0.678, 0.179, 48), // hsl(25 85% 50%), the orange of the other saturation tracks
  tracks.chroma(0.78, 0.135, 48), // as much chroma as sRGB has at this lightness
];
export const GRADING_GREY_TRACKS = [undefined, tracks.lightness(0.14, 0.66), tracks.grey, tracks.lightness(0.42, 0.99)];
export const mean3 = (v: readonly number[]) => (v[0]! + v[1]! + v[2]!) / 3;
export const sameValues = (a: readonly number[], b: readonly number[]) => a.every((x, i) => x === b[i]);

const percent1 = (v: number) => `${v.toFixed(1)} %`;
const signedPercent = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(0)} %`;

export const EXPOSURE_EV: SliderSpec = {
  min: -4,
  max: 4,
  hardMin: -10,
  hardMax: 10,
  step: 0.05,
  format: fmt.ev,
  track: tracks.grey,
};

export const EXPOSURE_BLACK: SliderSpec = { min: 0, max: 0.1, hardMax: 1, step: 0.001, format: (v) => v.toFixed(3) };

export const FILMIC_WHITE: SliderSpec = {
  min: 1,
  max: 10,
  hardMin: 0.1,
  hardMax: 16,
  step: 0.05,
  format: fmt.ev,
  track: tracks.grey,
};

export const FILMIC_BLACK: SliderSpec = {
  min: -14,
  max: -3,
  hardMin: -16,
  hardMax: -0.1,
  step: 0.05,
  format: fmt.ev,
  track: tracks.grey,
};

export const FILMIC_RANGE_SCALING: SliderSpec = { min: -50, max: 200, step: 1, origin: 0, format: signedPercent };

export const FILMIC_CONTRAST: SliderSpec = {
  min: 0.5,
  max: 3,
  hardMin: 0,
  hardMax: 5,
  step: 0.01,
  format: fmt.fixed2,
};

export const FILMIC_TOE: SliderSpec = { min: 0, max: 100, step: 0.5, format: percent1 };

export const FILMIC_SHOULDER: SliderSpec = { min: 0, max: 100, step: 0.5, format: percent1 };

export const FILMIC_HUE_PRESERVATION: SliderSpec = { min: -100, max: 100, step: 1, format: signedPercent };

export const BALANCE_HUE_SHIFT: SliderSpec = {
  min: -180,
  max: 180,
  step: 0.1,
  curve: HUE_SHIFT_180,
  track: tracks.hueShift(0, 180, HUE_SHIFT_180),
  format: shiftDegrees,
};

export const BALANCE_VIBRANCE: SliderSpec = { min: -1, max: 1, step: 0.01 };

/** Colour balance's grading sliders (chroma, saturation, brilliance), without their track. */
export const BALANCE_GRADING_SLIDER: SliderSpec = {
  min: -1,
  max: 1,
  hardMin: -GRADING_HARD,
  hardMax: GRADING_HARD,
  step: 0.01,
};

export const CALIBRATION_TEMPERATURE: SliderSpec = {
  min: TEMPERATURE_SOFT[0],
  max: TEMPERATURE_SOFT[1],
  hardMin: TEMPERATURE_MIN,
  hardMax: TEMPERATURE_MAX,
  step: 10,
  track: TEMPERATURE_TRACK,
  format: (t) => `${t.toFixed(0)} K`,
};
