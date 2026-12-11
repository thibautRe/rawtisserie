import {
  type GlowShape,
  type GrainMode,
  type GrainRelativeTo,
  type Bleach,
  EQUALIZER_CURVES,
  type EqualizerCurve,
  type PrimaryName,
  defaultModuleParams,
  type LutInterpolation,
  type ExposureBlend,
  type ShapeType,
  type SpotMode,
} from '@rawtisserie/pipeline';
import { type CurveScale, fineScale } from '../curve.ts';
import { rec2020ToHex } from '../retouch.ts';

import { type SliderCurve, sinhCurve } from '../slider.ts';

/** The contrast equalizer's graphs, finer around their neutral value. */
export const EQUALIZER_SCALES = Object.fromEntries(
  EQUALIZER_CURVES.map((c) => [c, fineScale(defaultModuleParams.contrastEqualizer[c][0]!)]),
) as Record<EqualizerCurve, CurveScale>;

export const EXPOSURE_BLEND_LABELS: Record<ExposureBlend, string> = {
  additive: 'Additive',
  average: 'Average',
  lighten: 'Lighten',
  darken: 'Darken',
};

export const EXPOSURE_BLEND_HINTS: Record<ExposureBlend, string> = {
  additive: 'Their sum, as two exposures on one frame of film: brighter than either',
  average: 'Their mean: as bright as each',
  lighten: 'The brighter of the two at each pixel',
  darken: 'The darker of the two at each pixel',
};

export const PRIMARY_SWATCHES: Record<PrimaryName, string> = {
  red: 'red.solid',
  yellow: 'yellow.solid',
  green: 'green.solid',
  cyan: 'cyan.solid',
  blue: 'blue.solid',
  magenta: 'pink.solid',
};

/**
 * An own hue's swatch (its colour, at a brightness that shows it) and CSS hue (for its
 * gradient tracks), from the colour read (linear Rec.2020).
 */
export function ownHueSwatch(color: readonly number[]): { css: string; hue: number } {
  const peak = Math.max(...color, 1e-9);
  const css = rec2020ToHex(color.map((v) => (Math.max(0, v) / peak) * 0.6));
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(css.slice(i, i + 2), 16) / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  const hue = !d ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { css, hue: hue * 60 };
}

/** CSS hue of each primary, for its gradient tracks. */
export const PRIMARY_HUES: Record<PrimaryName, number> = {
  red: 0,
  yellow: 60,
  green: 120,
  cyan: 180,
  blue: 240,
  magenta: 300,
};

/**
 * Sliders that shift hues (not those that set one: a tint's, the white's): 10× finer
 * around 0° than a linear track, coarser toward the ends, over the same ±90° or ±180°.
 */
export const HUE_SHIFT_90 = sinhCurve(90, 4.5);
export const HUE_SHIFT_180 = sinhCurve(180, 4.5);
/** Colour primaries' saturation and brightness shifts: fine around 0, as the hue's. */
export const PRIMARY_SATURATION = sinhCurve(100, 4.5);
export const PRIMARY_BRIGHTNESS = sinhCurve(0.25, 4.5);
/** Its hue contrast: about 2.4× finer around 0 than a linear track. */
export const PRIMARY_CONTRAST = sinhCurve(100, 2.5);
/** Glow shapes, as the tabs show them. */
export const GLOW_SHAPE_LABELS: Record<GlowShape, string> = { round: 'Round', streak: 'Streak', motion: 'Motion' };
export const GLOW_SHAPE_TITLES: Record<GlowShape, string> = {
  round: 'Around the lights, the same in every direction',
  streak: 'Along an axis, both ways: an anamorphic lens’s streaks',
  motion: 'Along an axis, one way: a trail, as if the lights moved',
};
/** Grain modes, as the tabs show them. */
export const GRAIN_MODE_LABELS: Record<GrainMode, string> = { mono: 'B&W', color: 'Color' };
export const GRAIN_MODE_TITLES: Record<GrainMode, string> = {
  mono: 'One grain over every channel: black and white film',
  color: 'Blue, green and red sensitive layers, each with its own crystals',
};
/** What grain is sized against, as the tabs show it. */
export const GRAIN_RELATIVE_LABELS: Record<GrainRelativeTo, string> = { photo: 'Photo', output: 'Output' };
export const GRAIN_RELATIVE_TITLES: Record<GrainRelativeTo, string> = {
  photo: 'Crystals sized in the photo’s pixels: smaller renders and exports show the full-size grain scaled down',
  output: 'Crystals sized in the output’s pixels: the same grain at every zoom level and export size',
};
/** Glow radius: fine at the small radii of halation, coarse up to large blooms. */
export const GLOW_RADIUS_CURVE = sinhCurve(500, 3);
/** Diffuse or sharpen's radii, 0 … 1024 px: Ansel's presets go from 1 to 512. */
export const DIFFUSE_RADIUS_CURVE = sinhCurve(1024, 4);

/**
 * Filmic's target black: 0 … 1 % (already plain to see) takes the first half of its
 * 0 … 5 % track. `v = p^k`, with 5 · 0.5^k = 1.
 */
const TARGET_K = Math.log2(5);
export const BLACK_TARGET_CURVE: SliderCurve = {
  toPosition: (v) => Math.max(v, 0) ** (1 / TARGET_K),
  toValue: (p) => Math.max(p, 0) ** TARGET_K,
};
/** Target white, the same way from the top: 100 … 90 % takes the upper half of 50 … 100 %. */
export const WHITE_TARGET_CURVE: SliderCurve = {
  toPosition: (v) => -(Math.max(100 - v, 0) ** (1 / TARGET_K)),
  toValue: (p) => 100 - Math.max(-p, 0) ** TARGET_K,
};
/** For parameters that span decades (positive). */
export const LOG_CURVE: SliderCurve = { toPosition: (v) => Math.log10(Math.max(v, 1e-9)), toValue: (p) => 10 ** p };

export const SPOT_MODE_LABELS: Record<SpotMode, string> = {
  heal: 'Heal',
  clone: 'Clone',
  fill: 'Fill',
  blur: 'Blur',
  inpaint: 'Inpaint',
};
export const SHAPE_LABELS: Record<ShapeType, string> = {
  ellipse: 'ellipse',
  gradient: 'gradient',
  path: 'path',
  brush: 'brush',
  raster: 'mask',
};

export const INTERPOLATION_LABELS: Record<LutInterpolation, string> = {
  tetrahedral: 'Tetrahedral',
  trilinear: 'Trilinear',
  pyramid: 'Pyramid',
};

export const BLEACH_LABELS: Record<Bleach, string> = {
  none: 'None',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  extra: 'Extra',
};

/**
 * Memoised: a new frame re-renders the developer, not this. Handlers must be stable
 * (`useStableCallback`); they are read through `latest` anyway.
 */

/** A strength slider from 0 to 200 % (lens corrections, raw denoise, glow). */
export const percent = { min: 0, max: 2, step: 0.01, scale: 100, format: (v: number) => `${Math.round(v * 100)} %` };
