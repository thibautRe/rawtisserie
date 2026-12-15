import { useLayoutEffect } from 'react';

/**
 * The developer's grey look: panels and most of the UI around middle grey (L* 45–50),
 * so the eye adapts to the same level as the image's surround (`canvas`) and doesn't
 * misjudge exposure and saturation, as it does next to dark panels. It's dark mode (the
 * `dark` class stays, and with it light text and everything tuned for it) with these
 * colours over it, under the `grey` class on the document.
 *
 * Contrast is the price: no text reaches 4.5:1 on middle grey but white and black (white is
 * ~4.8:1 on `bg.muted`), so text is near white and surfaces stay at or a little under middle
 * grey. Muted and subtle text get ~4:1 and ~3:1 at best: they're labels and hints, never
 * what's needed to read a value.
 *
 * Neutral greys, unlike the app's slightly warm ones: nothing tinted next to the photo.
 * Keys are semantic tokens (`DEFAULT` for the token itself); the app's own are in `theme.ts`.
 */
export const GREY_COLORS = {
  'bg.DEFAULT': '#646464',
  'bg.subtle': '#686868',
  'bg.panel': '#6b6b6b',
  'bg.muted': '#747474',
  'bg.emphasized': '#828282',
  'bg.nested.DEFAULT': '#6f6f6f',
  'bg.nested.on': '#787878',
  'fg.DEFAULT': '#ffffff',
  'fg.muted': '#e8e8e8',
  'fg.subtle': '#d2d2d2',
  // Dark mode's red, orange… are too dark on grey: their lightest shades.
  'fg.error': '{colors.red.200}',
  'fg.warning': '{colors.orange.200}',
  'fg.success': '{colors.green.200}',
  'fg.info': '{colors.blue.200}',
  // Separators a shade darker than the panels; emphasized ones (inputs' outlines) lighter.
  'border.DEFAULT': '#5a5a5a',
  'border.muted': '#606060',
  'border.subtle': '#636363',
  'border.emphasized': '#909090',
  // The gray palette (Chakra's default for buttons, menus, tags…).
  'gray.fg': '#f4f4f4',
  'gray.subtle': '#7a7a7a',
  'gray.muted': '#838383',
  'gray.emphasized': '#8e8e8e',
  'gray.border': '#5a5a5a',
  'gray.focusRing': '#ededed',
  // The accent: lighter text, and fills a tint of the grey rather than a dark brown.
  'orange.fg': '{colors.orange.200}',
  'orange.subtle': '#80705f',
  'orange.muted': '#8d7155',
  'red.fg': '{colors.red.200}',
  'green.fg': '{colors.green.200}',
} as const;

/** The CSS variable of a semantic colour token (`bg.nested.DEFAULT` → `--chakra-colors-bg-nested`). */
const cssVar = (token: string) => `--chakra-colors-${token.replace(/\.DEFAULT$/, '').replaceAll('.', '-')}`;

/** How long the switch between the app's dark look and the developer's grey takes. */
export const GREY_FADE_MS = 600;

/**
 * Global CSS (theme): the grey look's variables are registered as colours, so the document
 * can transition them, and everything reading them follows, whatever mounts meanwhile
 * (the library going, the developer coming). Only while switching (`data-look-fade`):
 * other changes of mode (`/ui`'s toggle) stay instant.
 */
export const GREY_CSS = {
  'html[data-look-fade]': {
    transition: Object.keys(GREY_COLORS)
      .map((t) => `${cssVar(t)} ${GREY_FADE_MS}ms ease`)
      .join(', '),
  },
};

/** Registers the variables that fade as colours (`@property`): unregistered, a variable switches at once. */
export function registerGreyColors() {
  for (const token of Object.keys(GREY_COLORS))
    try {
      CSS.registerProperty({ name: cssVar(token), syntax: '<color>', inherits: true, initialValue: 'transparent' });
    } catch {
      // Registered already (a hot reload), or a browser without it: the look switches at once.
    }
}

let fadeTimer: ReturnType<typeof setTimeout> | undefined;

/** Puts the document in the grey look or takes it out, fading unless motion is reduced. */
function setGrey(on: boolean) {
  const html = document.documentElement;
  if (html.classList.contains('grey') === on) return;
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
    html.dataset.lookFade = '';
    clearTimeout(fadeTimer);
    fadeTimer = setTimeout(() => delete html.dataset.lookFade, GREY_FADE_MS + 100);
  }
  html.classList.toggle('grey', on);
}

/** How many mounted components ask for the grey look. */
let holders = 0;

/**
 * The grey look while the component is mounted (the developer, and the library's developer
 * page around it: its film roll, its error). Set on the document, since menus and dialogs
 * are portalled out of the page. Counted: it goes when the last one asking does.
 */
export function useGreyLook(on = true) {
  useLayoutEffect(() => {
    if (!on) return;
    holders += 1;
    setGrey(true);
    return () => {
      holders -= 1;
      if (holders === 0) setGrey(false);
    };
  }, [on]);
}
