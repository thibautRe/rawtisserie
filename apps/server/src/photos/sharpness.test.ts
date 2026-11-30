import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BLUR_SCALE, FOCUS_TINT, NO_EDGE } from '@rawtisserie/pipeline';
import { paintFocus, sharpnessOf } from './sharpness.ts';

// 4×2 cells: a sharp left half (σ 0.5) and a soft right half (σ 3), one cell without an edge.
const view = {
  width: 4,
  height: 2,
  cells: Uint8Array.from([0.5, 0.5, 3, 3, 0.5, NO_EDGE / BLUR_SCALE, 3, 3].map((b) => Math.round(b * BLUR_SCALE))),
};

test('sharpness by area: the share of edges in focus, their blur, and where the sharpest are', () => {
  const [left, right, whole] = sharpnessOf(
    view,
    [{ name: 'left', rect: [0, 0, 0.5, 1] }, { name: 'right', rect: [0.5, 0, 1, 1] }, { rect: [0, 0, 1, 1] }],
    2,
  );
  assert.deepEqual(left, { name: 'left', edges: 3, inFocus: 1, p25: 0.5, median: 0.5, sharpestAt: [0.13, 0.25] });
  assert.equal(right!.inFocus, 0);
  assert.equal(right!.median, 3);
  assert.equal(whole!.edges, 7);
  assert.equal(whole!.inFocus, 0.43);
  assert.deepEqual(sharpnessOf(view, [{ rect: [0.25, 0.5, 0.5, 1] }], 2)[0]!.edges, 0);
});

test('the overlay tints a pixel by the sharpest cell under it', () => {
  // A 2×1 view of the whole frame: each pixel covers a 2×2 block of cells.
  const rgba = new Uint8Array(2 * 1 * 4).fill(0);
  paintFocus(rgba, 2, 1, view, [0, 0, 1, 1]);
  assert.deepEqual([...rgba.slice(0, 3)], [...FOCUS_TINT]);
  // σ 3: faintly (the opacity falls cubically with the blur).
  assert.ok(rgba[5]! > 0 && rgba[5]! < 0.15 * FOCUS_TINT[1], `${rgba[5]}`);
});
