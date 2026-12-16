import { useLayoutEffect, useSyncExternalStore } from 'react';

/**
 * The document's look. The app is dark or light, by the device's setting (`Appearance`:
 * the system's by default); the entry pages (landing page, sign-in, sign-up, legal pages)
 * have looks of their own in each mode:
 * - `dark`, the app's: neutral greys around #444, light enough that the eye doesn't
 *   misjudge exposure and saturation as next to black panels;
 * - `light`, the app's: neutral greys around #aaa, as far above middle grey as dark's are
 *   below it, for the same reason;
 * - `deep`, the entry pages' dark: darker and slightly warm (the `dark` class too);
 * - `paper`, the entry pages' light: warm off-whites (the `light` class too).
 */
export type Look = 'dark' | 'light' | 'deep' | 'paper';

type Mode = 'dark' | 'light';

/**
 * The colours that differ between the looks: [dark, deep, light, paper]. Keys are semantic
 * tokens (`DEFAULT` for the token itself); `theme.ts` sets them as `_dark`, `_deep`, `_light`
 * and `_paper`.
 *
 * Dark and light: neutral (nothing tinted next to a photo), panels as far from middle grey
 * (#777) either way (#444, #aaa), the other surfaces a few steps apart (page, blocks,
 * selected: mirrored) and borders a step off the panel, so blocks and fields read without
 * hard edges. Text on the panel: ~9:1 in dark, ~8:1 in light (labels ~5:1, hints ~3.5:1).
 * Deep and paper: the values the app had before (Chakra's for its tokens).
 */
export const LOOK_COLORS = {
  'bg.DEFAULT': ['#3b3b3b', '#1b1a19', '#b3b3b3', '#f7f5f2'],
  'bg.subtle': ['#3f3f3f', '{colors.gray.950}', '#afafaf', '{colors.gray.50}'],
  'bg.panel': ['#444444', '#232120', '#aaaaaa', '#ffffff'],
  'bg.muted': ['#4c4c4c', '#2c2a28', '#a2a2a2', '#eeebe6'],
  'bg.emphasized': ['#575757', '#3b3836', '#959595', '#e2ded8'],
  // What's tied to a block of `panel` inside it (a mask fold's settings): a shade off it.
  'bg.nested.DEFAULT': ['#484848', '#292725', '#a6a6a6', '#faf9f7'],
  // The same, standing out a little (a mask fold while the mask is on).
  'bg.nested.on': ['#4f4f4f', '#302e2b', '#9f9f9f', '#f3f1ed'],
  'fg.DEFAULT': ['#f0f0f0', '{colors.gray.50}', '#111111', '{colors.black}'],
  'fg.muted': ['#bababa', '{colors.gray.400}', '#383838', '{colors.gray.600}'],
  'fg.subtle': ['#9c9c9c', '{colors.gray.500}', '#4f4f4f', '{colors.gray.400}'],
  'fg.error': ['{colors.red.300}', '{colors.red.400}', '{colors.red.800}', '{colors.red.500}'],
  'border.DEFAULT': ['#555555', '{colors.gray.800}', '#999999', '{colors.gray.200}'],
  'border.muted': ['#4d4d4d', '{colors.gray.900}', '#a1a1a1', '{colors.gray.100}'],
  'border.subtle': ['#474747', '{colors.gray.950}', '#a5a5a5', '{colors.gray.50}'],
  'border.emphasized': ['#666666', '{colors.gray.700}', '#888888', '{colors.gray.300}'],
  // The gray palette (Chakra's default for buttons, menus, tags…).
  'gray.fg': ['#e4e4e4', '{colors.gray.200}', '#1e1e1e', '{colors.gray.800}'],
  'gray.subtle': ['#4e4e4e', '{colors.gray.900}', '#a0a0a0', '{colors.gray.100}'],
  'gray.muted': ['#585858', '{colors.gray.800}', '#969696', '{colors.gray.200}'],
  'gray.emphasized': ['#636363', '{colors.gray.700}', '#8b8b8b', '{colors.gray.300}'],
  'gray.border': ['#555555', '{colors.gray.800}', '#999999', '{colors.gray.200}'],
  'gray.focusRing': ['#9c9c9c', '{colors.gray.400}', '#555555', '{colors.gray.400}'],
  // The accent's fills: a tint of the panel.
  'orange.subtle': ['#6c4e3a', '{colors.orange.900}', '#be9c85', '{colors.orange.100}'],
  'orange.muted': ['#7e5335', '{colors.orange.800}', '#c69776', '{colors.orange.200}'],
  // Text in the accent and status colours: on light mode's grey, shades dark enough to read
  // (the accent stays orange, as bright as it can: ~3.4:1, for titles and marks).
  'orange.fg': ['{colors.orange.300}', '{colors.orange.300}', '{colors.orange.700}', '{colors.orange.700}'],
  'red.fg': ['{colors.red.300}', '{colors.red.300}', '{colors.red.900}', '{colors.red.700}'],
  'green.fg': ['{colors.green.300}', '{colors.green.300}', '{colors.green.900}', '{colors.green.700}'],
  'fg.warning': ['{colors.orange.300}', '{colors.orange.300}', '{colors.orange.900}', '{colors.orange.600}'],
  'fg.success': ['{colors.green.300}', '{colors.green.300}', '{colors.green.900}', '{colors.green.600}'],
  'fg.info': ['{colors.blue.300}', '{colors.blue.300}', '{colors.blue.900}', '{colors.blue.600}'],
} as const;

/** The CSS variable of a semantic colour token (`bg.nested.DEFAULT` → `--chakra-colors-bg-nested`). */
const cssVar = (token: string) => `--chakra-colors-${token.replace(/\.DEFAULT$/, '').replaceAll('.', '-')}`;

/** How long going between an entry page's look and the app's (in the same mode) takes. */
export const LOOK_FADE_MS = 600;

/**
 * Global CSS (theme): while the look changes between the app's and the entry pages' of a
 * mode (`data-look-fade`), the document transitions the colours that differ, and everything
 * reading them follows, whatever mounts meanwhile. Changes of mode are instant.
 */
export const LOOK_CSS = {
  'html[data-look-fade]': {
    transition: Object.keys(LOOK_COLORS)
      .map((t) => `${cssVar(t)} ${LOOK_FADE_MS}ms ease`)
      .join(', '),
  },
};

/** Registers the colours that fade (`@property`): unregistered, a variable switches at once. */
export function registerLookColors() {
  for (const token of Object.keys(LOOK_COLORS))
    try {
      CSS.registerProperty({ name: cssVar(token), syntax: '<color>', inherits: true, initialValue: 'transparent' });
    } catch {
      // Registered already (a hot reload), or a browser without it: the look switches at once.
    }
}

/** The app's mode on this device: the system's, or one chosen in the settings. */
export type Appearance = 'system' | Mode;

/** Where the appearance is kept: per device, never sent to the server. `index.html` reads it too. */
const APPEARANCE_KEY = 'appearance';
const LIGHT = '(prefers-color-scheme: light)';

function readAppearance(): Appearance {
  try {
    const saved = localStorage.getItem(APPEARANCE_KEY);
    return saved === 'dark' || saved === 'light' ? saved : 'system';
  } catch {
    return 'system';
  }
}

let appearance = readAppearance();
const listeners = new Set<() => void>();
const notify = () => {
  for (const l of listeners) l();
  update();
};
const subscribe = (onChange: () => void) => {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
};
if (typeof window !== 'undefined') {
  matchMedia(LIGHT).addEventListener('change', notify);
  // Another tab changed it.
  addEventListener('storage', (e: StorageEvent) => {
    if (e.key !== APPEARANCE_KEY) return;
    appearance = readAppearance();
    notify();
  });
}

/** The app's mode now. */
const appMode = (): Mode => (appearance === 'system' ? (matchMedia(LIGHT).matches ? 'light' : 'dark') : appearance);

/** The device's appearance setting, following it as it changes. */
export function useAppearance(): Appearance {
  return useSyncExternalStore(subscribe, () => appearance);
}

/** Changes the device's appearance setting. */
export function setAppearance(value: Appearance) {
  appearance = value;
  try {
    if (value === 'system') localStorage.removeItem(APPEARANCE_KEY);
    else localStorage.setItem(APPEARANCE_KEY, value);
  } catch {
    // Not kept (storage refused): for this visit only.
  }
  notify();
}

/** The entry pages' look in the app's mode: deep or paper. */
export function useEntryLook(): Look {
  return useSyncExternalStore(subscribe, () => (appMode() === 'dark' ? 'deep' : 'paper'));
}

/**
 * Whether a look has been shown: the page the app opens on starts in its own, without a
 * fade. Set by the first look applied, or the first navigation (`main.tsx`).
 */
let shown = false;

/** Called when the app first moves to another page (`main.tsx`). */
export function markLookShown() {
  shown = true;
}

/** The looks pages ask for (`useDocumentLook`), the last mounted on top; the app's under them. */
const asked: { look: Look }[] = [];

let fadeTimer: ReturnType<typeof setTimeout> | undefined;

const modeOf = (look: Look): Mode => (look === 'dark' || look === 'deep' ? 'dark' : 'light');

/** Puts the look asked last (or the app's) on the document; `show`: as a change (a fade). */
function update(show = true) {
  const look = asked.at(-1)?.look ?? appMode();
  const html = document.documentElement;
  const mode = modeOf(look);
  const entry = look === 'deep' || look === 'paper';
  const fade =
    shown &&
    html.classList.contains(mode) &&
    (html.classList.contains('deep') || html.classList.contains('paper')) !== entry &&
    !matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (fade) {
    html.dataset.lookFade = '';
    clearTimeout(fadeTimer);
    fadeTimer = setTimeout(() => delete html.dataset.lookFade, LOOK_FADE_MS + 100);
  }
  html.classList.toggle('dark', mode === 'dark');
  html.classList.toggle('light', mode === 'light');
  html.classList.toggle('deep', look === 'deep');
  html.classList.toggle('paper', look === 'paper');
  html.style.colorScheme = mode;
  if (show) shown = true;
}

/** Puts the app's look on the document as it starts (`index.html` did already, before drawing). */
export function startLook() {
  update(false);
}

/**
 * Sets the look on the whole document while the page is mounted (menus and popovers are
 * portalled out of the page); the app's comes back after. Before the page is drawn, so a
 * page opened at its address starts in its own look.
 */
export function useDocumentLook(look: Look) {
  useLayoutEffect(() => {
    const entry = { look };
    asked.push(entry);
    update();
    return () => {
      asked.splice(asked.indexOf(entry), 1);
      // After the commit, before drawing: a look asked in its place (the next page's, or
      // this page's new one) goes straight from this one, not through the app's.
      queueMicrotask(() => update());
    };
  }, [look]);
}
