import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { MODULE_KINDS } from '@rawtisserie/pipeline';
import { PANEL_ORDER } from './panelCatalog.ts';

test("PANEL_ORDER is the module panel's order, and has every kind once", () => {
  const source = readFileSync(new URL('./ModulePanel.tsx', import.meta.url), 'utf8');
  const shown = [...source.matchAll(/\{sections\(\s*'(\w+)'/g)].map((m) => m[1]);
  assert.deepEqual(shown, PANEL_ORDER);
  assert.deepEqual([...PANEL_ORDER].sort(), [...MODULE_KINDS].sort());
});
