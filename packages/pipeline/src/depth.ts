/**
 * Depth maps (roadmap 4.23, `crates/pipeline/src/depth.rs`): how far each part of a
 * photo is, which masks' depth parts read. One per photo, estimated by a
 * neural net (`DEPTH_MODEL`) from the photo as `Developer.depthInput` prepares it, and
 * encoded by `Developer.depthMap`; renderers take it with `Developer.loadDepth`.
 */
import { type EditParams, maskApplies } from './params.ts';

/**
 * The net that made a photo's map. A new one is a new id, and `DEPTH_VERSION` with it:
 * maps from another are estimated again.
 */
export const DEPTH_MODEL = 'distill-any-depth-small-v1';
/** Stored with a photo's map (`photos.depth_version`): which model made it. */
export const DEPTH_VERSION = 1;

/**
 * Whether `params` reads the photo's depth map: an enabled instance's mask with a depth
 * part (multiple exposure's has none: its mask is made on the base).
 */
export function usesDepth(params: EditParams): boolean {
  return params.modules.some(
    (m) =>
      m.enabled && m.kind !== 'multipleExposure' && !!m.mask?.parts.some((p) => p.kind === 'depth') && maskApplies(m),
  );
}
