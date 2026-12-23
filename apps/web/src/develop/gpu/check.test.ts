import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHECK_HEIGHT, CHECK_PIXELS, CHECK_WIDTH, checkKey, gpuFault } from './check.ts';
import type { Description } from './description.ts';

const table = (key: string) => ({ shift: 1, min: 0, minKey: 0, len: 4, table: { name: 'encode', key } });
const pass = (gain: number, mode: 0 | 1 | 2 = 0, key = 'a') =>
  ({
    steps: [
      { kind: 'affine', offset: [0, 0, 0], gain: [gain, gain, gain] },
      { kind: 'toneCurve', mode, norm: 0, luma: [0, 1, 0], gains: table(key), planes: null },
    ],
    masks: null,
    output: { kind: 'linear', toOutput: [], encode: table(key) },
  }) as unknown as Description;

const frame = (level: number) => new Uint8Array(CHECK_WIDTH * CHECK_HEIGHT * 4).fill(level);

test('a drag keeps the key; another branch of the shader changes it', () => {
  assert.equal(checkKey(pass(1)), checkKey(pass(2.5, 0, 'b')));
  assert.notEqual(checkKey(pass(1)), checkKey(pass(1, 2)));
});

test('the pixels checked are finite and positive', () => {
  assert.equal(CHECK_PIXELS.length, CHECK_WIDTH * CHECK_HEIGHT * 3);
  assert.ok(CHECK_PIXELS.every((v) => v > 0 && v <= 8));
});

test('rounding and a few stray pixels pass, a tint does not', () => {
  assert.equal(gpuFault(pass(1), frame(101), frame(100)), null);
  const stray = frame(100);
  for (let i = 0; i < 10; i++) stray[i * 4] = 255;
  assert.equal(gpuFault(pass(1), stray, frame(100)), null);
  const pink = frame(100);
  for (let i = 0; i < pink.length; i += 4) pink[i] = 140;
  assert.match(gpuFault(pass(1), pink, frame(100))!, /1024 of 1024 pixels wrong, by up to 40 levels/);
});
