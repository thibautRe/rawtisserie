import type { CropRect } from '@rawtisserie/pipeline';

/** The crop tool's aspect ratio setting. */
export interface CropAspect {
  /** A value of `ASPECTS`. */
  preset: string;
  /** The ratio typed for the `custom` preset, e.g. `51:48` or `16/9`. */
  custom: string;
  /** Height and width swapped (portrait for the landscape presets). */
  flipped: boolean;
}

export const FREE_ASPECT: CropAspect = { preset: 'free', custom: '', flipped: false };

/** Ratios are width / height, landscape: `CropAspect.flipped` gives the portrait ones. */
export const ASPECTS = [
  { value: 'free', label: 'Free', ratio: null },
  { value: 'original', label: 'Original', ratio: 'original' },
  { value: '1:1', label: '1:1', ratio: 1 },
  { value: '5:4', label: '5:4', ratio: 5 / 4 },
  { value: '4:3', label: '4:3', ratio: 4 / 3 },
  { value: '7:5', label: '7:5', ratio: 7 / 5 },
  // ISO 216 paper (A4, A3…, and the B series): √2, which halving keeps.
  { value: 'iso', label: 'ISO paper (A4, A3…)', ratio: Math.SQRT2 },
  { value: '3:2', label: '3:2', ratio: 3 / 2 },
  { value: '16:9', label: '16:9', ratio: 16 / 9 },
  // The Hasselblad XPan's 24×65 mm panoramic frame.
  { value: 'xpan', label: 'XPan (65:24)', ratio: 65 / 24 },
  { value: 'custom', label: 'Custom…', ratio: 'custom' },
] as const;

/** Paper sizes that can be typed as a ratio, long side over short side. */
const PAPERS: Record<string, number> = { letter: 11 / 8.5, legal: 14 / 8.5, tabloid: 17 / 11 };

/**
 * Parse a typed ratio: `51:48`, `16/9`, `16x9`, `16*9`, a plain number such as `2.39`,
 * or a paper size (`A4`, `B5`, `letter`…), landscape.
 */
export function parseAspect(text: string): number | null {
  const paper = text.trim().toLowerCase();
  if (/^[abc]\d{1,2}$/.test(paper)) return Math.SQRT2;
  if (PAPERS[paper]) return PAPERS[paper];
  const num = String.raw`(\d+(?:[.,]\d+)?|[.,]\d+)`;
  const m = new RegExp(String.raw`^\s*${num}\s*(?:[:/x×*]\s*${num}\s*)?$`, 'i').exec(text);
  if (!m) return null;
  const w = Number(m[1]!.replace(',', '.'));
  const h = m[2] === undefined ? 1 : Number(m[2].replace(',', '.'));
  const ratio = w / h;
  // Beyond 1:100, the crop would be a line.
  return Number.isFinite(ratio) && ratio >= 0.01 && ratio <= 100 ? ratio : null;
}

/**
 * The width / height ratio in pixels the crop must keep, or null for free-form.
 * `originalAspect`: the photo's, oriented but not corrected (the frame's can be anything
 * with "Trim borders: Largest area"). Like the presets, "Original" is landscape until flipped.
 */
export function aspectRatio(aspect: CropAspect, originalAspect: number): number | null {
  const preset = ASPECTS.find((a) => a.value === aspect.preset)?.ratio ?? null;
  const original = Math.max(originalAspect, 1 / originalAspect);
  const ratio = preset === 'original' ? original : preset === 'custom' ? parseAspect(aspect.custom) : preset;
  return ratio && aspect.flipped ? 1 / ratio : ratio;
}

/** A preset's label, with its ratio written the other way round when flipped. */
export function aspectLabel(label: string, flipped: boolean): string {
  return flipped ? label.replace(/(\d+):(\d+)/, '$2:$1') : label;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Fit `rect` to an aspect ratio, keeping its centre and area, and staying in the frame. */
export function constrainAspect(rect: CropRect, aspect: number | null, frameAspect: number): CropRect {
  if (!aspect) return rect;
  // In normalised units, width/height must equal aspect / frameAspect.
  const k = aspect / frameAspect;
  let w = Math.sqrt(rect.width * rect.height * k);
  let h = w / k;
  const scale = Math.min(1, 1 / w, 1 / h);
  w *= scale;
  h *= scale;
  return place(rect, w, h);
}

/** Swap the crop's width and height in pixels, around its centre, shrinking it to fit the frame. */
export function flipCrop(rect: CropRect, frameAspect: number): CropRect {
  let w = rect.height / frameAspect;
  let h = rect.width * frameAspect;
  const scale = Math.min(1, 1 / w, 1 / h);
  w *= scale;
  h *= scale;
  return place(rect, w, h);
}

/** A `w` × `h` rectangle centred on `rect`'s centre, moved into the frame. */
function place(rect: CropRect, w: number, h: number): CropRect {
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  return { x: clamp(cx - w / 2, 0, 1 - w), y: clamp(cy - h / 2, 0, 1 - h), width: w, height: h };
}

/** Whether the crop leaves anything out. */
export const isCropped = (c: CropRect) => c.x !== 0 || c.y !== 0 || c.width !== 1 || c.height !== 1;

/** Whether the crop is taller than wide, in pixels. */
export const isPortrait = (rect: CropRect, frameAspect: number) => rect.height > rect.width * frameAspect;

/**
 * A ratio (> 0) as text for a custom ratio field, landscape: a preset's within 0.3 %,
 * else a small fraction within 0.2 % (`7:6`), else the closest preset's.
 */
export function aspectText(ratio: number): string {
  const r = Math.max(ratio, 1 / ratio);
  const presets = ASPECTS.flatMap((a) =>
    typeof a.ratio === 'number'
      ? [{ ratio: a.ratio, text: a.value === 'iso' ? 'A4' : a.value === 'xpan' ? '65:24' : a.value }]
      : [],
  );
  const err = (x: number) => Math.abs(Math.log(x / r));
  const closest = presets.reduce((best, p) => (err(p.ratio) < err(best.ratio) ? p : best));
  if (err(closest.ratio) < 0.003) return closest.text;
  for (let d = 1; d <= 10; d++) {
    const n = Math.round(r * d);
    if (err(n / d) < 0.002) return `${n}:${d}`;
  }
  return closest.text;
}
