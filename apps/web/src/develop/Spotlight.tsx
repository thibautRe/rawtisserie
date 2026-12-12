/**
 * The spotlight (roadmap 2.6, a prototype): Ctrl/⌘+P or Ctrl/⌘+K (Ctrl+Space too), then a few letters naming a
 * module, a tab or a control ("filcon": Filmic › Contrast, "cbm": Color balance › Mixer,
 * "temp": a Temperature slider). It sits at the top of the right panel, which shows only
 * the module named meanwhile (`ModulePanel`'s `only`), on the tabs named. Enter closes
 * it and focuses what was named (a slider: the arrow keys move it), with the module where
 * it was on screen (`onClose`'s `top`: the developer keeps it there). Esc closes it.
 *
 * Modules, tabs and sliders are known up front (`panelCatalog.ts`). Other controls
 * (buttons, selects) are found in the page: those of every module as the panel shows them
 * when it opens, then those of each module it shows (`seen`, kept for the tab's session).
 *
 * Presets and styles are there too ("lift" for Tones › Lift shadows), with their menus'
 * icons. The one chosen is shown on the image (`onPreview`), as hovering it in its menu
 * does: the panel stays as it is, and the matches stay those of the recipe from when the
 * spotlight opened (a previewed style's instance isn't one). Enter applies it (`onApply`;
 * Shift, as Shift+click in their menus: a preset as a new instance, a style's modules all
 * appended), and the panel goes back to where it was, then scrolls to a preset's module
 * (`DeveloperView`'s `onSpotlightApply`).
 *
 * Actions are entries too (`SPOTLIGHT_ACTIONS`, found only here): Geometry › Fix verticals.
 * Enter runs it (`onAction`), leaving the panel as it is.
 */
import { HStack, Icon, Input, Stack, Text } from '@chakra-ui/react';
import { Bookmark, Palette, WandSparkles } from 'lucide-react';
import { type EditParams, MODULE_KINDS, type ModuleKind, hasKind } from '@rawtisserie/pipeline';
import { type RefObject, useEffect, useMemo, useState } from 'react';
import { MODULE_TITLES, instanceTitle } from './changes.ts';
import type { PanelFocus } from './modulePanel/chrome.tsx';
import { SPOTLIGHT_ACTIONS, SPOTLIGHT_SLIDERS, SPOTLIGHT_VIEWS } from './panelCatalog.ts';
import {
  type ShownControls,
  type SpotlightAction,
  type SpotlightApply,
  type SpotlightControl,
  type SpotlightEntry,
  type SpotlightModule,
  type SpotlightSlider,
  type SpotlightView,
  buildEntries,
  entryKey,
  rankEntries,
} from './spotlight.ts';

/** Matches listed below the query. */
const SHOWN = 7;

/** What Enter focuses, found again once the whole panel is back. */
export type SpotlightTarget = { control: SpotlightControl } | { tab: string } | { first: true };

/** A preset (on an instance, or a kind's future one) or a style, to preview or apply. */
export type SpotlightPick =
  { type: 'preset'; instance: string; kind: ModuleKind; id: string } | { type: 'style'; id: string };

/** Presets and styles by name, for the spotlight. */
export interface SpotlightApplies {
  presets: Partial<Record<ModuleKind, readonly Omit<SpotlightApply, 'type'>[]>>;
  styles: readonly Omit<SpotlightApply, 'type'>[];
}

/** What the spotlight was closed on: the module, where it was on screen, and what to focus. */
export interface SpotlightResult {
  id: string;
  top: number;
  target: SpotlightTarget;
}

/** Controls seen, by instance id then views (JSON): for the tab's session. */
const seen = new Map<string, Map<string, ShownControls>>();

interface Found extends SpotlightControl {
  /** What takes the focus (a slider's thumb). */
  focus: HTMLElement;
  /** What is outlined while it's the match. */
  outline: HTMLElement;
}

const SLIDER = '[data-scope="slider"][data-part="root"]';

/** The controls in a module's block, in the page's order. */
function controlsIn(block: Element): Found[] {
  const out: Found[] = [];
  const count = new Map<string, number>();
  const add = (
    kind: Found['kind'],
    label: string | null | undefined,
    focus: HTMLElement | null,
    outline: HTMLElement,
  ) => {
    const name = label?.trim();
    if (!name || !focus) return;
    const key = `${kind}:${name}`;
    const nth = count.get(key) ?? 0;
    count.set(key, nth + 1);
    out.push({ kind, label: name, nth, focus, outline });
  };
  for (const el of block.querySelectorAll<HTMLElement>(`${SLIDER}, button, select`)) {
    // Nothing to do there now (a reset with nothing to reset).
    if ((el instanceof HTMLButtonElement || el instanceof HTMLSelectElement) && el.disabled) continue;
    if (el.matches(SLIDER)) {
      add('slider', el.querySelector('[data-part="label"]')?.textContent, el.querySelector('[data-part="thumb"]'), el);
    } else if (el.closest(SLIDER) || ['tab', 'radio'].includes(el.getAttribute('role') ?? '')) {
      // A slider's number, or a tab (tabs are views).
    } else if (el instanceof HTMLSelectElement) {
      const label = el.id ? block.querySelector(`label[for="${CSS.escape(el.id)}"]`)?.textContent : null;
      add('select', label ?? el.getAttribute('aria-label'), el, el);
    } else {
      add('button', el.getAttribute('aria-label') ?? (el.textContent || el.title), el, el);
    }
  }
  return out;
}

/** Remembers the controls of the module blocks in `root`. True when anything was new. */
function learn(root: Element): boolean {
  let changed = false;
  for (const block of root.querySelectorAll<HTMLElement>('[data-instance]')) {
    const id = block.dataset.instance!;
    const views = block.dataset.views ?? '{}';
    const controls = controlsIn(block).map(({ kind, label, nth }) => ({ kind, label, nth }));
    const known = seen.get(id) ?? new Map<string, ShownControls>();
    seen.set(id, known);
    if (JSON.stringify(known.get(views)?.controls) === JSON.stringify(controls)) continue;
    known.set(views, { views: JSON.parse(views) as Record<string, string>, controls });
    changed = true;
  }
  return changed;
}

/** The element `target` names in a module's block. */
export function findTarget(block: Element, target: SpotlightTarget): Found | null {
  const controls = controlsIn(block);
  if ('control' in target) {
    const c = target.control;
    // "Hardness" is "Hardness (auto)" while it's set automatically.
    const named = (f: Found) => f.label === c.label || f.label.startsWith(`${c.label} (`);
    const same = controls.filter((f) => f.kind === c.kind && named(f));
    return same[c.nth] ?? null;
  }
  if ('tab' in target) {
    const name = target.tab.toLowerCase();
    const tab = [...block.querySelectorAll<HTMLElement>('[role="tab"], [role="radio"]')].find(
      (t) => (t.getAttribute('aria-label') ?? t.textContent ?? '').trim().toLowerCase() === name,
    );
    if (tab) return { kind: 'button', label: target.tab, nth: 0, focus: tab, outline: tab };
  }
  return controls.find((f) => f.kind === 'slider') ?? controls[0] ?? null;
}

const targetOf = (e: SpotlightEntry): SpotlightTarget =>
  e.control ? { control: e.control } : e.views.length ? { tab: e.views.at(-1)!.labels[0]! } : { first: true };

// A preset or style leaves the panel as it is, as its menu does.
const focusOf = (e: SpotlightEntry | undefined): PanelFocus | null =>
  e?.module && !e.apply ? { id: e.module.id, view: Object.fromEntries(e.views.map((v) => [v.field, v.value])) } : null;

const pickOf = (e: SpotlightEntry | undefined): SpotlightPick | null =>
  !e?.apply || e.apply.type === 'action'
    ? null
    : e.apply.type === 'style'
      ? { type: 'style', id: e.apply.id }
      : { type: 'preset', instance: e.module!.id, kind: e.module!.kind as ModuleKind, id: e.apply.id };

/** How an entry reads in the list: the module, the tabs named, the control (or preset, or style). */
const describe = (e: SpotlightEntry) =>
  [
    e.module?.title,
    ...e.views.filter((v) => !v.isDefault || !e.control).map((v) => v.labels[0]),
    e.group,
    e.control?.label,
    e.apply?.name,
  ]
    .filter(Boolean)
    .join(' › ');

export function Spotlight({
  params: live,
  imageFormat,
  applies,
  panel,
  onFocus,
  onPreview,
  onApply,
  onAction,
  onClose,
}: {
  /** The recipe when it opens: what it's read from (previews change the live one). */
  params: EditParams;
  imageFormat: string | null;
  applies: SpotlightApplies;
  /** The panel's modules. */
  panel: RefObject<HTMLElement | null>;
  /** What the panel shows meanwhile. */
  onFocus: (focus: PanelFocus | null) => void;
  /** Show this preset or style on the image for now (null: neither). */
  onPreview: (pick: SpotlightPick | null) => void;
  /** Apply it (`more`: Shift). Called before `onClose`. */
  onApply: (pick: SpotlightPick, more: boolean) => void;
  /** Run an action (Enter on it). Called before `onClose`. */
  onAction: (action: SpotlightAction) => void;
  /** Closed: on what (Enter on a module, tab or control), or nothing (Esc, a preset or style applied). */
  onClose: (result: SpotlightResult | null) => void;
}) {
  const [query, setQuery] = useState('');
  const [choice, setChoice] = useState(0);
  // Bumped when controls are learnt, to rebuild the entries.
  const [learnt, setLearnt] = useState(0);
  useEffect(() => {
    if (panel.current && learn(panel.current)) setLearnt((n) => n + 1);
  }, [panel]);

  // As it was when opened: the previews of presets and styles don't change the matches.
  const [params] = useState(live);
  const modules = useMemo<SpotlightModule[]>(
    () =>
      MODULE_KINDS.filter((k) => hasKind({ imageFormat }, k)).flatMap((kind: ModuleKind) => {
        const list = params.modules.filter((m) => m.kind === kind);
        return list.length
          ? list.map((m) => ({ id: m.id, kind, title: instanceTitle(params, m) }))
          : [{ id: kind, kind, title: MODULE_TITLES[kind] }];
      }),
    [params, imageFormat],
  );
  const entries = useMemo(
    () =>
      buildEntries(
        modules,
        SPOTLIGHT_VIEWS as Record<string, SpotlightView[]>,
        SPOTLIGHT_SLIDERS as Record<string, SpotlightSlider[]>,
        seen,
        applies.presets,
        applies.styles,
        SPOTLIGHT_ACTIONS,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `learnt`: `seen` grew.
    [modules, learnt, applies],
  );
  const matches = useMemo(() => rankEntries(query, entries).slice(0, SHOWN), [query, entries]);
  const entry = matches[Math.min(choice, matches.length - 1)]?.entry;
  const focus = focusOf(entry);
  const focusKey = JSON.stringify(focus);
  useEffect(() => onFocus(focus), [focusKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const pick = pickOf(entry);
  const pickKey = JSON.stringify(pick);
  useEffect(() => onPreview(pick), [pickKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Once the panel shows the module (its tabs render a frame later): learn its controls,
  // and outline the match.
  const block = () =>
    entry?.module && panel.current?.querySelector<HTMLElement>(`[data-instance="${CSS.escape(entry.module.id)}"]`);
  const target = entry ? targetOf(entry) : null;
  const targetKey = JSON.stringify(target);
  useEffect(() => {
    let outlined: HTMLElement | null = null;
    let raf = requestAnimationFrame(() => {
      raf = requestAnimationFrame(() => {
        const b = block();
        // A preset or style: the panel is left as it is.
        if (!b || !target || entry?.apply) return;
        if (learn(b)) setLearnt((n) => n + 1);
        outlined = findTarget(b, target)?.outline ?? null;
        if (outlined) {
          outlined.style.outline = '1px solid var(--chakra-colors-orange-solid)';
          outlined.style.outlineOffset = '3px';
        }
      });
    });
    return () => {
      cancelAnimationFrame(raf);
      if (outlined) {
        outlined.style.outline = '';
        outlined.style.outlineOffset = '';
      }
    };
  }, [focusKey, targetKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const close = (apply: boolean, more = false) => {
    // A preset or style is applied, and the panel goes back to where it was.
    if (apply && pick) onApply(pick, more);
    const action = entry?.apply?.type === 'action' ? (entry.apply.id as SpotlightAction) : null;
    if (apply && action) onAction(action);
    const b = apply && !pick && !action ? block() : null;
    const result =
      b && entry?.module && target ? { id: entry.module.id, top: b.getBoundingClientRect().top, target } : null;
    onFocus(null);
    onClose(result);
  };

  return (
    <Stack gap="1.5" px="3" py="2.5" bg="bg.panel" borderBottomWidth="1px" data-spotlight>
      <Input
        size="sm"
        autoFocus
        placeholder="exp, filcon, cbm, temp, vivid…"
        aria-label="Module, tab, control, preset or style"
        fontFamily="numeric"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setChoice(0);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') close(true, e.shiftKey);
          else if (e.key === 'Escape') close(false);
          else if (e.key === 'ArrowDown') setChoice((c) => Math.min(c + 1, matches.length - 1));
          else if (e.key === 'ArrowUp') setChoice((c) => Math.max(c - 1, 0));
          else return;
          // Taken: the developer's shortcuts leave it alone.
          e.preventDefault();
        }}
      />
      {matches.length > 0 ? (
        <Stack gap="0" role="listbox" aria-label="Matches">
          {matches.map(({ entry: m }, i) => (
            <HStack
              key={entryKey(m)}
              as="button"
              role="option"
              aria-selected={m === entry}
              textStyle="xs"
              px="1.5"
              py="0.5"
              borderRadius="l1"
              bg={m === entry ? 'bg.emphasized' : undefined}
              color={m === entry ? 'fg' : 'fg.muted'}
              // Keeps the focus in the query.
              onMouseDown={(e: React.MouseEvent) => e.preventDefault()}
              onClick={() => setChoice(i)}
            >
              {m.apply && (
                <Icon
                  size="xs"
                  color="fg.subtle"
                  aria-label={{ style: 'Style', preset: 'Preset', action: 'Action' }[m.apply.type]}
                >
                  {{ style: <Palette />, preset: <Bookmark />, action: <WandSparkles /> }[m.apply.type]}
                </Icon>
              )}
              <Text truncate>{describe(m)}</Text>
            </HStack>
          ))}
        </Stack>
      ) : (
        query && (
          <Text textStyle="xs" color="fg.subtle">
            Nothing matches
          </Text>
        )
      )}
    </Stack>
  );
}
