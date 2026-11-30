/**
 * What agents read of a photo's focus map (roadmap 8.9, for 8.17's culling): how sharp
 * areas of its frame are, and the map painted over a view as the loupe shows it.
 * `focusView` places the map (sensor frame) on the version's output frame, in cells of
 * two sensor pixels: a view smaller than 100 % covers many of them in a pixel, which
 * shows the sharpest (the smallest value; no edge is the largest).
 */
import type { AreaSharpness, MaskMeasureArea } from '@rawtisserie/api';
import { BLUR_SCALE, FOCUS_ALPHA, FOCUS_TINT, type FocusView, NO_EDGE } from '@rawtisserie/pipeline';
import { inArea } from '../render/measure.ts';

const round = (v: number, digits = 2) => Math.round(v * 10 ** digits) / 10 ** digits;

/** An edge this sharp (σ, sensor pixels) or sharper is in focus at 100 %. */
export const IN_FOCUS = 1;

/** The sharpest cell of `view` in `[x0, x1) × [y0, y1)` (cells), or `NO_EDGE`. */
function sharpestIn(view: FocusView, x0: number, y0: number, x1: number, y1: number): number {
  let best = NO_EDGE;
  for (let y = y0; y < y1; y++) {
    const row = y * view.width;
    for (let x = x0; x < x1; x++) {
      const v = view.cells[row + x]!;
      if (v < best) best = v;
    }
  }
  return best;
}

/**
 * How sharp each area is (the whole frame if none), on `view` of a frame `aspect` wide
 * over high: the blur of the edges measured in it, cell by cell. Tried on bursts: the
 * share in focus and the 25th percentile tell a sharp face from a soft one, but noise
 * finds a few sharp edges anywhere, so they rank shots of a subject better than they
 * judge one alone.
 */
export function sharpnessOf(view: FocusView, areas: MaskMeasureArea[], aspect: number): AreaSharpness[] {
  const list: MaskMeasureArea[] = areas.length ? areas : [{ name: 'whole frame', rect: [0, 0, 1, 1] }];
  return list.map((area) => {
    const edges: { blur: number; x: number; y: number }[] = [];
    for (let j = 0; j < view.height; j++) {
      const y = (j + 0.5) / view.height;
      for (let i = 0; i < view.width; i++) {
        const v = view.cells[j * view.width + i]!;
        if (v === NO_EDGE) continue;
        const x = (i + 0.5) / view.width;
        if (inArea(area, x, y, aspect)) edges.push({ blur: v / BLUR_SCALE, x, y });
      }
    }
    const name = area.name ? { name: area.name } : {};
    if (!edges.length) return { ...name, edges: 0, inFocus: null, p25: null, median: null, sharpestAt: null };
    edges.sort((a, b) => a.blur - b.blur);
    const at = (p: number) => edges[Math.floor(edges.length * p)]!.blur;
    const best = edges.slice(0, Math.max(1, Math.ceil(edges.length * 0.1)));
    return {
      ...name,
      edges: edges.length,
      inFocus: round(edges.filter((e) => e.blur <= IN_FOCUS).length / edges.length),
      p25: round(at(0.25), 1),
      median: round(at(0.5), 1),
      sharpestAt: [
        round(best.reduce((s, e) => s + e.x, 0) / best.length),
        round(best.reduce((s, e) => s + e.y, 0) / best.length),
      ],
    };
  });
}

/**
 * Tint `rgba` (`width × height`, a view of `region` of the frame, fractions) where
 * `view` (the map on the whole frame) has sharp edges, as the loupe's overlay does:
 * each pixel by the sharpest cell under it.
 */
export function paintFocus(
  rgba: Uint8Array,
  width: number,
  height: number,
  view: FocusView,
  region: [number, number, number, number],
) {
  const [x0, y0, x1, y1] = region;
  const cellX = (i: number) => Math.min(view.width, Math.floor((x0 + (i / width) * (x1 - x0)) * view.width));
  const cellY = (j: number) => Math.min(view.height, Math.floor((y0 + (j / height) * (y1 - y0)) * view.height));
  for (let j = 0; j < height; j++) {
    const ya = cellY(j);
    const yb = Math.max(ya + 1, cellY(j + 1));
    for (let i = 0; i < width; i++) {
      const xa = cellX(i);
      const v = sharpestIn(view, xa, ya, Math.max(xa + 1, cellX(i + 1)), Math.min(view.height, yb));
      const a = FOCUS_ALPHA[v]! / 255;
      if (!a) continue;
      const p = (j * width + i) * 4;
      for (let c = 0; c < 3; c++) rgba[p + c] = Math.round(rgba[p + c]! * (1 - a) + FOCUS_TINT[c]! * a);
    }
  }
}
