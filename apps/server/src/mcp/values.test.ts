import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_LABEL, agentLabel, difference } from './values.ts';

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
