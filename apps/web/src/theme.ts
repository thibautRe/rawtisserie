import { type SystemConfig, createSystem, defaultConfig, defineConfig } from '@chakra-ui/react';
import { collapsibleAnatomy, menuAnatomy, nativeSelectAnatomy, switchAnatomy } from '@chakra-ui/react/anatomy';
import { PHOTO_CARD_CSS } from './library/photoCardCss.ts';
import { ZEN_CSS } from './develop/zen.tsx';
import { LOOK_COLORS, LOOK_CSS } from './lib/documentLook.ts';

const config = defineConfig({
  globalCss: {
    'html, body, #root': { height: '100%' },
    body: { bg: 'bg', color: 'fg' },
    ...PHOTO_CARD_CSS,
    ...ZEN_CSS,
    ...LOOK_CSS,
  },
  // The entry pages' looks (`lib/documentLook.ts`), over dark and light mode. (Declared after
  // `dark` and `light`, so their blocks come after those and win.)
  conditions: { deep: '.deep &', paper: '.paper &' },
  theme: {
    tokens: {
      fonts: {
        // Geologica, with Lilex for values (see M9 in docs/ROADMAP.md). Tried before: Inter, Barlow
        // Semi Condensed (too narrow for rows of similar sliders), Asta Sans (centred ellipsis).
        heading: { value: `'Geologica Variable', system-ui, sans-serif` },
        body: { value: `'Geologica Variable', system-ui, sans-serif` },
        /** Small uppercase labels: module titles, filter and panel section labels. */
        label: { value: `'Geologica Variable', system-ui, sans-serif` },
        /** Numbers and measurements: sliders' readouts, zoom, counts, dimensions, exposure settings. Fixed-width figures. */
        numeric: { value: `'Lilex Variable', ui-monospace, monospace` },
      },
    },
    semanticTokens: {
      colors: {
        // The looks' colours are `LOOK_COLORS`, merged in below.
        // Developer surround: neutral middle grey (sRGB 119 ≈ L* 50) to judge exposure and colour.
        canvas: { value: { _light: '#777777', _dark: '#777777' } },
        // Behind the library's photo cards (`bg.panel`): a step off them towards middle grey,
        // so the grid reads without the cards standing out hard.
        gallery: { value: { _light: '#a0a0a0', _dark: '#4f4f4f' } },
      },
    },
    recipes: {
      // Hover states show at once and fade out: transitions on the way in feel sluggish.
      button: { base: { _hover: { transitionDuration: '0s' } } },
      // A muted fill, as for selects: the outline variant's border barely shows on panels.
      input: { defaultVariants: { variant: 'subtle' } },
      textarea: { defaultVariants: { variant: 'subtle' } },
    },
    slotRecipes: {
      // A white thumb when on, in every look (Chakra's is the palette's contrast: black in dark).
      switch: {
        slots: switchAnatomy.keys(),
        variants: { variant: { solid: { thumb: { _checked: { bg: 'white' } } } } },
      },
      collapsible: {
        slots: collapsibleAnatomy.keys(),
        base: { content: { _open: { animationDuration: 'fast' } } },
      },
      // A muted fill: the outline variant's border barely shows on the panels.
      nativeSelect: {
        slots: nativeSelectAnatomy.keys(),
        defaultVariants: { variant: 'subtle' },
      },
      menu: {
        slots: menuAnatomy.keys(),
        base: {
          // Opens at once (entry animations feel slow); closing keeps its animation.
          content: { _open: { animationDuration: '0s' } },
          // Above every dialog and drawer. zag gives the positioner the content's z-index
          // (inline) when it first places it, before the content has its layer's index:
          // one opened from a drawer over a dialog (the photo picker's filters, on a phone)
          // went under that drawer. A menu closes when what it opens takes over.
          // (Dialogs and drawers are at `zIndex.popover`, 1500, plus their layer's index.)
          positioner: { zIndex: '1600 !important' },
          item: { _disabled: { cursor: 'default' } },
        },
        variants: {
          variant: {
            subtle: { item: { _highlighted: { bg: 'bg.emphasized' } } },
          },
          size: {
            md: {
              content: { padding: '1', scrollPadding: '1' },
              item: { fontSize: '13px', py: '1', '& svg': { boxSize: '3.5' } },
            },
          },
        },
      },
    },
  },
});

type SemanticColors = NonNullable<NonNullable<SystemConfig['theme']>['semanticTokens']>['colors'];
type Tree = { [key: string]: Tree | Record<string, string> };

/**
 * `LOOK_COLORS` as semantic tokens, merged into Chakra's (`_deep` and `_paper` after `_light`
 * and `_dark`), and softer shadows in dark mode (Chakra's are black at 64 %: hard edges on grey).
 */
const looks = defineConfig({
  theme: {
    semanticTokens: {
      colors: Object.entries(LOOK_COLORS).reduce<Tree>((tokens, [path, [dark, deep, light, paper]]) => {
        let at = tokens;
        for (const key of path.split('.')) at = (at[key] ??= {}) as Tree;
        at.value = { _light: light, _dark: dark, _deep: deep, _paper: paper };
        return tokens;
      }, {}) as SemanticColors,
      shadows: {
        xs: {
          value: {
            _dark: '0px 1px 1px {black/24}, 0px 0px 1px inset {colors.gray.300/12}',
            _deep: '0px 1px 1px {black/64}, 0px 0px 1px inset {colors.gray.300/20}',
          },
        },
        sm: {
          value: {
            _dark: '0px 1px 2px {black/24}, 0px 0px 1px inset {colors.gray.300/15}',
            _deep: '0px 2px 4px {black/64}, 0px 0px 1px inset {colors.gray.300/30}',
          },
        },
      },
    },
  },
});

export const system = createSystem(defaultConfig, config, looks);
