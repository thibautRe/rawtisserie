/**
 * The library's collections filter (roadmap 8.14): the tree of collections, each with its
 * photos and those under it (under the other filters), picked like tags (any of the
 * picked ones; one picks those under it too; Shift-click picks a range on a level). It doesn't scroll on its own in the
 * sidebar: each level shows its most recent collections and those holding a picked one
 * (or, picked further down, those around it), the rest behind "Show more", and a search finds any (shown
 * the same way, unfolded down to what it found: thousands of rows would make typing lag). Each row's menu makes, renames,
 * moves, merges and deletes collections.
 */
import { Box, Button, Checkbox, HStack, IconButton, Menu, Portal, Stack, Text } from '@chakra-ui/react';
import {
  ChevronDown,
  ChevronRight,
  Combine,
  CornerDownRight,
  Ellipsis,
  FolderInput,
  Pencil,
  Trash2,
} from 'lucide-react';
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { useCollectionChange, useCollections } from '../api/hooks.ts';
import type { FacetValue } from '@rawtisserie/api';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { RenameDialog } from '../components/RenameDialog.tsx';
import { TagSearch } from '../components/TagSearch.tsx';
import { toaster } from '../components/toaster.tsx';
import {
  type CollectionNode,
  NO_COLLECTION,
  collectionIndex,
  collectionPath,
  collectionTree,
  displayCollection,
  filterCollectionTree,
  isWithin,
  collectionNameProblem,
  normalizeCollectionName,
  shownCollections,
} from '../lib/collections.ts';
import { CollectionPicker, type PickerRequest } from './CollectionPicker.tsx';
import type { LibrarySearch } from './useLibrarySearch.ts';

/** Collections shown at each level before "Show more". */
export const COLLECTIONS_SHOWN = 6;

const NUMERIC = { fontFamily: 'numeric', fontVariantNumeric: 'tabular-nums' } as const;

/** How a click on a collection picks: Shift for a range, `add` to keep the others. */
type Click = { shift: boolean; add: boolean };
const KEYBOARD: Click = { shift: false, add: true };

type Naming = { title: string; action: string; name: string | null; hint: string; onName: (name: string) => void };

/** "New collection" for the block's header: one at the top level. */
export function useNewCollection() {
  const change = useCollectionChange();
  const [naming, setNaming] = useState<Naming | null>(null);
  const open = (parentId: string | null, parentName?: string) =>
    setNaming({
      title: parentName ? `New collection in ${parentName}` : 'New collection',
      action: 'Make',
      name: null,
      hint: 'Names are unique within the collection they’re in, and can’t have “|”.',
      onName: (name) =>
        change.mutate(
          { type: 'create', name, parentId },
          { onError: (err) => toaster.create({ type: 'error', title: 'Could not make it', description: err.message }) },
        ),
    });
  const dialog = (
    <RenameDialog
      open={!!naming}
      title={naming?.title ?? ''}
      action={naming?.action}
      hint={naming?.hint ?? ''}
      name={naming?.name ?? null}
      placeholder="Name"
      maxLength={200}
      onClose={() => setNaming(null)}
      onRename={(name) => {
        const n = name && normalizeCollectionName(name);
        if (!n || n === naming?.name) return;
        const problem = collectionNameProblem(n);
        if (problem) toaster.create({ type: 'error', title: problem, description: 'Use another character, as “-”.' });
        else naming?.onName(n);
      }}
    />
  );
  return { open, setNaming, dialog };
}

export function CollectionFilter({
  counts,
  search,
  naming,
}: {
  /** Each collection's own photos under the other filters (the facets'); null for none. */
  counts: FacetValue<string | null>[];
  search: LibrarySearch;
  /** Null in a share's library (roadmap 8.18): its collections are the owner's, not to change. */
  naming: ReturnType<typeof useNewCollection> | null;
}) {
  const { data: list } = useCollections();
  const change = useCollectionChange();
  const picked = search.params.getAll('collection');
  const counted = useMemo(() => new Map(counts.filter((c) => c.value).map((c) => [c.value!, c.count])), [counts]);
  const tree = useMemo(() => collectionTree(list ?? [], counted), [list, counted]);
  const byId = useMemo(() => collectionIndex(tree), [tree]);
  const none = counts.find((c) => c.value === null)?.count ?? 0;
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  // Levels showing all their collections (by parent id; '' for the top).
  const [more, setMore] = useState<ReadonlySet<string>>(() => new Set());
  const [query, setQuery] = useState('');
  // The rows follow the box when React has time: typing stays quick with many collections.
  const shownQuery = useDeferredValue(query);
  const found = useMemo(() => filterCollectionTree(tree, shownQuery), [tree, shownQuery]);
  const [picker, setPicker] = useState<PickerRequest | null>(null);
  const [confirm, setConfirm] = useState<{ title: string; body: string; action: string; run: () => void } | null>(null);
  const searching = shownQuery.trim() !== '';
  // The last collection clicked (Shift-click picks from it), and how this click picks (read on pointer down).
  const anchor = useRef<string | null>(null);
  const click = useRef<Click>(KEYBOARD);
  const holdsPicked = (n: CollectionNode) => picked.some((id) => id !== n.id && isWithin(byId, id, n.id));
  // Unfolded to show a picked collection: they stay unfolded once it's unpicked (Clear all).
  useEffect(() => {
    const holding = picked.flatMap((id) => {
      const up: string[] = [];
      for (let at = byId.get(id)?.parentId; at && !up.includes(at); at = byId.get(at)?.parentId) up.push(at);
      return up;
    });
    if (holding.some((id) => !open.has(id))) setOpen((o) => new Set([...o, ...holding]));
  }, [picked.join(), byId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!list) return null;
  if (!list.length && !picked.includes(NO_COLLECTION))
    return (
      <Text textStyle="xs" color="fg.subtle">
        {naming ? (
          <>
            No collections yet: imports can make them, or{' '}
            <Button variant="plain" size="xs" h="auto" p="0" color="orange.fg" onClick={() => naming.open(null)}>
              make one
            </Button>
            .
          </>
        ) : (
          'No collections'
        )}
      </Text>
    );

  const failed = (title: string) => (err: Error) => toaster.create({ type: 'error', title, description: err.message });
  const act = (n: CollectionNode, action: string) => {
    const path = displayCollection(collectionPath(byId, n.id));
    if (!naming) return;
    if (action === 'new') naming.open(n.id, n.name);
    else if (action === 'rename')
      naming.setNaming({
        title: `Edit ${n.name}`,
        action: 'Save',
        name: n.name,
        hint: 'Names are unique within the collection they’re in, and can’t have “|”.',
        onName: (name) => change.mutate({ type: 'rename', id: n.id, name }, { onError: failed('Could not rename it') }),
      });
    else if (action === 'move')
      setPicker({
        title: `Move ${n.name} into…`,
        confirm: 'Move',
        current: n.parentId,
        exclude: n.id,
        none: { label: 'The top level', hint: 'Not inside another collection' },
        onPick: (parentId) =>
          change.mutate({ type: 'move', id: n.id, parentId }, { onError: failed('Could not move it') }),
      });
    else if (action === 'merge')
      setPicker({
        title: `Merge ${n.name} into…`,
        confirm: 'Merge',
        exclude: n.id,
        none: null,
        onPick: (into) =>
          into &&
          setConfirm({
            title: `Merge ${n.name} into ${byId.get(into)?.name}?`,
            body: `Its ${n.total === 1 ? 'photo goes' : `${n.total} photos go`} into ${displayCollection(collectionPath(byId, into))}, with the collections in it (those of the same name merged too), and ${path} is gone.`,
            action: 'Merge',
            run: () => {
              change.mutate({ type: 'merge', id: n.id, into }, { onError: failed('Could not merge it') });
              if (picked.includes(n.id)) search.toggle('collection', n.id);
            },
          }),
      });
    else if (action === 'delete')
      setConfirm({
        title: `Delete ${n.name}?`,
        body: `${n.children.length ? 'It and the collections in it are' : 'It’s'} gone; ${
          n.total === 1 ? 'its photo stays' : `its ${n.total} photos stay`
        } in the library, in no collection.`,
        action: 'Delete',
        run: () => {
          change.mutate({ type: 'delete', id: n.id }, { onError: failed('Could not delete it') });
          search.edit((next) => {
            const kept = next.getAll('collection').filter((id) => !isWithin(byId, id, n.id));
            next.delete('collection');
            for (const id of kept) next.append('collection', id);
          });
        },
      });
  };

  const toggle = (id: string) =>
    setOpen((o) => {
      const next = new Set(o);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  /**
   * A click shows only this collection (again on the only one shown: none). Ctrl/⌘-click, the box
   * or the keyboard add or remove it. Shift-click picks the collections between the last one
   * clicked and this one, on the same level, in place of the others (with Ctrl/⌘ too: added).
   */
  const pick = (id: string, siblings: { id: string }[]) => {
    const { shift, add } = click.current;
    click.current = KEYBOARD;
    const from = siblings.findIndex((n) => n.id === anchor.current);
    const to = siblings.findIndex((n) => n.id === id);
    if (shift && from >= 0 && to >= 0 && from !== to) {
      const [a, b] = from < to ? [from, to] : [to, from];
      const range = siblings.slice(a, b + 1).map((n) => n.id);
      search.setAll('collection', add ? [...new Set([...picked, ...range])] : range);
      return;
    }
    anchor.current = id;
    if (add) search.toggle('collection', id);
    else search.setAll('collection', picked.length === 1 && picked[0] === id ? [] : [id]);
  };
  /**
   * The pointer is on the row's box: by its column, whatever the height, since a press on
   * the box's edge could otherwise land on the row (Firefox) and replace the collections
   * picked rather than add to them.
   */
  const onBox = (e: React.PointerEvent) => {
    const box = e.currentTarget.querySelector('[data-part=control]');
    if (!box) return false;
    const { left, right } = box.getBoundingClientRect();
    // Half the gap after the box counts as the box.
    return e.clientX >= left - 4 && e.clientX <= right + 4;
  };
  /** A collection's row (`siblings`: its level, as shown). */
  const clicking = (id: string, siblings: { id: string }[]) => ({
    onPointerDown: (e: React.PointerEvent) => {
      click.current = {
        shift: e.shiftKey,
        add: e.ctrlKey || e.metaKey || onBox(e),
      };
      // Shift-click: a range, not the text selected.
      if (e.shiftKey) e.preventDefault();
    },
    onKeyDown: () => (click.current = KEYBOARD),
    // Firefox doesn't pass a click with Shift, Ctrl or ⌘ on from the label to the box (it
    // stays unchanged): those are picked here, in every browser, and the box is left alone.
    onClick: (e: React.MouseEvent) => {
      if (!(e.shiftKey || e.ctrlKey || e.metaKey) || (e.target as Element).matches('input')) return;
      e.preventDefault();
      pick(id, siblings);
    },
  });

  const level = (nodes: CollectionNode[], depth: number, parent: string): React.ReactNode[] => {
    const all = more.has(parent);
    const kept = nodes.flatMap((n, i) => (picked.includes(n.id) || holdsPicked(n) ? [i] : []));
    const shown = all ? nodes : shownCollections(nodes.length, kept, COLLECTIONS_SHOWN).map((i) => nodes[i]!);
    const hidden = nodes.length - shown.length;
    return [
      ...shown.flatMap((n) => {
        // On the way to what a search found, opened, or holding a picked one.
        const unfolded = !!n.way || open.has(n.id) || holdsPicked(n);
        const on = picked.includes(n.id);
        return [
          <HStack
            key={n.id}
            gap="1"
            ps={`${depth * 14}px`}
            data-collection={n.id}
            css={{
              '& [data-row-menu]': { opacity: { base: 1, md: 0 } },
              '&:hover [data-row-menu], &:focus-within [data-row-menu], & [data-row-menu][data-state=open]': {
                opacity: 1,
              },
            }}
          >
            {n.children.length ? (
              <IconButton
                size="2xs"
                variant="ghost"
                minW="4"
                h="4"
                aria-label={unfolded ? `Fold ${n.name}` : `Unfold ${n.name}`}
                disabled={!!n.way}
                onClick={() => toggle(n.id)}
              >
                {unfolded ? <ChevronDown /> : <ChevronRight />}
              </IconButton>
            ) : (
              <Box w="4" flexShrink={0} />
            )}
            <Checkbox.Root
              size="xs"
              flex="1"
              minW="0"
              checked={on}
              title={displayCollection(collectionPath(byId, n.id))}
              onCheckedChange={() => pick(n.id, shown)}
              {...clicking(n.id, shown)}
            >
              <Checkbox.HiddenInput />
              <Checkbox.Control />
              <Checkbox.Label flex="1" truncate textStyle="xs" color={n.total ? undefined : 'fg.muted'}>
                {n.name}
              </Checkbox.Label>
              <Text textStyle="xs" color="fg.muted" {...NUMERIC}>
                {n.total}
              </Text>
            </Checkbox.Root>
            {naming && (
              // Made when opened: a menu per row would cost every render of the tree.
              <Menu.Root lazyMount unmountOnExit onSelect={({ value }) => act(n, value)}>
                <Menu.Trigger asChild>
                  <IconButton
                    data-row-menu
                    size="2xs"
                    variant="ghost"
                    minW="4"
                    h="4"
                    color="fg.muted"
                    aria-label={`Manage ${n.name}`}
                  >
                    <Ellipsis />
                  </IconButton>
                </Menu.Trigger>
                <Portal>
                  <Menu.Positioner>
                    <Menu.Content minW="48">
                      <Menu.Item value="rename">
                        <Pencil /> Edit…
                      </Menu.Item>
                      <Menu.Item value="move">
                        <FolderInput /> Move into…
                      </Menu.Item>
                      <Menu.Item value="merge">
                        <Combine /> Merge into…
                      </Menu.Item>
                      <Menu.Item value="new">
                        <CornerDownRight /> New collection inside…
                      </Menu.Item>
                      <Menu.Separator />
                      <Menu.Item value="delete" color="fg.error" _highlighted={{ bg: 'bg.error', color: 'fg.error' }}>
                        <Trash2 /> Delete…
                      </Menu.Item>
                    </Menu.Content>
                  </Menu.Positioner>
                </Portal>
              </Menu.Root>
            )}
          </HStack>,
          ...(unfolded ? level(n.children, depth + 1, n.id) : []),
        ];
      }),
      ...(hidden > 0 || (more.has(parent) && nodes.length > COLLECTIONS_SHOWN)
        ? [
            <Button
              key={`more-${parent}`}
              size="2xs"
              variant="ghost"
              color="fg.muted"
              alignSelf="start"
              ms={`${depth * 14 + 20}px`}
              px="1"
              onClick={() =>
                setMore((m) => {
                  const next = new Set(m);
                  if (!next.delete(parent)) next.add(parent);
                  return next;
                })
              }
            >
              {hidden > 0 ? `Show ${hidden} more` : 'Show fewer'}
            </Button>,
          ]
        : []),
    ];
  };

  return (
    <Stack gap="2">
      <TagSearch size="xs" value={query} onChange={setQuery} placeholder="Find a collection…" />
      {!searching && (
        <Checkbox.Root
          size="xs"
          ps="5"
          checked={picked.includes(NO_COLLECTION)}
          onCheckedChange={() => pick(NO_COLLECTION, [])}
          {...clicking(NO_COLLECTION, [])}
        >
          <Checkbox.HiddenInput />
          <Checkbox.Control />
          <Checkbox.Label flex="1" textStyle="xs" fontStyle="italic">
            No collection
          </Checkbox.Label>
          <Text textStyle="xs" color="fg.muted" {...NUMERIC} me="5">
            {none}
          </Text>
        </Checkbox.Root>
      )}
      {found.length ? (
        <Stack gap="1">{level(found, 0, '')}</Stack>
      ) : (
        searching && (
          <Text textStyle="xs" color="fg.subtle">
            No collection matches
          </Text>
        )
      )}
      <CollectionPicker request={picker} onClose={() => setPicker(null)} />
      <ConfirmDialog
        text={confirm && { title: confirm.title, body: confirm.body }}
        confirm={confirm?.action ?? ''}
        onConfirm={() => {
          confirm?.run();
          setConfirm(null);
        }}
        onClose={() => setConfirm(null)}
      />
    </Stack>
  );
}
