import type { DisplaySpace } from './displaySpace.ts';
import type { Engine } from './gpu/allowed.ts';
import type { FrameTimings } from './timings.ts';
import type {
  EditParams,
  ExportMetadata,
  ExportOptions,
  FocusMap,
  ColorPosition,
  MapKind,
  SensorMapping,
} from '@rawtisserie/pipeline';
import type {
  DenoiseStatus,
  GuideLine,
  IlluminantDetection,
  Overlays,
  ParsedLut,
  PerspectiveCorrection,
  PerspectiveFit,
  PickArea,
  PixelSample,
  Placement,
  Region,
  ToneCurveInput,
} from './protocol.ts';
import type { ScopeMode, ScopeRequest } from './scopes.ts';

export interface Frame {
  /** Transferred to the canvas when shown (`drawBitmap`), so shown once. */
  image: ImageBitmap;
  /** The space the image is encoded for (`displaySpace`, when it was asked for). */
  space: DisplaySpace;
  /** Size of the full-size render, in device pixels; drafts are stretched to it. */
  fullWidth: number;
  fullHeight: number;
  /** Where the full-size render sits in the fitted image: all of it, or a region. */
  placement: Placement;
  /** Size of the (cropped) image at full resolution, i.e. at 100 % zoom. */
  sourceWidth: number;
  sourceHeight: number;
  /** How the image maps to the sensor frame, where shapes live (`shapes.ts`). */
  mapping: SensorMapping;
  /** The scope of the render, if asked for; transferred to its canvas like `image`. */
  scope: { mode: ScopeMode; image: ImageBitmap } | null;
  /** What ran the point operations, when a worker rendered it. */
  engine?: Engine;
  ms: number;
  /** Where `ms` went, step by step (`timings.ts`), when a worker rendered it. */
  timings?: FrameTimings | null;
}

/**
 * A call that failed because the pipeline crashed (WebAssembly trapped: out of memory,
 * mostly, or a panic). The backend starts it again and opens the photo again in it:
 * `reopened` settles once calls work again (rejected if the photo couldn't be opened).
 */
export class PipelineCrash extends Error {
  readonly reopened: Promise<void>;
  constructor(message: string, reopened: Promise<void>) {
    super(message);
    this.name = 'PipelineCrash';
    this.reopened = reopened;
  }
}

/**
 * Renders recipes for one loaded photo. The developer only talks to this, so the
 * pipeline can run locally (wasm worker) or, later, on a render service. Loading the
 * photo is backend-specific and happens before the backend is handed to the developer.
 */
export type LutSource = (id: string) => Promise<ArrayBuffer | null>;

/** Another photo's file by the SHA-256 recipes refer to it by (multiple exposure), or null. */
export type ExposureSource = (sha256: string) => Promise<ArrayBuffer | null>;

/**
 * The open photo's map of a kind (roadmap 4.23: depth, sky; `Developer.encodeMap`'s
 * bytes), or null when there's none to be had: masks' parts of that kind then select
 * everything.
 */
export type MapSource = (kind: MapKind) => Promise<ArrayBuffer | null>;

/** What a map's net reads (`Developer.mapInput`): ImageNet-normalised RGB planes. */
export interface MapNetInput {
  width: number;
  height: number;
  /** `(1, 3, height, width)`. */
  pixels: Float32Array;
}

/** Runs a map's net: its answer for each pixel of the input (depth: nearness; sky: probability). */
export type MapNet = (input: MapNetInput) => Promise<Float32Array>;

/** A kept raw denoise (`DenoiseSource.kept`). */
export interface KeptDenoise {
  bytes: ArrayBuffer;
  from: 'server' | 'browser';
}

/** What raw denoise (roadmap 3.5) asks the page for, and hands it. */
export interface DenoiseSource {
  /** A model's file (`/api/denoise-models/:id`), or null when it can't be had. */
  model(id: string, onProgress?: (fraction: number) => void): Promise<ArrayBuffer | null>;
  /**
   * The photo's raw denoise kept for this key (`denoiseKeyName`, roadmap 3.12), and where
   * it came from, or null: asked before denoising. `onProgress` follows a download.
   */
  kept?(key: string, onProgress?: (fraction: number) => void): Promise<KeptDenoise | null>;
  /**
   * Keep the photo's raw denoise, named by `denoiseKeyName` (for `kept`): where it's
   * kept, once it is. Rejects when the server refused it (it's in this browser still).
   */
  keep?(key: string, file: ArrayBuffer): Promise<'server' | 'browser'>;
}

export interface RenderBackend {
  /**
   * Render within `maxWidth × maxHeight` (only `region` of that if given), as a draft
   * of the render within `full` if given, with `scope` drawn from it. A `compare` render
   * (roadmap M5) shows another recipe beside the edited one: the colour picker and raw
   * denoise keep following the edited one's renders.
   */
  render(
    params: EditParams,
    maxWidth: number,
    maxHeight: number,
    overlays?: Overlays,
    full?: { width: number; height: number; region?: Region | null },
    region?: Region | null,
    scope?: ScopeRequest | null,
    compare?: boolean,
  ): Promise<Frame>;
  /**
   * A small final-quality render within `maxWidth × maxHeight` (menu previews), with
   * caches of its own so it doesn't slow down the interactive renders after it.
   */
  thumbnail(params: EditParams, maxWidth: number, maxHeight: number): Promise<ImageBitmap>;
  /** A final-quality export: the file, typed by its format. */
  export(params: EditParams, options: ExportOptions, metadata: ExportMetadata): Promise<Blob>;
  /**
   * Filmic white/black relative exposures measured on the image, or null: the default
   * range widened to the scene's, or with `fit` the scene's alone ("Max range").
   */
  autoTuneFilmic(
    params: EditParams,
    maxWidth: number,
    maxHeight: number,
    fit?: boolean,
  ): Promise<{ white: number; black: number } | null>;
  /** The scene's light (xy) measured on the input of colour calibration instance `instance`, or null. */
  detectIlluminant(
    params: EditParams,
    instance: string,
    method: IlluminantDetection,
    maxWidth: number,
    maxHeight: number,
  ): Promise<[number, number] | null>;
  /**
   * What a mask's ranges measure on instance `instance`'s input over `area` of what's
   * shown (6 values per pixel: `PICK_CHANNELS`), or null with nothing there.
   */
  pickMaskValues(
    params: EditParams,
    instance: string,
    area: PickArea,
    maxWidth: number,
    maxHeight: number,
  ): Promise<Float32Array | null>;
  /** The light (xy) colour calibration instance `instance` adapts from if `area` is neutral, or null. */
  pickNeutral(
    params: EditParams,
    instance: string,
    area: PickArea,
    maxWidth: number,
    maxHeight: number,
  ): Promise<[number, number] | null>;
  /** What tone curve instance `instance` reads on its input, and the node range that fits it, or null. */
  toneCurveInput(
    params: EditParams,
    instance: string,
    maxWidth: number,
    maxHeight: number,
  ): Promise<ToneCurveInput | null>;
  /** Where colour primaries instance `instance`'s picked colours are now, by their areas (its auto-tune). */
  colorPositions(params: EditParams, instance: string, maxWidth: number, maxHeight: number): Promise<ColorPosition[]>;
  /**
   * Straight lines for perspective guides, on the image before straightening and
   * perspective as rendered within `maxWidth × maxHeight`; some selected already.
   */
  detectLines(params: EditParams, maxWidth: number, maxHeight: number): Promise<GuideLine[]>;
  /** Where the photo is in focus (roadmap 8.9), in the sensor frame. */
  focusMap(): Promise<FocusMap>;
  /** The correction that straightens the selected `lines` (`mode`), or null without enough of them. */
  fitPerspective(params: EditParams, lines: GuideLine[], mode: PerspectiveFit): Promise<PerspectiveCorrection | null>;
  /**
   * Where the LUTs recipes use come from: their packed tables by id, or null when
   * unavailable (the LUT is then skipped). Each is asked for once.
   */
  setLutSource(source: LutSource): void;
  /**
   * Where the other photos multiple exposures blend in come from, by SHA-256 (one that
   * can't be had is skipped). Each is asked for once, until it couldn't be had.
   */
  setExposureSource(source: ExposureSource): void;
  /** Whether the photo `sha256` could be had for renders (asking the source for it if need be). */
  hasExposure(sha256: string): Promise<boolean>;
  /**
   * Where the open photo's maps come from (the source is the photo's: set it again for
   * another). Each kind is asked for once a recipe reads it (`usesMap`) or its view shows,
   * once per photo opened, until it could be had.
   */
  setMapSource(source: MapSource | null): void;
  /**
   * Estimate the open photo's map of `kind` with `net` (roadmap 4.23's runner): its input
   * prepared from the photo, its answer encoded as `Developer.encodeMap` does. Fails if
   * another photo opens meanwhile, so a map is never another photo's.
   */
  estimateMap(kind: MapKind, net: MapNet): Promise<ArrayBuffer>;
  /** Where raw denoise gets its models (and the RAW file, and where it keeps its results). */
  setDenoiseSource(source: DenoiseSource): void;
  /** Follow where the recipe's raw denoise stands; returns the unsubscribe. */
  onDenoiseStatus(listener: (status: DenoiseStatus) => void): () => void;
  /**
   * The colour picker: where the pointer is over the image (normalised in the whole
   * frame), or null, and whether a zoomed-in region shows. The pixel there comes back through `onSample`, and again after
   * every render while the pointer stays.
   */
  pointer(at: [number, number] | null, zoomed: boolean): void;
  /** The pinned samples' places (normalised in the whole frame), read like the pointer's. */
  pins(pins: [number, number][]): void;
  /** Follow the pixel under the pointer (null: none) and the pinned ones; returns the unsubscribe. */
  onSample(listener: (sample: PixelSample | null, pins: (PixelSample | null)[]) => void): () => void;
  /** Decode a LUT file (`.cube`, Hald CLUT PNG). Throws if it isn't one. */
  parseLut(bytes: ArrayBuffer): Promise<ParsedLut>;
  dispose(): void;
}
