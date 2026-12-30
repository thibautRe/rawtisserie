import type { CropRect } from '@rawtisserie/pipeline';

export type CropHandle = 'move' | 'n' | 's' | 'e' | 'w' | 'nw' | 'ne' | 'sw' | 'se';

const MIN = 0.02;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * The crop after dragging `handle` by (`dx`, `dy`), in fractions of the uncropped frame,
 * from `start`. `aspect` is the required width/height ratio in pixels (null: free-form),
 * `frameAspect` the uncropped frame's.
 */
export function dragCrop(
  handle: CropHandle,
  start: CropRect,
  dx: number,
  dy: number,
  aspect: number | null,
  frameAspect: number,
): CropRect {
  const s = start;
  if (handle === 'move') return { ...s, x: clamp(s.x + dx, 0, 1 - s.width), y: clamp(s.y + dy, 0, 1 - s.height) };
  let { x, y, width, height } = s;
  let right = x + width;
  let bottom = y + height;
  if (handle.includes('w')) x = clamp(s.x + dx, 0, right - MIN);
  if (handle.includes('e')) right = clamp(right + dx, x + MIN, 1);
  if (handle.includes('n')) y = clamp(s.y + dy, 0, bottom - MIN);
  if (handle.includes('s')) bottom = clamp(bottom + dy, y + MIN, 1);
  width = right - x;
  height = bottom - y;
  if (aspect) {
    const k = aspect / frameAspect;
    // An edge's middle: the crop stays centred across it, both sides moving alike, until
    // one side meets the frame's edge; it then grows towards the other side.
    if (handle === 'n' || handle === 's') {
      const cx = s.x + s.width / 2;
      width = Math.min(height * k, 1);
      height = width / k;
      if (handle === 'n') y = bottom - height;
      x = cx - width / 2;
    } else if (handle === 'e' || handle === 'w') {
      const cy = s.y + s.height / 2;
      height = Math.min(width / k, 1);
      width = height * k;
      if (handle === 'w') x = right - width;
      y = cy - height / 2;
    } else {
      // A corner: driven by the dominant axis of the drag, the opposite corner anchored.
      if (Math.abs(dy) > Math.abs(dx)) width = height * k;
      else height = width / k;
      if (width > 1) [width, height] = [1, 1 / k];
      if (height > 1) [width, height] = [k, 1];
      if (handle.includes('w')) x = right - width;
      if (handle.includes('n')) y = bottom - height;
    }
    x = clamp(x, 0, 1 - width);
    y = clamp(y, 0, 1 - height);
  }
  return { x, y, width, height };
}
