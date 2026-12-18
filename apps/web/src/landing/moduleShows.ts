/**
 * The Modules section's showcases: a module, shown on a showcase photo (`VERSIONS`) as its
 * edit is with and without the module's instances (`without`). `crop`: a part of the frame
 * at 100 % ([x, y, width, height] in fractions of it), for what only shows up close, and
 * `modules` change the edit for the occasion. The
 * pairs are `modules/<id>.{before,after}.avif`, rendered by `scripts/landing-modules.ts`:
 * run it again when one changes, or the photo's edit does.
 */
import type { VERSIONS } from './showcase.ts';

/** A module instance as copied from the app (checked by `normalizeEditParams`). */
export interface EditInstance {
  kind: string;
  [key: string]: unknown;
}

export interface ModuleShow {
  id: string;
  photo: keyof typeof VERSIONS;
  /** The module kinds the "before" leaves out. */
  without: readonly string[];
  crop?: readonly [number, number, number, number];
  /** Pixels made this many times bigger (nearest neighbour), to see a crop's detail. */
  zoom?: number;
  /** Instances in place of the recipe's of their kinds: an edit made to show the module. */
  modules?: readonly EditInstance[];
  /** Where the 3:2 tile centres the photo (CSS `object-position`), if not in the middle. */
  position?: string;
  title: string;
  text: string;
}

/** A built-in LUT (`BUILTIN_LUTS`): warm yellows and greens. */
const SUNLIT = '65c56c6e51434122030378fdf34f6c2f702f41d284a06513dcefc2dd556eda1b';

/** Camogli's edit for raw denoise's showcase: denoised, then deblurred hard. */
const DENOISE_EDIT: EditInstance[] = [
  {
    kind: 'rawDenoise',
    enabled: true,
    params: {
      strength: 0.99,
      model: { version: 1, size: 'large', variant: 'multi' },
      noiseLevel: 1.29,
      corrections: [2.82, 3.94, 2.96],
    },
  },
  {
    kind: 'diffuse',
    enabled: true,
    params: {
      iterations: 24,
      radiusCenter: 0,
      radius: 12,
      speed1: -0.25,
      speed2: 0.125,
      speed3: -0.125,
      speed4: 0.0625,
      anisotropy1: 2,
      anisotropy2: 0,
      anisotropy3: 2,
      anisotropy4: 0,
      sharpness: 0,
      edgeSensitivity: 1,
      edgeThreshold: 0,
      luminanceThreshold: 0,
    },
  },
  {
    kind: 'contrastEqualizer',
    enabled: true,
    params: {
      luma: [0.5, 0.549, 0.545, 0.535, 0.597, 0.682],
      chroma: [0.5, 0.5, 0.5, 0.5, 0.5, 0.5],
      edges: [0.5, 0.5, 0.5, 0.5, 0.5, 0.5],
      lumaDenoise: [0, 0, 0, 0, 0, 0],
      chromaDenoise: [0, 0, 0, 0, 0, 0],
      mix: 1,
    },
  },
  {
    kind: 'glow',
    enabled: true,
    params: {
      threshold: 0.5,
      softness: 1,
      radius: 60,
      falloff: 0,
      strength: 0.6,
      hue: 20,
      saturation: 0,
      shape: 'round',
      angle: 0,
      thickness: 0.05,
    },
  },
  { kind: 'exposure', enabled: true, params: { ev: 1.3, black: 0 } },
  {
    kind: 'colorCalibration',
    enabled: true,
    params: {
      illuminant: 'daylight',
      temperature: 4670,
      fluorescent: 'f3',
      led: 'b5',
      x: 0.3127,
      y: 0.329,
      adaptation: 'cat16',
      gamut: 1,
      clip: true,
      red: [1.097647, -0.048905, -0.041986],
      green: [0, 1.028734, -0.026921],
      blue: [0, -0.015831, 1.014838],
      normalizeRed: false,
      normalizeGreen: false,
      normalizeBlue: false,
      logMix: 0,
      mixerStrength: 1,
      colorfulness: [0, 0, 0],
      normalizeColorfulness: false,
      brightness: [0, 0, 0],
      normalizeBrightness: false,
      grey: [0, 0, 0],
      normalizeGrey: false,
    },
  },
  {
    kind: 'colorBalance',
    enabled: true,
    params: {
      hueShift: 0,
      vibrance: 0,
      chroma: [0, 0, 0],
      saturation: [0.2233, 0.35, 0.0033],
      brilliance: [0, 0, 0],
      shadows: {
        temperature: 4720,
        red: [0.777196, 0.127931, 0.094872],
        green: [-0.107005, 0.9435, 0.163505],
        blue: [-0.107005, 0.127931, 0.979074],
        normalizeRed: false,
        normalizeGreen: false,
        normalizeBlue: false,
        logMix: 0,
      },
      midtones: {
        temperature: 6504,
        red: [1.128654, 0, -0.128654],
        green: [-0.075029, 0.976606, 0.098424],
        blue: [-0.075029, 0.029089, 1.04594],
        normalizeRed: false,
        normalizeGreen: false,
        normalizeBlue: false,
        logMix: 0,
      },
      highlights: {
        temperature: 6504,
        red: [1.046656, 0.025563, -0.072218],
        green: [-0.154792, 1.227011, -0.072218],
        blue: [-0.154792, 0.025563, 1.12923],
        normalizeRed: false,
        normalizeGreen: false,
        normalizeBlue: false,
        logMix: 0,
      },
      fulcrum: -1,
      midtonesRange: 3,
      shadowsFalloff: 4,
      highlightsFalloff: 4,
      whiteFulcrum: 3.44,
      strength: 1,
    },
  },
  {
    kind: 'filmic',
    enabled: true,
    autoTune: true,
    params: {
      whiteExposure: 3.82,
      blackExposure: -8.85,
      contrast: 1.41,
      toe: 10,
      shoulder: 11,
      huePreservation: 39,
      bleach: 'medium',
      dynamicRangeScaling: 0,
      autoHardness: true,
      hardness: 4,
      blackTarget: 0.007,
      whiteTarget: 100,
    },
  },
];

export const MODULE_SHOWS: readonly ModuleShow[] = [
  {
    id: 'glow',
    photo: 'carousel',
    without: ['glow'],
    position: '50% 60%',
    title: 'Glow',
    text: 'Bloom, halation and diffusion-filter looks. Mask its source, and the light spreads from your subject alone, past its edges.',
  },
  {
    id: 'primaries',
    photo: 'stockholm',
    without: ['colorPrimaries'],
    title: 'Colour primaries',
    text: 'Precise: move the hue, saturation and brightness of up to twelve control colours, and only them. Hue contrast pushes the hues around a colour away from it, or pulls them in; its split parts them.',
  },
  {
    id: 'balance',
    photo: 'brooklyn',
    without: ['colorBalance'],
    title: 'Colour balance',
    text: 'Chroma, saturation and brilliance by tonal range, split-toning, and film looks that change colour without touching contrast.',
  },
  {
    id: 'denoise',
    photo: 'camogli',
    without: ['rawDenoise'],
    crop: [0.47, 0.42, 0.08, 0.0355],
    zoom: 2,
    // Deblurred hard (diffuse), which the noise doesn't survive without raw denoise.
    modules: DENOISE_EDIT,
    title: 'Raw denoise',
    text: 'A neural network cleans the sensor’s noise before demosaicing, so you can sharpen hard: here a strong deblur, without and with it, at 200 %.',
  },
  {
    id: 'lut',
    photo: 'florence',
    without: ['lut'],
    modules: [
      {
        kind: 'lut',
        enabled: true,
        params: { lut: { id: SUNLIT, name: 'Sunlit' }, interpolation: 'tetrahedral', strength: 1 },
      },
    ],
    title: 'Creative LUTs',
    text: 'Film looks built in, or your own .cube and Hald CLUT files, at the strength you choose, and masked like any module.',
  },
];
