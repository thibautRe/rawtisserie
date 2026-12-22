import assert from 'node:assert/strict';
import { test } from 'node:test';
import { usesDepth } from './depth.ts';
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
