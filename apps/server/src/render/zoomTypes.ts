import type { EditParams, FocusMap, MapKind, SensorMapping } from '@rawtisserie/pipeline';
import type { InspectOverlay, MaskAreaMeasures, MaskMeasureArea } from '@rawtisserie/api';
import type { ExposureSource, MapSource } from './source.ts';
import type { KeptSource } from './kept.ts';

/** Side of a zoom tile, in pixels of its level. */
export const ZOOM_TILE = 512;

/** What a zoom render reads: see `RenderSource`. */
export interface ZoomSource {
  /** The original's key in the object store. */
  sourceKey: string;
  params: EditParams | null;
  autoDefaults: boolean;
  /** With `autoDefaults`: edits from another application, imported on top of the default recipe. */
  importedEdits: string | null;
  /** With `importedEdits`: the owner's LUTs by name. */
  userLuts: { id: string; name: string }[];
  /** Ids of the LUTs the recipe may use. */
  luts: string[];
  /** The other photos the recipe blends in (multiple exposure). */
  exposures: ExposureSource[];
  /** Where the photo is in focus, if measured already (else the worker measures it). */
  focus: FocusMap | null;
  /** The photo's kept raw denoise, when it's the recipe's (roadmap 3.12). */
  kept: KeptSource | null;
  /** The photo's maps the recipe reads (roadmap 4.23: depth, sky). */
  maps: MapSource[];
}

/** Size of each zoom level: level `n` is the image fitted in its full size / 2ⁿ. */
export type ZoomLevels = { width: number; height: number }[];

/**
 * What the worker is asked: the levels' sizes, or one tile; for agents (roadmap 8.17),
 * the frame and its mapping, a view (with the mask overlay), or a mask's measures.
 */
export type ZoomJob =
  | { kind: 'levels' }
  | { kind: 'tile'; level: number; col: number; row: number; quality: number }
  | { kind: 'frame' }
  | {
      kind: 'view';
      /** Long side of the image. */
      size: number;
      /** Fractions of the frame, `[x0, y0, x1, y1]`. */
      region: [number, number, number, number] | null;
      overlay: InspectOverlay | null;
    }
  | { kind: 'measure'; size: number; instance: string; areas: MaskMeasureArea[] }
  /** The original's fast copy (roadmap 10.4), from the RAW decoded here. */
  | { kind: 'fast' }
  /** What the net of map `map` reads of the photo (roadmap 4.23, `Developer.mapInput`). */
  | { kind: 'mapInput'; map: MapKind }
  /** The photo's map, encoded, from its net's answer (`Developer.encodeMap`). */
  | { kind: 'encodeMap'; map: MapKind; values: Float32Array; width: number; height: number };

export type ZoomRequest = ZoomJob & { jobId: number; source: ZoomSource };

export type ZoomResponse =
  | {
      jobId: number;
      ok: true;
      levels: ZoomLevels;
      /** The focus map, and how this version's frame maps onto it. */
      focus: { map: FocusMap; mapping: SensorMapping } | null;
      /** The focus map, when the worker measured it (to store). */
      measured: FocusMap | null;
    }
  | { jobId: number; ok: true; jpeg: Uint8Array }
  | { jobId: number; ok: true; frame: { width: number; height: number; mapping: SensorMapping } }
  /** RGBA8 pixels. */
  | { jobId: number; ok: true; rgba: Uint8Array; width: number; height: number }
  | { jobId: number; ok: true; areas: MaskAreaMeasures[] }
  /** Null when the file has none (an image, X-Trans, a small file). */
  | { jobId: number; ok: true; fast: Uint8Array | null }
  | { jobId: number; ok: true; mapInput: { width: number; height: number; pixels: Float32Array } }
  | { jobId: number; ok: true; encodedMap: Uint8Array }
  | { jobId: number; ok: false; error: string; notFound?: boolean };
