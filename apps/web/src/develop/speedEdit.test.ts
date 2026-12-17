import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type EditParams,
  type ModuleInstance,
  type ModuleParams,
  defaultEditParams,
  originalEditParams,
} from '@rawtisserie/pipeline';
import {
  DEFAULT_BINDINGS,
  activeBindings,
  DEFAULT_SPEED_SETTINGS,
  SPEED_TARGETS,
  type SpeedContext,
  type SpeedGesture,
  bindingConflict,
  changedDefault,
  panelSpeedKeys,
  speedKeyOf,
  keyLabel,
  parseSpeedSettings,
  speedEditOn,
  resolveSpeedTarget,
  speedValue,
  withSpeedValue,
} from './speedEdit.ts';

const ctx: SpeedContext = { original: originalEditParams, asShotIlluminant: [0.3457, 0.3585], imageFormat: null };
const recipe = originalEditParams;

const gestureOf = (params: EditParams, target: keyof typeof SPEED_TARGETS, c = ctx): SpeedGesture => {
  const t = SPEED_TARGETS[target];
  assert.equal(t.type, 'slider');
  const r = resolveSpeedTarget(params, t, c);
  if ('error' in r) assert.fail(r.error);
  return r.gesture;
};
const errorOf = (params: EditParams, target: keyof typeof SPEED_TARGETS, c = ctx) => {
  const t = SPEED_TARGETS[target];
  assert.equal(t.type, 'slider');
  const r = resolveSpeedTarget(params, t, c);
  return 'error' in r ? r.error : null;
};
const paramsOf = <K extends keyof ModuleParams>(p: EditParams, kind: K, id: string) =>
  (p.modules.find((m) => m.id === id && m.kind === kind) as ModuleInstance<K>).params;

test('the default keys are Q W E R over A S D F, by physical key', () => {
  assert.deepEqual(
    DEFAULT_BINDINGS.map((b) => `${keyLabel(b.code, 'qwerty')}:${b.target}`),
    [
      'Q:exposure',
      'W:contrast',
      'E:saturation',
      'R:temperature',
      'A:autoTune',
      'S:toe',
      'D:shoulder',
      'F:rangeScaling',
    ],
  );
  // The same keys on an AZERTY keyboard are labelled A Z E R, Q S D F.
  assert.deepEqual(
    DEFAULT_BINDINGS.map((b) => keyLabel(b.code, 'azerty')),
    ['A', 'Z', 'E', 'R', 'Q', 'S', 'D', 'F'],
  );
  assert.equal(keyLabel('KeyZ', 'qwertz'), 'Y');
  assert.equal(keyLabel('KeyS', 'dvorak'), 'O');
  // Without the browser's word for it, "detected" labels as QWERTY.
  assert.equal(keyLabel('KeyQ', 'auto'), 'Q');
});

test('exposure drives the enabled instance without a mask, and nothing when all have one', () => {
  const masked = { ...defaultEditParams.modules[0]!, id: 'masked', mask: { shapes: [] } } as unknown as ModuleInstance;
  const plain = { ...defaultEditParams.modules[0]!, id: 'plain' } as ModuleInstance;
  const p = { ...recipe, modules: [masked, plain, ...recipe.modules.slice(1)] };
  const g = gestureOf(p, 'exposure');
  assert.equal(g.id, 'plain');
  assert.equal(g.title, 'Exposure 2');
  const moved = withSpeedValue(p, g, 1.5, ctx);
  assert.equal(paramsOf(moved, 'exposure', 'plain').ev, 1.5);
  assert.equal(speedValue(moved, g, ctx), 1.5);
  assert.equal(moved.modules[0], masked);

  const onlyMasked = { ...recipe, modules: [masked, ...recipe.modules.slice(1)] };
  assert.match(errorOf(onlyMasked, 'exposure')!, /has a mask/);
});

test('a kind without any instance is driven through its future one, as the panel shows it', () => {
  const p = { ...recipe, modules: recipe.modules.filter((m) => m.kind !== 'colorBalance') };
  const g = gestureOf(p, 'vibrance');
  assert.equal(g.id, 'colorBalance');
  const moved = withSpeedValue(p, g, 0.3, ctx);
  const added = moved.modules.find((m) => m.kind === 'colorBalance')!;
  assert.equal(added.enabled, true);
  assert.equal((added.params as ModuleParams['colorBalance']).vibrance, 0.3);
});

test('an image has no filmic to drive', () => {
  assert.match(errorOf(recipe, 'contrast', { ...ctx, imageFormat: 'jpeg' })!, /no filmic/);
});

test('global saturation moves the three ranges by as much, from where they started', () => {
  const g = gestureOf(recipe, 'saturation');
  const start = paramsOf(recipe, 'colorBalance', g.id).saturation;
  const moved = withSpeedValue(recipe, g, g.value + 0.2, ctx);
  const after = paramsOf(moved, 'colorBalance', g.id).saturation;
  after.forEach((v, i) => assert.ok(Math.abs(v - (start[i]! + 0.2)) < 1e-4));
  // Back where it started, from the start: no drift.
  const back = withSpeedValue(moved, g, g.value, ctx);
  assert.deepEqual(paramsOf(back, 'colorBalance', g.id).saturation, start);
});

test('dynamic range scaling moves white and black with it', () => {
  const g = gestureOf(recipe, 'rangeScaling');
  const before = paramsOf(recipe, 'filmic', g.id);
  const moved = paramsOf(withSpeedValue(recipe, g, 50, ctx), 'filmic', g.id);
  assert.equal(moved.dynamicRangeScaling, 50);
  assert.ok(moved.whiteExposure > before.whiteExposure);
  assert.ok(moved.blackExposure < before.blackExposure);
});

test('white balance needs a light with a temperature', () => {
  // As shot: the camera's light as a temperature, switched to daylight or black body when moved.
  const g = gestureOf(recipe, 'temperature');
  assert.ok(g.value > 4000 && g.value < 8000, String(g.value));
  const moved = paramsOf(withSpeedValue(recipe, g, 5000, ctx), 'colorCalibration', g.id);
  assert.equal(moved.temperature, 5000);
  assert.ok(moved.illuminant === 'daylight' || moved.illuminant === 'blackBody');
  // Without an as-shot light, or with a custom one, there's nothing to drive.
  assert.match(errorOf(recipe, 'temperature', { ...ctx, asShotIlluminant: null })!, /no temperature/);
  const custom = {
    ...recipe,
    modules: recipe.modules.map((m) =>
      m.kind === 'colorCalibration' ? ({ ...m, params: { ...m.params, illuminant: 'custom' } } as ModuleInstance) : m,
    ),
  };
  assert.match(errorOf(custom, 'temperature')!, /no temperature/);
});

test('a key the developer uses, or another binding has, is refused', () => {
  const b = DEFAULT_BINDINGS;
  assert.equal(bindingConflict('KeyC', b, 'qwerty', null), 'C crops');
  // On Dvorak, C is where QWERTY has I.
  assert.equal(bindingConflict('KeyI', b, 'dvorak', null), 'C crops');
  assert.equal(bindingConflict('KeyQ', b, 'qwerty', null), 'Q is Exposure’s key already');
  assert.equal(bindingConflict('KeyQ', b, 'qwerty', 0), null);
  assert.equal(bindingConflict('KeyG', b, 'qwerty', null), null);
  assert.match(bindingConflict('Space', b, 'qwerty', null)!, /letter/);
});

test('settings read back what they understand', () => {
  assert.equal(parseSpeedSettings(null), DEFAULT_SPEED_SETTINGS);
  assert.equal(parseSpeedSettings('nonsense'), DEFAULT_SPEED_SETTINGS);
  assert.deepEqual(
    parseSpeedSettings(
      JSON.stringify({
        layout: 'azerty',
        bindings: [
          { code: 'KeyG', target: 'vibrance' },
          { code: 'KeyH', target: 'gone' },
          { code: 'Enter', target: 'exposure' },
        ],
      }),
    ),
    { layout: 'azerty', bindings: [{ code: 'KeyG', target: 'vibrance' }] },
  );
});

test('speed edit switched off keeps its keys but drives nothing', () => {
  const off = parseSpeedSettings(JSON.stringify({ ...DEFAULT_SPEED_SETTINGS, on: false }));
  assert.equal(off.on, false);
  assert.equal(speedEditOn(off), false);
  assert.deepEqual(off.bindings, DEFAULT_BINDINGS);
  assert.deepEqual(activeBindings(off), []);
  const on = parseSpeedSettings(JSON.stringify({ ...DEFAULT_SPEED_SETTINGS, on: true }));
  assert.equal(activeBindings(on), on.bindings);
  // Unset: the device's default (on without a touch screen, as under Node).
  assert.equal(parseSpeedSettings(JSON.stringify({ on: 'yes' })).on, undefined);
  assert.equal(speedEditOn(DEFAULT_SPEED_SETTINGS), true);
});

test('a default changed remembers what it was; one added has nothing to revert to', () => {
  const q = DEFAULT_BINDINGS[0]!;
  assert.equal(changedDefault(q), null);
  assert.equal(changedDefault({ ...q, code: 'KeyG' }), q);
  assert.equal(changedDefault({ ...q, target: 'vibrance' }), q);
  assert.equal(changedDefault({ code: 'KeyG', target: 'vibrance' }), null);
  // Stored before origins were kept: a default left as it was is that default.
  const read = parseSpeedSettings(
    JSON.stringify({
      bindings: [
        { code: 'KeyQ', target: 'exposure' },
        { code: 'KeyW', target: 'vibrance' },
      ],
    }),
  );
  assert.deepEqual(read.bindings, [
    { code: 'KeyQ', target: 'exposure', origin: 'KeyQ' },
    { code: 'KeyW', target: 'vibrance' },
  ]);
  assert.deepEqual(parseSpeedSettings(JSON.stringify(DEFAULT_SPEED_SETTINGS)).bindings, DEFAULT_BINDINGS);
});

test('the panel shows each key on the instance it drives, and none it would refuse', () => {
  const plain = { ...recipe.modules[0]!, id: 'plain' } as ModuleInstance;
  const p = { ...recipe, modules: [recipe.modules[0]!, plain, ...recipe.modules.slice(1)] };
  const keys = panelSpeedKeys(p, DEFAULT_BINDINGS, { ...ctx, asShotIlluminant: null }, 'azerty');
  assert.equal(keys[speedKeyOf('exposure', 'exposure')], 'A');
  assert.equal(keys[speedKeyOf('plain', 'exposure')], undefined);
  assert.equal(keys[speedKeyOf('filmic', 'contrast')], 'Z');
  // As shot without the camera's light: no temperature to drive.
  assert.equal(
    Object.keys(keys).some((k) => k.endsWith(' temperature')),
    false,
  );
  // Auto-tune has no slider.
  assert.equal(
    Object.keys(keys).some((k) => k.endsWith(' autoTune')),
    false,
  );
});
