import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CropRect } from '@rawtisserie/pipeline';
import { dragCrop } from './cropDrag.ts';

const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);
const same = (a: CropRect, b: CropRect) => {
  close(a.x, b.x);
  close(a.y, b.y);
  close(a.width, b.width);
  close(a.height, b.height);
};

// A square crop on a square frame: fractions are pixels.
const square = (x: number, y: number, side: number): CropRect => ({ x, y, width: side, height: side });

test('an edge’s middle at a fixed ratio keeps the crop centred across it', () => {
  same(dragCrop('s', square(0.25, 0.1, 0.5), 0, 0.2, 1, 1), square(0.15, 0.1, 0.7));
  same(dragCrop('e', square(0.1, 0.25, 0.5), 0.2, 0, 1, 1), square(0.1, 0.15, 0.7));
  same(dragCrop('n', square(0.25, 0.3, 0.5), 0, 0.1, 1, 1), square(0.3, 0.4, 0.4));
});

test('an edge’s middle grows towards the free side once the other is on the frame’s edge', () => {
  // The left side on the frame's edge: dragging the bottom down still grows the crop, rightwards.
  same(dragCrop('s', square(0, 0.1, 0.5), 0, 0.2, 1, 1), square(0, 0.1, 0.7));
  same(dragCrop('n', square(0.5, 0.4, 0.5), 0, -0.2, 1, 1), square(0.5 - 0.2, 0.2, 0.7));
  // The top on the frame's edge: dragging the right side grows downwards.
  same(dragCrop('e', square(0.1, 0, 0.5), 0.2, 0, 1, 1), square(0.1, 0, 0.7));
  same(dragCrop('w', square(0.4, 0.5, 0.5), -0.2, 0, 1, 1), square(0.2, 0.3, 0.7));
  // Close to one side: centred until it meets it, then shifted.
  same(dragCrop('s', square(0.1, 0, 0.4), 0, 0.4, 1, 1), square(0, 0, 0.8));
});

test('an edge’s middle stops at the frame’s width', () => {
  // A 2:1 frame, a square crop: as tall as the frame, it is half its width at most.
  const r = dragCrop('s', { x: 0, y: 0, width: 0.25, height: 0.5 }, 0, 0.8, 1, 2);
  same(r, { x: 0, y: 0, width: 0.5, height: 1 });
  // A 1:2 crop on a square frame: as tall as the frame, it is half its width at most.
  same(dragCrop('e', { x: 0, y: 0, width: 0.25, height: 0.5 }, 0.8, 0, 0.5, 1), { x: 0, y: 0, width: 0.5, height: 1 });
});

test('free-form edges move alone', () => {
  same(dragCrop('s', square(0, 0.1, 0.5), 0, 0.2, null, 1), { x: 0, y: 0.1, width: 0.5, height: 0.7 });
  same(dragCrop('move', square(0.4, 0.4, 0.5), 0.3, -0.5, null, 1), square(0.5, 0, 0.5));
});
