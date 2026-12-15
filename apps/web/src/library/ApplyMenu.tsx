import { Box, Menu, Portal, Text } from '@chakra-ui/react';
import type { ModuleKind, ModulePreset, Style } from '@rawtisserie/pipeline';
import { useEffect, useState } from 'react';
import { usePresetLibrary } from '../develop/presets.tsx';
import { MODULE_TITLES } from '../develop/changes.ts';
import { PANEL_ORDER } from '../develop/panelCatalog.ts';
import { useShiftKey } from '../lib/useShiftKey.ts';
import { pasteEdit, readClipboard, useClipboard } from '../develop/editClipboard.ts';
import { ChevronRight, ClipboardPaste, Copy } from 'lucide-react';
import { type BatchEdit, canAppendPreset, presetEdit, styleEdit } from './batchEdit.ts';
import { commandLabel } from '../lib/keys.ts';
import { useNarrow } from '../lib/useNarrow.ts';

/**
 * Apply a style or a module preset to the selected versions (roadmap 8.1). A style
 * applies each module as it was saved (replace or append), or with Shift appends them
 * all; a module preset goes onto the module's first instance, or with Shift onto a new
 * one. Presets are listed by module in the developer's order. With `onPreview`, the
 * highlighted edit is previewed (null: none) while the menu is open (`onOpenChange`), and
 * again as Shift changes. With `submenu`, it opens from `children`, an item of another menu.
 */
export function ApplyMenu({
  onApply,
  onPreview,
  onOpenChange,
  onCopy,
  submenu = false,
  children,
}: {
  onApply: (edit: BatchEdit) => void;
  /** Copy the photo's settings (one photo selected): opens the copy dialog. */
  onCopy?: () => void;
  onPreview?: (edit: BatchEdit | null) => void;
  onOpenChange?: (open: boolean) => void;
  submenu?: boolean;
  children: React.ReactNode;
}) {
  const { styles, modulePresets } = usePresetLibrary();
  // Submenus open beside their menu, which a phone has no room for: there, below their
  // item, over the menu. (zag places submenus right-start, flipped, whatever their
  // placement: their anchor is what moves them, its corner under the item's left.)
  const narrow = useNarrow();
  const side = narrow
    ? {
        getAnchorRect: (item: { getBoundingClientRect(): { left: number; bottom: number } } | null) => {
          const r = item?.getBoundingClientRect();
          return r ? { x: r.left, y: r.bottom, width: 0, height: 0 } : null;
        },
      }
    : { placement: 'left-start' as const, gutter: 2 };
  const kinds = PANEL_ORDER.filter((k) => modulePresets[k]?.length);
  const [open, setOpen] = useState(false);
  const clipboard = useClipboard();
  // The highlighted style or paste, or module preset (in a submenu), previewed with
  // Shift's mode as it changes.
  const [highlighted, setHighlighted] = useState<Style | 'paste' | null>(null);
  const [highlightedPreset, setHighlightedPreset] = useState<ModulePreset | null>(null);
  const shift = useShiftKey(open);
  const editOf = (item: Style | 'paste', appendAll: boolean) => {
    if (item !== 'paste') return styleEdit(item, appendAll);
    const clip = readClipboard();
    return clip && pasteEdit(clip, appendAll);
  };
  useEffect(() => {
    if (!open) return;
    if (highlightedPreset) onPreview?.(presetEdit(highlightedPreset, shift.held));
    else onPreview?.(highlighted && editOf(highlighted, shift.held));
  }, [open, highlighted, highlightedPreset, shift.held]); // eslint-disable-line react-hooks/exhaustive-deps
  const findStyle = (value: string | null) =>
    value === 'paste' ? 'paste' : (styles.find((s) => value === `style:${s.id}`) ?? null);

  const styleItem = (s: Style) => (
    <Menu.Item key={s.id} value={`style:${s.id}`}>
      <Text flex="1" truncate>
        {s.name}
      </Text>
      <Text textStyle="2xs" color="fg.subtle">
        {s.payload.modules.length}
      </Text>
    </Menu.Item>
  );

  const presetGroup = (kind: ModuleKind) => {
    const presets = modulePresets[kind]!;
    const item = (p: ModulePreset) => (
      <Menu.Item key={p.id} value={p.id}>
        {p.name}
      </Menu.Item>
    );
    return (
      <Menu.Root
        key={kind}
        positioning={side}
        onSelect={({ value }) => {
          const preset = presets.find((p) => p.id === value);
          if (preset) onApply(presetEdit(preset, shift.ref.current));
        }}
        onHighlightChange={({ highlightedValue: v }) => {
          setHighlightedPreset(presets.find((p) => p.id === v) ?? null);
        }}
      >
        <Menu.TriggerItem
          onPointerEnter={() => {
            setHighlighted(null);
            setHighlightedPreset(null);
          }}
        >
          {MODULE_TITLES[kind]}
          <SubmenuChevron />
        </Menu.TriggerItem>
        <Portal>
          <Menu.Positioner>
            <Menu.Content minW="52" maxW="md">
              {presets.some((p) => p.builtIn) && (
                <Menu.ItemGroup>
                  <Menu.ItemGroupLabel>Built-in</Menu.ItemGroupLabel>
                  {presets.filter((p) => p.builtIn).map(item)}
                </Menu.ItemGroup>
              )}
              {presets.some((p) => !p.builtIn) && (
                <Menu.ItemGroup>
                  <Menu.ItemGroupLabel>Own</Menu.ItemGroupLabel>
                  {presets.filter((p) => !p.builtIn).map(item)}
                </Menu.ItemGroup>
              )}
              {canAppendPreset({ moduleKind: kind }) && (
                <Text px="2" pb="1" textStyle="2xs" color="fg.subtle">
                  Shift: as a new instance
                </Text>
              )}
            </Menu.Content>
          </Menu.Positioner>
        </Portal>
      </Menu.Root>
    );
  };

  return (
    <Menu.Root
      lazyMount
      unmountOnExit
      positioning={submenu ? side : undefined}
      onOpenChange={({ open }) => {
        setOpen(open);
        if (!open) {
          setHighlighted(null);
          setHighlightedPreset(null);
        }
        onOpenChange?.(open);
      }}
      onHighlightChange={({ highlightedValue: value }) => {
        const style = findStyle(value);
        setHighlighted(style);
        // Back on this menu's items: its submenus are closed.
        if (style || value === 'copy') setHighlightedPreset(null);
      }}
      onSelect={({ value }) => {
        if (value === 'copy') return onCopy?.();
        const item = findStyle(value);
        const edit = item && editOf(item, shift.ref.current);
        if (edit) onApply(edit);
      }}
    >
      {submenu ? (
        <Menu.TriggerItem>
          {children}
          <SubmenuChevron />
        </Menu.TriggerItem>
      ) : (
        <Menu.Trigger asChild>{children}</Menu.Trigger>
      )}
      <Portal>
        <Menu.Positioner>
          <Menu.Content minW="52">
            {(clipboard || onCopy) && (
              <>
                <Menu.ItemGroup>
                  {onCopy && (
                    <Menu.Item value="copy">
                      <Copy /> Copy settings… <Menu.ItemCommand>{commandLabel('Ctrl+Shift+C')}</Menu.ItemCommand>
                    </Menu.Item>
                  )}
                  {clipboard && (
                    <Menu.Item value="paste">
                      <ClipboardPaste />
                      <Text flex="1" truncate maxW="48">
                        Paste from {clipboard.source}
                      </Text>
                      <Menu.ItemCommand>{commandLabel('Ctrl+V')}</Menu.ItemCommand>
                    </Menu.Item>
                  )}
                </Menu.ItemGroup>
                <Menu.Separator />
              </>
            )}
            <Menu.ItemGroup>
              <Menu.ItemGroupLabel>Styles</Menu.ItemGroupLabel>
              {styles.map(styleItem)}
              {!styles.length && (
                <Text px="2" py="1.5" textStyle="xs" color="fg.muted">
                  No styles yet: create them in the developer
                </Text>
              )}
              {styles.length > 0 && (
                <Text px="2" pb="1" textStyle="2xs" color="fg.subtle">
                  Shift: append all of its modules (also when pasting)
                </Text>
              )}
            </Menu.ItemGroup>
            <Menu.Separator />
            <Menu.ItemGroup>
              <Menu.ItemGroupLabel>Module presets</Menu.ItemGroupLabel>
              {kinds.map(presetGroup)}
            </Menu.ItemGroup>
          </Menu.Content>
        </Menu.Positioner>
      </Portal>
    </Menu.Root>
  );
}

/** Marks an item opening a submenu (the usual right chevron, whichever side it opens on). */
function SubmenuChevron() {
  return (
    <Box asChild ms="auto" color="fg.subtle">
      <ChevronRight />
    </Box>
  );
}
