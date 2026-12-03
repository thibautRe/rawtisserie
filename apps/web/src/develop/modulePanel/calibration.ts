import {
  type Adaptation,
  type Fluorescent,
  type Illuminant,
  type Led,
  blackBodyXy,
  daylightXy,
  xyToCss,
  type ModuleParams,
  PRESET_GROUPS,
} from '@rawtisserie/pipeline';
import { CALIBRATION_PAGES, type CalibrationPage, type MixerView } from '../panelCatalog.ts';
import { tracks } from '../slider.ts';

export const ILLUMINANT_LABELS: Record<Illuminant, string> = {
  asShot: 'As shot',
  pipeline: 'Same as pipeline (D65)',
  daylight: 'Daylight',
  blackBody: 'Black body',
  a: 'A (incandescent)',
  e: 'E (equal energy)',
  fluorescent: 'Fluorescent',
  led: 'LED',
  custom: 'Custom',
};

export const ADAPTATION_LABELS: Record<Adaptation, string> = {
  cat16: 'CAT16 (CIECAM16)',
  linearBradford: 'Linear Bradford (ICC v4)',
  xyz: 'XYZ',
  none: 'None (bypass)',
};

export const FLUORESCENT_LABELS: Record<Fluorescent, string> = {
  f1: 'F1 (daylight 6430 K), medium CRI',
  f2: 'F2 (cool white 4230 K), medium CRI',
  f3: 'F3 (white 3450 K), medium CRI',
  f4: 'F4 (warm white 2940 K), medium CRI',
  f5: 'F5 (daylight 6350 K), medium CRI',
  f6: 'F6 (lite white 4150 K), medium CRI',
  f7: 'F7 (D65 simulator 6500 K), high CRI',
  f8: 'F8 (D50 simulator 5000 K), high CRI',
  f9: 'F9 (cool white deluxe 4150 K), high CRI',
  f10: 'F10 (tuned RGB 5000 K), low CRI',
  f11: 'F11 (tuned RGB 4000 K), low CRI',
  f12: 'F12 (tuned RGB 3000 K), low CRI',
};

export const LED_LABELS: Record<Led, string> = {
  b1: 'B1 (blue 2733 K)',
  b2: 'B2 (blue 2998 K)',
  b3: 'B3 (blue 4103 K)',
  b4: 'B4 (blue 5109 K)',
  b5: 'B5 (blue 6598 K)',
  bh1: 'BH1 (blue-red hybrid 2851 K)',
  rgb1: 'RGB1 (RGB 2840 K)',
  v1: 'V1 (violet 2724 K)',
  v2: 'V2 (violet 4070 K)',
};

export type Calibration = ModuleParams['colorCalibration'];

export const CALIBRATION_PAGE_TITLES: Record<CalibrationPage, string> = {
  illuminant: 'White balance: chromatic adaptation from the scene’s light',
  mixer: 'Channel mixer',
  output: 'Colorfulness, brightness and gray (monochrome), after the mix',
};
/** The parameters each tab edits, to mark the tabs that differ from the defaults. */
export const CALIBRATION_PAGE_KEYS = Object.fromEntries(
  CALIBRATION_PAGES.map((page) => [page, PRESET_GROUPS.colorCalibration![page]!.keys]),
) as Record<CalibrationPage, readonly (keyof Calibration)[]>;

export const MIXER_VIEW_TITLES: Record<MixerView, string> = {
  primaries: 'Each input channel’s hue and purity, and where the white goes',
  whitePreserving: 'Each input channel’s rotation and saturation; whites stay white',
  channels: 'Each output channel as a mix of the input channels',
};
export const CHANNEL_TRACKS = [tracks.channel('#d04a3a'), tracks.channel('#3aa04a'), tracks.channel('#3a6ad0')];
export const NORMALIZE_KEYS = {
  red: 'normalizeRed',
  green: 'normalizeGreen',
  blue: 'normalizeBlue',
  colorfulness: 'normalizeColorfulness',
  brightness: 'normalizeBrightness',
  grey: 'normalizeGrey',
} as const;

/** Soft range of the temperature slider, and its track: the light's colour. */
export const TEMPERATURE_SOFT = [2000, 12000] as const;
export const TEMPERATURE_TRACK = `linear-gradient(to right, ${Array.from({ length: 11 }, (_, i) => {
  const t = TEMPERATURE_SOFT[0] + (i / 10) * (TEMPERATURE_SOFT[1] - TEMPERATURE_SOFT[0]);
  return xyToCss((t >= 4000 ? daylightXy(t) : blackBodyXy(t))!);
}).join(', ')})`;
