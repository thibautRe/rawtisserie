import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { MODULE_KINDS } from '@rawtisserie/pipeline';
import { PANEL_ORDER, SPOTLIGHT_SLIDERS } from './panelCatalog.ts';

const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

/** The labels written out of the `ParamSlider`s in `code` (those computed aren't). */
const sliderLabels = (code: string) =>
  [...code.matchAll(/<ParamSlider\b([^]*?)\/>/g)].flatMap((m) => {
    const label = /\blabel="([^"]*)"/.exec(m[1]!);
    return label ? [label[1]!] : [];
  });

test("PANEL_ORDER is the module panel's order, and has every kind once", () => {
  const shown = [...source('./ModulePanel.tsx').matchAll(/\{sections\(\s*'(\w+)'/g)].map((m) => m[1]);
  assert.deepEqual(shown, PANEL_ORDER);
  assert.deepEqual([...PANEL_ORDER].sort(), [...MODULE_KINDS].sort());
});

// `test:spotlight` checks that each slider of the catalogue is where it says; this, that
// a slider added to a module's controls is in the catalogue at all.
test("every slider of a module's controls is in the spotlight's catalogue", () => {
  const mixer = sliderLabels(source('./modulePanel/MixerControls.tsx'));
  const missing = MODULE_KINDS.flatMap((kind) => {
    const listed = new Set((SPOTLIGHT_SLIDERS[kind] ?? []).map((s) => s.label));
    const shown = sliderLabels(source(`./modulePanel/modules/${kind}.tsx`));
    if (kind === 'colorCalibration' || kind === 'colorBalance') shown.push(...mixer);
    return shown.filter((label) => !listed.has(label)).map((label) => `${kind}: ${label}`);
  });
  assert.deepEqual(missing, []);
});
