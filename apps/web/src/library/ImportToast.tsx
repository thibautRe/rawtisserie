import { Box, Button, CloseButton, HStack, IconButton, Progress, Spinner, Stack, Text } from '@chakra-ui/react';
import { Ban, ChevronDown, ChevronUp, CircleAlert, CircleCheck, CircleX, CloudOff, Copy, Trash2 } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { VirtualList } from '../components/VirtualList.tsx';
import { formatBytes } from '../lib/format.ts';
import { type ImportItem, type ImportRun, summarize } from './imports.ts';

export interface ImportActions {
  /** Show the import's photos in the library (absent: already shown). */
  onShow?: () => void;
  onRetry: () => void;
  onUploadDeleted: () => void;
  /** Dismiss it: offered once it's over, so the outcome stays until read. */
  onClose?: () => void;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * An import's progress, then its outcome: what was imported, what was already there or
 * deleted before (to upload anyway), what failed (to retry) and what was refused.
 */
export function ImportSummary({ run, onShow, onRetry, onUploadDeleted, onClose }: { run: ImportRun } & ImportActions) {
  const s = summarize(run);
  const busy = !run.done;
  const problems = s.failed.length + s.deleted.length + s.refused.length;
  // The line whose files are listed under it, if any (one at a time).
  const [open, setOpen] = useState<'duplicates' | 'deleted' | 'failed' | 'refused' | null>(null);
  const details = (which: NonNullable<typeof open>, items: ImportItem[]) => ({
    items,
    open: open === which,
    onToggle: () => setOpen((o) => (o === which ? null : which)),
  });
  // Everything imported: the title says it all, with the way to see them.
  const clean = !busy && s.imported.length === s.total;
  const title = busy
    ? `Importing ${plural(s.total, 'file')}`
    : s.imported.length
      ? `Imported ${plural(s.imported.length, 'photo')}`
      : 'Nothing imported';

  return (
    <HStack align="start" gap="3" w="full" data-import-state={busy ? 'busy' : 'done'}>
      <Box pt="0.5" color={busy ? 'fg.subtle' : problems ? 'orange.fg' : 'green.fg'}>
        {busy ? (
          <Spinner size="sm" color="fg.subtle" />
        ) : problems ? (
          <CircleAlert size={18} />
        ) : (
          <CircleCheck size={18} />
        )}
      </Box>
      <Stack gap="2" flex="1" minW="0">
        <HStack gap="2" justify="space-between">
          <Text fontWeight="semibold" textStyle="sm">
            {title}
          </Text>
          {clean && onShow && <Action onClick={onShow}>Show</Action>}
        </HStack>
        {busy && (
          <Stack gap="1">
            <Progress.Root
              size="xs"
              colorPalette="orange"
              value={s.totalBytes ? (100 * s.sentBytes) / s.totalBytes : 0}
              aria-label="Import progress"
            >
              <Progress.Track>
                <Progress.Range />
              </Progress.Track>
            </Progress.Root>
            <Text textStyle="xs" color="fg.muted" fontFamily="numeric" fontVariantNumeric="tabular-nums">
              {s.finished} of {s.total} · {formatBytes(s.sentBytes)} of {formatBytes(s.totalBytes)}
            </Text>
            {run.waitingForServer && (
              <HStack gap="1.5" textStyle="xs" color="orange.fg" data-import-waiting>
                <CloudOff size={12} />
                <Text>Waiting for the server, the import continues when it's back</Text>
              </HStack>
            )}
          </Stack>
        )}
        <Stack gap="1" textStyle="sm">
          {s.imported.length > 0 && !clean && onShow && (
            <Line icon={<CircleCheck size={14} />} color="green.fg">
              {plural(s.imported.length, 'photo')} imported
              <Action onClick={onShow}>Show</Action>
            </Line>
          )}
          {s.duplicates.length > 0 && (
            <Line icon={<Copy size={14} />} {...details('duplicates', s.duplicates)}>
              {plural(s.duplicates.length, 'file')} already in your library
            </Line>
          )}
          {s.deleted.length > 0 && (
            <Line icon={<Trash2 size={14} />} {...details('deleted', s.deleted)}>
              {plural(s.deleted.length, 'file')} you deleted before
              {!busy && <Action onClick={onUploadDeleted}>Upload anyway</Action>}
            </Line>
          )}
          {s.failed.length > 0 && (
            <Line icon={<CircleX size={14} />} color="red.fg" {...details('failed', s.failed)}>
              {plural(s.failed.length, 'file')} failed
              {!busy && <Action onClick={onRetry}>Retry</Action>}
            </Line>
          )}
          {s.refused.length > 0 && (
            <Line icon={<Ban size={14} />} {...details('refused', s.refused)}>
              {plural(s.refused.length, 'file')} not imported ({refusedWhy(s.refused)})
            </Line>
          )}
        </Stack>
      </Stack>
      {!busy && onClose && <CloseButton size="2xs" onClick={onClose} aria-label="Close" mt="-1" me="-1" />}
    </HStack>
  );
}

function refusedWhy(items: ImportItem[]) {
  const kinds = new Set(items.map((i) => i.kind));
  return [
    kinds.has('unsupported') && 'not RAW files or images',
    kinds.has('tooLarge') && 'too large',
    kinds.has('quota') && 'storage full',
  ]
    .filter(Boolean)
    .join(', ');
}

/**
 * A line of the outcome. With `items`, a chevron lists its files under it, with why. The
 * list is shown at once rather than animated open: the toaster measures a toast when its
 * content changes, and would miss a height that's still growing.
 */
function Line({
  icon,
  color = 'fg.muted',
  items,
  open = false,
  onToggle,
  children,
}: {
  icon: ReactNode;
  color?: string;
  items?: ImportItem[];
  open?: boolean;
  onToggle?: () => void;
  children: ReactNode;
}) {
  return (
    <Stack gap="1">
      <HStack gap="2" minH="6">
        <Box color={color} flexShrink={0}>
          {icon}
        </Box>
        <HStack gap="2" flex="1" justify="space-between">
          {children}
        </HStack>
        {items && onToggle && (
          <IconButton
            size="2xs"
            variant="ghost"
            color="fg.muted"
            onClick={onToggle}
            aria-expanded={open}
            aria-label={open ? 'Hide the files' : 'Show the files'}
          >
            {open ? <ChevronUp /> : <ChevronDown />}
          </IconButton>
        )}
      </HStack>
      {open && items && <Files items={items} />}
    </Stack>
  );
}

function Action({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <Button size="2xs" variant="outline" onClick={onClick} flexShrink={0}>
      {children}
    </Button>
  );
}

/** Each file's row: its name, then why (two lines of `xs` text). */
const FILE_ROW = 36;

/** Files of a line, with why; only the rows in view are rendered (an import can have thousands). */
function Files({ items }: { items: ImportItem[] }) {
  return (
    <VirtualList
      count={items.length}
      rowHeight={FILE_ROW}
      maxHeight={160}
      ps="6"
      textStyle="xs"
      data-import-files
      row={(n) => {
        const i = items[n]!;
        return (
          <Box key={i.key} minW="0" h={`${FILE_ROW}px`}>
            <Text truncate title={i.name} fontWeight="medium">
              {i.name}
            </Text>
            <Text truncate title={i.reason} color="fg.muted">
              {i.reason}
            </Text>
          </Box>
        );
      }}
    />
  );
}

/**
 * An import interrupted before (a reload, the browser closed): what wasn't sent, to
 * resume or forget. Where the browser didn't keep the files, resuming picks them again.
 */
export function InterruptedImport({
  run,
  pending,
  busy,
  onResume,
  onDiscard,
}: {
  run: ImportRun;
  /** Files not sent yet. */
  pending: number;
  /** Opening or matching the files. */
  busy?: boolean;
  onResume: () => void;
  onDiscard: () => void;
}) {
  const what = run.from.kind === 'folder' ? 'folder' : 'files';
  return (
    <HStack align="start" gap="3" w="full" data-import-state="interrupted">
      <Box pt="0.5" color="orange.fg">
        <CircleAlert size={18} />
      </Box>
      <Stack gap="2" flex="1" minW="0">
        <Text fontWeight="semibold" textStyle="sm">
          {run.label ? `Import from ${run.label} interrupted` : 'An import was interrupted'}
        </Text>
        <Text textStyle="sm" color="fg.muted">
          {plural(pending, 'photo')} not sent yet
        </Text>
        {!run.from.handles && (
          <Text textStyle="xs" color="fg.subtle">
            Your current browser requires you to pick the {what} again
          </Text>
        )}
        <HStack gap="2">
          <Button size="2xs" colorPalette="orange" onClick={onResume} loading={busy}>
            {run.from.handles ? 'Resume' : `Pick the ${what} again`}
          </Button>
          <Button size="2xs" variant="ghost" onClick={onDiscard} disabled={busy}>
            Discard
          </Button>
        </HStack>
      </Stack>
    </HStack>
  );
}
