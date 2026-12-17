/**
 * The colour space the developer renders for: Display P3 on a wide-gamut screen, when
 * the browser can show a P3 image (Chrome, Edge, Safari), sRGB otherwise (Firefox), or
 * sRGB when chosen so (the status bar's menu, kept on this device: `setDisplayChoice`).
 * Filmic then maps the image into P3 rather than sRGB, so colours past sRGB that an
 * export to a wide space keeps show too. Library renders and loupe tiles stay sRGB, as
 * do the picker's values and the scopes.
 *
 * Its names are export's `ColorSpace`s (`srgb`, `displayP3`), which the wasm `setDisplay`
 * takes; images are tagged with the canvas name (`imageColorSpace`).
 */
import { useSyncExternalStore } from 'react';

export type DisplaySpace = 'srgb' | 'displayP3';

const gamut = typeof matchMedia === 'function' ? matchMedia('(color-gamut: p3)') : null;

let canTag: boolean | undefined;

/** Whether `ImageData` can hold P3 pixels (images made from it are then tagged P3). */
function canShowP3(): boolean {
  if (canTag === undefined) {
    try {
      canTag = new ImageData(1, 1, { colorSpace: 'display-p3' }).colorSpace === 'display-p3';
    } catch {
      canTag = false;
    }
  }
  return canTag;
}

/** Whether this screen and browser can show the developer's image in P3. */
export const p3Available = () => !!gamut?.matches && canShowP3();

const CHOICE_KEY = 'developer.displaySpace';

/** The space chosen on this device, if one was. */
function displayChoice(): DisplaySpace | null {
  try {
    const v = localStorage.getItem(CHOICE_KEY);
    return v === 'srgb' || v === 'displayP3' ? v : null;
  } catch {
    return null;
  }
}

const listeners = new Set<() => void>();

/** Render for `space` from now on, on this device (P3 only where it's available). */
export function setDisplayChoice(space: DisplaySpace) {
  try {
    localStorage.setItem(CHOICE_KEY, space);
  } catch {
    // Private browsing may refuse: the choice lasts as long as the page.
    fallback = space;
  }
  for (const l of listeners) l();
}

let fallback: DisplaySpace | null = null;

/** The space renders are for now: the one chosen, P3 by default, sRGB where P3 isn't available. */
export function displaySpace(): DisplaySpace {
  const choice = displayChoice() ?? fallback ?? 'displayP3';
  return choice === 'displayP3' && p3Available() ? 'displayP3' : 'srgb';
}

/** A display space's name, as the developer says it. */
export const DISPLAY_SPACE_NAMES: Record<DisplaySpace, string> = { srgb: 'sRGB', displayP3: 'Display P3' };

/** `ImageData`'s name for a display space. */
export const imageColorSpace = (space: DisplaySpace): PredefinedColorSpace =>
  space === 'displayP3' ? 'display-p3' : 'srgb';

const subscribe = (onChange: () => void) => {
  gamut?.addEventListener('change', onChange);
  listeners.add(onChange);
  // Chosen in another tab.
  const storage = (e: StorageEvent) => e.key === CHOICE_KEY && onChange();
  addEventListener('storage', storage);
  return () => {
    gamut?.removeEventListener('change', onChange);
    listeners.delete(onChange);
    removeEventListener('storage', storage);
  };
};

/** [`displaySpace`], following the choice and the screen (a window moved to another one). */
export function useDisplaySpace(): DisplaySpace {
  return useSyncExternalStore(subscribe, displaySpace, () => 'srgb');
}
