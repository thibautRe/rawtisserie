import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mapsUsed, usesDepth, usesMap } from './maps.ts';
import { type EditParams, type ModuleInstance, defaultEditParams, defaultMask, maskPart } from './params.ts';

test('usesDepth: an enabled instance whose mask has a depth range', () => {
  const recipe = defaultEditParams;
  assert.equal(usesDepth(recipe), false);
  const masked = (mask: Partial<typeof defaultMask>, enabled = true): EditParams => ({
    ...recipe,
    modules: recipe.modules.map((m, i) =>
      i === 0 ? ({ ...m, enabled, mask: { ...defaultMask, ...mask } } as ModuleInstance) : m,
    ),
  });
  const depth = { parts: [maskPart({ kind: 'depth', range: [0, 0, 0.3, 0.4] })] };
  assert.equal(usesDepth(masked(depth)), true);
  assert.equal(usesDepth(masked(depth, false)), false);
  assert.equal(usesDepth(masked({ ...depth, enabled: false })), false);
  assert.equal(usesDepth(masked({ parts: [maskPart({ kind: 'luminance', range: [-1, 0, 1, 2] })] })), false);
});

test('mapsUsed: each kind of map the enabled masks read, once', () => {
  const recipe = defaultEditParams;
  const masked = (...parts: ReturnType<typeof maskPart>[]): EditParams => ({
    ...recipe,
    modules: recipe.modules.map((m, i) =>
      i === 0 ? ({ ...m, mask: { ...defaultMask, parts } } as ModuleInstance) : m,
    ),
  });
  assert.deepEqual(mapsUsed(recipe), []);
  const sky = maskPart({ kind: 'sky', range: [0.3, 0.6, 1, 1] });
  const depth = maskPart({ kind: 'depth', range: [0, 0, 0.3, 0.4] });
  assert.deepEqual(mapsUsed(masked(sky)), ['sky']);
  assert.equal(usesMap(masked(sky), 'sky'), true);
  assert.equal(usesDepth(masked(sky)), false);
  assert.deepEqual(mapsUsed(masked(sky, depth, sky)).sort(), ['depth', 'sky']);
});
