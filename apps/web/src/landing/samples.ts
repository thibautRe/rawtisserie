/**
 * The landing page's photos: their edits from the library (AVIF, 1400 px on the long
 * side) for the page's gallery, and for the samples the public developer offers
 * (`/develop?sample=`), the RAW file too, its framing and a thumbnail of where it starts.
 *
 * The RAW files are DNGs binned down from the camera's (`crates/pipeline/examples/
 * demo_raw.rs`, ~2000 photosites on the long side, a few MB), opened away from
 * rawtisserie.com, where the originals aren't (`sampleFile.ts`). The public developer starts each from scratch, as a new import
 * (`defaultRecipe`, auto-tuned), framed by the geometry of its version in
 * rawtisserie.com's library (`version`, in the showcase's share). Each `.thumb.avif` is that start,
 * rendered from the DNG at 480 px as the server's render worker does, by
 * `apps/web/scripts/landing-thumbs.ts`: run it again when the start changes (the default
 * recipe, its auto-tune). Bundled with hashed names: cached for good.
 */
import type { ModuleParams } from '@rawtisserie/pipeline';
import { FRAMING } from './sampleFraming.ts';
import { VERSIONS } from './showcase.ts';
import beachRaw from './samples/beach.dng?url';
import beachThumb from './samples/beach.thumb.avif';
import beach from './samples/beach.avif';
import beachBefore from './samples/beach.before.avif';
import bergamo from './samples/bergamo.avif';
import bergamoBefore from './samples/bergamo.before.avif';
import brooklynRaw from './samples/brooklyn.dng?url';
import brooklynThumb from './samples/brooklyn.thumb.avif';
import brooklyn from './samples/brooklyn.avif';
import brooklynBefore from './samples/brooklyn.before.avif';
import camogli from './samples/camogli.avif';
import camogliBefore from './samples/camogli.before.avif';
import cappadociaRaw from './samples/cappadocia.dng?url';
import cappadociaThumb from './samples/cappadocia.thumb.avif';
import cappadocia from './samples/cappadocia.avif';
import cappadociaBefore from './samples/cappadocia.before.avif';
import carousel from './samples/carousel.avif';
import carouselBefore from './samples/carousel.before.avif';
import florenceRaw from './samples/florence.dng?url';
import florenceThumb from './samples/florence.thumb.avif';
import florence from './samples/florence.avif';
import florenceBefore from './samples/florence.before.avif';
import gate from './samples/gate.avif';
import gateBefore from './samples/gate.before.avif';
import stockholmRaw from './samples/stockholm.dng?url';
import stockholmThumb from './samples/stockholm.thumb.avif';
import stockholm from './samples/stockholm.avif';
import stockholmBefore from './samples/stockholm.before.avif';

export interface Photo {
  id: string;
  /** Its version in rawtisserie.com's library, in the showcase's share (`SHOWCASE`): where it opens. */
  version: string;
  /** What it shows, as its alt text and the sample picker's label. */
  title: string;
  /** Its edit, as the library shows it. */
  edited: string;
  /**
   * As it came off the sensor: framed as the edit is (lens correction and geometry),
   * nothing else, by `apps/web/scripts/landing-befores.ts`. The gallery's wipe goes from it.
   */
  before: string;
  /** The edit's width / height, to lay out the gallery before it loads. */
  aspect: number;
}

export interface Sample extends Photo {
  /** The binned RAW file. */
  raw: string;
  /** Its version's framing, which the public developer keeps (none: the whole frame). */
  geometry?: Partial<ModuleParams['geometry']>;
  /** Its start developed, for the picker and while the RAW file loads. */
  thumb: string;
  /** Its width / height as the picker shows it (the edit may be cropped). */
  rawAspect: number;
}

const LANDSCAPE = 1400 / 934;
const PORTRAIT = 934 / 1400;

/** The samples, the first one the landing page's live developer (`LandingPage`). */
const DEMO: (Omit<Sample, 'aspect' | 'rawAspect'> & { aspect?: number })[] = [
  {
    id: 'stockholm',
    version: VERSIONS.stockholm,
    title: 'A blue car in Stockholm',
    edited: stockholm,
    before: stockholmBefore,
    raw: stockholmRaw,
    thumb: stockholmThumb,
    geometry: FRAMING.stockholm,
  },
  {
    id: 'brooklyn',
    version: VERSIONS.brooklyn,
    title: 'Sunset over Brooklyn',
    edited: brooklyn,
    before: brooklynBefore,
    raw: brooklynRaw,
    thumb: brooklynThumb,
    geometry: FRAMING.brooklyn,
  },
  {
    id: 'cappadocia',
    version: VERSIONS.cappadocia,
    title: 'A balloon over Cappadocia',
    edited: cappadocia,
    before: cappadociaBefore,
    raw: cappadociaRaw,
    thumb: cappadociaThumb,
    geometry: FRAMING.cappadocia,
  },
  {
    id: 'florence',
    version: VERSIONS.florence,
    title: 'A street in Florence',
    edited: florence,
    before: florenceBefore,
    raw: florenceRaw,
    thumb: florenceThumb,
    geometry: FRAMING.florence,
  },
  {
    id: 'beach',
    version: VERSIONS.beach,
    title: 'The beach at Camogli',
    edited: beach,
    before: beachBefore,
    raw: beachRaw,
    thumb: beachThumb,
    aspect: 1400 / 932,
    geometry: FRAMING.beach,
  },
];
export const SAMPLES: readonly Sample[] = DEMO.map((s) => ({ aspect: LANDSCAPE, ...s, rawAspect: 3 / 2 }));

const byId = Object.fromEntries(SAMPLES.map((s) => [s.id, s as Photo]));
const portraits: Record<string, Photo> = {
  camogli: {
    id: 'camogli',
    version: VERSIONS.camogli,
    title: 'Camogli at dusk',
    edited: camogli,
    before: camogliBefore,
    aspect: PORTRAIT,
  },
  carousel: {
    id: 'carousel',
    version: VERSIONS.carousel,
    title: 'A carousel in the rain, Zurich',
    edited: carousel,
    before: carouselBefore,
    aspect: PORTRAIT,
  },
  bergamo: {
    id: 'bergamo',
    version: VERSIONS.bergamo,
    title: 'Hills below Bergamo',
    edited: bergamo,
    before: bergamoBefore,
    aspect: PORTRAIT,
  },
  gate: {
    id: 'gate',
    version: VERSIONS.gate,
    title: 'A lit tree behind a gate, Zurich',
    edited: gate,
    before: gateBefore,
    aspect: PORTRAIT,
  },
};
const photo = (id: string) => byId[id] ?? portraits[id]!;

/**
 * The gallery's rows, each filling the width at one height: two on wide screens (their
 * aspects add up to about the same, so the rows are about as tall), pairs on phones,
 * three of them: the gallery is pinned while it develops, so it fits the screen.
 */
export const GALLERY_ROWS: readonly (readonly Photo[])[] = [
  ['stockholm', 'camogli', 'brooklyn', 'carousel', 'bergamo'],
  ['cappadocia', 'gate', 'florence', 'beach'],
].map((row) => row.map(photo));
export const GALLERY_ROWS_NARROW: readonly (readonly Photo[])[] = [
  ['stockholm', 'camogli'],
  ['carousel', 'brooklyn'],
  ['cappadocia', 'gate'],
].map((row) => row.map(photo));
