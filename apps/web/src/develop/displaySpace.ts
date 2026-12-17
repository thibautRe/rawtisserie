/**
 * The colour space the developer renders for: Display P3 on a wide-gamut screen, when
 * the browser can show a P3 image (Chrome, Edge, Safari), sRGB otherwise (Firefox).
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

/** Whether the screen is wide-gamut (about Display P3 or wider). */
export const wideScreen = () => !!gamut?.matches;

/** Whether `ImageData` can hold P3 pixels (images made from it are then tagged P3). */
export function canShowP3(): boolean {
  if (canTag === undefined) {
    try {
      canTag = new ImageData(1, 1, { colorSpace: 'display-p3' }).colorSpace === 'display-p3';
    } catch {
      canTag = false;
    }
  }
  return canTag;
}

/** The space renders are for now. */
export function displaySpace(): DisplaySpace {
  return gamut?.matches && canShowP3() ? 'displayP3' : 'srgb';
}

/** A display space's name, as the developer says it. */
export const DISPLAY_SPACE_NAMES: Record<DisplaySpace, string> = { srgb: 'sRGB', displayP3: 'Display P3' };

/** `ImageData`'s name for a display space. */
export const imageColorSpace = (space: DisplaySpace): PredefinedColorSpace =>
  space === 'displayP3' ? 'display-p3' : 'srgb';

const subscribe = (onChange: () => void) => {
  gamut?.addEventListener('change', onChange);
  return () => gamut?.removeEventListener('change', onChange);
};

/** [`displaySpace`], following the screen (a window moved to another one). */
export function useDisplaySpace(): DisplaySpace {
  return useSyncExternalStore(subscribe, displaySpace, () => 'srgb');
}
