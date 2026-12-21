import assert from 'node:assert/strict';
import { test } from 'node:test';
import { usesDepth } from './depth.ts';
import { type EditParams, type ModuleInstance, defaultEditParams, defaultMask } from './params.ts';

test('usesDepth: an enabled instance whose mask has a depth range', () => {
  const recipe = defaultEditParams;
  assert.equal(usesDepth(recipe), false);
  const masked = (mask: Partial<typeof defaultMask>, enabled = true): EditParams => ({
    ...recipe,
    modules: recipe.modules.map((m, i) =>
      i === 0 ? ({ ...m, enabled, mask: { ...defaultMask, ...mask } } as ModuleInstance) : m,
    ),
  });
  assert.equal(usesDepth(masked({ depth: [0, 0, 0.3, 0.4] })), true);
  assert.equal(usesDepth(masked({ depth: [0, 0, 0.3, 0.4] }, false)), false);
  assert.equal(usesDepth(masked({ depth: [0, 0, 0.3, 0.4], enabled: false })), false);
  assert.equal(usesDepth(masked({ luminance: [-1, 0, 1, 2] })), false);
});
