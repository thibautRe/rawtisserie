import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type ModulePreset,
  type Style,
  addInstance,
  defaultEditParams,
  findModule,
  styleFromRecipe,
  updateModule,
} from '@rawtisserie/pipeline';
import { appendChange, presetEdit, styleEdit } from './batchEdit.ts';

const preset: ModulePreset = {
  id: 'p',
  name: 'Bright',
  builtIn: false,
  type: 'module',
  moduleKind: 'exposure',
  payload: { version: 6, params: { ev: 2 } },
};

test('a preset is appended after the current entry, dropping undone ones', () => {
  const change = appendChange({ id: 'v', historyEnd: 2, revision: 7, recipe: defaultEditParams }, presetEdit(preset));
  assert.ok(change);
  assert.equal(change.baseRevision, 7);
  const [op] = change.ops;
  assert.ok(op?.type === 'splice');
  assert.equal(op.from, 3);
  assert.equal(op.end, 3);
  assert.equal(op.entries[0]!.label, 'Exposure: preset Bright');
  assert.equal(findModule(op.entries[0]!.recipe, 'exposure')!.params.ev, 2);
});

test('a module preset adds its module when the recipe has none', () => {
  const glow: ModulePreset = { ...preset, moduleKind: 'glow', payload: { version: 6, params: { strength: 1 } } };
  const change = appendChange({ id: 'v', historyEnd: 0, revision: 0, recipe: defaultEditParams }, presetEdit(glow));
  const op = change?.ops[0];
  assert.ok(op?.type === 'splice');
  assert.equal(findModule(op.entries[0]!.recipe, 'glow')?.enabled, true);
});

test('with Shift, a preset goes onto a new instance after the last one, unless its kind takes one', () => {
  const two = addInstance(defaultEditParams, findModule(defaultEditParams, 'exposure')!.id);
  const edit = presetEdit(preset, true);
  assert.equal(edit.label, 'Exposure: preset Bright (new instance)');
  const next = edit.apply(two);
  const exposures = next.modules.filter((m) => m.kind === 'exposure');
  assert.equal(exposures.length, 3);
  assert.deepEqual(
    exposures.slice(0, 2).map((m) => m.params),
    two.modules.filter((m) => m.kind === 'exposure').map((m) => m.params),
  );
  assert.equal(exposures[2]!.params.ev, 2);
  // Without an instance yet, it is the first; filmic takes one only.
  const glow: ModulePreset = { ...preset, moduleKind: 'glow', payload: { version: 6, params: { strength: 1 } } };
  assert.equal(
    presetEdit(glow, true)
      .apply(defaultEditParams)
      .modules.filter((m) => m.kind === 'glow').length,
    1,
  );
  const filmic: ModulePreset = { ...preset, moduleKind: 'filmic', payload: { version: 6, params: {} } };
  assert.equal(presetEdit(filmic, true).label, presetEdit(filmic).label);
});

test('nothing is appended when the recipe already has it', () => {
  const recipe = updateModule(defaultEditParams, 'exposure', { params: { ev: 2 } });
  assert.equal(appendChange({ id: 'v', historyEnd: 1, revision: 1, recipe }, presetEdit(preset)), null);
});

test('styles replace, or append everything with Shift', () => {
  const source = updateModule(defaultEditParams, 'exposure', { params: { ev: 1 } });
  const style: Style = {
    id: 's',
    name: 'Look',
    builtIn: false,
    type: 'style',
    moduleKind: null,
    payload: styleFromRecipe(source, [findModule(source, 'exposure')!.id]),
  };
  const exposures = (appendAll: boolean) => {
    const op = appendChange(
      { id: 'v', historyEnd: 0, revision: 0, recipe: defaultEditParams },
      styleEdit(style, appendAll),
    )?.ops[0];
    assert.ok(op?.type === 'splice');
    return op.entries[0]!.recipe.modules.filter((m) => m.kind === 'exposure').length;
  };
  assert.equal(exposures(false), 1);
  assert.equal(exposures(true), 2);
  assert.equal(styleEdit(style, true).label, 'Style: Look (appended)');
});
