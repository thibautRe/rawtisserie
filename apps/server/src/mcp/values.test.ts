import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_LABEL, agentLabel, cropTo, difference } from './values.ts';

test('key order does not make a value different; a real difference is named by its path', () => {
  const crop = { x: 0.1, y: 0.05, width: 0.8, height: 0.9 };
  assert.equal(difference({ height: 0.9, width: 0.8, y: 0.05, x: 0.1 }, crop, 'crop'), null);
  assert.deepEqual(difference({ ...crop, width: 1.5 }, { ...crop, width: 0.9 }, 'crop'), {
    path: 'crop.width',
    sent: 1.5,
    kept: 0.9,
  });
  const mixer = [
    { hue: 0, saturation: 1 },
    { saturation: 1, hue: 20 },
  ];
  assert.equal(
    difference(
      mixer,
      [
        { saturation: 1, hue: 0 },
        { hue: 20, saturation: 1 },
      ],
      'ranges',
    ),
    null,
  );
  assert.deepEqual(difference([1, 2], [1, 2, 3], 'r'), { path: 'r', sent: [1, 2], kept: [1, 2, 3] });
  // A key normalising adds counts.
  assert.deepEqual(difference({ a: 1 }, { a: 1, b: 2 }, 'p'), { path: 'p.b', sent: undefined, kept: 2 });
});

test('labels fit the history, the agent named in full', () => {
  assert.equal(agentLabel('Exposure: ev 1', 'Claude'), 'Exposure: ev 1 (Claude)');
  const long = agentLabel(`Colour balance: ${'x '.repeat(200)}`, 'Claude Code');
  assert.equal(long.length <= MAX_LABEL, true);
  assert.match(long, /… \(Claude Code\)$/);
});

test('crops: in the frame as seen, grown to an aspect around their centre, fitted in the photo', () => {
  const whole = { x: 0, y: 0, width: 1, height: 1 };
  const frame = { width: 5304, height: 7952 };
  // 4:5 around a rect on the face (the numbers the dev photo gave).
  const face = cropTo(whole, frame, { rect: [0.45, 0.12, 0.95, 0.6], aspect: 0.8 });
  assert.deepEqual(face, { x: 0.4121, y: 0.12, width: 0.5757, height: 0.48 });
  // Inside that crop, the frame being the crop's.
  const cropped = { width: Math.round(5304 * face.width), height: Math.round(7952 * face.height) };
  const inner = cropTo(face, cropped, { rect: [0.1, 0.1, 0.9, 0.9] });
  assert.ok(Math.abs(inner.x - (face.x + 0.1 * face.width)) < 1e-3 && Math.abs(inner.width - 0.8 * face.width) < 1e-3);
  // Too wide to grow: shrunk to fit, centred where it can be.
  const square = cropTo(whole, frame, { aspect: 2 });
  assert.equal(square.width, 1);
  assert.ok(Math.abs((square.width * 5304) / (square.height * 7952) - 2) < 1e-3);
  assert.deepEqual(cropTo(face, cropped, { reset: true }), whole);
});
