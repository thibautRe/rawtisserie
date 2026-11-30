import {
  Box,
  Button,
  Checkbox,
  CloseButton,
  Dialog,
  HStack,
  Portal,
  Progress,
  Spinner,
  Stack,
  Text,
} from '@chakra-ui/react';
import { Ban, Copy, FileImage, FolderMinus, Image, SlidersHorizontal, Tags, Trash2 } from 'lucide-react';
import { IMPORT_APP_NAMES, type ImportApp } from '@rawtisserie/pipeline';
import { type ReactNode, useRef, useState } from 'react';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { formatBytes } from '../lib/format.ts';
import type { CaptureTime } from './captureTime.ts';
import type { FileTags } from './fileTags.ts';
import { ImportCollections } from './ImportCollections.tsx';
import { type Sorting, defaultSorting } from './importCollections.ts';
import type { Known } from './imports.ts';
import { type Picked, type PickedFile, isRaw, withPairs } from './pickedFiles.ts';

/**
 * How looking through what was picked goes: the folders walked through (files found so
 * far), what the library has asked, then the new photos' files read for their tags.
 */
export type ScanProgress =
  | { step: 'listing'; found: number }
  | { step: 'checking'; photos: number }
  | { step: 'reading'; done: number; total: number };

/**
 * What an import is about to do, while it's being looked at, then once it's known.
 * `includePairs`: whether the JPEGs next to their RAW files are imported too;
 * `importEdits`: whether edits from other applications in their sidecars are.
 */
export type Review =
  | { phase: 'scanning'; label: string | null; progress: ScanProgress }
  | {
      phase: 'ready';
      picked: Picked;
      known: Known;
      includePairs: boolean;
      importEdits: boolean;
      /** What the photos get from their files (`readFileTags`). */
      fileTags: ReadonlyMap<PickedFile, FileTags>;
      /** When the new photos were taken (`readCaptureTimes`). */
      times: ReadonlyMap<PickedFile, CaptureTime>;
      /** Which collections they go to (`importCollections.ts`). */
      sorting: Sorting;
    };

/** What a ready review imports: its files, and the JPEGs next to their RAWs if asked for. */
export const reviewedFiles = (r: Extract<Review, { phase: 'ready' }>) => withPairs(r.picked, r.includePairs);

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const bytes = (files: readonly PickedFile[]) => formatBytes(files.reduce((s, f) => s + f.file.size, 0));

/** The counts the review shows (`picked` with the pairs it imports, if any, in its files). */
export function reviewCounts(picked: Picked, known: Known, fileTags: ReadonlyMap<PickedFile, FileTags> = new Map()) {
  const fresh = picked.files.filter((f) => !known.has(f));
  const raw = picked.files.filter((f) => isRaw(f.path));
  const images = picked.files.filter((f) => !isRaw(f.path));
  const tagged = fresh.filter((f) => fileTags.has(f)).length;
  // The applications whose edits new photos have, how many of them, and their duplicates.
  const edited = new Map<ImportApp, number>();
  let duplicates = 0;
  for (const f of fresh) {
    const t = fileTags.get(f);
    duplicates += t?.duplicates?.length ?? 0;
    const apps = new Set([t?.edits?.app, ...(t?.duplicates ?? []).map((d) => d.edits?.app)]);
    for (const app of apps) if (app) edited.set(app, (edited.get(app) ?? 0) + 1);
  }
  const trashed = picked.files.filter((f) => known.get(f) === 'trash').length;
  const inLibrary = picked.files.length - fresh.length - trashed;
  return { raw, images, fresh, known: inLibrary, trashed, tagged, edited, duplicates };
}

/**
 * Before anything is sent: how many RAW files and images were found, how many the
 * library or the trash has already (by name, size and date), and how many are new. JPEGs next to
 * their RAW files are left out unless asked for. Open while `review` is non-null; the
 * last one stays while it closes. Closing it while it's still looking through the files
 * (a large folder takes minutes) asks first.
 */
export function ImportReview({
  review,
  onImport,
  onIncludePairs,
  onImportEdits,
  onSorting,
  onClose,
}: {
  review: Review | null;
  onImport: () => void;
  onIncludePairs: (include: boolean) => void;
  onImportEdits: (include: boolean) => void;
  onSorting: (sorting: Sorting) => void;
  onClose: () => void;
}) {
  const shown = useRef(review);
  if (review) shown.current = review;
  const r = shown.current;
  const [stopping, setStopping] = useState(false);
  const requestClose = () => (review?.phase === 'scanning' ? setStopping(true) : onClose());
  const label = r?.phase === 'ready' ? r.picked.label : (r?.label ?? null);
  const picked = r?.phase === 'ready' ? reviewedFiles(r) : null;
  const counts = r?.phase === 'ready' ? reviewCounts(picked!, r.known) : null;
  const title = label
    ? `Import from ${label}`
    : picked
      ? `Import ${plural(picked.files.length + picked.refused.length, 'file')}`
      : 'Import';

  return (
    <>
      <Dialog.Root open={!!review} onOpenChange={(e) => !e.open && requestClose()} size="md" scrollBehavior="inside">
        <Portal>
          <Dialog.Backdrop />
          <Dialog.Positioner>
            <Dialog.Content data-import-review={r?.phase}>
              <Dialog.Header>
                <Dialog.Title>{title}</Dialog.Title>
              </Dialog.Header>
              <Dialog.Body>
                <ReviewBody
                  review={r}
                  onIncludePairs={onIncludePairs}
                  onImportEdits={onImportEdits}
                  onSorting={onSorting}
                />
              </Dialog.Body>
              <Dialog.Footer>
                <Dialog.ActionTrigger asChild>
                  <Button variant="outline">{counts && !counts.fresh.length ? 'Close' : 'Cancel'}</Button>
                </Dialog.ActionTrigger>
                {(!counts || counts.fresh.length > 0) && (
                  <Button colorPalette="orange" disabled={!counts} onClick={onImport}>
                    Import {counts ? plural(counts.fresh.length, 'photo') : ''}
                  </Button>
                )}
              </Dialog.Footer>
              <Dialog.CloseTrigger asChild>
                <CloseButton size="sm" />
              </Dialog.CloseTrigger>
            </Dialog.Content>
          </Dialog.Positioner>
        </Portal>
      </Dialog.Root>
      <ConfirmDialog
        text={
          stopping && review?.phase === 'scanning'
            ? { title: 'Stop this import?', body: 'What has been looked through so far will be lost.' }
            : null
        }
        confirm="Stop"
        onConfirm={() => {
          setStopping(false);
          onClose();
        }}
        onClose={() => setStopping(false)}
      />
    </>
  );
}

/** The dialog's body: what's being looked through, then what will be imported. */
export function ReviewBody({
  review,
  onIncludePairs,
  onImportEdits,
  onSorting,
}: {
  review: Review | null;
  onIncludePairs?: (include: boolean) => void;
  onImportEdits?: (include: boolean) => void;
  onSorting?: (sorting: Sorting) => void;
}) {
  if (review?.phase !== 'ready') return <Scanning label={review?.label ?? null} progress={review?.progress} />;
  const picked = reviewedFiles(review);
  const pairs = review.picked.pairs;
  const counts = reviewCounts(picked, review.known, review.fileTags);
  const edited = [...counts.edited.values()].reduce((a, b) => a + b, 0);
  const apps = [...counts.edited.keys()].map((app) => IMPORT_APP_NAMES[app]).join(' or ');
  return (
    <Stack gap="2" textStyle="sm">
      {(counts.raw.length > 0 || !counts.images.length) && (
        <Line icon={<FileImage size={14} />}>
          {plural(counts.raw.length, 'RAW file')}
          <Muted>{bytes(counts.raw)}</Muted>
        </Line>
      )}
      {counts.images.length > 0 && (
        <Line icon={<Image size={14} />}>
          {plural(counts.images.length, 'image')} (JPEG, PNG, TIFF, WebP)
          <Muted>{bytes(counts.images)}</Muted>
        </Line>
      )}
      {counts.known > 0 && (
        <Line icon={<Copy size={14} />} muted>
          {counts.known.toLocaleString()} already in your library
        </Line>
      )}
      {counts.trashed > 0 && (
        <Line icon={<Trash2 size={14} />} muted>
          {counts.trashed.toLocaleString()} in your trash (restore them from there)
        </Line>
      )}
      {counts.tagged > 0 && (
        <Line icon={<Tags size={14} />} muted>
          {plural(counts.tagged, 'new photo')} with tags, ratings or labels from their files
        </Line>
      )}
      {edited > 0 && (
        <Checkbox.Root
          size="sm"
          checked={review.importEdits}
          disabled={!onImportEdits}
          onCheckedChange={(e) => onImportEdits?.(!!e.checked)}
          alignItems="flex-start"
          data-import-edits
        >
          <Checkbox.HiddenInput />
          <Checkbox.Control mt="0.5" />
          <Checkbox.Label fontWeight="normal">
            <HStack as="span" gap="1.5">
              <SlidersHorizontal size={14} />
              Import the {apps} edits of {plural(edited, 'new photo')}
              {counts.duplicates > 0 && `, and ${plural(counts.duplicates, 'duplicate')} as versions`}
            </HStack>
            <Text as="span" display="block" color="fg.muted" textStyle="xs">
              From their sidecars, as close as RAWtisserie’s modules get: never quite the same image. The developer
              lists what came through.
            </Text>
          </Checkbox.Label>
        </Checkbox.Root>
      )}
      {pairs.length > 0 && (
        <Checkbox.Root
          size="sm"
          checked={review.includePairs}
          disabled={!onIncludePairs}
          onCheckedChange={(e) => onIncludePairs?.(!!e.checked)}
          alignItems="flex-start"
        >
          <Checkbox.HiddenInput />
          <Checkbox.Control mt="0.5" />
          <Checkbox.Label fontWeight="normal">
            {pairs.length === 1
              ? 'Also import the JPEG next to its RAW file'
              : `Also import the ${pairs.length.toLocaleString()} JPEGs next to their RAW files`}
            <Text as="span" display="block" color="fg.muted" textStyle="xs">
              Same name, same folder: the camera’s own rendering of the RAW. Their tags, rating and label go to the RAW
              either way.
            </Text>
          </Checkbox.Label>
        </Checkbox.Root>
      )}
      {picked.refused.length > 0 && (
        <Line icon={<Ban size={14} />} muted>
          {plural(picked.refused.length, 'file')} not a RAW file or an image (not imported)
        </Line>
      )}
      {picked.ignored > 0 && (
        <Line icon={<FolderMinus size={14} />} muted>
          {plural(picked.ignored, 'other file')} left out (videos…)
        </Line>
      )}
      <Text fontWeight="semibold" pt="1">
        {counts.fresh.length
          ? `${plural(counts.fresh.length, 'new photo')} · ${bytes(counts.fresh)}`
          : 'Nothing new to import'}
      </Text>
      {counts.fresh.length > 0 && (
        <ImportCollections
          files={counts.fresh}
          times={review.times}
          sorting={review.sorting}
          label={review.picked.label}
          onChange={onSorting}
        />
      )}
    </Stack>
  );
}

/**
 * A review of `n` files from a card, `known` of them in the library already (and
 * `trashed` after them in the trash), with
 * `pairs` JPEGs next to their RAWs and `edited` new ones with darktable edits (for `/ui`).
 */
export function sampleReview(n: number, known: number, ignored: number, pairs = 0, edited = 0, trashed = 0): Review {
  const files = Array.from({ length: n }, (_, i) => ({
    path: `DCIM/100MSDCF/DSC0${1000 + i}.ARW`,
    file: new File([], `DSC0${1000 + i}.ARW`),
  }));
  const jpegs = files.slice(0, pairs).map((f) => ({
    path: f.path.replace('.ARW', '.JPG'),
    file: new File([], f.file.name.replace('.ARW', '.JPG')),
  }));
  // Sizes without the bytes: what the review adds up.
  for (const f of files) Object.defineProperty(f.file, 'size', { value: 36e6 });
  for (const f of jpegs) Object.defineProperty(f.file, 'size', { value: 9e6 });
  // Two days of shooting, an evening each.
  const times = new Map(
    files.map((f, i) => [f, `2026-11-${i < n / 2 ? '09' : '10'}T${String(18 + (i % 4)).padStart(2, '0')}:00:00`]),
  );
  const fresh = known + trashed;
  return {
    phase: 'ready',
    picked: { files, pairs: jpegs, sidecars: [], refused: [], ignored, label: 'DCIM' },
    known: new Map([
      ...files.slice(0, known).map((f) => [f, 'library'] as const),
      ...files.slice(known, known + trashed).map((f) => [f, 'trash'] as const),
    ]),
    includePairs: false,
    importEdits: true,
    fileTags: new Map([
      ...files.slice(fresh, fresh + pairs).map((f): [PickedFile, FileTags] => [f, { tags: ['Holidays'] }]),
      ...files
        .slice(fresh, fresh + edited)
        .map((f, i): [PickedFile, FileTags] => [
          f,
          { edits: { app: 'darktable', text: '' }, ...(i % 3 === 0 && { duplicates: [{ rating: 3 }] }) },
        ]),
    ]),
    times,
    sorting: defaultSorting(files),
  };
}

/** While it's looked through: the step, and how far it is (a bar, once there's a total). */
function Scanning({ label, progress }: { label: string | null; progress?: ScanProgress }) {
  const what =
    progress?.step === 'checking'
      ? `Checking ${plural(progress.photos, 'photo')} against your library…`
      : progress?.step === 'reading'
        ? 'Reading the files’ tags and dates…'
        : `Looking through ${label ?? 'the files'}…`;
  return (
    <Stack gap="2" textStyle="sm">
      <HStack gap="2" color="fg.muted">
        <Spinner size="sm" />
        <Text flex="1">{what}</Text>
        {progress?.step === 'listing' && progress.found > 0 && <Muted>{plural(progress.found, 'file')} found</Muted>}
        {progress?.step === 'reading' && (
          <Muted>
            {progress.done.toLocaleString()} / {progress.total.toLocaleString()}
          </Muted>
        )}
      </HStack>
      {progress?.step === 'reading' && (
        <Progress.Root
          size="xs"
          colorPalette="orange"
          value={progress.total ? (100 * progress.done) / progress.total : 0}
          aria-label="Reading the files"
        >
          <Progress.Track>
            <Progress.Range />
          </Progress.Track>
        </Progress.Root>
      )}
    </Stack>
  );
}

function Line({ icon, muted, children }: { icon: ReactNode; muted?: boolean; children: ReactNode }) {
  return (
    <HStack gap="2" color={muted ? 'fg.muted' : undefined}>
      <Box color="fg.muted" flexShrink={0}>
        {icon}
      </Box>
      <HStack gap="2" flex="1" justify="space-between">
        {children}
      </HStack>
    </HStack>
  );
}

const Muted = ({ children }: { children: ReactNode }) => (
  <Text as="span" color="fg.muted" fontFamily="numeric" fontVariantNumeric="tabular-nums">
    {children}
  </Text>
);
