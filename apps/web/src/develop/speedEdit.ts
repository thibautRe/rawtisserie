/**
 * Speed edit (roadmap 2.6): a key held or tapped takes one slider of the module panel, and
 * the mouse (its moves or its wheel) drives it, as Capture One's Speed Edit does. This
 * file is the model: what a key can drive (`SPEED_TARGETS`), on which instance and from
 * which values (`resolveSpeedTarget`), the keys (`SpeedBinding`, by physical key) and how
 * they're labelled (`KeyLayout`), kept on this device (`speedEditSettings`). The gesture
 * itself is `useSpeedEdit.ts`.
 *
 * Keys are physical (`KeyboardEvent.code`), so a binding stays where it is on the keyboard
 * whatever the layout: Q, W, E, R on a QWERTY keyboard are A, Z, E, R on an AZERTY one.
 * The layout only says what the keys are labelled, read from the browser when it can
 * (`navigator.keyboard`, Chromium), otherwise picked.
 */
import {
  type EditParams,
  MODULE_TITLES,
  type ModuleInstance,
  type ModuleKind,
  type ModuleParams,
  RAW_ONLY_KINDS,
  type Xy,
  asShotTemperature,
  instanceDefaults,
  setTemperature,
  updateInstance,
} from '@rawtisserie/pipeline';
import { instanceTitle } from './changes.ts';
import { type FilmicRange, moveRange, pickRange } from './filmicRange.ts';
import * as specs from './modulePanel/sliderSpecs.ts';
import {
  GRADING_COLOR_TRACKS,
  GRADING_GREY_TRACKS,
  GRADING_HARD,
  type SliderSpec,
  mean3,
} from './modulePanel/sliderSpecs.ts';

// ── Targets ─────────────────────────────────────────────────────────────────

/** What a recipe's values mean for this photo. */
export interface SpeedContext {
  /** The photo's original (history at 0): what a new instance starts from. */
  original: EditParams;
  /** The file's as-shot light (`PhotoMetadata.asShotIlluminant`). */
  asShotIlluminant: Xy | null;
  /** Not a RAW file: no filmic (`RAW_ONLY_KINDS`). */
  imageFormat: string | null;
}

/** A slider of the module panel, where the spotlight would find it (`findTarget`). */
export interface PanelControl {
  label: string;
  /** Which of the sliders with that label, in the module (Global under Saturation: 1). */
  nth?: number;
  /** The tabs it's on (`InstanceView` fields, as the spotlight's views). */
  view?: Readonly<Record<string, string>>;
}

interface SliderTargetOf<K extends ModuleKind> {
  type: 'slider';
  kind: K;
  /** What it's called on its own: in the bar, the keys' list and errors. */
  name: string;
  control: PanelControl;
  slider: SliderSpec;
  /** Why this instance can't be driven so (null: it can). */
  refuse?: (p: ModuleParams[K], ctx: SpeedContext) => string | null;
  read: (p: ModuleParams[K], ctx: SpeedContext) => number;
  /** The parameters at `v`, from those the gesture started with. */
  write: (start: ModuleParams[K], v: number, ctx: SpeedContext) => Partial<ModuleParams[K]>;
}

export type SliderTarget = { [K in ModuleKind]: SliderTargetOf<K> }[ModuleKind];

export interface ActionTarget {
  type: 'action';
  name: string;
}

export type SpeedTarget = SliderTarget | ActionTarget;

const slider = <K extends ModuleKind>(t: Omit<SliderTargetOf<K>, 'type'>) =>
  ({ type: 'slider', ...t }) as unknown as SliderTarget;

/** A numeric parameter, as `Editor.bind` binds it. */
const param = <K extends ModuleKind>(
  kind: K,
  key: keyof ModuleParams[K] & string,
  name: string,
  spec: SliderSpec,
  label = name,
) =>
  slider<K>({
    kind,
    name,
    control: { label },
    slider: spec,
    read: (p) => p[key] as number,
    write: (_, v) => ({ [key]: v }) as Partial<ModuleParams[K]>,
  });

/** Filmic's white, black or scaling: they move each other (`filmicRange.ts`), from where they started. */
const filmicRange = (key: keyof FilmicRange, name: string, spec: SliderSpec, label: string) =>
  slider<'filmic'>({
    kind: 'filmic',
    name,
    control: { label },
    slider: spec,
    read: (p) => p[key],
    write: (start, v) => moveRange(pickRange(start), key, v),
  });

const GRADING = ['chroma', 'saturation', 'brilliance'] as const;

/**
 * Colour balance's Global slider of a grading group: the ranges' average, moving all three
 * by as much from where they started (as `bindGrading` does).
 */
const grading = (key: (typeof GRADING)[number], name: string) =>
  slider<'colorBalance'>({
    kind: 'colorBalance',
    name,
    // Global is the first of each group's sliders, and the groups are in this order.
    control: { label: 'Global', nth: GRADING.indexOf(key), view: { balance: 'master' } },
    slider: {
      ...specs.BALANCE_GRADING_SLIDER,
      track: (key === 'brilliance' ? GRADING_GREY_TRACKS : GRADING_COLOR_TRACKS)[0],
    },
    read: (p) => mean3(p[key]),
    write: (start, v) => {
      const shift = v - mean3(start[key]);
      const clamp = (x: number) => Math.min(GRADING_HARD, Math.max(-GRADING_HARD, x));
      return { [key]: start[key].map((x) => Math.round(clamp(x + shift) * 1e4) / 1e4) };
    },
  });

/** The temperature colour calibration's slider shows: under "as shot" too, at the camera's light. */
const shownTemperature = (p: ModuleParams['colorCalibration'], ctx: SpeedContext) =>
  p.illuminant === 'asShot' ? (asShotTemperature(ctx.asShotIlluminant)?.temperature ?? null) : p.temperature;

/** What each key can drive. Add one here, and it can be bound (`SpeedTargetId`). */
export const SPEED_TARGETS = {
  exposure: param('exposure', 'ev', 'Exposure', specs.EXPOSURE_EV),
  blackLevel: param('exposure', 'black', 'Black level', specs.EXPOSURE_BLACK),
  contrast: param('filmic', 'contrast', 'Contrast', specs.FILMIC_CONTRAST),
  toe: param('filmic', 'toe', 'Toe', specs.FILMIC_TOE),
  shoulder: param('filmic', 'shoulder', 'Shoulder', specs.FILMIC_SHOULDER),
  rangeScaling: filmicRange(
    'dynamicRangeScaling',
    'Dynamic range scaling',
    specs.FILMIC_RANGE_SCALING,
    'Dynamic range scaling',
  ),
  whiteExposure: filmicRange('whiteExposure', 'White relative exposure', specs.FILMIC_WHITE, 'White relative exposure'),
  blackExposure: filmicRange('blackExposure', 'Black relative exposure', specs.FILMIC_BLACK, 'Black relative exposure'),
  huePreservation: param('filmic', 'huePreservation', 'Hue preservation', specs.FILMIC_HUE_PRESERVATION),
  saturation: grading('saturation', 'Saturation'),
  chroma: grading('chroma', 'Chroma'),
  brilliance: grading('brilliance', 'Brilliance'),
  vibrance: param('colorBalance', 'vibrance', 'Vibrance', specs.BALANCE_VIBRANCE),
  hueShift: param('colorBalance', 'hueShift', 'Hue shift', specs.BALANCE_HUE_SHIFT),
  temperature: slider<'colorCalibration'>({
    kind: 'colorCalibration',
    name: 'White balance',
    control: { label: 'Temperature', view: { calibration: 'illuminant' } },
    slider: specs.CALIBRATION_TEMPERATURE,
    refuse: (p, ctx) => {
      const adapts = p.illuminant === 'asShot' || p.adaptation !== 'none';
      if (!adapts) return 'it adapts no light (its adaptation is off)';
      if (p.illuminant === 'daylight' || p.illuminant === 'blackBody') return null;
      if (p.illuminant === 'asShot' && shownTemperature(p, ctx) !== null) return null;
      return 'its light has no temperature: choose daylight or black body';
    },
    read: (p, ctx) => shownTemperature(p, ctx) ?? p.temperature,
    write: (start, v, ctx) => setTemperature(start, v, ctx.asShotIlluminant),
  }),
  autoTune: { type: 'action', name: 'Auto-tune' } as ActionTarget,
} satisfies Record<string, SpeedTarget>;

export type SpeedTargetId = keyof typeof SPEED_TARGETS;

export const SPEED_TARGET_IDS = Object.keys(SPEED_TARGETS) as SpeedTargetId[];

/** A target's name with its module's: "Filmic › Contrast". */
export function targetTitle(id: SpeedTargetId): string {
  const t: SpeedTarget = SPEED_TARGETS[id];
  return t.type === 'action' ? t.name : `${MODULE_TITLES[t.kind]} › ${t.name}`;
}

/** What a gesture drives: an instance (or its kind's future one: `id` is the kind) and its start. */
export interface SpeedGesture {
  target: SliderTarget;
  /** The instance's id; the kind for its future one, which the first change adds. */
  id: string;
  /** The instance's title (`instanceTitle`). */
  title: string;
  /** The instance's parameters when the gesture started. */
  start: ModuleParams[ModuleKind];
  /** The slider's value then. */
  value: number;
  /** Its default value (double-click on the bar's slider). */
  defaultValue: number;
}

/**
 * The instance `target` drives in `params`: the first one without a mask, an enabled one
 * first (a masked one changes only part of the image, which isn't what a key means). With
 * no instance of the kind at all, its future one, as the panel shows it. Or why not.
 */
export function resolveSpeedTarget(
  params: EditParams,
  target: SliderTarget,
  ctx: SpeedContext,
): { gesture: SpeedGesture } | { error: string } {
  const { kind } = target;
  const module = MODULE_TITLES[kind];
  if (ctx.imageFormat && RAW_ONLY_KINDS.includes(kind))
    return { error: `Images that aren’t RAW files have no ${module.toLowerCase()}.` };
  const all = params.modules.filter((m) => m.kind === kind);
  const unmasked = all.filter((m) => !m.mask);
  if (all.length && !unmasked.length)
    return {
      error: `Every ${module.toLowerCase()} instance has a mask: speed edit drives one that applies to the whole image.`,
    };
  const m = unmasked.find((x) => x.enabled) ?? unmasked[0];
  const position = m ? all.indexOf(m) : 0;
  const defaults = instanceDefaults(kind, position, ctx.original);
  const p = (m?.params ?? defaults) as never;
  const refused = target.refuse?.(p, ctx);
  const title = m ? instanceTitle(params, m) : module;
  if (refused) return { error: `${title}: ${refused}.` };
  return {
    gesture: {
      target,
      id: m?.id ?? kind,
      title,
      start: p,
      value: target.read(p, ctx),
      defaultValue: target.read(defaults as never, ctx),
    },
  };
}

/** The gesture's instance's parameters in `params` (its start, if it isn't there yet). */
function paramsOf(params: EditParams, g: SpeedGesture) {
  const m = params.modules.find((x) => x.id === g.id) as ModuleInstance | undefined;
  return m?.params ?? g.start;
}

/** The slider's value in `params`. */
export const speedValue = (params: EditParams, g: SpeedGesture, ctx: SpeedContext) =>
  g.target.read(paramsOf(params, g) as never, ctx);

/** `params` with the gesture's slider at `v`, from the values it started with (which switches the module on). */
export function withSpeedValue(params: EditParams, g: SpeedGesture, v: number, ctx: SpeedContext): EditParams {
  const patch = g.target.write(g.start as never, v, ctx);
  return updateInstance(params, g.target.kind, g.id, { enabled: true, params: { ...g.start, ...patch } as never });
}

// ── Keys ────────────────────────────────────────────────────────────────────

/** A key (physical: `KeyboardEvent.code`) and what it drives. */
export interface SpeedBinding {
  code: string;
  target: SpeedTargetId;
  /** The default binding it was (its key, `DEFAULT_BINDINGS`), changed or not: what Revert puts back. */
  origin?: string;
}

/** Q W E R over A S D F, as on a QWERTY keyboard (the same places on any other). */
export const DEFAULT_BINDINGS: readonly SpeedBinding[] = (
  [
    ['KeyQ', 'exposure'],
    ['KeyW', 'contrast'],
    ['KeyE', 'saturation'],
    ['KeyR', 'temperature'],
    ['KeyA', 'autoTune'],
    ['KeyS', 'toe'],
    ['KeyD', 'shoulder'],
    ['KeyF', 'rangeScaling'],
  ] as const
).map(([code, target]) => ({ code, target, origin: code }));

/** How `panelSpeedKeys` names a slider: its instance and target. */
export const speedKeyOf = (instance: string, target: SpeedTargetId) => `${instance} ${target}`;

/** The default `b` was, if it's one of them changed (its key or what it drives): what Revert puts back. */
export function changedDefault(b: SpeedBinding): SpeedBinding | null {
  const d = DEFAULT_BINDINGS.find((x) => x.code === b.origin);
  return d && (d.code !== b.code || d.target !== b.target) ? d : null;
}

/**
 * Which key shows on which slider in the panel (`speedKeys.ts`): by `speedKeyOf(instance,
 * target)`, the instance each key would drive in `params`, the first key where several
 * drive the same slider. Keys that would be refused show nowhere.
 */
export function panelSpeedKeys(
  params: EditParams,
  bindings: readonly SpeedBinding[],
  ctx: SpeedContext,
  layout: KeyLayout,
): Record<string, string> {
  const keys: Record<string, string> = {};
  for (const b of bindings) {
    const target: SpeedTarget = SPEED_TARGETS[b.target];
    if (target.type !== 'slider') continue;
    const resolved = resolveSpeedTarget(params, target, ctx);
    if (!('gesture' in resolved)) continue;
    keys[speedKeyOf(resolved.gesture.id, b.target)] ??= keyLabel(b.code, layout);
  }
  return keys;
}

export const KEY_LAYOUTS = ['auto', 'qwerty', 'azerty', 'qwertz', 'dvorak', 'colemak'] as const;
export type KeyLayout = (typeof KEY_LAYOUTS)[number];

export const KEY_LAYOUT_LABELS: Record<KeyLayout, string> = {
  auto: 'Detected',
  qwerty: 'QWERTY',
  azerty: 'AZERTY (French)',
  qwertz: 'QWERTZ (German)',
  dvorak: 'Dvorak',
  colemak: 'Colemak',
};

/** Keys a binding can have: letters, digits and punctuation (not the developer's Esc, Enter, arrows…). */
const PUNCTUATION: Record<string, string> = {
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backquote: '`',
  IntlBackslash: '<',
};

export const isBindableCode = (code: string) => /^(Key[A-Z]|Digit\d)$/.test(code) || code in PUNCTUATION;

const qwertyLabel = (code: string) =>
  code.startsWith('Key') ? code.slice(3) : code.startsWith('Digit') ? code.slice(5) : (PUNCTUATION[code] ?? code);

/** What each layout prints where it differs from QWERTY. */
const LAYOUT_DIFFERENCES: Record<Exclude<KeyLayout, 'auto' | 'qwerty'>, Record<string, string>> = {
  azerty: {
    KeyQ: 'A',
    KeyA: 'Q',
    KeyW: 'Z',
    KeyZ: 'W',
    Semicolon: 'M',
    KeyM: ',',
    Comma: ';',
    Period: ':',
    Slash: '!',
    BracketLeft: '^',
    BracketRight: '$',
    Quote: 'ù',
    Backslash: '*',
    Minus: ')',
    Backquote: '²',
    Digit1: '&',
    Digit2: 'é',
    Digit3: '"',
    Digit4: "'",
    Digit5: '(',
    Digit6: '-',
    Digit7: 'è',
    Digit8: '_',
    Digit9: 'ç',
    Digit0: 'à',
  },
  qwertz: {
    KeyY: 'Z',
    KeyZ: 'Y',
    Semicolon: 'Ö',
    Quote: 'Ä',
    BracketLeft: 'Ü',
    BracketRight: '+',
    Minus: 'ß',
    Equal: '´',
    Slash: '-',
    Backslash: '#',
    Backquote: '^',
  },
  dvorak: {
    KeyQ: "'",
    KeyW: ',',
    KeyE: '.',
    KeyR: 'P',
    KeyT: 'Y',
    KeyY: 'F',
    KeyU: 'G',
    KeyI: 'C',
    KeyO: 'R',
    KeyP: 'L',
    BracketLeft: '/',
    BracketRight: '=',
    KeyS: 'O',
    KeyD: 'E',
    KeyF: 'U',
    KeyG: 'I',
    KeyH: 'D',
    KeyJ: 'H',
    KeyK: 'T',
    KeyL: 'N',
    Semicolon: 'S',
    Quote: '-',
    KeyZ: ';',
    KeyX: 'Q',
    KeyC: 'J',
    KeyV: 'K',
    KeyB: 'X',
    KeyN: 'B',
    Comma: 'W',
    Period: 'V',
    Slash: 'Z',
    Minus: '[',
    Equal: ']',
  },
  colemak: {
    KeyE: 'F',
    KeyR: 'P',
    KeyT: 'G',
    KeyY: 'J',
    KeyU: 'L',
    KeyI: 'U',
    KeyO: 'Y',
    KeyP: ';',
    KeyS: 'R',
    KeyD: 'S',
    KeyF: 'T',
    KeyG: 'D',
    KeyJ: 'N',
    KeyK: 'E',
    KeyL: 'I',
    Semicolon: 'O',
    KeyN: 'K',
  },
};

/** What the browser says the keys print (Chromium's `navigator.keyboard`), once asked. */
let detected: ReadonlyMap<string, string> | null = null;

/** Asks the browser for the keyboard's layout; resolves true once it's known (false: it can't say). */
export async function detectLayout(): Promise<boolean> {
  if (detected) return true;
  const keyboard = (navigator as { keyboard?: { getLayoutMap?: () => Promise<ReadonlyMap<string, string>> } }).keyboard;
  try {
    const map = await keyboard?.getLayoutMap?.();
    if (!map) return false;
    detected = map;
    return true;
  } catch {
    return false;
  }
}

/** Whether the browser told the layout (`detectLayout`). */
export const layoutDetected = () => detected !== null;

/** How the key `code` is labelled on a keyboard of `layout` (QWERTY's when the browser can't tell). */
export function keyLabel(code: string, layout: KeyLayout): string {
  if (layout === 'auto') {
    const printed = detected?.get(code);
    return printed ? printed.toUpperCase() : qwertyLabel(code);
  }
  if (layout === 'qwerty') return qwertyLabel(code);
  return LAYOUT_DIFFERENCES[layout][code] ?? qwertyLabel(code);
}

/**
 * The developer's own keys, alone, by what they print (its shortcuts read `key`, not
 * `code`): a speed edit binding on one would take it from them.
 */
const DEVELOPER_KEYS: Record<string, string> = {
  c: 'crops',
  y: 'compares',
  o: 'shows clipping',
  i: 'picks colors',
  h: 'hides everything but the image',
  '\\': 'shows the original while held',
};

/** Why `code` can't drive `target` (`at`: the binding being changed, if any), or null. */
export function bindingConflict(
  code: string,
  bindings: readonly SpeedBinding[],
  layout: KeyLayout,
  at: number | null,
): string | null {
  const label = keyLabel(code, layout);
  if (!isBindableCode(code)) return 'Use a letter, a digit or a punctuation key';
  const app = DEVELOPER_KEYS[label.toLowerCase()];
  if (app) return `${label} ${app}`;
  const other = bindings.findIndex((b, i) => i !== at && b.code === code);
  if (other >= 0) return `${label} is ${SPEED_TARGETS[bindings[other]!.target].name}’s key already`;
  return null;
}

// ── Settings, on this device ───────────────────────────────────────────────

export interface SpeedEditSettings {
  /** Switched on or off in Settings; unset, it's this device's default (`speedEditOn`). */
  on?: boolean;
  layout: KeyLayout;
  bindings: readonly SpeedBinding[];
}

/** Off by default where the screen is touched rather than pointed at: a phone or a tablet has no keys to hold. */
export const speedEditByDefault = () =>
  typeof matchMedia !== 'function' || !matchMedia('(hover: none) and (pointer: coarse)').matches;

/** Whether speed edit is on: its keys shown in the panel and its gestures taken. */
export const speedEditOn = (s: SpeedEditSettings) => s.on ?? speedEditByDefault();

/** The keys that drive something now: none while speed edit is off. */
export const activeBindings = (s: SpeedEditSettings): readonly SpeedBinding[] =>
  speedEditOn(s) ? s.bindings : NO_BINDINGS;
const NO_BINDINGS: readonly SpeedBinding[] = [];

const STORAGE_KEY = 'developer.speedEdit';

export const DEFAULT_SPEED_SETTINGS: SpeedEditSettings = { layout: 'auto', bindings: DEFAULT_BINDINGS };

/** Settings as stored, or the defaults: what isn't understood (a target since removed) is left out. */
export function parseSpeedSettings(text: string | null): SpeedEditSettings {
  if (!text) return DEFAULT_SPEED_SETTINGS;
  try {
    const raw = JSON.parse(text) as Partial<{ on: unknown; layout: unknown; bindings: unknown }>;
    const layout = KEY_LAYOUTS.includes(raw.layout as KeyLayout) ? (raw.layout as KeyLayout) : 'auto';
    const bindings = Array.isArray(raw.bindings)
      ? (raw.bindings as Partial<SpeedBinding>[])
          .filter(
            (b): b is SpeedBinding =>
              typeof b?.code === 'string' &&
              isBindableCode(b.code) &&
              SPEED_TARGET_IDS.includes(b.target as SpeedTargetId),
          )
          .map(({ code, target, origin }) => {
            // Kept before origins were: a default left as it was is that default.
            const known = DEFAULT_BINDINGS.find((d) =>
              origin === undefined ? d.code === code && d.target === target : d.code === origin,
            );
            return known ? { code, target, origin: known.code } : { code, target };
          })
      : DEFAULT_BINDINGS;
    return typeof raw.on === 'boolean' ? { on: raw.on, layout, bindings } : { layout, bindings };
  } catch {
    return DEFAULT_SPEED_SETTINGS;
  }
}

let current: SpeedEditSettings | null = null;
const listeners = new Set<() => void>();

const read = () => {
  try {
    return parseSpeedSettings(localStorage.getItem(STORAGE_KEY));
  } catch {
    return DEFAULT_SPEED_SETTINGS;
  }
};

/** The settings now (for `useSyncExternalStore`: the same object until they change). */
export const speedEditSettings = (): SpeedEditSettings => (current ??= read());

export function setSpeedEditSettings(settings: SpeedEditSettings) {
  current = settings;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Private browsing may refuse: they last as long as the page.
  }
  for (const l of listeners) l();
}

export function subscribeSpeedEdit(listener: () => void) {
  listeners.add(listener);
  // Changed in another tab.
  const storage = (e: StorageEvent) => {
    if (e.key !== STORAGE_KEY) return;
    current = null;
    listener();
  };
  window.addEventListener('storage', storage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', storage);
  };
}
