import { Box, HStack, Text } from '@chakra-ui/react';
import { useMemo, useState } from 'react';
import { useAllTags } from '../api/hooks.ts';
import type { FacetValue } from '@rawtisserie/api';
import { fold, fuzzyFilter } from '../lib/fuzzy.ts';
import { SEPARATOR, displayTag, isUnder, normalizeTag } from '../lib/tags.ts';

/** The info panel's tag input (one photo or several): T focuses it. */
export const TAG_INPUT_ID = 'library-tag-input';

/** Focus the info panel's tag input, if it's shown. */
export function focusTagInput(): boolean {
  const input = document.getElementById(TAG_INPUT_ID);
  input?.focus();
  return !!input;
}

/**
 * Suggests the library's tags matching what's typed (fuzzy: typos and accents are
 * forgiven), most used first. Tags are paths (`People|Alice`, typed with `|`). Arrows move through them, Enter picks one; the last
 * option creates the tag as typed. With `onFill`, Tab (or → at the end of the text) puts the
 * highlighted one in the input followed by `|`, to go on with a tag under it: typed up to a
 * `|`, only the tags under it are suggested. Spread `inputProps` on the input (they make it an
 * ARIA combobox, which also tells Chakra's TagsInput to leave Enter to us) and render
 * `list` just below it, in a `position: relative` box.
 */
/**
 * Whether an Escape is for a tag input's open suggestions: a dialog around it passes it
 * to its `onEscapeKeyDown`, and keeps open (the dialog hears it before the input does).
 */
export const escapesSuggestions = (e: KeyboardEvent) =>
  e.target instanceof HTMLElement && e.target.matches('[role="combobox"][aria-expanded="true"]');

export function useTagCompletion({
  input,
  exclude,
  onPick,
  onFill,
  id = TAG_INPUT_ID,
  tags: given,
  create: offerCreate = true,
}: {
  input: string;
  /** Tags already there: not suggested. */
  exclude: readonly string[];
  onPick: (tag: string) => void;
  /** Sets the input's text: Tab completes the highlighted tag into it. */
  onFill?: (text: string) => void;
  /** The input's id (the info panel's by default). */
  id?: string;
  /** The tags suggested, by default the library's. */
  tags?: readonly FacetValue[];
  /** Whether the last option adds the tag as typed. */
  create?: boolean;
}) {
  const library = useAllTags();
  const tags = given ?? library.data;
  const listId = `${id}-suggestions`;
  const optionId = (i: number) => `${listId}-${i}`;
  const [highlight, setHighlight] = useState(0);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  // Levels separated by `|`, matched as shown (`People › Alice`) too.
  const typed = normalizeTag(input);
  // `People|`: what goes under People, most used first.
  const inside = !!typed && input.trimEnd().endsWith(SEPARATOR);

  const matches = useMemo(() => {
    if (!typed || !tags) return [];
    const taken = new Set(exclude.map(fold));
    const free = tags.filter((t) => !taken.has(fold(t.value)));
    if (inside) {
      const parent = fold(typed);
      return free
        .filter((t) => fold(t.value) !== parent && isUnder(fold(t.value), parent))
        .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value))
        .slice(0, 8);
    }
    return fuzzyFilter(typed, free, { key: (t) => t.value, weight: (t) => t.count });
  }, [typed, inside, tags, exclude]);
  const create =
    offerCreate &&
    !inside &&
    typed &&
    !matches.some((m) => fold(m.value) === fold(typed)) &&
    !exclude.some((t) => fold(t) === fold(typed));
  const options = [...matches.map((m) => m.value), ...(create ? [typed] : [])];
  const open = focused && !dismissed && matches.length > 0;
  const active = Math.min(highlight, options.length - 1);

  const pick = (tag: string) => {
    onPick(tag);
    setHighlight(0);
  };

  const inputProps = {
    id,
    role: 'combobox',
    autoComplete: 'off',
    'aria-autocomplete': 'list',
    'aria-controls': listId,
    'aria-expanded': open,
    'aria-activedescendant': open ? optionId(active) : undefined,
    onFocus: () => setFocused(true),
    onBlur: () => setFocused(false),
    onInput: () => {
      setDismissed(false);
      setHighlight(0);
    },
    onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (!open) return;
      const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
      const el = e.currentTarget;
      const atEnd = el.selectionStart === el.value.length && el.selectionEnd === el.value.length;
      const fill =
        onFill &&
        !e.altKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        ((e.key === 'Tab' && !e.shiftKey) || (e.key === 'ArrowRight' && !e.shiftKey && atEnd));
      if (step) setHighlight((active + step + options.length) % options.length);
      else if (fill) {
        onFill(options[active]! + SEPARATOR);
        setHighlight(0);
        setDismissed(false);
      } else if (e.key === 'Enter') pick(options[active]!);
      else if (e.key === 'Escape') {
        setDismissed(true);
        // Closes the list, not the dialog it's in.
        e.stopPropagation();
      } else return;
      e.preventDefault();
    },
  } as const;

  const list = open && (
    <Box
      id={listId}
      role="listbox"
      position="absolute"
      top="100%"
      insetX="0"
      mt="1"
      zIndex="dropdown"
      bg="bg.panel"
      borderWidth="1px"
      rounded="l2"
      shadow="md"
      py="1"
    >
      {options.map((tag, i) => {
        const count = matches[i]?.count;
        return (
          <HStack
            key={`${i}-${tag}`}
            id={optionId(i)}
            role="option"
            aria-selected={i === active}
            px="2"
            py="1"
            gap="2"
            cursor="pointer"
            textStyle="xs"
            bg={i === active ? 'bg.emphasized' : undefined}
            onMouseEnter={() => setHighlight(i)}
            // Keep the focus in the input.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => pick(tag)}
          >
            {count == null ? (
              <Text flex="1" truncate>
                Add “{displayTag(tag)}”
              </Text>
            ) : (
              <>
                <Text flex="1" truncate>
                  {displayTag(tag)}
                </Text>
                <Text color="fg.muted">{count}</Text>
              </>
            )}
          </HStack>
        );
      })}
    </Box>
  );

  return { inputProps, list };
}
