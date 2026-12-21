import { Box, HStack, Heading, IconButton, Menu, Portal, Stack, Switch, Tabs, Text } from '@chakra-ui/react';
import { SpeedInstanceContext } from '../speedKeys.ts';
import {
  type ToneRange,
  type EditParams,
  type MaskRange,
  type EqualizerCurve,
  type ModuleKind,
  addInstance,
} from '@rawtisserie/pipeline';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  EllipsisVertical,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { memo, useId } from 'react';
import { type RangeKey } from '../masks.ts';
import { type BalancePage, type CalibrationPage, type MixerView, SPOTLIGHT_VIEWS } from '../panelCatalog.ts';
import type { ToneChannel } from './toneCurve.tsx';

/** What the spotlight shows of the panel. */
export interface PanelFocus {
  id: string;
  view?: Readonly<Record<string, string>>;
}

/**
 * Scroll the module panel gently to an instance's block once it's on the page (a new
 * instance, rendered after the recipe's commit): its top, or as much of it as fits.
 */
export function scrollToInstance(id: string, frames = 10) {
  const block = document.querySelector<HTMLElement>(`[data-instance="${CSS.escape(id)}"]`);
  if (!block) {
    if (frames > 0) requestAnimationFrame(() => scrollToInstance(id, frames - 1));
    return;
  }
  // Not at all if it's in view; its top first if it's taller than the panel.
  block.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

/**
 * Where a module preset goes: onto instance `id`, or (`asNew`) onto a new instance added
 * after it, which `addInstance` names. The recipe it goes onto, and the instance's id.
 */
export function presetTarget(recipe: EditParams, kind: ModuleKind, id: string, asNew: boolean): [EditParams, string] {
  if (!asNew) return [recipe, id];
  const next = addInstance(recipe, id);
  const added = next.modules.find((m) => m.kind === kind && !recipe.modules.some((o) => o.id === m.id));
  return added ? [next, added.id] : [recipe, id];
}

type InstanceAction = 'new' | 'rename' | 'up' | 'down' | 'delete';

/**
 * A module header's menu. Its handler goes through `latest`, so it's left out when
 * comparing props: this way dragging a slider doesn't restyle the menu.
 */
export const InstanceMenu = memo(
  ({
    title,
    position,
    count,
    disabled,
    onAction,
  }: {
    title: string;
    position: number;
    count: number;
    disabled: boolean;
    onAction: (action: InstanceAction) => void;
  }) => (
    <Menu.Root lazyMount unmountOnExit onSelect={(d) => onAction(d.value as InstanceAction)}>
      <Menu.Trigger asChild>
        <IconButton
          aria-label={`${title} instances`}
          title="Module instances"
          size="2xs"
          variant="ghost"
          disabled={disabled}
        >
          <EllipsisVertical />
        </IconButton>
      </Menu.Trigger>
      <Portal>
        <Menu.Positioner>
          <Menu.Content minW="40">
            <Menu.Item value="new">
              <Plus /> New instance
            </Menu.Item>
            <Menu.Item value="rename">
              <Pencil /> Rename…
            </Menu.Item>
            {/* Alone of its kind, there's nowhere to move it. */}
            {count > 1 && (
              <>
                <Menu.Item value="up" disabled={position === 0}>
                  <ArrowUp /> Move up
                </Menu.Item>
                <Menu.Item value="down" disabled={position >= count - 1}>
                  <ArrowDown /> Move down
                </Menu.Item>
              </>
            )}
            <Menu.Separator />
            <Menu.Item
              value="delete"
              disabled={count <= 1}
              color="fg.error"
              _highlighted={{ bg: 'bg.error', color: 'fg.error' }}
            >
              <Trash2 /> Delete
            </Menu.Item>
          </Menu.Content>
        </Menu.Positioner>
      </Portal>
    </Menu.Root>
  ),
  (a, b) => a.title === b.title && a.position === b.position && a.count === b.count && a.disabled === b.disabled,
);

/**
 * One module instance. A kind without an instance shows its default parameters,
 * switched off; editing it (or switching it on) adds an instance.
 */
export function Module({
  instanceId,
  viewState,
  title,
  enabled,
  inMode,
  modified,
  menu,
  actions,
  onToggle,
  onReset,
  fold,
  onFocusControls,
  onFocusActions,
  children,
}: {
  /** Marks the block, to find it (`data-instance`), with the views it shows (`data-views`). */
  instanceId?: string;
  viewState?: string;
  title: string;
  enabled: boolean;
  /** A mode on the image works for it (Geometry's crop or guides, drawing its spots or mask, picking for it): not dimmed, even off. */
  inMode?: boolean;
  modified: boolean;
  /** Absent for single-instance kinds. */
  menu?: React.ReactNode;
  /** Header buttons, shown left of the reset button and the switch. */
  actions?: React.ReactNode;
  onToggle: (enabled: boolean) => void;
  onReset: () => void;
  /** Whether it shows its header only, and how its title folds or unfolds it. Absent: always unfolded. */
  fold?: { collapsed: boolean; onChange: (collapsed: boolean) => void };
  /** The focus went into the controls (the spotlight's Enter does it). */
  onFocusControls?: () => void;
  /** The focus went to a button of the header (the spotlight's Enter on Guides, Crop…). */
  onFocusActions?: () => void;
  children: React.ReactNode;
}) {
  const Chevron = fold?.collapsed ? ChevronRight : ChevronDown;
  const heading = (
    <Heading
      size="xs"
      fontSize="xs"
      fontWeight="bold"
      fontFamily="label"
      textTransform="uppercase"
      letterSpacing="wider"
      // Only an active module's edits change the image.
      color={modified && enabled ? 'orange.fg' : 'fg.muted'}
    >
      {title}
    </Heading>
  );
  return (
    // A block a shade lighter than the panel's background, with gaps between them, shows
    // where each module starts and ends.
    <Stack
      // The header's own padding, even above and below, parts it from the controls.
      gap="0"
      px="3"
      pb={fold?.collapsed ? '0' : '3'}
      bg="bg.panel"
      data-instance={instanceId}
      data-views={viewState}
      data-collapsed={fold?.collapsed || undefined}
    >
      {/* Stays at the top of the panel while its module is scrolled through (its block
          holds it, so the next module’s header takes over), over its sliders, under the spotlight. */}
      <HStack
        justify="space-between"
        h="6"
        boxSizing="content-box"
        py="2"
        position="sticky"
        top="0"
        zIndex="1"
        bg="bg.panel"
        // What covers the panel's top while its block is scrolled through (speed edit scrolls past it).
        data-module-header
      >
        {fold ? (
          <HStack
            as="button"
            gap="1"
            minW="0"
            cursor="pointer"
            color="fg.subtle"
            _hover={{ color: 'fg.muted' }}
            aria-expanded={!fold.collapsed}
            title={fold.collapsed ? 'Show its settings' : 'Hide its settings'}
            onClick={() => fold.onChange(!fold.collapsed)}
          >
            {heading}
            <Chevron size="12" />
          </HStack>
        ) : (
          heading
        )}
        <HStack gap="1" onFocus={onFocusActions}>
          {menu}
          {actions}
          <IconButton aria-label={`Reset ${title}`} size="2xs" variant="ghost" disabled={!modified} onClick={onReset}>
            <RotateCcw />
          </IconButton>
          {/* Last, so every switch lines up on the right. */}
          <Switch.Root
            size="xs"
            colorPalette="orange"
            checked={enabled}
            onCheckedChange={(e) => onToggle(e.checked)}
            aria-label={`Enable ${title}`}
          >
            <Switch.HiddenInput />
            <Switch.Control />
          </Switch.Root>
        </HStack>
      </HStack>
      {/* Folded, the controls stay in the page, hidden: the spotlight finds them there. */}
      <Stack
        gap="1.5"
        opacity={enabled || inMode ? 1 : 0.5}
        // Not undefined: Stack would lose its flex, and with it the gaps.
        display={fold?.collapsed ? 'none' : 'flex'}
        onFocus={onFocusControls}
      >
        {/* Its sliders show the speed edit keys that drive them here (`speedKeys.ts`). */}
        <SpeedInstanceContext value={instanceId ?? null}>{children}</SpeedInstanceContext>
      </Stack>
    </Stack>
  );
}

/**
 * A part of the panel that only re-renders when `deps` change. Restyling every module
 * on every pointer move would take up the main thread during a drag, so `render` must
 * depend on nothing else (event handlers go through `latest` in `ModulePanel`).
 */
export const Section = memo(
  ({ render }: { deps: readonly unknown[]; render: () => React.ReactNode }) => render(),
  (a, b) => a.deps.length === b.deps.length && a.deps.every((d, i) => d === b.deps[i]),
);

export function SelectRow({ label, children }: { label: string; children: (id: string) => React.ReactNode }) {
  const id = useId();
  return (
    <HStack gap="2" flex="1" minW="0">
      <Text asChild textStyle="xs" color="fg.muted" w="20" flexShrink={0}>
        <label htmlFor={id}>{label}</label>
      </Text>
      {children(id)}
    </HStack>
  );
}

/** A small uppercase title over a group of sliders in a module. */
export function GroupTitle({ children, hint }: { children: React.ReactNode; hint?: string }) {
  return (
    <Text
      textStyle="xs"
      fontFamily="label"
      fontWeight="semibold"
      textTransform="uppercase"
      letterSpacing="wider"
      pt="2"
      title={hint}
    >
      {children}
    </Text>
  );
}
/**
 * Tabs that choose what a module's panel shows (not the image), with a dot on those whose
 * parameters differ from the defaults. In normal case, unlike the panel's group titles.
 */
export function PageTabs<P extends string>({
  label,
  pages,
  labels,
  titles,
  value,
  modified,
  onChange,
}: {
  label: string;
  pages: readonly P[];
  labels: Record<P, string>;
  titles: Record<P, string>;
  value: P;
  modified: (page: P) => boolean;
  onChange: (page: P) => void;
}) {
  return (
    <Tabs.Root size="sm" variant="line" value={value} onValueChange={(d) => onChange(d.value as P)}>
      <Tabs.List aria-label={label} gap="0">
        {pages.map((p) => (
          <Tabs.Trigger
            key={p}
            value={p}
            title={titles[p]}
            h="7"
            px="1.5"
            flex="auto"
            justifyContent="center"
            textStyle="2xs"
            position="relative"
          >
            {labels[p]}
            {modified(p) && (
              <Box
                position="absolute"
                top="1"
                right="0.5"
                boxSize="1"
                borderRadius="full"
                bg="orange.solid"
                aria-label="modified"
              />
            )}
          </Tabs.Trigger>
        ))}
      </Tabs.List>
    </Tabs.Root>
  );
}

export interface InstanceView {
  /**
   * Colour primaries' selected control colour: its index in the list, as text (as the
   * spotlight sets views).
   */
  primary: `${number}`;
  primariesAdvanced: boolean;
  calibrationAdvanced: boolean;
  /** Diffuse or sharpen's direction, edge and inpainting settings are unfolded. */
  diffuseAdvanced: boolean;
  /** Raw denoise's noise corrections are unfolded. */
  denoiseAdvanced: boolean;
  curve: EqualizerCurve;
  /** The tone curve channel shown, with independent channels. */
  toneChannel: ToneChannel;
  calibration: CalibrationPage;
  mixer: MixerView;
  balance: BalancePage;
  /** The range whose mixer colour balance shows. */
  balanceRange: ToneRange;
  /**
   * Colour balance's colour group shown while its recipe uses one of chroma and saturation
   * at most (with both, both show).
   */
  balanceColor: 'saturation' | 'chroma';
  /** Angles remembered while their magnitude is zero (see `MIXER_ANGLES`). */
  angles: Record<string, number>;
  /** The mask editor is open (when the instance has a mask): folded until opened, or a mask is added. */
  maskOpen: boolean;
  /** Mask ranges as they were when switched off, to bring back when switched on. */
  maskRanges: Partial<Record<RangeKey | 'depth', MaskRange>>;
  /**
   * Folded or unfolded by hand; null: as by default (folded when off and unchanged, or
   * a kind whose settings rarely matter, as Lens correction).
   */
  folded: boolean | null;
}

export const DEFAULT_VIEW: InstanceView = {
  primary: '0',
  primariesAdvanced: false,
  calibrationAdvanced: false,
  diffuseAdvanced: false,
  denoiseAdvanced: false,
  curve: 'luma',
  toneChannel: 'red',
  calibration: 'illuminant',
  mixer: 'primaries',
  balance: 'master',
  balanceRange: 'shadows',
  balanceColor: 'saturation',
  angles: {},
  maskOpen: false,
  maskRanges: {},
  folded: null,
};

/** Scroll a spot's row into view within its list (but not the panel). */
export const scrollIntoList = (row: HTMLDivElement | null) => {
  const list = row?.parentElement;
  if (!row || !list) return;
  if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop;
  else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight)
    list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight;
};

/** An instance's views the spotlight knows of (`SPOTLIGHT_VIEWS`), as JSON: `data-views`. */
export function spotlightViewState(kind: ModuleKind, view: InstanceView): string | undefined {
  const fields = [...new Set((SPOTLIGHT_VIEWS[kind] ?? []).map((v) => v.field))];
  return JSON.stringify(Object.fromEntries(fields.map((f) => [f, view[f as keyof InstanceView]])));
}
