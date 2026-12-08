/**
 * The landing page's photos: their edits from the library (AVIF, 1400 px on the long
 * side) for the page's gallery, and for the demo's, the RAW file too, its framing and a
 * thumbnail of where the demo starts.
 *
 * The RAW files are DNGs binned down from the camera's (`crates/pipeline/examples/
 * demo_raw.rs`, ~2000 photosites on the long side, a few MB), so the demo loads quickly
 * yet develops the sensor's data. The demo starts each from scratch, as a new import
 * (`defaultRecipe`, auto-tuned), framed by the geometry of its version in
 * rawtisserie.com's library (`version`, in the showcase's share). Each `.thumb.avif` is that start,
 * rendered from the DNG at 480 px as the server's render worker does. Bundled with
 * hashed names: cached for good.
 */
import type { ModuleParams } from '@rawtisserie/pipeline';
import beachRaw from './samples/beach.dng?url';
import beachThumb from './samples/beach.thumb.avif';
import beach from './samples/beach.avif';
import bergamo from './samples/bergamo.avif';
import brooklynRaw from './samples/brooklyn.dng?url';
import brooklynThumb from './samples/brooklyn.thumb.avif';
import brooklyn from './samples/brooklyn.avif';
import camogli from './samples/camogli.avif';
import cappadociaRaw from './samples/cappadocia.dng?url';
import cappadociaThumb from './samples/cappadocia.thumb.avif';
import cappadocia from './samples/cappadocia.avif';
import carousel from './samples/carousel.avif';
import florenceRaw from './samples/florence.dng?url';
import florenceThumb from './samples/florence.thumb.avif';
import florence from './samples/florence.avif';
import gate from './samples/gate.avif';
import stockholmRaw from './samples/stockholm.dng?url';
import stockholmThumb from './samples/stockholm.thumb.avif';
import stockholm from './samples/stockholm.avif';

export interface Photo {
  id: string;
  /** Its version in rawtisserie.com's library, in the showcase's share (`SHOWCASE`): where it opens. */
  version: string;
  /** What it shows, as its alt text and the demo picker's label. */
  title: string;
  /** Its edit, as the library shows it. */
  edited: string;
  /** The edit's width / height, to lay out the gallery before it loads. */
  aspect: number;
}

export interface Sample extends Photo {
  /** The binned RAW file. */
  raw: string;
  /** Its version's framing, which the demo keeps (none: the whole frame). */
  geometry?: Partial<ModuleParams['geometry']>;
  /** Its start developed, for the picker and while the RAW file loads. */
  thumb: string;
  /** Its width / height as the demo shows it (the edit may be cropped). */
  rawAspect: number;
}

const LANDSCAPE = 1400 / 934;
const PORTRAIT = 934 / 1400;

/** The demo's photos, the first one shown first. Landscape: they fill its stage best. */
const DEMO: (Omit<Sample, 'aspect' | 'rawAspect'> & { aspect?: number })[] = [
  {
    id: 'stockholm',
    version: '052225a6-9c60-41ce-b8ed-09a44b2c2e06',
    title: 'A blue car in Stockholm',
    edited: stockholm,
    raw: stockholmRaw,
    thumb: stockholmThumb,
    geometry: { angle: 0.67, vertical: 4.69, autoCrop: 'aspect' },
  },
  {
    id: 'brooklyn',
    version: 'c9c8f896-a798-46cc-ab6f-fb0c3be819a4',
    title: 'Sunset over Brooklyn',
    edited: brooklyn,
    raw: brooklynRaw,
    thumb: brooklynThumb,
    geometry: { flipHorizontal: true },
  },
  // No geometry.
  {
    id: 'cappadocia',
    version: 'abba21c9-e08e-4664-b0d5-0429451609bb',
    title: 'A balloon over Cappadocia',
    edited: cappadocia,
    raw: cappadociaRaw,
    thumb: cappadociaThumb,
  },
  {
    id: 'florence',
    version: '7c2d803f-4dc3-471a-b48d-0d48a0eecefe',
    title: 'A street in Florence',
    edited: florence,
    raw: florenceRaw,
    thumb: florenceThumb,
    geometry: {
      angle: -1.1512,
      vertical: 10.1756,
      aspect: 0.0229,
      autoCrop: 'off',
      crop: { x: 0.041179, y: 0.029701, width: 0.944895, height: 0.942548 },
    },
  },
  {
    id: 'beach',
    version: 'cc81950e-0d69-427b-9ed7-003818a3c201',
    title: 'The beach at Camogli',
    edited: beach,
    raw: beachRaw,
    thumb: beachThumb,
    aspect: 1400 / 932,
    geometry: {
      angle: 1.31,
      vertical: 3.27,
      aspect: 0.00628,
      autoCrop: 'off',
      crop: { x: 0.002957, y: 0.03788, width: 0.942823, height: 0.92584 },
    },
  },
];
export const SAMPLES: readonly Sample[] = DEMO.map((s) => ({ aspect: LANDSCAPE, ...s, rawAspect: 3 / 2 }));

const byId = Object.fromEntries(SAMPLES.map((s) => [s.id, s as Photo]));
const portraits: Record<string, Photo> = {
  camogli: {
    id: 'camogli',
    version: '4cde99fc-bae8-4d31-b24d-707e674bbf13',
    title: 'Camogli at dusk',
    edited: camogli,
    aspect: PORTRAIT,
  },
  carousel: {
    id: 'carousel',
    version: '41c7773a-2252-4187-97a2-5080c08e98f8',
    title: 'A carousel in the rain, Zurich',
    edited: carousel,
    aspect: PORTRAIT,
  },
  bergamo: {
    id: 'bergamo',
    version: '2dec4055-2b91-4c08-bc46-256f5e8945b9',
    title: 'Hills below Bergamo',
    edited: bergamo,
    aspect: 991 / 1400,
  },
  gate: {
    id: 'gate',
    version: '3f17f1bb-8815-4de1-aa19-190d76b45a1f',
    title: 'A lit tree behind a gate, Zurich',
    edited: gate,
    aspect: PORTRAIT,
  },
};
const photo = (id: string) => byId[id] ?? portraits[id]!;

/**
 * The gallery's rows, each filling the width at one height: two on wide screens (their
 * aspects add up to about the same, so the rows are about as tall), pairs on phones.
 */
export const GALLERY_ROWS: readonly (readonly Photo[])[] = [
  ['stockholm', 'camogli', 'brooklyn', 'carousel', 'bergamo'],
  ['cappadocia', 'gate', 'florence', 'beach'],
].map((row) => row.map(photo));
export const GALLERY_ROWS_NARROW: readonly (readonly Photo[])[] = [
  ['stockholm', 'camogli'],
  ['carousel', 'brooklyn'],
  ['cappadocia', 'gate'],
  ['bergamo', 'florence'],
  ['beach'],
].map((row) => row.map(photo));
