/**
 * Speed edit on the landing page: the developer's default keys (`DEFAULT_BINDINGS` in
 * `develop/speedEdit.ts`, copied: the page loads nothing of the developer until its demo)
 * and how they're labelled, QWERTY or AZERTY as the visitor picks. The section's drawing
 * (`SpeedKeys`) and the demo's gesture (`useDemoSpeedEdit`) share the choice, kept on this
 * device. Keys are physical (`KeyboardEvent.code`), as in the developer: the layout only
 * says what they're called.
 */
import { useSyncExternalStore } from 'react';

export type DemoLayout = 'qwerty' | 'azerty';

/** The default keys, Q W E R over A S D F on a QWERTY keyboard, and what each drives in the app. */
export const SPEED_KEYS = [
  { code: 'KeyQ', name: 'Exposure' },
  { code: 'KeyW', name: 'Contrast' },
  { code: 'KeyE', name: 'Saturation' },
  { code: 'KeyR', name: 'White balance' },
  { code: 'KeyA', name: 'Auto-tune' },
  { code: 'KeyS', name: 'Toe' },
  { code: 'KeyD', name: 'Shoulder' },
  { code: 'KeyF', name: 'Dynamic range' },
] as const;

export type SpeedCode = (typeof SPEED_KEYS)[number]['code'];

/** Where AZERTY prints another letter than QWERTY, among these keys. */
const AZERTY: Partial<Record<SpeedCode, string>> = { KeyQ: 'A', KeyW: 'Z', KeyA: 'Q' };

/** What the key `code` is labelled on a keyboard of `layout`. */
export const keyLabel = (code: SpeedCode, layout: DemoLayout) =>
  (layout === 'azerty' ? AZERTY[code] : undefined) ?? code.slice(3);

const STORAGE = 'rawtisserie.landing.speedLayout';
const listeners = new Set<() => void>();
let current: DemoLayout | null = null;

/** Until picked: what the browser says the keyboard prints (Chromium), else a French-speaking visitor's AZERTY. */
function initial(): DemoLayout {
  try {
    const saved = localStorage.getItem(STORAGE);
    if (saved === 'qwerty' || saved === 'azerty') return saved;
  } catch {
    // Storage refused (private mode): the guess.
  }
  const guess: DemoLayout = /^fr\b/i.test(navigator.language) ? 'azerty' : 'qwerty';
  const keyboard = (navigator as { keyboard?: { getLayoutMap?: () => Promise<ReadonlyMap<string, string>> } }).keyboard;
  void keyboard
    ?.getLayoutMap?.()
    .then((map) => {
      const q = map.get('KeyQ');
      if (q && current === guess) set(q.toLowerCase() === 'a' ? 'azerty' : 'qwerty', false);
    })
    .catch(() => {});
  return guess;
}

function set(layout: DemoLayout, keep: boolean) {
  current = layout;
  if (keep) {
    try {
      localStorage.setItem(STORAGE, layout);
    } catch {
      // Not kept: it still applies on this page.
    }
  }
  for (const l of listeners) l();
}

/** The layout keys are labelled in, and a way to pick it (kept on this device). */
export function useSpeedLayout(): [DemoLayout, (layout: DemoLayout) => void] {
  const layout = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => (current ??= initial()),
    () => 'qwerty' as const,
  );
  return [layout, (l) => set(l, true)];
}
