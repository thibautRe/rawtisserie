/**
 * Statistics of what a mask's ranges measure on its module's input (`maskMeasures`),
 * over areas of the image given in fractions of the frame: what an agent reads to pick a
 * mask's ranges (roadmap 8.17), as the developer's "show the module input" views let a
 * person see them.
 */
import type { MaskAreaMeasures, MaskMeasureArea, MeasureStats, OutputAreaMeasures } from '@rawtisserie/api';

/** Values per pixel of `maskMeasures`: luminance, saturation, hue, red, green, blue, mask. */
const STRIDE = 7;
/** Below this saturation hues fade out of masks (`NEUTRAL_SATURATION` in `ops/mask.rs`). */
const NEUTRAL_SATURATION = 0.1;

/** Whether `(x, y)` (fractions of the frame, `aspect` its width over its height) is in `area`. */
export function inArea(area: MaskMeasureArea, x: number, y: number, aspect: number): boolean {
  if ('rect' in area) {
    const [x0, y0, x1, y1] = area.rect;
    return x >= Math.min(x0, x1) && x <= Math.max(x0, x1) && y >= Math.min(y0, y1) && y <= Math.max(y0, y1);
  }
  if ('ellipse' in area) {
    const { center, size, rotation = 0 } = area.ellipse;
    // In pixels' proportions (height 1), where the rotation is.
    const [dx, dy] = [(x - center[0]) * aspect, y - center[1]];
    const r = (rotation * Math.PI) / 180;
    const [u, v] = [dx * Math.cos(r) + dy * Math.sin(r), -dx * Math.sin(r) + dy * Math.cos(r)];
    const [rx, ry] = [(size[0] * aspect) / 2, size[1] / 2];
    return rx > 0 && ry > 0 && (u / rx) ** 2 + (v / ry) ** 2 <= 1;
  }
  // Even-odd rule.
  const pts = area.polygon;
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i]!;
    const [xj, yj] = pts[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

const round = (v: number, digits = 2) => Math.round(v * 10 ** digits) / 10 ** digits;

/** Percentiles of `values` (sorted in place). */
function stats(values: Float32Array): MeasureStats | null {
  if (!values.length) return null;
  values.sort();
  const at = (p: number) => round(values[Math.min(values.length - 1, Math.floor(p * values.length))]!);
  return { p5: at(0.05), p25: at(0.25), median: at(0.5), p75: at(0.75), p95: at(0.95) };
}

/**
 * Percentiles of hues (degrees), around the circle: measured from the widest gap between
 * them, so that hues either side of 0° (reds) stay together.
 */
export function hueStats(hues: Float32Array): MeasureStats | null {
  if (!hues.length) return null;
  hues.sort();
  let start = hues[0]!;
  let gap = hues[0]! + 360 - hues[hues.length - 1]!;
  for (let i = 1; i < hues.length; i++) {
    if (hues[i]! - hues[i - 1]! > gap) {
      gap = hues[i]! - hues[i - 1]!;
      start = hues[i]!;
    }
  }
  const shifted = hues.map((h) => (h - start + 360) % 360);
  const s = stats(shifted)!;
  const back = (v: number) => round((v + start) % 360, 0);
  return { p5: back(s.p5), p25: back(s.p25), median: back(s.median), p75: back(s.p75), p95: back(s.p95) };
}

/**
 * The measures of each area (the whole frame if none): percentiles of each channel, hues
 * of the pixels saturated enough to have one, and how much of the area the mask covers.
 */
export function measureAreas(
  values: Float32Array,
  width: number,
  height: number,
  areas: MaskMeasureArea[],
): MaskAreaMeasures[] {
  const list: MaskMeasureArea[] = areas.length ? areas : [{ name: 'whole frame', rect: [0, 0, 1, 1] }];
  return list.map((area) => {
    const picked: number[] = [];
    for (let j = 0; j < height; j++) {
      const y = (j + 0.5) / height;
      for (let i = 0; i < width; i++) {
        if (inArea(area, (i + 0.5) / width, y, width / height)) picked.push(j * width + i);
      }
    }
    const channel = (k: number) => Float32Array.from(picked, (p) => values[p * STRIDE + k]!);
    const saturated = picked.filter((p) => values[p * STRIDE + 1]! >= NEUTRAL_SATURATION);
    const masks = picked.map((p) => values[p * STRIDE + 6]!).filter((m) => !Number.isNaN(m));
    return {
      ...(area.name && { name: area.name }),
      pixels: picked.length,
      luminance: stats(channel(0)),
      saturation: stats(channel(1)),
      hue: hueStats(Float32Array.from(saturated, (p) => values[p * STRIDE + 2]!)),
      saturatedShare: picked.length ? round(saturated.length / picked.length) : 0,
      red: stats(channel(3)),
      green: stats(channel(4)),
      blue: stats(channel(5)),
      ...(masks.length && {
        mask: {
          mean: round(masks.reduce((a, b) => a + b, 0) / masks.length),
          covered: round(masks.filter((m) => m >= 0.5).length / masks.length),
        },
      }),
    };
  });
}

/** At or above this (8-bit), a channel is clipped; at or below `CRUSHED`, crushed. */
const CLIPPED = 254;
const CRUSHED = 1;

/**
 * The final image's tones in each area (the whole frame if none), from its 8-bit render
 * (`rgba`, `width × height`): what the agent would read off a histogram and the
 * clipping indicators.
 */
export function outputMeasures(
  rgba: Uint8Array,
  width: number,
  height: number,
  areas: MaskMeasureArea[],
): OutputAreaMeasures[] {
  const list: MaskMeasureArea[] = areas.length ? areas : [{ name: 'whole frame', rect: [0, 0, 1, 1] }];
  return list.map((area) => {
    const lumas: number[] = [];
    let clipped = 0;
    let crushed = 0;
    for (let j = 0; j < height; j++) {
      const y = (j + 0.5) / height;
      for (let i = 0; i < width; i++) {
        if (!inArea(area, (i + 0.5) / width, y, width / height)) continue;
        const p = (j * width + i) * 4;
        const [r, g, b] = [rgba[p]!, rgba[p + 1]!, rgba[p + 2]!];
        lumas.push(((0.2126 * r + 0.7152 * g + 0.0722 * b) / 255) * 100);
        if (Math.max(r, g, b) >= CLIPPED) clipped++;
        if (Math.max(r, g, b) <= CRUSHED) crushed++;
      }
    }
    const n = Math.max(1, lumas.length);
    const histogram = new Array<number>(10).fill(0);
    for (const l of lumas) histogram[Math.min(9, Math.floor(l / 10))]!++;
    return {
      ...(area.name && { name: area.name }),
      luma: stats(Float32Array.from(lumas)) ?? { p5: 0, p25: 0, median: 0, p75: 0, p95: 0 },
      clipped: round(clipped / n, 3),
      crushed: round(crushed / n, 3),
      histogram: histogram.map((h) => round(h / n)),
    };
  });
}
