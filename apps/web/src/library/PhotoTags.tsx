import { Box, IconButton, Input, Stack, Text } from '@chakra-ui/react';
import { Pencil, Tag, Trash2 } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { displayTag, normalizeTag } from '../lib/tags.ts';
import { useTagCompletion } from './TagCompletion.tsx';
import { ShowInRow, type ShowIn } from './ShowIn.tsx';

/** One photo's tags, completed from the library's. */
export function PhotoTags({
  tags,
  onChange,
  onShow,
}: {
  tags: string[];
  /** None: shown, not changed (a share's library). */
  onChange?: (tags: string[]) => void;
  /** Show the library's photos with this tag. */
  onShow: (tag: string) => void;
}) {
  if (!onChange)
    return tags.length ? (
      <TagList tags={tags} onShow={onShow} />
    ) : (
      <Text textStyle="xs" color="fg.muted">
        No tags
      </Text>
    );
  return (
    <EditableTags
      tags={tags}
      placeholder="Add tag…"
      onShow={onShow}
      onEdit={(add, remove) => {
        const next = [...new Set([...tags.filter((t) => !remove.includes(t)), ...add])];
        if (next.length !== tags.length || next.some((t) => !tags.includes(t))) onChange(next);
      }}
    />
  );
}

/**
 * The tag input and a list of tags: one photo's, or those a selection has in common. A
 * tag's pencil moves it into the input, out of the list: Enter replaces it with what's
 * typed; leaving the input (or Esc) puts it back unchanged. `onEdit` gets what to add
 * and what to take off (a tag edited into itself is only added).
 */
export function EditableTags({
  tags,
  placeholder,
  onEdit,
  onShow,
  where,
  empty,
}: {
  tags: string[];
  placeholder: string;
  /** Whose tags these are, in the pencil's title (`TagList`'s `where`). */
  where?: string;
  onEdit: (add: string[], remove: string[]) => void;
  onShow: (tag: string) => void;
  /** Shown below the input when there are no tags. */
  empty?: ReactNode;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  // Other tags (another photo's): whatever was being edited was the previous ones'.
  const [shown, setShown] = useState(tags);
  if (shown !== tags) {
    setShown(tags);
    if (editing !== null && !tags.includes(editing)) setEditing(null);
  }
  const others = editing === null ? tags : tags.filter((t) => t !== editing);
  return (
    <Stack gap="1.5">
      <TagInput
        exclude={others}
        placeholder={placeholder}
        editing={editing}
        onCancel={() => setEditing(null)}
        onAdd={(added) => {
          const edited = editing;
          setEditing(null);
          onEdit(added, edited !== null && !added.includes(edited) ? [edited] : []);
        }}
      />
      {tags.length ? (
        <TagList
          tags={others}
          onShow={onShow}
          onEdit={setEditing}
          where={where}
          onRemove={(tag) => onEdit([], [tag])}
        />
      ) : (
        empty
      )}
    </Stack>
  );
}

const ARROWS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);

/**
 * The tag input (T focuses it), completed from the library's tags; commas add several, levels
 * by `|`, and Tab completes a suggestion to type a tag under it.
 */
export function TagInput({
  exclude,
  placeholder,
  onAdd,
  editing = null,
  onCancel,
}: {
  exclude: readonly string[];
  placeholder: string;
  onAdd: (tags: string[]) => void;
  /** A tag being edited: put in the input, and replaced by what's added. */
  editing?: string | null;
  /** The edit given up (the input left, Esc, or nothing typed). */
  onCancel?: () => void;
}) {
  const [input, setInput] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (editing === null) return;
    setInput(editing);
    const el = ref.current;
    el?.focus();
    el?.setSelectionRange(editing.length, editing.length);
  }, [editing]);
  const cancel = () => {
    setInput('');
    onCancel?.();
  };
  const add = (typed: string) => {
    const added = typed.split(',').map(normalizeTag).filter(Boolean);
    if (added.length) onAdd(added);
    else if (editing !== null) onCancel?.();
    setInput('');
  };
  const completion = useTagCompletion({ input, exclude, onPick: (tag) => add(tag), onFill: setInput });
  return (
    <Box
      as="form"
      position="relative"
      onSubmit={(e: React.FormEvent) => {
        e.preventDefault();
        add(input);
      }}
    >
      <Input
        ref={ref}
        size="xs"
        variant="subtle"
        placeholder={editing === null ? placeholder : 'Edit tag…'}
        aria-label={placeholder.replace(/…$/, '')}
        value={input}
        onChange={(e) => setInput(e.target.value)}
        {...completion.inputProps}
        onBlur={() => {
          completion.inputProps.onBlur();
          if (editing !== null) cancel();
        }}
        onKeyDown={(e) => {
          // Empty, arrows go back to the grid (or the loupe), as if the input hadn't had the focus.
          if (!input && ARROWS.has(e.key) && !e.altKey && !e.ctrlKey && !e.metaKey) {
            e.preventDefault();
            e.currentTarget.blur();
            const { key, code, shiftKey } = e;
            document.body.dispatchEvent(new KeyboardEvent('keydown', { key, code, shiftKey, bubbles: true }));
            return;
          }
          completion.inputProps.onKeyDown(e);
          if (!e.defaultPrevented && e.key === 'Escape' && editing !== null) {
            e.preventDefault();
            e.stopPropagation();
            cancel();
          }
        }}
      />
      {completion.list}
    </Box>
  );
}

/** Tags, one per line: a click shows the library's photos with it, the bin next to it removes it. */
export function TagList({
  tags,
  onShow,
  onRemove,
  onEdit,
  where = 'on this photo',
  showIn,
}: {
  tags: readonly string[];
  onShow: (tag: string) => void;
  /** None: no bin (a share's library). */
  onRemove?: (tag: string) => void;
  /** None: no pencil. Puts the tag in the tag input to change it. */
  onEdit?: (tag: string) => void;
  /** Whose tag the pencil edits, in its title. */
  where?: string;
  showIn?: ShowIn;
}) {
  if (!tags.length) return null;
  return (
    <Stack gap="0.5" data-photo-tags>
      {[...tags]
        .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true }))
        .map((tag) => (
          <ShowInRow
            key={tag}
            data-photo-tag={tag}
            showIn={showIn}
            onShow={() => onShow(tag)}
            name={displayTag(tag)}
            filterKey="tag"
            value={tag}
          >
            <Box color="fg.muted" flexShrink={0}>
              <Tag size={12} />
            </Box>
            <Text
              as="button"
              minW="0"
              truncate
              textAlign="start"
              textStyle="xs"
              cursor="pointer"
              _hover={{ textDecoration: 'underline' }}
              focusRing="outside"
              title={`Show the photos with ${displayTag(tag)}`}
              onClick={() => onShow(tag)}
            >
              {displayTag(tag)}
            </Text>
            {onEdit && (
              <IconButton
                size="2xs"
                variant="ghost"
                minW="4"
                h="4"
                flexShrink={0}
                color="fg.subtle"
                _hover={{ color: 'fg', bg: 'transparent' }}
                aria-label={`Edit ${displayTag(tag)}`}
                title={`Edit ${displayTag(tag)} ${where}`}
                onClick={() => onEdit(tag)}
              >
                <Pencil />
              </IconButton>
            )}
            {onRemove && (
              <IconButton
                size="2xs"
                variant="ghost"
                minW="4"
                h="4"
                flexShrink={0}
                color="fg.subtle"
                _hover={{ color: 'fg.error', bg: 'transparent' }}
                aria-label={`Remove ${displayTag(tag)}`}
                title={`Remove ${displayTag(tag)}`}
                onClick={() => onRemove(tag)}
              >
                <Trash2 />
              </IconButton>
            )}
          </ShowInRow>
        ))}
    </Stack>
  );
}
