/**
 * The Modules section's showcases: a module, shown on a showcase photo (`VERSIONS`) as its
 * edit is with and without the module's instances (`without`). `crop`: a part of the frame
 * at 100 % ([x, y, width, height] in fractions of it), for what only shows up close. The
 * pairs are `modules/<id>.{before,after}.avif`, rendered by `scripts/landing-modules.ts`:
 * run it again when one changes, or the photo's edit does.
 */
import type { VERSIONS } from './showcase.ts';

export interface ModuleShow {
  id: string;
  photo: keyof typeof VERSIONS;
  /** The module kinds the "before" leaves out. */
  without: readonly string[];
  crop?: readonly [number, number, number, number];
  /** Where the 3:2 tile centres the photo (CSS `object-position`), if not in the middle. */
  position?: string;
  title: string;
  text: string;
}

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
    text: 'Move the hue, saturation and brightness of up to twelve control colours. Hue contrast pushes the hues around a colour away from it, or pulls them in; its split parts them.',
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
    crop: [0.45, 0.4, 0.16, 0.071],
    title: 'Raw denoise',
    text: 'A neural network cleans the sensor’s noise before demosaicing, on your graphics card where the browser allows it. Here at 100 %.',
  },
  {
    id: 'lut',
    photo: 'florence',
    without: ['lut'],
    title: 'Creative LUTs',
    text: 'Film looks built in, or your own .cube and Hald CLUT files, at the strength you choose, and masked like any module.',
  },
];
