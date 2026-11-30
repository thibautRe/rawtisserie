import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SensorMapping } from '@rawtisserie/pipeline';
import { gridStep, gridSvg } from '../photos/grid.ts';
import { hueStats, inArea, measureAreas } from '../render/measure.ts';
import { type AgentShape, toAgentShape, toRecipeShape } from './masks.ts';

// A portrait frame of a landscape sensor (turned a quarter: orientation 8), cropped, with
// a little perspective and lens distortion: what a placed shape must come back through.
const sensor = { width: 6000, height: 4000 };
const mapping: SensorMapping = {
  ...sensor,
  // Output (x, y) in normalised output units → sensor pixels: x runs up the sensor, y along it.
  affine: [200, 3800, 0, -3600, 5600, 0],
  perspective: [0.02, -0.01],
  lens: { cx: 3000, cy: 2000, toIndex: 1 / (3600 * 3600), scale: [1, 1.004, 1.012, 1.025] },
};
const frame = { width: 3600, height: 5600, mapping };

const close = (actual: number[], expected: number[], tolerance = 1e-3) =>
  actual.forEach((v, i) => assert.ok(Math.abs(v - expected[i]!) < tolerance, `${actual} ≈ ${expected}`));

test('shapes placed in the frame come back where they were placed', () => {
  const shapes: AgentShape[] = [
    { type: 'ellipse', center: [0.4, 0.35], size: [0.3, 0.2], rotation: 20, feather: 0.05, opacity: 0.8 },
    { type: 'gradient', from: [0.5, 0.6], to: [0.55, 0.4] },
    {
      type: 'polygon',
      points: [
        [0.1, 0.1],
        [0.5, 0.15],
        [0.45, 0.6],
        [0.05, 0.5],
      ],
      smooth: true,
      feather: 0.02,
    },
    {
      type: 'polygon',
      points: [
        [0.2, 0.2],
        [0.8, 0.2],
        [0.5, 0.9],
      ],
      smooth: false,
    },
  ];
  for (const placed of shapes) {
    if (placed.type === 'existing' || placed.type === 'mask') continue;
    const back = toAgentShape(frame, 's1', 'union', toRecipeShape(frame, placed));
    assert.equal(back.type, placed.type);
    if (placed.type === 'ellipse' && back.type === 'ellipse') {
      close(back.center, placed.center);
      close(back.size, placed.size, 2e-3);
      assert.ok(Math.abs(back.rotation! - placed.rotation!) < 0.5, `${back.rotation}`);
      close([back.feather!, back.opacity!], [placed.feather!, placed.opacity!], 2e-3);
    }
    if (placed.type === 'gradient' && back.type === 'gradient') {
      close(back.from, placed.from, 2e-3);
      close(back.to, placed.to, 2e-3);
    }
    if (placed.type === 'polygon' && back.type === 'polygon') {
      back.points.forEach((p, i) => close(p, placed.points[i]!));
      assert.equal(back.smooth, placed.smooth);
      close([back.feather!], [placed.feather ?? 0], 2e-3);
    }
  }
});

test('shapes are stored in the sensor frame', () => {
  const ellipse = toRecipeShape(frame, { type: 'ellipse', center: [0.5, 0.5], size: [0.2, 0.1] });
  assert.equal(ellipse.type, 'ellipse');
  // The frame is the sensor turned a quarter: its width runs along the sensor's height.
  if (ellipse.type === 'ellipse') {
    assert.ok(Math.abs(Math.abs(ellipse.rotation) - Math.PI / 2) < 0.05, `${ellipse.rotation}`);
    assert.ok(ellipse.radii[0] > 0.08 && ellipse.radii[0] < 0.1, `${ellipse.radii}`);
  }
  const raster = toRecipeShape(frame, { type: 'mask', module: 'exposure-2', invert: true });
  assert.deepEqual(raster, { type: 'raster', source: 'exposure-2', invert: true, opacity: 1 });
});

test('areas: rectangles, ellipses (in the frame’s proportions) and polygons', () => {
  assert.ok(inArea({ rect: [0.2, 0.2, 0.4, 0.4] }, 0.3, 0.3, 1));
  assert.ok(!inArea({ rect: [0.2, 0.2, 0.4, 0.4] }, 0.5, 0.3, 1));
  // A circle in a 2:1 frame is half as wide in fractions of the width.
  const circle = { ellipse: { center: [0.5, 0.5] as [number, number], size: [0.25, 0.5] as [number, number] } };
  assert.ok(inArea(circle, 0.6, 0.5, 2));
  assert.ok(!inArea(circle, 0.5, 0.76, 2));
  const triangle = {
    polygon: [
      [0, 0],
      [1, 0],
      [0, 1],
    ] as [number, number][],
  };
  assert.ok(inArea(triangle, 0.2, 0.2, 1));
  assert.ok(!inArea(triangle, 0.8, 0.8, 1));
});

test('hues are measured around the circle', () => {
  const reds = hueStats(Float32Array.from([350, 355, 358, 2, 5, 10, 12, 15, 352, 8]))!;
  assert.ok(reds.p5 >= 345 && reds.p95 <= 20, JSON.stringify(reds));
  assert.ok(reds.median < 10, JSON.stringify(reds));
  const blues = hueStats(Float32Array.from([250, 260, 270]))!;
  assert.equal(blues.median, 260);
});

test('measures per area, the mask where there is one', () => {
  // 2×1 pixels: a bright saturated red one, masked, and a dark grey one.
  const values = Float32Array.from([1, 1.2, 10, 1.5, -2, -3, 1, -4, 0, 0, -4, -4, -4, 0]);
  const [left, right, whole] = measureAreas(values, 2, 1, [
    { name: 'left', rect: [0, 0, 0.5, 1] },
    { name: 'right', rect: [0.5, 0, 1, 1] },
    { rect: [0, 0, 1, 1] },
  ]);
  assert.equal(left!.luminance!.median, 1);
  assert.equal(left!.hue!.median, 10);
  assert.deepEqual(left!.mask, { mean: 1, covered: 1 });
  assert.equal(right!.hue, null);
  assert.equal(right!.saturatedShare, 0);
  assert.equal(whole!.pixels, 2);
  assert.equal(whole!.saturatedShare, 0.5);
});

test('the grid gets finer as the region gets smaller', () => {
  assert.equal(gridStep(1), 0.1);
  assert.equal(gridStep(0.45), 0.05);
  assert.equal(gridStep(0.1), 0.01);
  assert.equal(gridStep(0.01), 0.005);
  const svg = gridSvg(1000, 500, [0.5, 0.25, 0.75, 0.5]);
  assert.match(svg, />0\.60</);
  assert.ok(svg.includes('>0.40<') && !svg.includes('>0.80<') && !svg.includes('>0.20<'));
});
