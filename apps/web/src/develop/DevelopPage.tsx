import { Box, Button, Card, Center, Flex, Grid, Image, Progress, Spinner, Stack, Text } from '@chakra-ui/react';
import {
  AUTO_RECIPE_LABEL,
  type MapKind,
  type PhotoMetadata,
  normalizeEditParams,
  originalRecipe,
  startingHistory,
  updateInstance,
} from '@rawtisserie/pipeline';
import { FolderOpen, LibraryBig } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useBlocker, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { api, fetchBytes } from '../api/client.ts';
import {
  fastByHash,
  fetchDenoised,
  fetchOriginal,
  hasOriginal,
  keepDenoised,
  originalByHash,
  originalByHashAt,
} from '../api/originals.ts';
import { type FastState, HighResDownload, chooseOpening, fastModePreference, isLocalInstance } from './fastMode.ts';
import { scopedKey, useLibraryScope } from '../lib/libraryScope.tsx';
import { useLibraryAccess } from '../lib/libraryAccess.tsx';
import { useFollowVersion, useMe, usePhoto, useSaveHistory, type UploadResult } from '../api/hooks.ts';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { EntryLayout } from '../components/EntryLayout.tsx';
import { toaster } from '../components/toaster.tsx';
import { type LibraryReturnState, libraryPath } from '../library/libraryView.ts';
import { PHOTO_ACCEPT, versionLabel } from '../lib/format.ts';
import type { DevelopState } from './FilmRoll.tsx';
import type { PhotoDetail, VersionFocus } from '@rawtisserie/api';
import type { CompareVersion } from './compare.ts';
import type { PhotoLoading } from './stage.tsx';
import { useLeaveWarning } from '../lib/useLeaveWarning.ts';
import { DeveloperView } from './DeveloperView.tsx';
import { usePhoneLayout } from '../lib/useNarrow.ts';
import { startServerExport } from '../export/serverExports.ts';
import { chooseLocalExposure, localExposure, useExposurePicker } from './ExposurePicker.tsx';
import type { ExposureSource } from './renderBackend.ts';
import { localMapKey, localPhotoMap, mapKey, photoMap, useMapStates } from '../api/maps.ts';
import { estimateMapWith, useNetsSupported } from './nets/maps.ts';
import { netsSupported } from './nets/nets.ts';
import { FilmRoll } from './FilmRoll.tsx';
import { ZEN_HIDE } from './zen.tsx';
import { fileExportInfo, photoExportInfo } from './exportInfo.ts';
import type { HistoryOp, HistorySnapshot } from './history.ts';
import { VersionMenu } from './VersionMenu.tsx';
import { LocalRenderBackend } from './localRenderBackend.ts';
import { useStableCallback } from './useStableCallback.ts';
import { fetchDenoiseModel } from './denoiseModels.ts';
import { lutTable, lutTableAt } from './luts.ts';
import { defaultRecipeFor, preloadLensfun } from './lensfun.ts';
import { useUserLutNames } from './luts.ts';
import { HEADER_SIZE, HeaderLabel } from '../lib/headerSize.tsx';
import { DEMO_LABEL, readDemo, samplePath, takePickedFile, withDemo } from '../landing/handoff.ts';
import { sampleFile } from '../landing/sampleFile.ts';
import { SAMPLES, type Sample } from '../landing/samples.ts';

/**
 * A backend for the page, with the other photos multiple exposures blend in from
 * `exposures`, and LUT tables from `luts` (both stable).
 */
function useLocalBackend(exposures: ExposureSource, luts: (id: string) => Promise<ArrayBuffer | null> = lutTable) {
  const [backend, setBackend] = useState<LocalRenderBackend | null>(null);
  useEffect(() => {
    const b = LocalRenderBackend.create();
    b.setLutSource(luts);
    b.setExposureSource(exposures);
    setBackend(b);
    return () => b.dispose();
  }, [exposures, luts]);
  return backend;
}

const chooseLocalPhoto = () => chooseLocalExposure(PHOTO_ACCEPT);

/** What a local file's maps are kept under (`localPhotoMap`). */
const localFileKey = (file: File) => `${file.name}:${file.size}:${file.lastModified}`;

function Loading({ label, progress }: { label: string; progress?: number }) {
  return (
    <Center h="full">
      <Stack align="center" gap="4" w="xs">
        <Spinner color="orange.solid" size="lg" />
        <Text color="fg.muted">{label}</Text>
        {progress !== undefined && (
          <Progress.Root value={progress * 100} w="full" size="xs" colorPalette="orange">
            <Progress.Track>
              <Progress.Range />
            </Progress.Track>
          </Progress.Root>
        )}
      </Stack>
    </Center>
  );
}

// ── Public developer: local files, processed entirely in the browser ──────────

export function LocalDevelopPage() {
  const backend = useLocalBackend(localExposure);
  const { data: me } = useMe();
  const navigate = useNavigate();
  // A file picked on the landing page opens at once.
  const [source, setSource] = useState<LocalSource | null>(() => {
    const picked = takePickedFile();
    return picked && { file: picked };
  });
  const file = source?.file;
  const [loaded, setLoaded] = useState<(LocalSource & { metadata: PhotoMetadata }) | null>(null);
  // A demo sample, by its address (`samplePath`), so it opens in another tab too.
  const [params] = useSearchParams();
  const sampleId = params.get('sample');
  const sample = useMemo(() => SAMPLES.find((s) => s.id === sampleId) ?? null, [sampleId]);
  const [download, setDownload] = useState<{ sample: Sample; progress: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [savingToLibrary, setSavingToLibrary] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const nets = useNetsSupported();
  const localKey = loaded && nets ? localFileKey(loaded.file) : null;
  const localMapStates = useMapStates(
    useMemo(() => (localKey ? (k: MapKind) => localMapKey(localKey, k) : null), [localKey]),
  );

  useEffect(() => {
    if (!backend || !source) return;
    const { file } = source;
    let cancelled = false;
    setLoaded(null);
    setError(null);
    // Nothing kept for local files: their denoising runs again each time they're opened.
    backend.setDenoiseSource({ model: fetchDenoiseModel });
    // Nor their maps (roadmap 4.23): estimated here, with WebGPU.
    const key = localFileKey(file);
    backend.setMapSource((kind) =>
      netsSupported().then((ok) => localPhotoMap(key, kind, ok ? estimateMapWith(backend) : null)),
    );
    file
      .arrayBuffer()
      .then((bytes) => backend.load(bytes))
      // Its first entry may use lensfun's database (`autoApplied`).
      .then(async (metadata) => (await preloadLensfun(metadata), metadata))
      .then((metadata) => !cancelled && setLoaded({ ...source, metadata }))
      .catch((err) => !cancelled && setError(err instanceof Error ? err.message : String(err)));
    return () => {
      cancelled = true;
    };
  }, [backend, source]);

  /** A sample, opened as the landing page's demo starts it: framed as its version is. */
  useEffect(() => {
    if (!sample) {
      // Back from a sample's address: the page it was opened from.
      setSource((s) => (s?.sample ? null : s));
      setLoaded((l) => (l?.sample ? null : l));
      return;
    }
    const abort = new AbortController();
    setError(null);
    setDownload({ sample, progress: 0 });
    sampleFile(sample, (progress) => setDownload({ sample, progress }), abort.signal)
      .then((file) => setSource({ file, geometry: sample.geometry, sample: sample.id }))
      .catch((err) => abort.signal.aborted || setError(err instanceof Error ? err.message : String(err)))
      .finally(() => abort.signal.aborted || setDownload(null));
    return () => abort.abort();
  }, [sample]);

  /** Upload the file, then save the whole in-memory history to its version. */
  const saveToLibrary = async ({ entries, end }: HistorySnapshot) => {
    if (!loaded) return;
    setSavingToLibrary(true);
    try {
      const form = new FormData();
      form.append('files', loaded.file);
      // Asked for this one file: added even if it was deleted for good before.
      const { created, skipped } = await api.post<UploadResult>('/api/photos?allowDeleted=true', form);
      const version = created[0];
      if (!version) throw new Error(skipped[0]?.reason ?? 'Upload failed');
      if (entries.length) {
        const ops: HistoryOp[] = [{ type: 'splice', from: 1, entries: [...entries], end }];
        await api.post(`/api/versions/${version.id}/history`, { ops });
      }
      toaster.create({ type: 'success', title: 'Added to your library' });
      void navigate(`/versions/${version.id}/develop`);
    } catch (err) {
      toaster.create({
        type: 'error',
        title: 'Could not add to library',
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSavingToLibrary(false);
    }
  };

  const picker = (
    <input
      ref={input}
      type="file"
      accept={PHOTO_ACCEPT}
      hidden
      onChange={(e) => {
        const f = e.target.files?.[0];
        if (f) setSource({ file: f });
        e.target.value = '';
      }}
    />
  );

  if (backend && loaded) {
    return (
      <DeveloperView
        key={loaded.file.name + loaded.file.lastModified}
        maps={localMapStates}
        onRetryMap={
          nets ? (kind) => void localPhotoMap(localFileKey(loaded.file), kind, estimateMapWith(backend)) : undefined
        }
        backend={backend}
        filename={loaded.file.name}
        metadata={loaded.metadata}
        exportInfo={fileExportInfo(loaded.file.name, loaded.metadata)}
        original={originalRecipe(loaded.metadata)}
        initialHistory={autoApplied(loaded.metadata, loaded.geometry)}
        chooseExposure={chooseLocalPhoto}
        actions={(history) => (
          <>
            {/* Edits live only in this tab: anything past the automatic entry is lost on leaving. */}
            <LeaveWarning active={history.entries.length > 1} />
            {me && (
              <Button
                size={HEADER_SIZE}
                colorPalette="orange"
                aria-label="Add to library"
                loading={savingToLibrary}
                onClick={() => void saveToLibrary(history)}
              >
                <LibraryBig /> <HeaderLabel>Add to library</HeaderLabel>
              </Button>
            )}
          </>
        )}
      />
    );
  }

  if (download) return <Loading label={`Downloading “${download.sample.title}”…`} progress={download.progress} />;
  if (file && !error) return <Loading label={`Decoding ${file.name}…`} />;

  return (
    <EntryLayout
      tab="develop"
      title={dragging ? 'Drop it to develop it' : 'Develop a photo'}
      // Said once: where it runs, and so where the photo stays.
      subtitle="Everything runs in your browser: your photo stays on your computer."
      below={
        <Stack gap="2" w="full" align="center">
          <Text textStyle="xs" color="fg.muted">
            Or try one of these
          </Text>
          <Card.Root w="full">
            <Card.Body p="3">
              <Grid templateColumns={`repeat(${SAMPLES.length}, 1fr)`} gap="2">
                {SAMPLES.map((s) => (
                  <Box
                    key={s.id}
                    asChild
                    display="block"
                    borderRadius="md"
                    overflow="hidden"
                    aspectRatio={s.rawAspect}
                    bg="bg.muted"
                    outlineOffset="2px"
                    transition="opacity 0.15s"
                    _hover={{ opacity: 0.85 }}
                    _focusVisible={{ outline: '2px solid', outlineColor: 'orange.solid' }}
                  >
                    {/* A link: Cmd/Ctrl+click opens it in another tab. */}
                    <Link to={samplePath(s.id)} aria-label={s.title} title={s.title}>
                      <Image src={s.thumb} alt="" w="full" h="full" objectFit="cover" loading="lazy" />
                    </Link>
                  </Box>
                ))}
              </Grid>
            </Card.Body>
          </Card.Root>
        </Stack>
      }
      // The whole page takes the drop; the card shows it.
      card={{
        borderColor: dragging ? 'orange.solid' : undefined,
        borderStyle: dragging ? 'dashed' : undefined,
        bg: dragging ? 'orange.subtle' : undefined,
        transition: 'background 0.15s, border-color 0.15s',
      }}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        const f = e.dataTransfer.files[0];
        if (f) setSource({ file: f });
      }}
    >
      {picker}
      <Stack align="center" gap="4" textAlign="center">
        {/* Each item whole on a line, and its dot after it: a line never starts with one. */}
        <Flex
          wrap="wrap"
          justify="center"
          columnGap="1.5"
          textStyle="xs"
          color="fg.subtle"
          fontFamily="label"
          textTransform="uppercase"
          letterSpacing="wider"
        >
          {FEATURES.map((feature, i) => (
            <Text as="span" key={feature} whiteSpace="nowrap">
              {feature}
              {i < FEATURES.length - 1 && ' ·'}
            </Text>
          ))}
        </Flex>
        <Button colorPalette="orange" w="full" onClick={() => input.current?.click()} disabled={!backend}>
          <FolderOpen /> Open a photo
        </Button>
        {error && (
          <Box color="fg.error" textStyle="sm">
            Could not open this file: {error}
          </Box>
        )}
      </Stack>
    </EntryLayout>
  );
}

/** What the developer does, in short, on its page. */
const FEATURES = ['Exposure', 'White balance', 'Tones', 'Colour', 'Denoise'];

/** A local file to develop: dropped, picked, or a sample with its version's framing. */
interface LocalSource {
  file: File;
  geometry?: Sample['geometry'];
  /** The sample's id (`samplePath`). */
  sample?: string;
}

/**
 * A version's history as the developer opens it: as stored, and with the landing page's
 * demo continued (`demo`), an entry after it with the demo's settings on its first one.
 */
function withDemoEntry(photo: PhotoDetail, demo: ReturnType<typeof readDemo>): HistorySnapshot {
  const entries = photo.history.map((h) => ({ ...h, recipe: normalizeEditParams(h.recipe) }));
  const start = entries[0];
  if (!demo || !start) return { entries, end: photo.historyEnd };
  const recipe = withDemo(start.recipe, demo);
  return {
    entries: [...entries, { label: DEMO_LABEL, recipe, createdAt: new Date().toISOString() }],
    end: entries.length + 1,
  };
}

/**
 * Whether the history holds an entry made in this tab: one the version doesn't store,
 * other than the demo's. Not by count: an edit after an undo replaces entries.
 */
function madeHere(history: HistorySnapshot, photo: PhotoDetail): boolean {
  const stored = new Set(photo.history.map((h) => h.createdAt));
  return history.entries.some((e) => !stored.has(e.createdAt) && e.label !== DEMO_LABEL);
}

/**
 * Edits kept nowhere but this tab (the public developer's, or a share's audience's): closing
 * or reloading the tab asks first (the browser's dialog), and so does leaving the page in
 * the app (Back, another photo of the film roll, a link), where no `beforeunload` comes.
 * Changing only the address's search (the film roll's state, `?demo=`) isn't leaving.
 */
function LeaveWarning({ active }: { active: boolean }) {
  useLeaveWarning(active);
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) => active && currentLocation.pathname !== nextLocation.pathname,
  );
  const asking = blocker.state === 'blocked';
  return (
    <ConfirmDialog
      text={
        asking
          ? {
              title: 'Leave without your edits?',
              body: 'They’re kept only on this page: leaving it loses them.',
            }
          : null
      }
      confirm="Leave"
      onConfirm={() => blocker.proceed?.()}
      onClose={() => blocker.reset?.()}
    />
  );
}

/**
 * The history a new file starts with: what the server records for a new upload
 * (`addDefaultRecipe` in the render queue). Its auto-tunes run once the image is in.
 */
function autoApplied(metadata: PhotoMetadata, geometry?: Sample['geometry']): HistorySnapshot {
  let recipe = defaultRecipeFor(metadata);
  // A sample's framing, as the landing page's demo starts it (auto-tunes run on the framed image).
  if (geometry) recipe = updateInstance(recipe, 'geometry', 'geometry', { params: geometry });
  return { entries: [{ label: AUTO_RECIPE_LABEL, recipe, createdAt: new Date().toISOString() }], end: 1 };
}

/**
 * What a version without history starts with (`needed`): `autoApplied`, then the import
 * of the edits it came with, if any, as the server records them at its first render
 * (`startingHistory`). Null when it has a history; undefined while worked out. Worked
 * out once: the developer reads it when it opens.
 */
function useStartingHistory(
  id: string | undefined,
  metadata: PhotoMetadata | null,
  needed: boolean,
  edits: string | null,
  /** The user's LUTs, which the edits may refer to (undefined while loading). */
  luts: readonly { id: string; name: string }[] | undefined,
): HistorySnapshot | null | undefined {
  // By version: the page stays as the film roll goes to the next photo.
  const [start, setStart] = useState<{ id: string; history: HistorySnapshot | null } | null>(null);
  const known = !!id && start?.id === id;
  useEffect(() => {
    if (!id || !metadata || known) return;
    if (!needed) return setStart({ id, history: null });
    const auto = autoApplied(metadata);
    if (!edits) return setStart({ id, history: auto });
    if (!luts) return;
    let cancelled = false;
    const createdAt = auto.entries[0]!.createdAt;
    void startingHistory(auto.entries[0]!.recipe, AUTO_RECIPE_LABEL, edits, metadata, luts).then((entries) => {
      if (!cancelled)
        setStart({ id, history: { entries: entries.map((e) => ({ ...e, createdAt })), end: entries.length } });
    });
    return () => {
      cancelled = true;
    };
  }, [id, metadata, needed, edits, luts, known]);
  return known ? start.history : undefined;
}

// ── Library developer: originals fetched from the server, recipes saved back ──

export function LibraryDevelopPage() {
  const id = useParams().id!;
  // Not on phones (roadmap 10.2): the image and the controls take the height.
  const phone = usePhoneLayout();
  return (
    <Flex direction="column" h="full">
      <Box flex="1" minH="0">
        <LibraryDeveloper id={id} />
      </Box>
      {/* Outside the developer: it stays while the next photo loads. */}
      {!phone && (
        <Box flexShrink={0} {...ZEN_HIDE}>
          <FilmRoll currentId={id} />
        </Box>
      )}
    </Flex>
  );
}

function LibraryDeveloper({ id }: { id: string }) {
  const scope = useLibraryScope();
  const access = useLibraryAccess();
  const shared = !!scope.share;
  const { data: me } = useMe();
  const sources = useMemo(
    () => (shared ? { exposures: originalByHashAt(scope.api), luts: lutTableAt(scope.api) } : null),
    [shared, scope.api],
  );
  // A multiple exposure blends in the other photo's fast copy while this one is in Fast
  // mode (roadmap 10.4), its original otherwise. Asked for before that's decided (the
  // developer checks the photos it blends as it opens), it waits (`decided`).
  const fastExposures = useRef({ fast: false, decided: Promise.resolve(), decide: () => {} });
  /** Whether photos were sent as fast copies, as originals, since the source was last set. */
  const sentAs = useRef(new Set<boolean>());
  const exposures = useMemo<ExposureSource>(() => {
    const original = sources?.exposures ?? originalByHash;
    const base = shared ? scope.api : '/api';
    return async (sha256) => {
      await fastExposures.current.decided;
      const { fast } = fastExposures.current;
      sentAs.current.add(fast);
      return (fast ? await fastByHash(base, sha256) : null) ?? original(sha256);
    };
  }, [sources, shared, scope.api]);
  const backend = useLocalBackend(exposures, sources?.luts);
  /** Until `blendFast`, photos blended in wait: the photo's opening is being chosen. */
  const deciding = useStableCallback(() => {
    const now = fastExposures.current;
    now.decide();
    let decide!: () => void;
    const decided = new Promise<void>((resolve) => (decide = resolve));
    fastExposures.current = { fast: now.fast, decided, decide };
  });
  /** Blend in fast copies or originals from now on: those sent as the other are sent again. */
  const blendFast = useStableCallback((fast: boolean) => {
    const now = fastExposures.current;
    now.fast = fast;
    if (backend && sentAs.current.has(!fast)) {
      sentAs.current.clear();
      backend.setExposureSource(exposures);
    }
    now.decide();
  });
  const { data: photo, error: photoError } = usePhoto(id);
  const location = useLocation();
  // What the film roll knew of it, until its details are in.
  const opened = (location.state as DevelopState | null)?.photo;
  // The landing page's demo, continued here (`landing/handoff.ts`): its settings, for this version.
  const demo = useMemo(() => (shared ? readDemo(location.search, id) : null), [shared, location.search, id]);
  const exposurePicker = useExposurePicker(photo?.collectionId ?? null);
  const save = useSaveHistory(id);
  const follow = useFollowVersion(id);
  const navigate = useNavigate();
  // Where the original's load stands, by URL: another photo's starts from nothing.
  const [phase, setPhase] = useState<{ url: string; loading: PhotoLoading } | null>(null);
  const [loaded, setLoaded] = useState<{ url: string; metadata: PhotoMetadata } | null>(null);
  // By original: another photo's (left for this one) isn't this one's.
  const [failed, setError] = useState<{ url: string; message: string } | null>(null);
  const originalUrl = photo?.originalUrl;
  // Versions of the same photo share the original: switching between them keeps it loaded.
  const loadedUrl = useRef<string | null>(null);
  // Fast mode (roadmap 10.4): the fast copy loaded in place of the original (by its URL),
  // and its high-res file's download.
  const [fastLoad, setFastLoad] = useState<{
    url: string;
    block: number;
    shown: boolean;
    progress: number | null;
    error: string | null;
    download: HighResDownload;
  } | null>(null);
  const phone = usePhoneLayout() !== null;
  const fastChoice = useRef({ phone, fastUrl: photo?.fastUrl ?? null, fileSize: photo?.fileSize ?? 0 });
  fastChoice.current = { phone, fastUrl: photo?.fastUrl ?? null, fileSize: photo?.fileSize ?? 0 };

  // The photo's maps (roadmap 4.23): the server's, estimated here first in one's own
  // library if this browser runs the nets, else by the server.
  const versionId = photo?.id;
  const nets = useNetsSupported();
  const loadMap = useMemo(
    () =>
      backend && versionId && nets !== null
        ? (kind: MapKind) =>
            photoMap(scope.api, versionId, kind, nets && !shared ? estimateMapWith(backend) : undefined)
        : null,
    [backend, versionId, scope.api, nets, shared],
  );
  useEffect(() => backend?.setMapSource(loadMap), [backend, loadMap]);
  const mapStates = useMapStates(
    useMemo(() => (versionId ? (k: MapKind) => mapKey(scope.api, versionId, k) : null), [versionId, scope.api]),
  );

  useEffect(() => {
    if (!backend || !originalUrl) return;
    backend.setDenoiseSource({
      model: fetchDenoiseModel,
      kept: (key, onProgress) => fetchDenoised(originalUrl, key, onProgress),
      keep: (key, file) => keepDenoised(originalUrl, key, file),
    });
  }, [backend, originalUrl]);

  useEffect(() => {
    if (!backend || !originalUrl || loadedUrl.current === originalUrl) return;
    // Left for another photo before it's in (the film roll), this load stops: its download
    // is aborted, and nothing of it reaches the worker or the page. A load that went on
    // would replace the photo shown in the worker while the page shows another's recipe.
    const abort = new AbortController();
    const { signal } = abort;
    const live = () => {
      if (signal.aborted) throw new DOMException('Left for another photo', 'AbortError');
    };
    let done = false;
    let download: HighResDownload | null = null;
    deciding();
    loadedUrl.current = originalUrl;
    setLoaded(null);
    setError(null);
    setFastLoad(null);
    const at = (loading: PhotoLoading) => !signal.aborted && setPhase({ url: originalUrl, loading });
    at({ state: 'downloading', progress: 0 });
    Promise.resolve()
      .then(async () => {
        live();
        const { phone, fastUrl, fileSize } = fastChoice.current;
        const choice = chooseOpening({
          preference: fastModePreference(),
          phone,
          fastUrl,
          cached: !!fastUrl && (await hasOriginal(originalUrl)),
          fileSize,
          local: isLocalInstance(),
        });
        live();
        // A copy that can't be had (being made, or failed) leaves the original to download.
        const fast =
          choice.fast && fastUrl
            ? await fetchBytes(fastUrl, (progress) => at({ state: 'downloading', progress }), signal).catch(
                (err: unknown) => {
                  live();
                  console.warn('No fast copy', err);
                  return null;
                },
              )
            : null;
        live();
        blendFast(!!fast);
        if (fast) {
          at({ state: 'decoding', progress: 1 });
          const metadata = await backend.load(fast);
          live();
          const block = backend.fastBlock;
          if (block > 1) {
            const update = (patch: Partial<NonNullable<typeof fastLoad>>) =>
              !signal.aborted && setFastLoad((f) => (f && f.download === download ? { ...f, ...patch } : f));
            download = new HighResDownload(
              ({ signal: s, onProgress }) => fetchOriginal(originalUrl, { signal: s, onProgress }),
              (bytes) => {
                blendFast(false);
                return backend.load(bytes);
              },
              ({ progress, error, done: shown }) =>
                update(shown ? { progress, error, shown: false } : { progress, error }),
            );
            setFastLoad({ url: originalUrl, block, shown: true, progress: null, error: null, download });
            if (choice.highResBehind) void download.start().catch(() => {});
          }
          return metadata;
        }
        const bytes = await fetchOriginal(originalUrl, {
          signal,
          onProgress: (progress) => at({ state: 'downloading', progress }),
        });
        live();
        at({ state: 'decoding', progress: 1 });
        return backend.load(bytes);
      })
      // For `autoApplied`, if the server hasn't recorded the first entry yet.
      .then(async (metadata) => (await preloadLensfun(metadata), metadata))
      .then((metadata) => !signal.aborted && setLoaded({ url: originalUrl, metadata }))
      .catch(
        (err) =>
          !signal.aborted && setError({ url: originalUrl, message: err instanceof Error ? err.message : String(err) }),
      )
      .finally(() => {
        done = !signal.aborted;
        // Failed: what waits goes on (with originals).
        fastExposures.current.decide();
      });
    return () => {
      abort.abort();
      download?.abort();
      fastExposures.current.decide();
      // An interrupted load must start over next time.
      if (!done && loadedUrl.current === originalUrl) loadedUrl.current = null;
    };
  }, [backend, originalUrl, blendFast, deciding]);
  const metadata = loaded && loaded.url === originalUrl ? loaded.metadata : null;
  const fastNow = fastLoad && fastLoad.url === originalUrl ? fastLoad : null;
  // A photo that has a fast copy says which mode shows it, opened in High-res too: its
  // menu is where Fast mode is set (`PhotoStatus`).
  const hasFastCopy = !!photo?.fastUrl && !!metadata;
  const fast = useMemo<FastState | null>(
    () =>
      fastNow
        ? {
            shown: fastNow.shown,
            block: fastNow.block,
            progress: fastNow.progress,
            error: fastNow.error,
            fileSize: photo?.fileSize ?? 0,
            highRes: () => fastNow.download.start(),
          }
        : hasFastCopy
          ? {
              shown: false,
              block: 1,
              progress: null,
              error: null,
              fileSize: photo?.fileSize ?? 0,
              highRes: () => Promise.resolve(),
            }
          : null,
    [fastNow, hasFastCopy, photo?.fileSize],
  );
  // Until it's decoded, what the server read of the file when it rendered it (if it has).
  const known = metadata ?? photo?.exif ?? null;
  const userLuts = useUserLutNames();
  const startWith = useStartingHistory(
    photo?.id,
    metadata,
    photo?.history.length === 0,
    photo?.importedEdits ?? null,
    userLuts,
  );

  // The photo's other versions, to compare with: their current recipe, fetched fresh.
  const queryClient = useQueryClient();
  const compareVersions = useMemo<CompareVersion[] | undefined>(
    () =>
      photo && known
        ? photo.versions
            .filter((v) => v.id !== photo.id)
            .map((v) => ({
              id: v.id,
              label: versionLabel(v),
              thumbUrl: v.thumbUrl,
              recipe: async () => {
                const other = await queryClient.fetchQuery({
                  queryKey: scopedKey(scope, ['photo', v.id]),
                  queryFn: () => api.get<PhotoDetail>(`${scope.api}/versions/${v.id}`),
                });
                return other.editParams ? normalizeEditParams(other.editParams) : originalRecipe(known);
              },
            }))
        : undefined,
    [photo, known, queryClient, scope],
  );

  const err = !access.originals
    ? 'This share doesn’t give the original files, which the developer needs.'
    : ((failed && failed.url === originalUrl ? failed.message : null) ??
      (photoError instanceof Error ? photoError.message : null));
  if (err) {
    return (
      <Center h="full">
        <Stack align="center">
          <Text color="fg.error">{err}</Text>
          <Button asChild variant="outline">
            <Link to={libraryPath(scope.path)}>Back to library</Link>
          </Button>
        </Stack>
      </Center>
    );
  }
  if (!backend) return <Loading label="Loading…" />;
  // The developer opens at once, around the photo while its details are asked for and it's
  // downloaded and decoded (and its starting history worked out).
  const loading: PhotoLoading | null = metadata
    ? startWith === undefined
      ? { state: 'decoding', progress: 1 }
      : null
    : phase && phase.url === originalUrl
      ? phase.loading
      : { state: 'downloading', progress: 0 };

  return (
    <>
      <DeveloperView
        // By the address's id: opened before the version's details are in, it takes them after.
        key={id}
        backend={backend}
        filename={photo?.filename ?? opened?.filename ?? ''}
        metadata={known}
        loading={loading}
        exportInfo={photo && known ? photoExportInfo(photo, known) : null}
        original={originalRecipe(known)}
        initialHistory={photo ? withDemoEntry(photo, demo) : null}
        // A share's audience (roadmap 8.18) starts from the owner's recipe and saves nothing.
        // Nothing to save to until the version's details are in.
        save={access.edit && photo ? save : undefined}
        follow={access.edit && photo ? follow : undefined}
        revision={photo?.revision ?? 0}
        // No history: the server hasn't rendered it yet, and would record its automatic
        // entry (and its import) after the developer opened (the version keeps it either way).
        startWith={startWith ?? null}
        importedEdits={photo?.importedEdits ?? null}
        fast={fast}
        // Measured on the server from the original, whatever file is open here.
        maps={photo ? mapStates : null}
        onRetryMap={loadMap ? (kind) => void loadMap(kind) : undefined}
        focusSource={
          photo ? () => api.get<VersionFocus>(`${scope.api}/versions/${photo.id}/focus`).then((r) => r.map) : undefined
        }
        // Exports on the server (roadmap M6): admins, in their own library.
        serverExport={
          me?.isAdmin && !shared && access.edit && photo
            ? (settings) => void startServerExport({ ids: [photo.id] }, settings)
            : undefined
        }
        versions={
          !access.edit || !photo ? undefined : (whenSaved) => <VersionMenu photo={photo} whenSaved={whenSaved} />
        }
        compareVersions={compareVersions}
        onBack={() => navigate(libraryPath(scope.path), { state: { focus: id } satisfies LibraryReturnState })}
        chooseExposure={!access.edit ? chooseLocalPhoto : exposurePicker.choose}
        actions={!access.edit && photo ? (history) => <LeaveWarning active={madeHere(history, photo)} /> : undefined}
      />
      {exposurePicker.dialog}
    </>
  );
}
