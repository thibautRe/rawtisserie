import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Lanes, retryDelay } from './queue.ts';

test('a failed render is tried again after 1 min, 10 min, 1 h, then not until the next build', () => {
  assert.deepEqual([1, 2, 3, 4, 10].map(retryDelay), [60_000, 600_000, 3_600_000, null, null]);
});

test('the background lane waits for the front one, and asking for one of its versions moves it there', () => {
  const lanes = new Lanes();
  for (const id of ['old-1', 'old-2', 'old-3']) lanes.pushBackground(id);
  lanes.push('upload');
  lanes.push('old-2'); // edited meanwhile
  lanes.pushBackground('upload'); // already waiting: stays at the front
  assert.equal(lanes.size, 4);
  const order: [string, boolean][] = [];
  for (let next = lanes.shift(); next; next = lanes.shift()) order.push([next.id, next.background]);
  assert.deepEqual(order, [
    ['upload', false],
    ['old-2', false],
    ['old-1', true],
    ['old-3', true],
  ]);
  assert.equal(lanes.size, 0);
});
