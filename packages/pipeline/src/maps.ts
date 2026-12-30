/**
 * Photo maps (roadmap 4.23, `crates/pipeline/src/maps.rs`): what a neural net measured of
 * a photo, which masks' depth and sky parts select a range of. One per photo and kind,
 * estimated by the kind's net (`MAP_MODELS`) from the photo as `Developer.mapInput`
 * prepares it, and encoded by `Developer.encodeMap`; renderers take it with
 * `Developer.loadMap`.
 */
import { type EditParams, maskApplies } from './params.ts';

/** What a map measures: how far each part is, or how likely it's sky. */
export const MAP_KINDS = ['depth', 'sky'] as const;
export type MapKind = (typeof MAP_KINDS)[number];

/**
 * The net that makes each kind's maps. A new one is a new id, and its `MAP_VERSIONS`
 * with it: maps from another are estimated again.
 */
export const MAP_MODELS: Record<MapKind, string> = {
  depth: 'distill-any-depth-small-v1',
  sky: 'skyseg-u2net-v1',
};
/** Stored with a photo's map (`photos.depth_version`, `sky_version`): which model made it. */
export const MAP_VERSIONS: Record<MapKind, number> = { depth: 1, sky: 1 };

/** How each kind's net is run: its input's and output's names (ONNX). */
export const MAP_NETS: Record<MapKind, { input: string; output: string }> = {
  depth: { input: 'pixel_values', output: 'nearness' },
  sky: { input: 'input.1', output: '1959' },
};

export const DEPTH_MODEL = MAP_MODELS.depth;
export const DEPTH_VERSION = MAP_VERSIONS.depth;

/**
 * Whether `params` reads the photo's map of `kind`: an enabled instance's mask with a
 * part of that kind (multiple exposure's has none: its mask is made on the base).
 */
export function usesMap(params: EditParams, kind: MapKind): boolean {
  return params.modules.some(
    (m) => m.enabled && m.kind !== 'multipleExposure' && !!m.mask?.parts.some((p) => p.kind === kind) && maskApplies(m),
  );
}

/** The kinds of map `params` reads (`usesMap`). */
export const mapsUsed = (params: EditParams): MapKind[] => MAP_KINDS.filter((k) => usesMap(params, k));

export const usesDepth = (params: EditParams) => usesMap(params, 'depth');
