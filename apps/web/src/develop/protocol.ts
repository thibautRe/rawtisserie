import type { Timings } from './timings.ts';
import type { Engine } from './gpu/allowed.ts';
import type {
  EditParams,
  ExportMetadata,
  ExportOptions,
  FocusMap,
  ColorPosition,
  MapKind,
  PhotoMetadata,
  SensorMapping,
} from '@rawtisserie/pipeline';
import type { DisplaySpace } from './displaySpace.ts';
import type { ScopeMode, ScopeRequest } from './scopes.ts';

/** A part of a render, in its output pixels. */
/**
 * What picking from the image reads (roadmap 4.5's eyedropper): what a mask's ranges
 * measure on an instance's input (`Developer::pick_mask_values`), or the light colour
 * calibration adapts from if the area is neutral (`Developer::pick_neutral`).
 */
export type PickWhat = 'maskValues' | 'neutral';

/** An area of the image: left, top, right, bottom, in fractions of the whole frame. */
export type PickArea = [number, number, number, number];

export interface Region {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Where a render sits in the whole image fitted within its bounds. */
export interface Placement extends Region {
  /** Size of the whole fitted image. */
  frameWidth: number;
  frameHeight: number;
}

export type WorkerRequest =
  | { type: 'load'; id: number; bytes: ArrayBuffer }
  | {
      type: 'render';
      id: number;
      params: EditParams;
      maxWidth: number;
      maxHeight: number;
      /** Render only this part of the image fitted within the bounds (a zoomed-in view). */
      region: Region | null;
      /** Bounds and region of the full-size render, when this one is a reduced draft. */
      fullWidth: number;
      fullHeight: number;
      fullRegion: Region | null;
      overlays: Overlays;
      /** Also draw this scope of the render (`scopes.ts`), without the overlays. */
      scope: ScopeRequest | null;
      /** A compared recipe (roadmap M5): the colour picker and raw denoise keep following the others. */
      compare: boolean;
      /** The screen's space, which the image is for (`displaySpace.ts`). */
      display: DisplaySpace;
      /**
       * Whether the page shows the bitmap's bytes as they are, in `display`
       * (`presentCanvas.ts`): then made from untagged pixels, which nothing converts.
       */
      untagged: boolean;
      /** Whether the GPU may be used (`gpu/allowed.ts`). */
      gpu: boolean;
    }
  /** A small final-quality render (`Developer.renderThumbnail`), apart from the interactive ones' caches. */
  | { type: 'thumbnail'; id: number; params: EditParams; maxWidth: number; maxHeight: number }
  | {
      type: 'export';
      id: number;
      params: EditParams;
      options: ExportOptions;
      metadata: ExportMetadata;
      /** Whether raw denoise may run on the GPU (`gpu/allowed.ts`). */
      gpu: boolean;
    }
  | { type: 'autoTuneFilmic'; id: number; params: EditParams; maxWidth: number; maxHeight: number; fit: boolean }
  | {
      type: 'detectIlluminant';
      id: number;
      params: EditParams;
      instance: string;
      method: IlluminantDetection;
      maxWidth: number;
      maxHeight: number;
    }
  | { type: 'toneCurveInput'; id: number; params: EditParams; instance: string; maxWidth: number; maxHeight: number }
  | { type: 'colorPositions'; id: number; params: EditParams; instance: string; maxWidth: number; maxHeight: number }
  /**
   * Picking from the image: `area` of instance `instance`'s input (fractions of the whole
   * frame: left, top, right, bottom), read on what's shown (the zoomed-in region when
   * the area is on it, else the whole render; within `maxWidth × maxHeight` before any).
   */
  | {
      type: 'pick';
      id: number;
      params: EditParams;
      instance: string;
      what: PickWhat;
      area: PickArea;
      maxWidth: number;
      maxHeight: number;
    }
  | { type: 'detectLines'; id: number; params: EditParams; maxWidth: number; maxHeight: number }
  /** Where the photo is in focus (roadmap 8.9), whatever the recipe. */
  | { type: 'focusMap'; id: number }
  /** What the net of map `map` reads of the photo (roadmap 4.23, `Developer.mapInput`). */
  | { type: 'mapInput'; id: number; map: MapKind }
  /** The photo's map, encoded, from its net's answer to `mapInput` (`Developer.encodeMap`). */
  | { type: 'encodeMap'; id: number; map: MapKind; values: Float32Array; width: number; height: number }
  | { type: 'fitPerspective'; id: number; params: EditParams; lines: GuideLine[]; mode: PerspectiveFit }
  /** A LUT's packed table, for the recipes that use it (`lutIds`). */
  | { type: 'lut'; id: number; lutId: string; bytes: ArrayBuffer }
  /** Another photo's file, for the recipes that blend it in (`exposurePhotos`). */
  | { type: 'exposure'; id: number; sha256: string; bytes: ArrayBuffer }
  /** One of the open photo's maps (roadmap 4.23: depth, sky), for the recipes that read it (`usesMap`). */
  | { type: 'map'; id: number; bytes: ArrayBuffer }
  /** Decode a LUT file (`.cube`, Hald CLUT PNG): its id and packed form. */
  | { type: 'parseLut'; id: number; bytes: ArrayBuffer }
  /**
   * The colour picker: where the pointer is over the image (normalised in the whole
   * frame), or null when it left, and whether a zoomed-in region shows (read first).
   * Taken in at once; the worker samples between messages.
   */
  | { type: 'pointer'; id: number; at: [number, number] | null; zoomed: boolean }
  /** The colour picker's pinned samples (the pipette), normalised in the whole frame. */
  | { type: 'pins'; id: number; pins: [number, number][] }
  /** A raw denoise model the worker asked for (`needModel`), or null if it can't be had. */
  | { type: 'denoiseModel'; id: number; model: string; bytes: ArrayBuffer | null }
  /**
   * A kept raw denoise the worker asked for (`needKept`, by its `ask`), or null if the
   * page has none: the worker denoises then.
   */
  | { type: 'keptDenoise'; id: number; ask: number; bytes: ArrayBuffer | null };

/** Where the recipe's raw denoise stands (`Developer.denoiseStatus`), as the page sees it. */
export interface DenoiseStatus {
  /**
   * `needsHighRes`: the page's, never the worker's: the photo is in Fast mode (roadmap
   * 10.4), whose copy can't be denoised (the worker says `unsupported`).
   */
  state: 'off' | 'unsupported' | 'needsModel' | 'needsHighRes' | 'pending' | 'ready';
  /** The model's id (`needsModel`). */
  model?: string;
  /** Tiles done and in all (`pending`). */
  done?: number;
  total?: number;
  /** `pending`: the page is asked for a kept denoise of the photo first (`needKept`). */
  looking?: boolean;
  /** The recipe's `denoiseKeyName`, when it has raw denoise. */
  key?: string;
  /** Where its kept denoise stands (roadmap 3.12; added by the page, for `key`). */
  kept?: KeptDenoiseStatus;
  /** Where tiles are denoised (`pending`): on the graphics card once it has done one, on the processor without it. */
  device?: 'gpu' | 'cpu';
  /** Whether the camera has a noise profile (else a generic one is used). */
  profileMatched: boolean;
  /** How much of the model has downloaded, 0 … 1 (`needsModel`; added by the page). */
  download?: number;
  /** The model couldn't be had: why. */
  error?: string;
}

/**
 * A photo's kept raw denoise (roadmap 3.12), as the page sees it: read from the server
 * (`downloading`, `downloaded`) or this browser (`cached`), or, once denoised here, sent
 * to the server (`uploading`, `uploaded`, `failed`) or kept in this browser only
 * (`browserOnly`: a shared photo).
 */
export interface KeptDenoiseStatus {
  state: 'downloading' | 'downloaded' | 'cached' | 'uploading' | 'uploaded' | 'failed' | 'browserOnly';
  /** 0 … 1 (`downloading`, when the size is known). */
  progress?: number;
  /** Why (`failed`). */
  error?: string;
}

/** What the pipeline worker tells the page about raw denoise, unasked. */
export type DenoiseEvent =
  | { kind: 'status'; status: DenoiseStatus }
  | { kind: 'needModel'; model: string }
  /**
   * Before denoising (or asking for a model): a kept raw denoise of the photo for this
   * key (`denoiseKeyName`), if the page has one (`keptDenoise`, answering `ask`).
   */
  | { kind: 'needKept'; key: string; ask: number }
  /** The recipe's raw denoise as a file to keep (roadmap 3.12), named by `denoiseKeyName`. */
  | { kind: 'denoised'; key: string; file: ArrayBuffer };

/** A decoded LUT file. */
export interface ParsedLut {
  /** SHA-256 of its canonical form: what recipes refer to. */
  lutId: string;
  /** Nodes along each axis. */
  size: number;
  bitDepth: number;
  /** What gets uploaded and loaded into the renderers. */
  packed: ArrayBuffer;
}

/**
 * A perspective guide: a line that should become vertical or horizontal, endpoints in
 * the sensor frame (normalised), like shapes. `selected` ones are fitted; `drawn` ones
 * the user drew (the others were detected).
 */
export interface GuideLine {
  a: [number, number];
  b: [number, number];
  vertical: boolean;
  selected: boolean;
  drawn?: boolean;
}

/** Which guides a perspective fit straightens. */
export type PerspectiveFit = 'vertical' | 'horizontal' | 'both';

/** What a perspective fit sets in the geometry module. */
export interface PerspectiveCorrection {
  angle: number;
  vertical: number;
  horizontal: number;
  shear: number;
}

/** What a tone curve instance reads on its input (`Developer::tone_curve_input`). */
export interface ToneCurveInput {
  /** The node range that fits it, EV relative to middle grey. */
  fit: [number, number];
  /** Histograms over `TONE_HISTOGRAM_RANGE`, one per curve in use (one, or red, green, blue), the fullest bin of all at 1. */
  bins: number[][];
}

/** Colour calibration's auto-detection: grey world (textured surfaces) or grey edges. */
export type IlluminantDetection = 'surfaces' | 'edges';

export type WorkerResponse =
  /** `fastBlock`: what a fast copy's sample stands for (roadmap 10.4), 1 for a file. */
  | { type: 'loaded'; id: number; metadata: PhotoMetadata; fastBlock: number; ms: number }
  | {
      type: 'rendered';
      id: number;
      width: number;
      height: number;
      /** Size of the full-size render: what a draft stands in for. */
      fullWidth: number;
      fullHeight: number;
      /** Where the full-size render sits in its image. */
      placement: Placement;
      /** Size of the (cropped) image at full resolution. */
      sourceWidth: number;
      sourceHeight: number;
      /** How the rendered image maps to the sensor frame, where shapes live. */
      mapping: SensorMapping;
      /** Ready to hand to the canvas without touching the pixels on the main thread. */
      bitmap: ImageBitmap;
      /** The scope asked for, if any. */
      scope: { mode: ScopeMode; bitmap: ImageBitmap } | null;
      /** What ran the point operations. */
      engine: Engine;
      ms: number;
      /** Where `ms` went, step by step (`timings.ts`). */
      timings: Timings | null;
      /** How the GPU's colours were wrong, if they were: it's off since (`gpu/check.ts`). */
      gpuFault: string | null;
    }
  | { type: 'thumbnail'; id: number; bitmap: ImageBitmap; ms: number }
  | { type: 'exported'; id: number; file: ArrayBuffer; ms: number }
  | { type: 'autoTunedFilmic'; id: number; white: number | null; black: number | null; ms: number }
  | { type: 'detectedIlluminant'; id: number; xy: [number, number] | null; ms: number }
  /** `maskValues`: 6 per pixel (`PICK_CHANNELS`); `neutral`: the light's xy. Null with nothing there. */
  | { type: 'picked'; id: number; values: Float32Array | null; xy: [number, number] | null; ms: number }
  | { type: 'toneCurveInput'; id: number; input: ToneCurveInput | null; ms: number }
  | { type: 'colorPositions'; id: number; positions: ColorPosition[]; ms: number }
  | { type: 'detectedLines'; id: number; lines: GuideLine[]; ms: number }
  | { type: 'focusMap'; id: number; map: FocusMap; ms: number }
  /** `pixels`: `(1, 3, height, width)`, as the net reads them. */
  | { type: 'mapInput'; id: number; width: number; height: number; pixels: Float32Array; ms: number }
  | { type: 'encodedMap'; id: number; bytes: ArrayBuffer; ms: number }
  | { type: 'fittedPerspective'; id: number; fit: PerspectiveCorrection | null; ms: number }
  | { type: 'lutLoaded'; id: number }
  | ({ type: 'parsedLut'; id: number } & ParsedLut)
  | { type: 'error'; id: number; message: string }
  /** Done, with nothing to say (`denoiseModel`, `keptDenoise`). */
  | { type: 'done'; id: number }
  /** Unasked (`id` 0). */
  | { type: 'denoise'; id: 0; event: DenoiseEvent }
  /** The pixel under the pointer (`pointer`), again after each render; null when there's none to read. */
  | { type: 'sample'; id: 0; sample: PixelSample | null; pins: (PixelSample | null)[] }
  /**
   * Unasked (`id` 0): WebAssembly trapped (out of memory, or a panic), and the pipeline's
   * instance is left broken. The page starts another worker (`LocalRenderBackend`).
   */
  | { type: 'crashed'; id: 0; message: string };

/** One pixel of the render (`Developer::sample`). */
export interface PixelSample {
  /** Where it is, normalised in the whole frame (the pointer's place). */
  at: [number, number];
  /** As the render shows it (8-bit, encoded), without the clipping indicators. */
  display: [number, number, number];
  /** Filmic's input: scene-referred linear Rec.2020. */
  scene: [number, number, number];
  /** Its luminance, EV relative to middle grey. */
  sceneEv: number;
  /** What the tone curve and colour balance instances read there, EV relative to middle grey. */
  reads: { id: string; ev: number[] }[];
}

/** From the pipeline worker to a worker of its denoise pool (`denoisePool.ts`). */
export type DenoiseRequest =
  | { type: 'init'; module: WebAssembly.Module }
  | { type: 'model'; model: string; bytes: ArrayBuffer }
  | {
      type: 'run';
      id: number;
      model: string;
      core: number[];
      size: number;
      xtrans: boolean;
      noise: number[];
      planes: ArrayBuffer;
      /** Its nets on the GPU (`@rawtisserie/pipeline/gpu-denoise`). */
      gpu?: boolean;
    };

export type DenoiseResponse =
  | { type: 'denoised'; id: number; values: ArrayBuffer }
  /** `noGpu`: the GPU can't denoise here (no WebGPU, too little memory, lost). */
  | { type: 'error'; id: number; message: string; noGpu?: boolean };

/** From the pipeline worker to a worker of its pool (`pointPool.ts`). */
export type PointRequest =
  /** The pipeline's wasm module, compiled by the pipeline worker: first, once. */
  | { type: 'init'; module: WebAssembly.Module }
  /**
   * Rows of the spatial image (interleaved linear RGB f32); `asShot`: xy, or empty;
   * `masks`: the drawn planes of the masks over the same rows, one after the other, for
   * the instances `maskIds` (JSON array).
   */
  | {
      type: 'strip';
      width: number;
      height: number;
      pixels: ArrayBuffer;
      asShot: number[];
      maskIds: string;
      masks: ArrayBuffer;
    }
  /** Render the strip for the screen's space; `params` is the recipe as JSON. */
  | { type: 'render'; id: number; params: string; display: DisplaySpace }
  /**
   * Diffuse one channel of a diffuse step (`DiffuseJob`: its parameters as JSON, scale
   * and size; `plane` f32, `mask` u8, 1 inside), answered with the plane diffused.
   */
  | {
      type: 'diffuse';
      id: number;
      params: string;
      scale: number;
      width: number;
      height: number;
      plane: ArrayBuffer;
      mask: ArrayBuffer | null;
    }
  /** Load a LUT's packed table, or unload it. */
  | { type: 'lut'; lutId: string; bytes: ArrayBuffer }
  | { type: 'unloadLut'; lutId: string };

export type PointResponse =
  { type: 'rendered'; id: number; data: ArrayBuffer } | { type: 'error'; id: number; message: string };

/** Clipping indicators painted over interactive renders (`ops/clipping.rs`). */
export interface Overlays {
  display?: { mode: ClipMode; upper?: number; lowerEv?: number } | null;
  sensor?: boolean;
  /** Diagonal stripes of this width (output pixels, fractional for drafts); 0 = solid colour. */
  stripes?: number;
  /** Show where the instance with this id applies (its mask), in yellow, or what `maskView` says. */
  mask?: string | null;
  maskView?: MaskView;
  /** Show what a tone curve instance reads on its input (`clipping::ToneCurveView`). */
  toneCurve?: ToneCurveView | null;
  /** Show where one range of a colour balance instance applies (`clipping::ToneRangeView`). */
  toneRange?: ToneRangeView | null;
  /**
   * Paint `mask`, `toneCurve` and `toneRange` from this recipe rather than the rendered
   * one: a compared render shows the edited image's (same framing). Not sent to Rust.
   */
  recipe?: EditParams;
}

/** Where one of a colour balance instance's ranges applies on its input, in yellow. */
export interface ToneRangeView {
  id: string;
  /** 0: shadows, 1: mid-tones, 2: highlights. */
  range: number;
}

/** What a tone curve instance reads on its input, black at its first node, white at its last. */
export interface ToneCurveView {
  id: string;
  /** With independent channels: the channel shown, 0 … 2. */
  channel: number;
  /** The node whose pixels are tinted yellow, if any. */
  node: number | null;
}

/** What the mask overlay shows of a mask (`clipping::MaskView`). */
export interface MaskView {
  /** The whole mask, or one of its ranges alone (depth, sky: the photo's maps, CPU only). */
  part: 'mask' | 'luminance' | 'saturation' | 'hue' | 'red' | 'green' | 'blue' | MapKind;
  /** The values the part measures on the module's input, in its slider's colours, instead of where it applies. */
  values: boolean;
  /** Which part of the mask `part` shows alone (an index in `Mask.parts`); the first of its kind if absent. */
  index?: number;
}

export type ClipMode = 'anyChannel' | 'luminance' | 'saturation';
