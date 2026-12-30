import { Box, Button, Center, Flex, Grid, Menu, Portal, Text } from '@chakra-ui/react';
import {
  AUTO_TUNE_SIZE,
  type CropRect,
  EXPORT_FORMATS,
  type EditParams,
  type ExportSettings,
  type PhotoMetadata,
  type Style,
  AUTO_TUNE_KINDS,
  AUTO_RECIPE_LABEL,
  AUTO_RECIPE_LABELS,
  applyStyle,
  applyModulePreset,
  PRESET_KINDS,
  SINGLE_INSTANCE_KINDS,
  forPhoto,
  clearAutoTunes,
  exportFilename,
  exportOptions,
  findModule,
  fromSensor,
  hasPendingAutoTune,
  illuminantFromXy,
  resolveAutoTunes,
  roundFilmicExposure,
  roundToneRange,
  MAX_CONTROL_COLORS,
  controlColor,
  roundPosition,
  type ModuleParams,
  toSensor,
  updateInstance,
  updateModule,
  lensfunShot,
  exposurePhotos,
  type FocusMap,
  type PhotoRef,
  isRangeKind,
  updateMaskPart,
  MAP_KINDS,
  type MapKind,
} from '@rawtisserie/pipeline';
import { Check, ChevronDown, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { MapStates } from '../api/maps.ts';
import { type PhoneLayout, usePhoneLayout } from '../lib/useNarrow.ts';
import { backendMeasures } from './autoTune.ts';
import { toaster } from '../components/toaster.tsx';
import {
  type CropAspect,
  FREE_ASPECT,
  aspectRatio,
  constrainAspect,
  flipCrop,
  isCropped,
  isPortrait,
} from './aspect.ts';
import { CropOverlay, CropShade } from './CropOverlay.tsx';
import { ModeBar, ModeBarCompact, ModeBarDone } from './ModeBar.tsx';
import type { DetachedMenu } from './detachedMenu.ts';
import { PickOverlay } from './PickOverlay.tsx';
import { RANGES, pickedRange } from './masks.ts';
import { MODULE_TITLES, instanceTitle } from './changes.ts';
import { presetTarget, scrollToInstance } from './modulePanel/chrome.tsx';
import { CompareMenu } from './CompareMenu.tsx';
import { Spotlight, type SpotlightApplies, type SpotlightPick, type SpotlightResult } from './Spotlight.tsx';
import { useSpotlightPanel } from './useSpotlightPanel.ts';
import {
  type CompareLayout,
  type CompareTarget,
  type CompareVersion,
  compareRecipe,
  splitClip,
  framingKey,
  targetLabel,
} from './compare.ts';
import { type HistorySnapshot, HistoryStore } from './history.ts';
import { HistoryPanel, useHistoryOpen } from './HistoryPanel.tsx';
import { defaultRecipeFor } from './lensfun.ts';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { ModulePanel } from './ModulePanel.tsx';
import type { AutoTuning } from './modulePanel/panel.ts';
import {
  copyEdits,
  lastSelection,
  pasteByKey,
  pasteEdit,
  readClipboard,
  rememberPick,
  sourceName,
  useClipboard,
} from './editClipboard.ts';
import { CopyEditsDialog, CreateStyleDialog, type StyleSelection, StyleMenu, usePresetLibrary } from './presets.tsx';
import { useLutEditing } from './luts.ts';
import { useRecipePreview } from './preview.ts';
import { ThumbnailContext, useThumbnailCache } from './thumbnails.tsx';
import { SampleContext, SampleStore } from './picker.ts';
import { MAX_PINS, PinMarkers, PinnedSamples } from './PinnedSamples.tsx';
import { GuideOverlay } from './GuideOverlay.tsx';
import type {
  DenoiseStatus,
  GuideLine,
  IlluminantDetection,
  PerspectiveFit,
  ToneCurveInput,
  ToneCurveView,
  ToneRangeView,
} from './protocol.ts';
import { DEFAULT_SHAPE_UI, type PickTool, type ShapeUi } from './retouch.ts';
import { ShapeOverlay } from './ShapeOverlay.tsx';
import { type Frame, PipelineCrash, type RenderBackend } from './renderBackend.ts';
import type { PickArea } from './protocol.ts';
import { saveBlob } from '../lib/download.ts';
import { ExportDialog } from './ExportDialog.tsx';
import type { ExportInfo } from './exportInfo.ts';
import { useExportSetup } from './useExportSettings.ts';
import { ScopePanel, type ScopeSettings, scopeHeight, useScopeSettings } from './ScopePanel.tsx';
import { StatusBar, useClippingSettings } from './StatusBar.tsx';
import { FocusOverlay } from '../components/FocusOverlay.tsx';
import { WaitSpinner } from '../components/WaitSpinner.tsx';
import { useFocusView } from '../lib/focusOverlay.ts';
import { type Follow, type SaveFn, useAutosave } from './useAutosave.ts';
import { useRenderLoop } from './useRenderLoop.ts';
import { GatedBackend } from './gatedBackend.ts';
import { useStableCallback } from './useStableCallback.ts';
import type { FastState } from './fastMode.ts';
import { type ZoomLayout, visibleRegion } from './zoom.ts';
import { useElementSize } from '../lib/useElementSize.ts';
import { useZoom } from './useZoom.ts';
import { ImportNotice } from './ImportNotice.tsx';
import { ZEN_HIDE, ZenButton, useZen } from './zen.tsx';
import { useDisplaySpace } from './displaySpace.ts';
import { useGpuAllowed } from './gpu/allowed.ts';
import { drawBitmap } from './presentCanvas.ts';
import { commandLabel, isFocusToggle } from '../lib/keys.ts';
import { Toolbar } from './DeveloperToolbar.tsx';
import { SpeedEditBar } from './SpeedEdit.tsx';
import { type SpeedContext, type SpeedGesture, speedValue } from './speedEdit.ts';
import { useSpeedEdit } from './useSpeedEdit.ts';
import { findTarget } from './Spotlight.tsx';
import {
  LoadingStatus,
  PaneLabel,
  SplitDivider,
  assessmentLayout,
  mappingKey,
  regionStyle,
  type PhotoLoading,
} from './stage.tsx';

interface Props {
  backend: RenderBackend;
  filename: string;
  /** Null until known: the developer opens before the photo is decoded (`loading`). */
  metadata: PhotoMetadata | null;
  /**
   * The photo isn't in the backend yet: the developer shows around it, its panels and
   * shortcuts off, and what reads the photo waits (`GatedBackend`) until this is null.
   */
  loading?: PhotoLoading | null;
  /** What exports write in their metadata and file names can refer to (null until the metadata is known). */
  exportInfo: ExportInfo | null;
  /** The recipe of the unedited image (history entry 0). */
  original: EditParams;
  /**
   * The version's history, or null until it's known (the version's details are asked
   * for): `loading` meanwhile. Taken once, without saving it.
   */
  initialHistory: HistorySnapshot | null;
  /** Mirror history changes on the server (library mode). */
  save?: SaveFn;
  /** Follow the version's changes made elsewhere (an agent's edits), with `save`. */
  follow?: Follow;
  /** The version's `revision` that `initialHistory` comes from. */
  revision?: number;
  /**
   * The history it should start with instead, which the server doesn't have yet (a new
   * upload opened before its first render): shown and saved once the photo is in (it
   * stays `loading` until this is known).
   */
  startWith?: HistorySnapshot | null;
  /** Edits from another application the version was imported with: warned about while their entry is current. */
  importedEdits?: string | null;
  /**
   * Fast mode (roadmap 10.4), for a photo that has a fast copy: whether it's shown, and
   * how to get the high-res file. Renders again when it changes (the backend's photo did).
   */
  fast?: FastState | null;
  /**
   * Where the photo is in focus (roadmap 8.9), as the server measured it from the original
   * (a library version). Without it, the backend measures the photo it has.
   */
  focusSource?: () => Promise<FocusMap | null>;
  /**
   * Where the photo's maps stand (roadmap 4.23: depth, sky), when it can have them (its
   * backend has their source): masks offer depth and sky parts then.
   */
  maps?: MapStates | null;
  /** Ask for a map again, after it failed. */
  onRetryMap?: (kind: MapKind) => void;
  /**
   * Export the version on the server (roadmap M6: admins, a library version), with its
   * saved history: offered in the export dialog when given.
   */
  serverExport?: (settings: ExportSettings) => void;
  /** Extra toolbar actions, given the current history. */
  actions?: (history: HistorySnapshot) => React.ReactNode;
  /** Shown next to the file name (the version switcher), given a way to wait for pending saves. */
  versions?: (whenSaved: () => Promise<void>) => React.ReactNode;
  /** The photo's other versions, to compare with (roadmap M5). */
  compareVersions?: readonly CompareVersion[];
  /** Go back to where the photo was opened from (Esc). */
  onBack?: () => void;
  /**
   * Ask the user for another photo to blend in (multiple exposure), which the backend's
   * exposure source can then give; null if they didn't pick one.
   */
  chooseExposure?: (current: PhotoRef | null) => Promise<PhotoRef | null>;
}

const NO_MISSING: ReadonlySet<string> = new Set();
const NO_HISTORY: HistorySnapshot = { entries: [], end: 0 };
const NO_VERSIONS: readonly CompareVersion[] = [];
/** Between the two images side by side, in CSS pixels. */
const COMPARE_GAP = 8;

/** The other photos `params` blends in (multiple exposure) that `backend` can't have. */
/** What a range pick picks, for its mode bar: the range part's name. */
function pickedPartLabel(params: EditParams, tool: { id: string; index: number }): string {
  const kind = params.modules.find((m) => m.id === tool.id)?.mask?.parts[tool.index]?.kind;
  return kind && isRangeKind(kind) ? RANGES[kind].label.toLowerCase() : 'range';
}

function useMissingExposures(backend: RenderBackend, params: EditParams): ReadonlySet<string> {
  const shas = exposurePhotos(params).join(' ');
  const [missing, setMissing] = useState(NO_MISSING);
  useEffect(() => {
    let cancelled = false;
    const wanted = shas ? shas.split(' ') : [];
    void Promise.all(wanted.map(async (sha) => ((await backend.hasExposure(sha)) ? [] : [sha]))).then((found) => {
      const now = found.flat();
      if (!cancelled)
        setMissing((old) => (old.size === now.length && now.every((s) => old.has(s)) ? old : new Set(now)));
    });
    return () => {
      cancelled = true;
    };
  }, [backend, shas]);
  return missing;
}

/**
 * The side panels are mostly sliders: a drag that strays off one mustn't select their
 * text. What's typed into fields stays selectable.
 */
/** What the controls' place shows on phones (roadmap 10.2), as the header's menu asks. */
export type PhonePanel = 'modules' | 'scopes' | 'history';
/** The menus the header's menu opens on phones, which can't be its submenus (`DetachedMenu`). */
export type PhoneMenu = 'styles' | 'compare';

/**
 * The developer's grid, by layout (`usePhoneLayout`): wide, the scopes and history on the
 * left and the controls on the right; on a phone, the image above the controls (half and
 * half), or beside them held sideways, with the status bar below them. On phones the
 * scopes, history and controls share the `panel` area, one at a time, and the bar of a
 * mode that takes the image's clicks (crop, guides…) is above them (`mode`).
 */
const LAYOUTS = {
  wide: {
    templateColumns: 'auto minmax(0, 1fr) auto',
    templateRows: 'auto minmax(0, 1fr) auto',
    templateAreas: '"left header right" "left image right" "left status right"',
  },
  portrait: {
    templateColumns: 'minmax(0, 1fr)',
    templateRows: 'auto minmax(0, 1fr) auto minmax(0, 1fr) auto',
    templateAreas: '"header" "image" "mode" "panel" "status"',
  },
  // The mode's bar above the controls, the header's height beside it (its row is empty
  // without a mode: the controls start at the top).
  landscape: {
    templateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
    templateRows: 'auto auto minmax(0, 1fr) auto',
    templateAreas: '"header mode" "header panel" "image panel" "image status"',
  },
} as const;

/**
 * On phones, the image's track (`LAYOUTS`) sized to the image shown, `aspect` its width
 * over its height: up to half the screen (half the width held sideways), less when it
 * needs less, `inset` around it (assessment's frame). Side by side, two images (Compare).
 * Nothing until there's an image and the grid is measured: half and half.
 */
function phoneImageTracks(
  phone: PhoneLayout,
  aspect: number | null,
  grid: { width: number; height: number },
  headerHeight: number,
  sideBySide: boolean,
  inset: number,
) {
  if (!phone || !aspect || !grid.width || !grid.height) return undefined;
  const images = sideBySide ? 2 : 1;
  const gaps = sideBySide ? COMPARE_GAP : 0;
  if (phone === 'portrait') {
    const height = ((grid.width - gaps) / images - inset) / aspect + inset;
    return { templateRows: `auto ${Math.ceil(Math.min(grid.height / 2, height))}px auto minmax(0, 1fr) auto` };
  }
  const width = images * ((grid.height - headerHeight - inset) * aspect + inset) + gaps;
  return { templateColumns: `${Math.ceil(Math.min(grid.width / 2, width))}px minmax(0, 1fr)` };
}

const NO_SELECT = { userSelect: 'none', '& input, & textarea': { userSelect: 'text' } } as const;

const MAX_PREVIEW = 3200;
/**
 * Zoomed in this far (device pixels per photosite, times what a fast copy's sample stands
 * for), Fast mode shows less detail than the high-res file (roadmap 10.4).
 */
const ZOOMED_PAST = 1.5;
/** Rendering takes ~70 ns per pixel, so this allows ~25 image updates per second during a drag. */
const DRAFT_PIXELS = 500_000;
const FULL_CROP: CropRect = { x: 0, y: 0, width: 1, height: 1 };
/** Perspective guides are detected on a render within this size (device pixels). */
const GUIDES_MAX = 1600;
/** Width of the zebra stripes, in CSS pixels. */
const STRIPE_PX = 4;
/** The toast offering to undo a truncation or compression of the history. */
const UNDO_TOAST = 'history-undo';

/** No pinned samples (the same array, so nothing is sent again). */
const NO_PLACES: [number, number][] = [];

/** How long commits must settle before tone curve inputs are measured again. */
const TONE_MEASURE_DELAY_MS = 500;

/** The modes that take the image's clicks: one at a time. */
const MODES = ['crop', 'guides', 'draw', 'pick', 'pipette', 'speed'] as const;

/** Room (CSS px) left around the slider speed edit scrolls to, from what covers the panel. */
const SPEED_SCROLL_MARGIN = 8;
type Mode = (typeof MODES)[number];

export function DeveloperView({
  backend: given,
  filename,
  metadata,
  loading = null,
  exportInfo,
  original,
  initialHistory,
  save,
  follow,
  revision = 0,
  startWith,
  importedEdits = null,
  fast = null,
  focusSource,
  maps,
  onRetryMap,
  serverExport,
  actions,
  versions,
  compareVersions,
  onBack,
  chooseExposure,
}: Props) {
  // What reads the photo waits until it's in (`loading`): the worker may still have the
  // photo opened before (the film roll).
  const backend = useMemo(() => new GatedBackend(given), [given]);
  const ready = !loading;
  useEffect(() => {
    if (ready) backend.open();
  }, [backend, ready]);
  const [store] = useState(() => new HistoryStore(original, initialHistory ?? NO_HISTORY));
  // Guessed while the metadata wasn't known: an image that isn't a RAW file has another.
  useEffect(() => store.setOriginal(original), [store, original]);
  const history = useSyncExternalStore(store.subscribe, store.getState);
  const params = history.live;
  const committed = history.entries[history.end - 1]?.recipe ?? original;
  /** A live change (e.g. a slider being dragged) has not been committed yet. */
  const live = params !== committed;
  const autosave = useAutosave(store, revision, save, follow);
  // Opened before the version's details were in: its history, once they are. Nothing
  // can be changed until the photo is in, so nothing is lost or saved.
  const hasHistory = useRef(initialHistory !== null);
  useLayoutEffect(() => {
    if (hasHistory.current || !initialHistory) return;
    hasHistory.current = true;
    store.replace(initialHistory);
    autosave.rebase(revision);
  });
  // After the autosave's effect, which listens to the store. Once, when the photo is in.
  const started = useRef(false);
  /**
   * Renders wait for this, not only for the photo: one asked for before (with the recipe
   * known then, the original's until the version's history is in) would show first.
   */
  const [begun, setBegun] = useState(false);
  /** A style or preset picked in the spotlight while the photo loaded: applied before the first render. */
  const queuedApply = useRef<{ pick: SpotlightPick; more: boolean } | null>(null);
  useEffect(() => {
    if (!ready || started.current) return;
    started.current = true;
    if (startWith && store.getState().entries.length === 0) store.restore(startWith);
    const queued = queuedApply.current;
    queuedApply.current = null;
    // A stable callback, defined below: called after the render that defines it. Its
    // auto-tunes, if any, run before the first render too.
    const applied = queued ? applySpotlightPick(queued.pick, queued.more) : undefined;
    if (applied) void applied.finally(() => setBegun(true));
    else setBegun(true);
  }, [ready, startWith, store]); // eslint-disable-line react-hooks/exhaustive-deps -- `applySpotlightPick` is stable.
  const renderer = begun ? backend : null;

  /** The original shows while \ is held. */
  const [comparing, setComparing] = useState(false);
  // The spotlight (roadmap 2.6, a prototype), and what it shows of the panel.
  const spotlight = useSpotlightPanel();

  // Compare (roadmap M5): another history entry or version beside the edited image, with
  // the edited image's lens correction and geometry (`compareRecipe`).
  const [compareOn, setCompareOn] = useState(false);
  const [compareLayout, setCompareLayout] = useState<CompareLayout>(() =>
    localStorage.getItem('developer.compareLayout') === 'sideBySide' ? 'sideBySide' : 'split',
  );
  useEffect(() => localStorage.setItem('developer.compareLayout', compareLayout), [compareLayout]);
  const [compareTarget, setCompareTarget] = useState<CompareTarget>({ kind: 'history', seq: 0 });
  // Where the split view's divider is, as a fraction of the image's window.
  const [split, setSplit] = useState(0.5);
  const otherVersions = compareVersions ?? NO_VERSIONS;
  // The compared version's recipe, once loaded.
  const [versionRecipe, setVersionRecipe] = useState<{ id: string; recipe: EditParams } | null>(null);
  const targetVersion =
    compareTarget.kind === 'version' ? otherVersions.find((v) => v.id === compareTarget.id) : undefined;
  useEffect(() => {
    if (!compareOn || !targetVersion || versionRecipe?.id === targetVersion.id) return;
    let cancelled = false;
    targetVersion.recipe().then(
      (recipe) => !cancelled && setVersionRecipe({ id: targetVersion.id, recipe }),
      (err: unknown) => {
        if (cancelled) return;
        toaster.create({
          type: 'error',
          title: 'Could not load the version to compare with',
          description: err instanceof Error ? err.message : undefined,
        });
        setCompareTarget({ kind: 'history', seq: 0 });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [compareOn, targetVersion, versionRecipe?.id]);
  // An entry dropped since it was picked: the original.
  const targetRecipe =
    compareTarget.kind === 'history'
      ? compareTarget.seq <= history.entries.length
        ? store.recipeAt(compareTarget.seq)
        : original
      : versionRecipe?.id === compareTarget.id
        ? versionRecipe.recipe
        : null;
  // ISO 12646 colour assessment: a white frame around a smaller image on neutral grey.
  const zen = useZen();
  // The user's choice, remembered; none yet: on, but on phones (`assessment` below), where
  // the frame and surround would shrink an image that's small already.
  const [assessmentChoice, setAssessmentChoice] = useState<boolean | null>(() => {
    const saved = localStorage.getItem('developer.assessment');
    return saved === null ? null : saved === '1';
  });
  useEffect(() => {
    if (assessmentChoice !== null) localStorage.setItem('developer.assessment', assessmentChoice ? '1' : '0');
  }, [assessmentChoice]);
  const [clipping, setClipping] = useClippingSettings();
  // Where the photo is in focus (roadmap 8.9): measured by the worker the first time it's shown.
  const [showFocus, setShowFocus] = useState(() => localStorage.getItem('developer.focus') === '1');
  useEffect(() => localStorage.setItem('developer.focus', showFocus ? '1' : '0'), [showFocus]);
  const [focusMap, setFocusMap] = useState<FocusMap | null>(null);
  // Fast mode (roadmap 10.4): the photo underneath changes when the high-res file comes
  // in. Everything rendered renders again (`fastShown` in the jobs).
  const fastShown = fast?.shown ?? false;
  // Once a map arrives after a render went without it (it failed, then was asked
  // again), everything rendered renders again (`mapsReady` in the jobs).
  const mapsReady = maps ? MAP_KINDS.filter((k) => maps[k] === 'ready').join() : '';
  const measureFocus = useStableCallback(() => (focusSource ? focusSource() : backend.focusMap()));
  // Raw denoise needs the high-res file (`needsHighRes`).
  const highRes = useStableCallback(() => void fast?.highRes().catch(() => {}));
  useEffect(() => {
    if (!showFocus || focusMap) return;
    let live = true;
    void measureFocus().then((map) => live && setFocusMap(map));
    return () => {
      live = false;
    };
  }, [showFocus, focusMap, backend, measureFocus]);
  const [scopes, setScopes] = useScopeSettings();
  // Phones (roadmap 10.2): the image above the controls (beside them, held sideways), and
  // in the controls' place the scopes or the history when the header's buttons ask.
  const phone = usePhoneLayout();
  // No pull-to-refresh here (Firefox's takes a slider's drag that goes down a little
  // while the panel is at its top, and the page would lose the edit), nor any bounce.
  useEffect(() => {
    const root = document.documentElement.style;
    const was = root.overscrollBehavior;
    root.overscrollBehavior = 'none';
    return () => {
      root.overscrollBehavior = was;
    };
  }, []);
  const assessment = assessmentChoice ?? !phone;
  const setAssessment = useCallback(
    (next: boolean | ((on: boolean) => boolean)) =>
      setAssessmentChoice((choice) => (typeof next === 'function' ? next(choice ?? !phone) : next)),
    [phone],
  );
  const [phonePanel, setPhonePanel] = useState<PhonePanel>('modules');
  const showPhonePanel = useCallback((panel: PhonePanel) => setPhonePanel(panel), []);
  const scopesShown = phone ? phonePanel === 'scopes' : scopes.open;
  // There, the scopes are open while shown, and folding them shows the controls again.
  const phoneScopes = useMemo(() => ({ ...scopes, open: scopesShown }), [scopes, scopesShown]);
  const closePhonePanel = useCallback(() => setPhonePanel('modules'), []);
  const onPhoneScopes = useCallback(
    (patch: Partial<ScopeSettings>) => {
      const { open, ...rest } = patch;
      if (open === false) closePhonePanel();
      else setScopes(rest);
    },
    [setScopes, closePhonePanel],
  );
  const [cropDraft, setCropDraft] = useState<CropRect | null>(null);
  // Raw denoise runs beside renders: its progress for the panel, and a render once it's done.
  const [denoise, setDenoise] = useState<DenoiseStatus | null>(null);
  const [denoisedRenders, setDenoisedRenders] = useState(0);
  const denoiseState = useRef<DenoiseStatus['state'] | null>(null);
  // A fast copy can't be denoised (roadmap 10.4): the panel offers High-res instead.
  const panelDenoise = useMemo<DenoiseStatus | null>(
    () => (fastShown && denoise?.state === 'unsupported' ? { ...denoise, state: 'needsHighRes' } : denoise),
    [fastShown, denoise],
  );
  useEffect(
    () =>
      backend.onDenoiseStatus((status) => {
        if (status.state === 'ready' && denoiseState.current !== 'ready') setDenoisedRenders((n) => n + 1);
        denoiseState.current = status.state;
        setDenoise(status);
      }),
    [backend],
  );
  // Perspective guides while they are edited (null otherwise): the whole corrected image
  // shows, and fits change the live recipe until applied.
  const [guides, setGuides] = useState<GuideLine[] | null>(null);
  const [detectingLines, setDetectingLines] = useState(false);
  // The last fit while editing guides: run again whenever they change.
  const [guideFit, setGuideFit] = useState<PerspectiveFit | null>(null);
  const [fittingPerspective, setFittingPerspective] = useState<PerspectiveFit | null>(null);
  // The crop aspect picked in this session, or null for the default (see `aspect` below).
  const [pickedAspect, setAspect] = useState<CropAspect | null>(null);
  const [exporting, setExporting] = useState(false);
  const [autoTuning, setAutoTuning] = useState<AutoTuning>(null);
  const [detecting, setDetecting] = useState<string | null>(null);
  // What each tone curve instance reads on its input, by id (see `measureToneCurves`).
  const [toneInputs, setToneInputs] = useState<Readonly<Record<string, ToneCurveInput>>>({});
  const [fittingTone, setFittingTone] = useState<string | null>(null);
  const [shapeState, setShapeUi] = useState<ShapeUi>(DEFAULT_SHAPE_UI);

  // The retouch instance being edited, or the first one if it was removed (undo, delete).
  // A mask's instance may not exist yet (its kind has none): its first shape adds it.
  const editedInstance =
    shapeState.target === 'mask' || params.modules.some((m) => m.id === shapeState.instance)
      ? shapeState.instance
      : (findModule(params, 'retouch')?.id ?? DEFAULT_SHAPE_UI.instance);
  const shapeUi = useMemo(
    () => (editedInstance === shapeState.instance ? shapeState : { ...shapeState, instance: editedInstance }),
    [shapeState, editedInstance],
  );
  // The mask shown over the image, while its instance has one.
  const shown = shapeUi.maskOverlay;
  const maskOverlay = shown && params.modules.some((m) => m.id === shown.id && m.mask) ? shown : null;
  // What a tone curve reads, shown over the image instead (one overlay at a time).
  const [toneView, setToneView] = useState<ToneCurveView | null>(null);
  const toneOverlay = toneView && params.modules.some((m) => m.id === toneView.id) ? toneView : null;
  // Or where a colour balance range applies.
  const [rangeView, setRangeView] = useState<ToneRangeView | null>(null);
  const rangeOverlay = rangeView && params.modules.some((m) => m.id === rangeView.id) ? rangeView : null;
  useEffect(() => {
    if (shapeUi.maskOverlay) {
      setToneView(null);
      setRangeView(null);
    }
  }, [shapeUi.maskOverlay]);

  // ── Rendering ──
  const [viewport, size] = useElementSize<HTMLDivElement>();
  const dpr = window.devicePixelRatio || 1;
  // Zoom (`useZoom.ts`): the fitted render is scaled up at once, and a render of the
  // visible region follows when the view stops moving. The layout is set below, once
  // the fitted frame is known.
  const zoomWindow = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  /** The shape overlay's layer: over the stage and moved with it, but not clipped (assessment). */
  const shapeStage = useRef<HTMLDivElement>(null);
  const zoomLayout = useRef<ZoomLayout | null>(null);
  // The compared image's window and stage, which the zoom moves with the edited image's.
  const compareWindow = useRef<HTMLDivElement>(null);
  const compareStage = useRef<HTMLDivElement>(null);
  const { view: zoom, zoomTo } = useZoom(zoomWindow, stage, zoomLayout, !cropDraft, {
    mirror: { window: compareWindow, stage: compareStage },
    followers: [shapeStage],
  });
  // The colour picker (roadmap 2.7): the pointer's place over the image goes to the
  // worker (once a frame at most), the pixel there comes back into a store that only
  // what shows it reads (`picker.ts`).
  const samples = useMemo(() => new SampleStore(), []);
  // What the lens module's picker needs of the photo: stable, for the memoised panel.
  const lensShot = useMemo(() => lensfunShot(metadata ?? {}), [metadata]);
  useEffect(() => backend.onSample((s, pins) => samples.set(s, pins)), [backend, samples]);
  // Zoomed in, the worker reads the region render first (the whole one stays as it was).
  const pointer = useRef<{ at: [number, number] | null; zoomed: boolean }>({ at: null, zoomed: false });
  const zoomedIn = zoom !== null;
  useEffect(() => {
    pointer.current.zoomed = zoomedIn;
    backend.pointer(pointer.current.at, zoomedIn);
  }, [backend, zoomedIn]);
  // Listened to on the zoom window, which holds the pointer while panning (zoomed in), and
  // measured on the image (the stage) inside it.
  useEffect(() => {
    const win = zoomWindow.current;
    const el = stage.current;
    const shared = pointer.current;
    if (!win || !el) return;
    let at: [number, number] | null = null;
    let queued = 0;
    const send = () => {
      queued = 0;
      pointer.current.at = at;
      backend.pointer(at, pointer.current.zoomed);
    };
    const queue = () => void (queued ||= requestAnimationFrame(send));
    const move = (e: PointerEvent) => {
      // A finger is busy panning: no pointer to follow.
      if (e.pointerType === 'touch') return;
      const r = el.getBoundingClientRect();
      const [u, v] = [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
      at = u >= 0 && u < 1 && v >= 0 && v < 1 ? [u, v] : null;
      queue();
    };
    const leave = () => {
      at = null;
      queue();
    };
    win.addEventListener('pointermove', move);
    win.addEventListener('pointerleave', leave);
    return () => {
      win.removeEventListener('pointermove', move);
      win.removeEventListener('pointerleave', leave);
      cancelAnimationFrame(queued);
      shared.at = null;
      backend.pointer(null, shared.zoomed);
    };
  }, [backend]);
  // The pipette (`I`): clicks on the image pin samples, kept in sensor coordinates (as
  // shapes are, so that they stay on the same spot through crops), for this photo only.
  const [pipette, setPipette] = useState(false);
  const [pins, setPins] = useState<[number, number][]>([]);
  useEffect(() => setPins([]), [metadata]);
  /** Crop or guides: the image shows uncropped, without overlays. */
  const framing = cropDraft !== null || guides !== null;
  // Zoomed in, the fitted render is mostly hidden: it stays at the committed recipe
  // while a slider is dragged, so that only the visible region is rendered.
  const fitParams = zoom && live ? committed : params;
  const withView = (p: EditParams) => {
    if (comparing) return store.original;
    if (cropDraft) return updateModule(p, 'geometry', { params: { crop: FULL_CROP } });
    // All of the corrected image, borders included, so that every guide shows.
    if (guides) return updateModule(p, 'geometry', { params: { crop: FULL_CROP, autoCrop: 'off' } });
    return p;
  };
  const effective = useMemo(() => withView(params), [params, comparing, cropDraft !== null, guides !== null]); // eslint-disable-line react-hooks/exhaustive-deps
  const fitEffective = useMemo(() => withView(fitParams), [fitParams, comparing, cropDraft !== null, guides !== null]); // eslint-disable-line react-hooks/exhaustive-deps
  // While a slider is being dragged, render a ~0.5 MP draft (the pipeline keeps its
  // caches for both sizes); the full-resolution render follows on release. Fitted
  // guides are a live change too, but not a drag.
  const draft = live && !framing && !zoom;
  // Scopes of the fitted render, as wide as the sidebar allows (less its padding). On
  // phones, as high as the controls' place allows too (less the scopes' header).
  const [sidebar, sidebarSize] = useElementSize<HTMLDivElement>();
  /** Wide, a mode's bar over the bottom of the controls, and its height. */
  const [columnBar, { height: modeBarHeight }] = useElementSize<HTMLDivElement>();
  const scopeWidth = Math.max(
    0,
    Math.min(
      sidebarSize.width - 16,
      phone ? Math.floor((sidebarSize.height - 48) / (scopeHeight(scopes.mode, 100) / 100)) : Infinity,
    ),
  );
  const scopeCssHeight = scopeHeight(scopes.mode, scopeWidth);
  // Waveforms are binned per CSS pixel: at device pixels, the bins would be too sparse
  // for the samples (a speckled trace).
  const scopeDpr = scopes.mode === 'vectorscope' ? dpr : 1;
  const scopeRequest = useMemo(
    () =>
      scopesShown && scopeWidth > 0
        ? {
            mode: scopes.mode,
            width: Math.round(scopeWidth * scopeDpr),
            height: Math.round(scopeCssHeight * scopeDpr),
            zoom: scopes.mode === 'vectorscope' ? scopes.zoom : 1,
            luma: scopes.mode === 'waveform' && scopes.luma,
          }
        : null,
    [scopesShown, scopes.mode, scopes.zoom, scopes.luma, scopeWidth, scopeCssHeight, scopeDpr],
  );
  // Not while cropping or placing guides, which show the whole uncropped image.
  const comparison = compareOn && !framing;
  const sideBySide = comparison && compareLayout === 'sideBySide';
  // Side by side, each image has half of the viewport.
  const pane = {
    width: sideBySide ? Math.max(0, Math.floor((size.width - COMPARE_GAP) / 2)) : size.width,
    height: size.height,
  };
  const { margin, frameWidth } = assessmentLayout(pane, assessment);
  // It follows the edited image's committed framing, not its look.
  const committedFraming = framingKey(committed);
  const compareParams = useMemo(
    () => (comparison && targetRecipe ? compareRecipe(targetRecipe, committed) : null),
    [comparison, targetRecipe, committedFraming], // eslint-disable-line react-hooks/exhaustive-deps
  );
  // Its renders are for this space: chosen in the status bar, or the screen moved to.
  const displaySpace = useDisplaySpace();
  // Switched on or off in the render time's panel: rendered again either way.
  const gpuOn = useGpuAllowed();
  const job = useMemo(() => {
    const inset = 2 * (margin + frameWidth);
    const width = Math.min(MAX_PREVIEW, Math.floor((pane.width - inset) * dpr));
    const height = Math.min(MAX_PREVIEW, Math.floor((pane.height - inset) * dpr));
    const scale = draft ? Math.min(1, Math.sqrt(DRAFT_PIXELS / Math.max(1, width * height))) : 1;
    const overlays = {
      display: clipping.display ? { mode: clipping.mode } : null,
      sensor: clipping.sensor,
      stripes: clipping.zebra ? STRIPE_PX * dpr * scale : 0,
      mask: comparing || framing ? null : (maskOverlay?.id ?? null),
      maskView: maskOverlay
        ? { part: maskOverlay.part, values: maskOverlay.values, index: maskOverlay.index }
        : undefined,
      toneCurve: comparing || framing ? null : toneOverlay,
      toneRange: comparing || framing ? null : rangeOverlay,
    };
    return { params: fitEffective, width, height, scale, overlays, scope: scopeRequest };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `denoisedRenders`, `fastShown`, `mapsReady`, `displaySpace`, `gpuOn`: render again once denoised, high-res or with depth, for another space, or with or without the GPU.
  }, [
    displaySpace,
    gpuOn,
    denoisedRenders,
    fastShown,
    mapsReady,
    fitEffective,
    pane.width,
    pane.height,
    dpr,
    draft,
    margin,
    frameWidth,
    clipping,
    scopeRequest,
    maskOverlay,
    toneOverlay,
    rangeOverlay,
    comparing,
    framing,
  ]);
  // The canvases, and how a frame's bitmaps get to them: in a layout effect when the
  // frame is committed (with its placement), straight away when it isn't
  // (`useRenderLoop`'s `present`: a frame placed as the shown one, mid-drag).
  const canvas = useRef<HTMLCanvasElement>(null);
  const scopeCanvas = useRef<HTMLCanvasElement>(null);
  const regionCanvas = useRef<HTMLCanvasElement>(null);
  const compareCanvas = useRef<HTMLCanvasElement>(null);
  const compareRegionCanvas = useRef<HTMLCanvasElement>(null);
  const scopeMode = useRef(scopes.mode);
  scopeMode.current = scopes.mode;
  const presentMain = (f: Frame) => {
    drawBitmap(canvas.current, f.image, f.space);
    const scope = f.scope;
    if (!scope || scope.image.width === 0) return;
    const c = scopeCanvas.current;
    // A scope of another mode (asked for before switching) is dropped.
    if (c && scope.mode === scopeMode.current) c.getContext('bitmaprenderer')!.transferFromImageBitmap(scope.image);
    else scope.image.close();
  };
  const {
    frame,
    error,
    pending,
    progress: frameProgress,
    ms: frameMs,
    engine: frameEngine,
  } = useRenderLoop(renderer, job, presentMain);
  // On the image's frame: again only when the geometry changes, not with every frame.
  const focus = useFocusView(
    showFocus ? focusMap : null,
    frame && {
      mapping: frame.mapping,
      width: frame.sourceWidth,
      height: frame.sourceHeight,
      key: `${mappingKey(frame.mapping)}/${frame.sourceWidth}/${frame.sourceHeight}`,
    },
  );
  // The compared image shows the edited image's mask or tone overlay too, painted from
  // its committed recipe (on release, so a drag doesn't render it each frame).
  const comparedOverlays = useMemo(() => {
    if (comparing || framing || !(maskOverlay || toneOverlay || rangeOverlay)) return null;
    return {
      mask: maskOverlay?.id ?? null,
      maskView: maskOverlay
        ? { part: maskOverlay.part, values: maskOverlay.values, index: maskOverlay.index }
        : undefined,
      toneCurve: toneOverlay,
      toneRange: rangeOverlay,
      recipe: committed,
    };
  }, [comparing, framing, maskOverlay, toneOverlay, rangeOverlay, committed]);
  // The compared image, at the same size, with the clipping indicators and those overlays.
  const compareJob = useMemo(
    () =>
      compareParams && {
        params: compareParams,
        width: job.width,
        height: job.height,
        scale: 1,
        overlays: {
          display: clipping.display ? { mode: clipping.mode } : null,
          sensor: clipping.sensor,
          stripes: clipping.zebra ? STRIPE_PX * dpr : 0,
          ...comparedOverlays,
        },
        compare: true,
      },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `denoisedRenders`, `fastShown`, `mapsReady`, `displaySpace`, `gpuOn`: render again once denoised, high-res or with depth, for another space, or with or without the GPU.
    [
      compareParams,
      job.width,
      job.height,
      clipping,
      dpr,
      denoisedRenders,
      fastShown,
      mapsReady,
      comparedOverlays,
      displaySpace,
      gpuOn,
    ],
  );
  const { frame: compareFrame, pending: comparePending } = useRenderLoop(renderer, compareJob, (f) =>
    drawBitmap(compareCanvas.current, f.image, f.space),
  );
  // The pins' places in the frame, where the worker reads them.
  // Every frame brings a new mapping object: the same one while it says the same, so
  // that a drag doesn't recompute and send them each frame.
  const mappingJson = frame ? JSON.stringify(frame.mapping) : null;
  const mapping = useMemo(() => frame?.mapping, [mappingJson]); // eslint-disable-line react-hooks/exhaustive-deps
  const pinPlaces = useMemo(
    () => (mapping && pins.length ? pins.map((p) => fromSensor(mapping, p[0], p[1]) as [number, number]) : NO_PLACES),
    [pins, mapping],
  );
  useEffect(() => backend.pins(pinPlaces), [backend, pinPlaces]);
  // Auto-tunes still pending when the photo is opened (the recipe a new image starts
  // with, or a preset or style applied from the library, before its preview was
  // rendered): run once the image is in. The automatic entry is amended; otherwise
  // they're a new entry.
  const tunedOnOpen = useRef(false);
  useEffect(() => {
    if (!frame || tunedOnOpen.current) return;
    tunedOnOpen.current = true;
    const { live, entries, end } = store.getState();
    if (!hasPendingAutoTune(live)) return;
    if (end === 1 && AUTO_RECIPE_LABELS.includes(entries[0]!.label)) void amendTuned(live);
    else void commitTuned(live, 'Auto-tune');
  });

  // The image is seen through a window: the viewport, or the inside of the ISO 12646
  // frame, which keeps its place and shape when zooming.
  const fitWidth = frame ? frame.fullWidth / dpr : 0;
  const fitHeight = frame ? frame.fullHeight / dpr : 0;
  // The compared image's window, its white frame included (assessment: centred in the pane).
  const compareWindowWidth = (assessment ? fitWidth : pane.width) + 2 * frameWidth;
  zoomLayout.current = frame && {
    windowWidth: assessment ? fitWidth : pane.width,
    windowHeight: assessment ? fitHeight : pane.height,
    fitWidth,
    fitHeight,
    fitScale: frame.fullWidth / frame.sourceWidth,
    sourceWidth: frame.sourceWidth,
    sourceHeight: frame.sourceHeight,
    dpr,
  };
  const layout = zoomLayout.current;
  /* eslint-disable react-hooks/exhaustive-deps -- by layout's value; `fastShown`, `mapsReady`, `displaySpace`, `gpuOn`: render again once high-res or with depth, for another space, or with or without the GPU. */
  const regionJob = useMemo(() => {
    const visible = layout && visibleRegion(layout, zoom);
    if (!zoom || !visible) return null;
    const { width, height, region } = visible;
    const scale = live ? Math.min(1, Math.sqrt(DRAFT_PIXELS / (region.width * region.height))) : 1;
    // Above 100 %, the render's pixels are shown enlarged.
    const enlarged = zoom.scale / visible.scale;
    const overlays = {
      display: clipping.display ? { mode: clipping.mode } : null,
      sensor: clipping.sensor,
      stripes: clipping.zebra ? Math.max(1, (STRIPE_PX * dpr * scale) / enlarged) : 0,
      mask: comparing || framing ? null : (maskOverlay?.id ?? null),
      maskView: maskOverlay
        ? { part: maskOverlay.part, values: maskOverlay.values, index: maskOverlay.index }
        : undefined,
      toneCurve: comparing || framing ? null : toneOverlay,
      toneRange: comparing || framing ? null : rangeOverlay,
    };
    return { params: effective, width, height, region, scale, overlays };
  }, [
    zoom,
    JSON.stringify(layout),
    effective,
    live,
    dpr,
    clipping,
    maskOverlay,
    toneOverlay,
    rangeOverlay,
    fastShown,
    mapsReady,
    displaySpace,
    gpuOn,
  ]);
  /* eslint-enable react-hooks/exhaustive-deps */
  const {
    frame: regionFrame,
    pending: regionPending,
    progress: regionProgress,
    ms: regionMs,
    engine: regionEngine,
  } = useRenderLoop(renderer, regionJob, (f) => drawBitmap(regionCanvas.current, f.image, f.space));
  const compareRegionJob = useMemo(() => {
    const visible = layout && visibleRegion(layout, zoom);
    if (!compareParams || !zoom || !visible) return null;
    const enlarged = zoom.scale / visible.scale;
    const { width, height, region } = visible;
    const overlays = {
      display: clipping.display ? { mode: clipping.mode } : null,
      sensor: clipping.sensor,
      stripes: clipping.zebra ? Math.max(1, (STRIPE_PX * dpr) / enlarged) : 0,
      ...comparedOverlays,
    };
    return { params: compareParams, width, height, region, scale: 1, overlays, compare: true };
  }, [zoom, JSON.stringify(layout), compareParams, dpr, clipping, comparedOverlays, fastShown, displaySpace, gpuOn]); // eslint-disable-line react-hooks/exhaustive-deps
  const { frame: compareRegionFrame, pending: compareRegionPending } = useRenderLoop(renderer, compareRegionJob, (f) =>
    drawBitmap(compareRegionCanvas.current, f.image, f.space),
  );
  // A frame of the same image (not of another crop, or of the unedited image).
  const sameImage = (f: Frame | null) =>
    !!f && !!frame && f.sourceWidth === frame.sourceWidth && f.sourceHeight === frame.sourceHeight;
  // A region left from an earlier zoom may show an older recipe: zooming in again waits
  // for a new one.
  const staleRegion = useRef<Frame | null>(null);
  const staleCompareRegion = useRef<Frame | null>(null);
  if (!zoom) {
    staleRegion.current = regionFrame;
    staleCompareRegion.current = compareRegionFrame;
  }
  const region = zoom && regionFrame !== staleRegion.current && sameImage(regionFrame) ? regionFrame!.placement : null;
  const compareRegion =
    zoom && compareRegionFrame !== staleCompareRegion.current && sameImage(compareRegionFrame)
      ? compareRegionFrame!.placement
      : null;
  // Until it's rendered again, a compared image framed differently (the crop changed) is hidden.
  const compareShown = comparison && sameImage(compareFrame);

  // The bitmaps go to their canvas before the browser paints, together with the
  // placement they come with: otherwise the old one shows a frame at the new place.
  useLayoutEffect(() => {
    if (frame) presentMain(frame);
  }, [frame]);
  useLayoutEffect(() => {
    if (regionFrame) drawBitmap(regionCanvas.current, regionFrame.image, regionFrame.space);
  }, [regionFrame]);
  useLayoutEffect(() => {
    if (compareFrame) drawBitmap(compareCanvas.current, compareFrame.image, compareFrame.space);
  }, [compareFrame]);
  useLayoutEffect(() => {
    if (compareRegionFrame) drawBitmap(compareRegionCanvas.current, compareRegionFrame.image, compareRegionFrame.space);
  }, [compareRegionFrame]);

  // ── History ──
  // Dropping undone entries (by editing from an earlier point) or compressing can be
  // undone from a toast, until the next history change.
  const undoToast = useRef(false);
  const dismissUndo = () => {
    if (undoToast.current) toaster.dismiss(UNDO_TOAST);
    undoToast.current = false;
  };
  const offerUndo = (title: string, snapshot: HistorySnapshot) => {
    undoToast.current = true;
    toaster.create({
      id: UNDO_TOAST,
      type: 'info',
      title,
      action: { label: 'Undo', onClick: () => store.restore(snapshot) },
      onStatusChange: ({ status }) => status === 'unmounted' && (undoToast.current = false),
    });
  };
  const commit = (p?: EditParams, label?: string) => {
    if (p && hasPendingAutoTune(p)) return void commitTuned(p, label);
    commitNow(p, label);
  };
  /**
   * Commit `p` once the auto-tunes a preset or style asked for (roadmap 8.7) have run on
   * it, as one entry. If they fail, it's committed with its values as they are.
   */
  const commitTuned = (p: EditParams, label?: string) => tuned(p, (r) => commitNow(r, label));
  /** The automatic entry (`p`, current), its auto-tunes run, unless something else was committed meanwhile. */
  const amendTuned = (p: EditParams) =>
    tuned(p, (r) => {
      if (store.committed === p) store.amend(r);
    });
  const tuned = async (p: EditParams, done: (resolved: EditParams) => void) => {
    setAutoTuning('auto');
    try {
      done(await resolveAutoTunes(p, backendMeasures(backend)));
    } catch (err) {
      done(clearAutoTunes(p));
      toaster.create({
        type: 'error',
        title: 'Auto-tune failed',
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setAutoTuning(null);
    }
  };
  const commitNow = (p?: EditParams, label?: string) => {
    const snapshot = store.snapshot();
    const dropped = store.commit(p, undefined, label);
    if (store.snapshot().entries === snapshot.entries) return;
    dismissUndo();
    if (dropped) offerUndo(`Dropped ${dropped} undone history ${dropped === 1 ? 'entry' : 'entries'}`, snapshot);
  };
  const goto = (seq: number) => {
    dismissUndo();
    setCropDraft(null);
    setGuides(null);
    store.goto(seq);
  };
  const compress = () => {
    dismissUndo();
    setCropDraft(null);
    setGuides(null);
    const snapshot = store.snapshot();
    store.compress();
    offerUndo('History compressed', snapshot);
  };
  /**
   * Start again as a new import does: the original, then the automatic recipe (its
   * auto-tunes run), every other entry dropped. Asked first; a toast can undo it.
   */
  const resetHistory = () => {
    dismissUndo();
    setCropDraft(null);
    setGuides(null);
    if (!metadata) return;
    const snapshot = store.snapshot();
    const recipe = defaultRecipeFor(metadata);
    store.restore({ entries: [{ label: AUTO_RECIPE_LABEL, recipe, createdAt: new Date().toISOString() }], end: 1 });
    if (hasPendingAutoTune(recipe)) void amendTuned(recipe);
    offerUndo('History reset', snapshot);
  };
  const [historyOpen, toggleHistory] = useHistoryOpen();
  /** Where the path tool's bar goes, below the image. */
  const [pathBar, setPathBar] = useState<HTMLDivElement | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const onSelectEntry = useStableCallback(goto);
  const onCompress = useStableCallback(compress);
  const onReset = useStableCallback(() => setConfirmReset(true));
  const onUndo = useStableCallback(() => goto(history.end - 1));
  const onRedo = useStableCallback(() => goto(history.end + 1));
  const canUndo = history.end > 0;
  const canRedo = history.end < history.entries.length;
  // The phone header's undo and redo: a new object only when one of them turns on or off.
  const phoneUndo = useMemo(() => ({ canUndo, canRedo, onUndo, onRedo }), [canUndo, canRedo, onUndo, onRedo]);

  // ── Crop ──
  const frameAspect = frame ? frame.fullWidth / frame.fullHeight : 1;
  // Phones: the image's place up to half the screen, less when the image's shape leaves
  // room (a landscape photo held upright): the controls get the rest.
  const [grid, gridSize] = useElementSize<HTMLDivElement>();
  const [header, headerSize] = useElementSize<HTMLDivElement>();
  // The styles' and Compare's menus, opened from the header's (`DetachedMenu`), under it.
  const [phoneMenu, setPhoneMenu] = useState<PhoneMenu | null>(null);
  const detachedMenu = (menu: PhoneMenu): DetachedMenu => ({
    open: phoneMenu === menu,
    onClose: () => setPhoneMenu(null),
    anchor: () => header.current?.getBoundingClientRect() ?? null,
  });
  const phoneTracks = phoneImageTracks(
    phone,
    frame && frameAspect,
    gridSize,
    headerSize.height,
    sideBySide,
    2 * (margin + frameWidth),
  );
  const geometry = findModule(params, 'geometry')?.params;
  // The photo's, before the correction and auto-crop: what "Original" crops to.
  const originalAspect =
    metadata?.width && metadata.height
      ? (geometry?.rotation ?? 0) % 2
        ? metadata.height / metadata.width
        : metadata.width / metadata.height
      : frameAspect;
  const crop = geometry?.crop ?? FULL_CROP;
  // Until one is picked, "Original" in the crop's orientation (the photo's when uncropped),
  // unless the photo already has a crop of another shape: free-form then, so editing it
  // doesn't snap it.
  const cropRatio = (crop.width * frameAspect) / crop.height;
  const defaultAspect = !isCropped(crop)
    ? originalAspect < 1
      ? 'portrait'
      : 'landscape'
    : Math.abs(Math.abs(Math.log(cropRatio)) - Math.abs(Math.log(originalAspect))) < 0.005
      ? cropRatio < 1
        ? 'portrait'
        : 'landscape'
      : 'free';
  const aspect = useMemo(
    () =>
      pickedAspect ??
      (defaultAspect === 'free'
        ? FREE_ASPECT
        : { preset: 'original', custom: '', flipped: defaultAspect === 'portrait' }),
    [pickedAspect, defaultAspect],
  );
  const startCrop = () => {
    if (cropDraft) return applyCrop();
    if (guides) applyGuides();
    setCropDraft(crop);
  };
  const applyCrop = () => {
    if (!cropDraft) return;
    commit(updateModule(params, 'geometry', { enabled: true, params: { crop: cropDraft } }));
    setCropDraft(null);
  };
  /** Switch to `next`, fitting the crop (from `rect`, or the current one) to it. */
  const setCropAspect = (next: CropAspect, rect?: CropRect) => {
    setAspect(next);
    const ratio = aspectRatio(next, originalAspect);
    const base = rect ?? cropDraft;
    if (base) setCropDraft(constrainAspect(base, ratio, frameAspect));
    else if (ratio) setCropDraft(constrainAspect(crop, ratio, frameAspect));
  };
  // A preset keeps the crop's orientation, "Original" takes the photo's; a typed ratio is
  // taken as written.
  const changeAspect = (preset: string) =>
    setCropAspect({
      ...aspect,
      preset,
      flipped:
        preset === 'original' ? originalAspect < 1 : preset !== 'custom' && isPortrait(cropDraft ?? crop, frameAspect),
    });
  const changeCustomAspect = (custom: string) => setCropAspect({ preset: 'custom', custom, flipped: false });
  const flipAspect = () =>
    setCropAspect({ ...aspect, flipped: !aspect.flipped }, flipCrop(cropDraft ?? crop, frameAspect));

  // ── Perspective ──
  const detectGuides = async () => {
    setDetectingLines(true);
    try {
      const lines = await backend.detectLines(
        params,
        Math.min(job.width, GUIDES_MAX),
        Math.min(job.height, GUIDES_MAX),
      );
      // Unless the guides were closed meanwhile.
      setGuides((g) => g && lines);
      if (!lines.length)
        toaster.create({ type: 'info', title: 'No straight lines found', description: 'Draw some on the image.' });
    } catch (err) {
      toaster.create({
        type: 'error',
        title: 'Line detection failed',
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setDetectingLines(false);
    }
  };
  const startGuides = () => {
    if (guides) return applyGuides();
    if (cropDraft) applyCrop();
    setGuides([]);
    setGuideFit(null);
    void detectGuides();
  };
  /** Commit the fitted correction, if any, and close the guides. */
  const applyGuides = () => {
    if (store.getState().live !== committed) commit(undefined, 'Perspective');
    setGuides(null);
  };
  const cancelGuides = () => {
    if (store.getState().live !== committed) store.setLive(committed);
    setGuides(null);
  };
  /**
   * Fit the correction to the selected guides (`lines`, or those being edited, or else
   * the detected ones). While guides are edited, it's a live change, applied with them;
   * otherwise it's committed.
   */
  const fitPerspective = async (mode: PerspectiveFit, lines = guides) => {
    setFittingPerspective(mode);
    try {
      const source =
        lines ?? (await backend.detectLines(params, Math.min(job.width, GUIDES_MAX), Math.min(job.height, GUIDES_MAX)));
      const fit = await backend.fitPerspective(
        params,
        source.filter((l) => l.selected),
        mode,
      );
      if (!fit) {
        const kind = mode === 'both' ? 'vertical or horizontal' : mode;
        throw new Error(
          lines
            ? `It needs ${kind} guides: select or draw some.`
            : `No ${kind} lines were found in the photo: draw guides with Geometry's Guides.`,
        );
      }
      const round = (v: number, k: number) => Math.round(v * k) / k;
      const correction = {
        angle: round(fit.angle, 100),
        vertical: round(fit.vertical, 100),
        horizontal: round(fit.horizontal, 100),
        shear: round(fit.shear, 1000),
      };
      // The recipe may have changed while fitting.
      const next = updateModule(store.getState().live, 'geometry', { enabled: true, params: correction });
      if (lines) {
        store.setLive(next);
        setGuideFit(mode);
      } else commit(next, `Perspective (${mode})`);
    } catch (err) {
      toaster.create({
        type: 'error',
        title: 'Perspective fit failed',
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setFittingPerspective(null);
    }
  };
  const changeGuides = (lines: GuideLine[]) => {
    setGuides(lines);
    if (guideFit) void fitPerspective(guideFit, lines);
  };
  const selectGuides = (selected: boolean) => guides && changeGuides(guides.map((l) => ({ ...l, selected })));

  // ── Actions ──
  const exportSetup = useExportSetup();
  const exportPhoto = async (settings: ExportSettings) => {
    if (!exportInfo) return;
    setExporting(true);
    exportSetup.remember(settings);
    try {
      // Exports are of the high-res file, never the fast copy (roadmap 10.4).
      if (fast?.shown) await fast.highRes();
      const format = EXPORT_FORMATS.find((f) => f.value === settings.format)!;
      const blob = await backend.export(params, exportOptions(settings), exportInfo.metadata);
      saveBlob(blob, exportFilename(settings.filename, exportInfo.filename, format.extension));
    } catch (err) {
      toaster.create({
        type: 'error',
        title: 'Export failed',
        description:
          err instanceof PipelineCrash
            ? 'The export ran out of memory. The photo is opened again, with your edits; a smaller size may fit.'
            : err instanceof Error
              ? err.message
              : undefined,
      });
    } finally {
      setExporting(false);
    }
  };

  const [exportOpen, setExportOpen] = useState(false);
  const [sourceWidth, sourceHeight] = [frame?.sourceWidth, frame?.sourceHeight];
  const exportImageSize = useMemo(
    () =>
      sourceWidth !== undefined && sourceHeight !== undefined ? { width: sourceWidth, height: sourceHeight } : null,
    [sourceWidth, sourceHeight],
  );
  const openExport = useStableCallback(() => setExportOpen(true));
  const closeExport = useStableCallback(() => setExportOpen(false));
  const onExport = useStableCallback((settings: ExportSettings, where: { server: boolean }) => {
    if (!where.server || !serverExport) return void exportPhoto(settings);
    exportSetup.remember(settings);
    // The server renders the saved history: what's shown, once the last change is in.
    autosave.whenSaved().then(
      () => serverExport(settings),
      (err: unknown) =>
        toaster.create({
          type: 'error',
          title: 'Export failed',
          description: err instanceof Error ? err.message : undefined,
        }),
    );
  });

  // Filmic auto-tune, measured on the image with the current crop: the default range
  // widened to the scene's, or with `fit` the scene's alone ("Max range").
  const autoTuneFilmic = async (fit = false) => {
    setAutoTuning(fit ? 'max' : 'auto');
    try {
      // At a fixed size, like the auto-tunes of presets (`autoTune.ts`): the result
      // doesn't depend on the zoom or the window.
      const result = await backend.autoTuneFilmic(params, AUTO_TUNE_SIZE, AUTO_TUNE_SIZE, fit);
      if (!result) throw new Error('Nothing to measure');
      commit(
        updateModule(params, 'filmic', {
          params: {
            whiteExposure: roundFilmicExposure(result.white),
            blackExposure: roundFilmicExposure(result.black),
          },
        }),
      );
    } catch (err) {
      toaster.create({
        type: 'error',
        title: 'Auto-tune failed',
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setAutoTuning(null);
    }
  };

  // Every auto-tune at once (A): each enabled filmic and tone curve instance, in pipeline
  // order (`resolveAutoTunes`), as one history entry.
  const autoTuneAll = () => {
    if (autoTuning || fittingTone) return;
    const p = {
      ...params,
      modules: params.modules.map((m) =>
        m.enabled && AUTO_TUNE_KINDS.includes(m.kind) ? { ...m, autoTune: true as const } : m,
      ),
    };
    if (hasPendingAutoTune(p)) void commitTuned(p, 'Auto-tune');
  };

  // Colour calibration's illuminant detection, measured on the full-size preview.
  const detectIlluminant = async (id: string, method: IlluminantDetection) => {
    setDetecting(id);
    try {
      const xy = await backend.detectIlluminant(params, id, method, job.width, job.height);
      if (!xy) throw new Error('Nothing to measure');
      commit(updateInstance(params, 'colorCalibration', id, { enabled: true, params: illuminantFromXy(xy) }));
    } catch (err) {
      toaster.create({
        type: 'error',
        title: 'Detection failed',
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setDetecting(null);
    }
  };

  // Picking from the image (`PickOverlay`): a mask's range, calibration's light from a
  // neutral area (both read on what's shown, the worker's `pick`), or a control colour of
  // colour primaries (placed as its auto-tune places it). Colour primaries may not be
  // there yet: the pick adds it.
  const [picking, setPicking] = useState(false);
  const pickFromImage = async (tool: PickTool, area: PickArea, extend: boolean) => {
    const p = params;
    const instance =
      p.modules.find((m) => m.id === tool.id) ??
      (tool.kind === 'controlColor' ? findModule(updateModule(p, 'colorPrimaries', {}), 'colorPrimaries') : undefined);
    if (!instance || picking) return;
    const title = instanceTitle(p, instance);
    setPicking(true);
    try {
      if (tool.kind === 'controlColor') {
        if (instance.kind !== 'colorPrimaries' || !mapping) return;
        const colors = (instance.params as ModuleParams['colorPrimaries']).colors;
        if (colors.length >= MAX_CONTROL_COLORS) throw new Error(`${MAX_CONTROL_COLORS} colors at most`);
        // The area as a box of the sensor, where it stays whatever the framing.
        const corners = [
          [area[0], area[1]],
          [area[2], area[1]],
          [area[0], area[3]],
          [area[2], area[3]],
        ].map(([u, v]) => toSensor(mapping, u!, v!));
        const xs = corners.map((c) => c[0]);
        const ys = corners.map((c) => c[1]);
        const added = {
          ...controlColor(0),
          area: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] as [
            number,
            number,
            number,
            number,
          ],
        };
        const next = updateInstance(p, 'colorPrimaries', tool.id, {
          enabled: true,
          params: { colors: [...colors, added] },
        });
        // Placed as its auto-tune places it again (A): the same measure.
        const at = (await backendMeasures(backend).colorPositions(next, tool.id)).at(-1);
        if (at == null) throw new Error('No color to read there');
        const resolved = updateInstance(next, 'colorPrimaries', tool.id, {
          params: { colors: [...colors, { ...added, position: roundPosition(at) }] },
        });
        commit(resolved, `${title}: color picked from the image`);
        setShapeUi((u) => (u.pick === tool ? { ...u, pick: null } : u));
        return;
      }
      if (tool.kind === 'neutral') {
        const xy = await backend.pickNeutral(p, tool.id, area, job.width, job.height);
        if (!xy) throw new Error('Nothing to measure there');
        commit(
          updateInstance(p, 'colorCalibration', tool.id, { enabled: true, params: illuminantFromXy(xy) }),
          `${title}: illuminant picked from the image`,
        );
        // One neutral area is the answer: the tool goes off.
        setShapeUi((u) => (u.pick === tool ? { ...u, pick: null } : u));
        return;
      }
      const part = instance.mask?.parts[tool.index];
      if (!part || !isRangeKind(part.kind) || !('range' in part)) throw new Error('That range is gone');
      const key = part.kind;
      const values = await backend.pickMaskValues(p, tool.id, area, job.width, job.height);
      const picked = values ? pickedRange(key, values, part.range, extend) : { error: 'Nothing to measure there' };
      if ('error' in picked) throw new Error(picked.error);
      const label = RANGES[key].label.toLowerCase();
      commit(
        updateMaskPart(p, instance.kind, tool.id, tool.index, { range: picked.range }),
        `${title}: mask ${label} ${extend ? 'widened' : 'picked'} from the image`,
      );
      // Where the range applies, unless something else of the mask is shown.
      setShapeUi((u) =>
        u.maskOverlay ? u : { ...u, maskOverlay: { id: tool.id, part: key, index: tool.index, values: false } },
      );
    } catch (err) {
      toaster.create({
        type: 'error',
        title: 'Nothing picked',
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setPicking(false);
    }
  };
  const onPickArea = useStableCallback((area: PickArea, extend: boolean) => {
    if (pickTool) void pickFromImage(pickTool, area, extend);
  });

  // Tone curves show what they read on their input. It's measured again (on the
  // full-size preview, like the detections above) once commits settle, for each enabled
  // instance whose input may have changed: the modules before it, the shapes, what it
  // reads and the size. The worker renders one thing at a time, so not while dragging.
  const toneKeys = useMemo(
    () =>
      committed.modules.flatMap((m, i) =>
        m.kind === 'toneCurve' && m.enabled
          ? [
              [
                m.id,
                JSON.stringify([
                  committed.modules.slice(0, i),
                  committed.shapes,
                  m.params.channels,
                  m.params.preserveColors,
                  // Preserving detail, it reads its mask.
                  m.params.preserveDetail,
                  m.params.smoothing,
                  m.params.edgeRefinement,
                  job.width,
                  job.height,
                ]),
              ] as const,
            ]
          : [],
      ),
    [committed, job.width, job.height],
  );
  const toneMeasured = useRef(new Map<string, string>());
  useEffect(() => {
    if (live) return;
    const stale = toneKeys.filter(([id, key]) => toneMeasured.current.get(id) !== key);
    if (!stale.length) return;
    const timer = setTimeout(async () => {
      for (const [id, key] of stale) {
        toneMeasured.current.set(id, key);
        const input = await backend.toneCurveInput(committed, id, job.width, job.height).catch(() => null);
        setToneInputs(({ [id]: _, ...rest }) => (input ? { ...rest, [id]: input } : rest));
      }
    }, TONE_MEASURE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [toneKeys, live]); // eslint-disable-line react-hooks/exhaustive-deps

  // Fit tone curve instance `id`'s nodes to its input (adding the instance if needed).
  const fitToneCurve = async (id: string) => {
    setFittingTone(id);
    try {
      const recipe = updateInstance(params, 'toneCurve', id, { enabled: true });
      // At a fixed size, like the auto-tunes of presets (`autoTune.ts`).
      const input = await backend.toneCurveInput(recipe, id, AUTO_TUNE_SIZE, AUTO_TUNE_SIZE);
      if (!input) throw new Error('Nothing to measure');
      setToneInputs((t) => ({ ...t, [id]: input }));
      const range = input.fit.map(roundToneRange);
      commit(updateInstance(recipe, 'toneCurve', id, { params: { range } }));
    } catch (err) {
      toaster.create({
        type: 'error',
        title: 'Fitting failed',
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setFittingTone(null);
    }
  };

  // ── Multiple exposure ──
  const missingExposures = useMissingExposures(backend, params);
  const onChooseExposure = useStableCallback(
    (current: PhotoRef | null): Promise<PhotoRef | null> => chooseExposure?.(current) ?? Promise.resolve(null),
  );

  // ── LUTs ──
  const { luts, missingLuts, onAddLut, onRemoveLut } = useLutEditing(backend);

  // ── Presets and styles ──
  const presets = usePresetLibrary();
  // Menu thumbnails of presets and styles, by recipe.
  const thumbnails = useThumbnailCache(backend);
  const [creatingStyle, setCreatingStyle] = useState(false);
  // The highlighted style is shown on the image, like module presets.
  const stylePreview = useRecipePreview(
    () => store.getState().live,
    (p) => store.setLive(p),
  );
  const onPreviewStyle = useStableCallback((style: Style | 'paste' | null, appendAll: boolean) => {
    if (style !== 'paste')
      return stylePreview.preview(style && ((p) => forPhoto(applyStyle(p, style.payload, appendAll), metadata)));
    const clip = readClipboard();
    stylePreview.preview(clip && ((p) => forPhoto(pasteEdit(clip, appendAll).apply(p), metadata)));
  });
  const onApplyStyle = useStableCallback((style: Style, appendAll: boolean) => {
    setCropDraft(null);
    setGuides(null);
    const before = stylePreview.end();
    commit(
      forPhoto(applyStyle(before, style.payload, appendAll), metadata),
      `Style: ${style.name}${appendAll ? ' (appended)' : ''}`,
    );
  });
  const onStyleRecipe = useStableCallback((style: Style) =>
    forPhoto(applyStyle(stylePreview.before(), style.payload, false), metadata),
  );
  const onCreateStyle = useStableCallback(() => setCreatingStyle(true));

  // ── Presets and styles in the spotlight (roadmap 2.6): previewed like the styles menu's ──
  const spotlightApplies = useMemo<SpotlightApplies>(
    () => ({
      presets: Object.fromEntries(
        PRESET_KINDS.map((k) => [k, (presets.modulePresets[k] ?? []).map(({ id, name }) => ({ id, name }))]),
      ),
      // As the styles menu: with an account.
      styles: presets.save ? presets.styles.map(({ id, name }) => ({ id, name })) : [],
    }),
    [presets.modulePresets, presets.styles, presets.save],
  );
  /** What `pick` makes of `p`: the recipe, the history's label, and the instance a preset went to. */
  const withPick = (p: EditParams, pick: SpotlightPick, more: boolean): [EditParams, string, string?] | null => {
    if (pick.type === 'style') {
      const style = presets.styles.find((s) => s.id === pick.id);
      return style
        ? [forPhoto(applyStyle(p, style.payload, more), metadata), `Style: ${style.name}${more ? ' (appended)' : ''}`]
        : null;
    }
    const preset = presets.modulePresets[pick.kind]?.find((x) => x.id === pick.id);
    if (!preset) return null;
    const m = p.modules.find((x) => x.id === pick.instance);
    // As the preset menu's Shift: onto a new instance, when the kind takes more.
    const asNew = more && !!m && !SINGLE_INSTANCE_KINDS.includes(pick.kind);
    const [next, target] = presetTarget(p, pick.kind, pick.instance, asNew);
    const title = m ? instanceTitle(p, m) : MODULE_TITLES[pick.kind];
    return [
      applyModulePreset(next, pick.kind, target, preset.payload),
      `${title}: preset ${preset.name}${asNew ? ' (new instance)' : ''}`,
      target,
    ];
  };
  // Nothing to preview on until the first render: a pick then is applied to it.
  const onSpotlightPreview = useStableCallback((pick: SpotlightPick | null) => {
    if (begun) stylePreview.preview(pick && ((p) => withPick(p, pick, false)?.[0] ?? p));
  });
  /** Apply a spotlight pick; the promise is there while its auto-tunes run. */
  const applySpotlightPick = useStableCallback((pick: SpotlightPick, more: boolean): Promise<void> | undefined => {
    const made = withPick(stylePreview.end(), pick, more);
    if (!made) return;
    if (pick.type === 'style') {
      setCropDraft(null);
      setGuides(null);
    }
    // As `commit`, its auto-tunes awaited.
    let committed: Promise<void> | undefined;
    if (hasPendingAutoTune(made[0])) committed = commitTuned(made[0], made[1]);
    else commitNow(made[0], made[1]);
    // A preset's module is scrolled to, once the spotlight has put the panel back.
    const target = made[2];
    if (target) requestAnimationFrame(() => scrollToInstance(target));
    return committed;
  });
  // Before the first render, a pick waits for it (`queuedApply`).
  const onSpotlightApply = useStableCallback((pick: SpotlightPick, more: boolean) => {
    if (begun) void applySpotlightPick(pick, more);
    else queuedApply.current = { pick, more };
  });
  // Closed on anything, or on nothing: the recipe from before the previews (an applied one is committed).
  const onSpotlightClose = useStableCallback((result: SpotlightResult | null) => {
    stylePreview.end();
    spotlight.onClose(result);
  });

  // ── Copy and paste (roadmap 8.6) ──
  const clipboard = useClipboard();
  const [copying, setCopying] = useState(false);

  // ── Speed edit (roadmap 2.6): a key held or tapped, and the mouse drives its slider ──
  /** The instance speed edit drives, shown on its slider's tabs and unfolded (`ModulePanel`'s `reveal`). */
  const [speedReveal, setSpeedReveal] = useState<{ id: string; view?: Record<string, string>; seq: number } | null>(
    null,
  );
  const speedContext = (): SpeedContext => ({
    original,
    asShotIlluminant: metadata?.asShotIlluminant ?? null,
    imageFormat: metadata?.imageFormat ?? null,
  });
  /** Its slider takes the focus once the panel shows it, so it's where it is in the panel. */
  const focusSpeedControl = (g: SpeedGesture, frames = 10) => {
    const block = spotlight.aside.current?.querySelector(`[data-instance="${CSS.escape(g.id)}"]`);
    const { label, nth = 0 } = g.target.control;
    const found = block && findTarget(block, { control: { kind: 'slider', label, nth } });
    // Not yet laid out: its module unfolds, or shows its tab, on the next render.
    if (!found || found.kind !== 'slider' || !found.outline.getClientRects().length) {
      if (frames > 0) requestAnimationFrame(() => focusSpeedControl(g, frames - 1));
      return;
    }
    found.focus.focus({ preventScroll: true });
    const box = spotlight.aside.current;
    if (!box) return;
    // Clear of what covers the panel: its block's header, sticky at the top, and the mode
    // bar over the bottom (wide; on phones it has a place of its own).
    const clearBy = () => {
      const header = block.querySelector<HTMLElement>('[data-module-header]')?.offsetHeight ?? 0;
      const bar = phone ? 0 : (columnBar.current?.offsetHeight ?? 0);
      const panel = box.getBoundingClientRect();
      const r = found.outline.getBoundingClientRect();
      const [top, bottom] = [panel.top + header + SPEED_SCROLL_MARGIN, panel.bottom - bar - SPEED_SCROLL_MARGIN];
      return r.top < top ? r.top - top : r.bottom > bottom ? r.bottom - bottom : 0;
    };
    const by = clearBy();
    if (!by) return;
    // What's above it may still change height while it scrolls (the bar showing, a
    // module's graph laid out): once there, measured again.
    box.addEventListener(
      'scrollend',
      () => {
        const again = clearBy();
        if (again) box.scrollBy({ top: again, behavior: 'smooth' });
      },
      { once: true },
    );
    box.scrollBy({ top: by, behavior: 'smooth' });
  };
  const speed = useSpeedEdit({
    enabled: ready && !exportOpen && !copying && !spotlight.open,
    live: () => store.getState().live,
    context: speedContext,
    onChange: (p) => store.setLive(p),
    onCommit: (p) => commit(p),
    onAutoTune: () => autoTuneAll(),
    onStart: (g) => {
      setSpeedReveal((r) => ({ id: g.id, view: g.target.control.view, seq: (r?.seq ?? 0) + 1 }));
      requestAnimationFrame(() => focusSpeedControl(g));
    },
    onRefused: (name, why) =>
      toaster.create({ id: 'speed-edit', type: 'error', title: `Speed edit can’t drive ${name}`, description: why }),
  });
  const copy = (selection: StyleSelection) => {
    const n = copyEdits(store.getState().live, selection, sourceName(filename));
    toaster.create({ type: 'info', title: n === 1 ? 'Copied 1 module' : `Copied ${n} modules`, duration: 2500 });
  };
  /** Copy what was picked last time (Ctrl+C). */
  const copyLast = () => copy(lastSelection(store.getState().live));
  const onCopyPicked = useStableCallback((selection: StyleSelection) => {
    rememberPick(store.getState().live, selection);
    copy(selection);
  });
  const onOpenCopy = useStableCallback(() => setCopying(true));
  const onPaste = useStableCallback((appendAll: boolean) => {
    const clip = readClipboard();
    if (!clip) {
      toaster.create({
        type: 'info',
        title: 'Nothing copied yet',
        description: `Copy settings with ${commandLabel('Ctrl+C')}`,
        duration: 2500,
      });
      return;
    }
    setCropDraft(null);
    setGuides(null);
    const edit = pasteEdit(clip, appendAll);
    commit(forPhoto(edit.apply(stylePreview.end()), metadata), edit.label);
  });

  const stylesNode = useMemo(
    () =>
      presets.save && (
        <StyleMenu
          styles={presets.styles}
          paste={clipboard?.source ?? null}
          onApply={onApplyStyle}
          onPreview={onPreviewStyle}
          onEndPreview={stylePreview.end}
          recipeFor={onStyleRecipe}
          onCreate={onCreateStyle}
          onRename={presets.rename}
          onDelete={presets.remove}
          onCopy={onOpenCopy}
          onPaste={onPaste}
          detached={phone ? detachedMenu('styles') : undefined}
        />
      ),
    [presets.styles, !!presets.save, clipboard?.source, phone, phoneMenu], // eslint-disable-line react-hooks/exhaustive-deps
  );

  // The module panel is memoised: its handlers must keep their identity.
  const onLiveChange = useStableCallback((p: EditParams) => store.setLive(p));
  const onPanelCommit = useStableCallback(commit);
  const onAspectChange = useStableCallback(changeAspect);
  const onCustomAspectChange = useStableCallback(changeCustomAspect);
  const onFlipAspect = useStableCallback(flipAspect);
  const onStartCrop = useStableCallback(startCrop);
  const onStartGuides = useStableCallback(startGuides);
  const onFitPerspective = useStableCallback((mode: PerspectiveFit) => void fitPerspective(mode));
  const onGuidesChange = useStableCallback(changeGuides);
  const onAutoTuneFilmic = useStableCallback((fit?: boolean) => void autoTuneFilmic(fit));
  const onDetectIlluminant = useStableCallback(
    (id: string, method: IlluminantDetection) => void detectIlluminant(id, method),
  );
  const onFitToneCurve = useStableCallback((id: string) => void fitToneCurve(id));
  const onToneView = useStableCallback((view: ToneCurveView | null) => {
    setToneView(view);
    if (view) setRangeView(null);
    if (view && shapeUi.maskOverlay) setShapeUi((u) => ({ ...u, maskOverlay: null }));
  });
  const onRangeView = useStableCallback((view: ToneRangeView | null) => {
    setRangeView(view);
    if (view) setToneView(null);
    if (view && shapeUi.maskOverlay) setShapeUi((u) => ({ ...u, maskOverlay: null }));
  });
  const onShapeUi = useStableCallback((patch: Partial<ShapeUi>) => setShapeUi((u) => ({ ...u, ...patch })));
  // Shapes are drawn on the edited image alone: a drawing tool picked while comparing
  // turns the comparison off, and comparing leaves the tool (a path drawn is kept).
  const drawingShapes = shapeUi.editing && shapeUi.tool !== 'select';
  const wasDrawing = useRef(drawingShapes);
  const wasComparing = useRef(compareOn);
  useEffect(() => {
    if (compareOn && drawingShapes) {
      if (!wasDrawing.current) setCompareOn(false);
      else if (!wasComparing.current) setShapeUi((u) => ({ ...u, tool: 'select' }));
    }
    wasDrawing.current = drawingShapes;
    wasComparing.current = compareOn;
  }, [compareOn, drawingShapes]);
  const onShapeCommit = useStableCallback((p: EditParams, label: string) => commit(p, label));
  // Shapes are drawn over the image, unless it shows something else (crop, before).
  // The pipette's clicks pin samples: shapes aren't edited meanwhile.
  const pinning = pipette && !framing && !comparing;
  // Picking from the image, while its instance is there (and, for a range, its mask).
  const pick = shapeUi.pick;
  const pickTool =
    pick &&
    (pick.kind === 'controlColor' ||
      params.modules.some(
        (m) =>
          m.id === pick.id &&
          (pick.kind === 'neutral' || (pick.kind === 'maskRange' && !!m.mask?.parts[pick.index]) || m.mask),
      ))
      ? pick
      : null;
  const pickOn = !!pickTool && !framing && !comparing;
  // Modes that take the image's clicks (crop, guides, a drawing tool, picking, the pins'
  // pipette) are one at a time: entering one leaves the others, keeping what they did (a
  // crop or guides applied, a path closed: the shape overlay stays mounted for that).
  const modes = {
    crop: cropDraft !== null,
    guides: guides !== null,
    draw: drawingShapes,
    pick: !!pick,
    pipette,
    speed: speed.state !== null,
  };
  const wasModes = useRef(modes);
  useEffect(() => {
    const was = wasModes.current;
    wasModes.current = modes;
    const entered = MODES.filter((m) => modes[m] && !was[m]);
    if (!entered.length) return;
    const leave = (m: Mode) => modes[m] && !entered.includes(m);
    if (leave('crop')) applyCrop();
    if (leave('guides')) applyGuides();
    if (leave('draw')) setShapeUi((u) => ({ ...u, tool: 'select' }));
    if (leave('pick')) setShapeUi((u) => ({ ...u, pick: null }));
    if (leave('pipette')) setPipette(false);
    if (leave('speed')) speed.commit();
  }, [modes.crop, modes.guides, modes.draw, modes.pick, modes.pipette, modes.speed]); // eslint-disable-line react-hooks/exhaustive-deps
  const showShapes = shapeUi.editing && !framing && !comparing && !pipette && !pickOn;
  // A click (not a drag) on the image pins a sample there, or removes the pin under it.
  // On the zoom window: zoomed in, a press is a pan's start, which takes the pointer, and
  // its click then goes to the window rather than through the image.
  useEffect(() => {
    const win = zoomWindow.current;
    const el = stage.current;
    if (!win || !el || !pinning || !mapping) return;
    let down: [number, number] | null = null;
    const press = (e: PointerEvent) => void (down = [e.clientX, e.clientY]);
    const click = (e: MouseEvent) => {
      if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4) return;
      const r = el.getBoundingClientRect();
      const [u, v] = [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
      if (u < 0 || u >= 1 || v < 0 || v >= 1) return;
      const hit = pinPlaces.findIndex(([pu, pv]) => Math.hypot((pu - u) * r.width, (pv - v) * r.height) < 9);
      setPins((ps) =>
        hit >= 0 ? ps.filter((_, i) => i !== hit) : ps.length < MAX_PINS ? [...ps, toSensor(mapping, u, v)] : ps,
      );
    };
    win.addEventListener('pointerdown', press, true);
    win.addEventListener('click', click, true);
    return () => {
      win.removeEventListener('pointerdown', press, true);
      win.removeEventListener('click', click, true);
    };
  }, [pinning, mapping, pinPlaces]);

  // Keyboard shortcuts.
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      // An open menu or dialog closes on Esc (in the capture phase): that's all this press does.
      if (e.key === 'Escape' && e.defaultPrevented) return;
      // Nothing to act on until the photo is in, but going back.
      if (!ready && e.key !== 'Escape') return;
      // The export and copy dialogs are modal: the shortcuts would act on the photo behind them.
      if (exportOpen || copying) return;
      const field =
        e.target instanceof HTMLElement && ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName) ? e.target : null;
      // Esc leaves a field first (it may also be closing a native dropdown), except a
      // module's switch: it keeps the focus after a click, with nothing to show for it.
      const toggle = field instanceof HTMLInputElement && field.type === 'checkbox';
      if (field && !(toggle && e.key === 'Escape')) {
        if (e.key === 'Escape') field.blur();
        return;
      }
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();
      if (mod && key === 'z' && !e.shiftKey) goto(history.end - 1);
      else if (mod && (key === 'y' || (key === 'z' && e.shiftKey))) goto(history.end + 1);
      else if (mod && key === 's') autosave.flush();
      else if (mod && key === 'e' && !exporting) setExportOpen(true);
      // Copy settings, unless there's text selected to copy.
      else if (mod && key === 'c' && e.shiftKey) setCopying(true);
      else if (mod && key === 'c' && !window.getSelection()?.toString()) copyLast();
      else if (mod && key === 'v') {
        // The paste event brings a copy from another tab or server (`pasteByKey`).
        const appendAll = e.shiftKey;
        pasteByKey(() => onPaste(appendAll));
        return;
      } else if (!mod && key === '\\') setComparing(true);
      else if (!mod && key === 'y') setCompareOn((on) => !on);
      else if (!mod && key === 'c') startCrop();
      // Speed edit's A, unless its keys moved it (they come first: `useSpeedEdit`).
      else if (!mod && key === 'a' && !e.shiftKey && !e.altKey) autoTuneAll();
      else if (mod && key === 'b') setAssessment((a) => !a);
      else if (!mod && key === 'o' && e.shiftKey) setClipping({ sensor: !clipping.sensor });
      else if (!mod && key === 'o') setClipping({ display: !clipping.display });
      else if (!mod && key === 'i' && !e.shiftKey && !e.altKey) setPipette((p) => !p);
      // Alt/Option+F (by its place: Option+F types ƒ on a Mac), never F alone, which speed
      // edit may have; nor its repeats, held.
      else if (isFocusToggle(e)) {
        if (!e.repeat) setShowFocus((f) => !f);
      } else if (key === 'escape' && shapeUi.pick) setShapeUi((u) => ({ ...u, pick: null }));
      else if (key === 'escape' && pipette) setPipette(false);
      else if (key === 'enter' && cropDraft) applyCrop();
      else if (key === 'escape' && cropDraft) setCropDraft(null);
      else if (key === 'enter' && guides) applyGuides();
      else if (key === 'escape' && guides) cancelGuides();
      else if (key === 'escape' && compareOn) setCompareOn(false);
      // Not on key repeat, so that holding Esc doesn't go past a menu it closes, and not
      // during an export or auto-tune, which leaving would abort.
      else if (key === 'escape' && onBack && !e.repeat && !exporting && !autoTuning) {
        // Its undo would have nothing to apply to anymore.
        dismissUndo();
        store.commit();
        onBack();
      } else return;
      e.preventDefault();
    };
    const up = (e: KeyboardEvent) => e.key === '\\' && setComparing(false);
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  });

  const onToggleCompare = useStableCallback(() => setCompareOn((on) => !on));
  const onCompareTarget = useStableCallback((target: CompareTarget) => {
    setCompareTarget(target);
    setCompareOn(true);
  });
  const compareNode = useMemo(
    () => (
      <CompareMenu
        on={compareOn}
        layout={compareLayout}
        target={compareTarget}
        entries={history.entries}
        versions={otherVersions}
        onToggle={onToggleCompare}
        onLayout={setCompareLayout}
        onTarget={onCompareTarget}
        detached={phone ? detachedMenu('compare') : undefined}
      />
    ),
    [compareOn, compareLayout, compareTarget, history.entries, otherVersions, phone, phoneMenu], // eslint-disable-line react-hooks/exhaustive-deps
  );
  // The entry compared with: off again.
  const onCompareEntry = useStableCallback((seq: number) =>
    compareOn && compareTarget.kind === 'history' && compareTarget.seq === seq
      ? setCompareOn(false)
      : onCompareTarget({ kind: 'history', seq }),
  );
  const compareLabel = targetLabel(compareTarget, history.entries, otherVersions);
  const comparedSeq = compareOn && compareTarget.kind === 'history' ? compareTarget.seq : null;

  const { entries, end } = history;
  const versionsNode = useMemo(() => versions?.(autosave.whenSaved), [versions, autosave.whenSaved]);
  const actionsNode = useMemo(() => actions?.({ entries, end }), [actions, entries, end]);
  const saves = !!save;
  const saveState = useMemo(
    () => (saves ? { status: autosave.status, retry: autosave.flush } : undefined),
    [saves, autosave.status, autosave.flush],
  );

  // The bars of the modes that take the image's clicks: at the bottom of the controls, or
  // on phones in a place of their own above them (`mode` in `LAYOUTS`), wrapped to its width.
  const modeBarShown =
    speed.state !== null ||
    (showShapes && shapeUi.tool !== 'select') ||
    (pickOn && !!pickTool) ||
    guides !== null ||
    cropDraft !== null;
  const modeBars = (
    <>
      {speed.state && (
        <SpeedEditBar
          {...ZEN_HIDE}
          state={speed.state}
          value={speedValue(params, speed.state.gesture, speedContext())}
          onSet={speed.set}
          onCommit={speed.commit}
          onCancel={speed.cancel}
        />
      )}
      {/* The path tool's bar, which its overlay puts here (`ShapeOverlay`'s `bar`). */}
      {showShapes && shapeUi.tool === 'path' && <Box ref={setPathBar} {...ZEN_HIDE} />}
      {showShapes && shapeUi.tool !== 'select' && shapeUi.tool !== 'path' && (
        <ModeBar
          {...ZEN_HIDE}
          data-mode-bar="draw"
          hint={`${
            shapeUi.tool === 'brush'
              ? 'Paint a stroke'
              : shapeUi.tool === 'gradient'
                ? 'Drag from where it applies fully to where it stops'
                : `${phone ? 'Tap' : 'Click'} or drag to add a ${shapeUi.target === 'mask' ? 'shape' : 'spot'}`
          } · Middle-drag to pan · Esc to stop`}
        >
          <ModeBarDone title="Stop drawing (Esc)" onClick={() => onShapeUi({ tool: 'select' })} />
        </ModeBar>
      )}
      {pickOn && pickTool && (
        <ModeBar
          {...ZEN_HIDE}
          data-mode-bar="pick"
          hint={`${
            pickTool.kind === 'neutral'
              ? 'Click or drag over something that should be neutral: gray, white or black'
              : pickTool.kind === 'controlColor'
                ? 'Click or drag over a color to add it to the colors edited'
                : `Click or drag to pick the ${pickedPartLabel(params, pickTool)} · Shift to widen the range`
          } · Middle-drag to pan · Esc to stop`}
        >
          <ModeBarDone title="Stop picking (Esc)" onClick={() => onShapeUi({ pick: null })} />
        </ModeBar>
      )}
      {guides && (
        <ModeBar
          {...ZEN_HIDE}
          data-mode-bar="guides"
          hint={
            detectingLines
              ? 'Looking for lines…'
              : `${guides.filter((l) => l.selected).length} of ${guides.length} selected · ${phone ? 'Tap to select · Drag to draw' : 'Click to select · Drag to draw · Right-click to remove'}`
          }
        >
          {phone ? (
            // Six buttons don't fit a phone's width: what acts on all the lines in a menu.
            <Menu.Root
              positioning={{ placement: 'top-start' }}
              onSelect={({ value }) => (value === 'clear' ? changeGuides([]) : selectGuides(value === 'all'))}
            >
              <Menu.Trigger asChild>
                <Button size="xs" variant="ghost" disabled={!guides.length}>
                  Lines <ChevronDown />
                </Button>
              </Menu.Trigger>
              <Portal>
                <Menu.Positioner>
                  <Menu.Content>
                    <Menu.Item value="all">Select all</Menu.Item>
                    <Menu.Item value="none">Select none</Menu.Item>
                    <Menu.Item value="clear">Clear</Menu.Item>
                  </Menu.Content>
                </Menu.Positioner>
              </Portal>
            </Menu.Root>
          ) : (
            <>
              <Button size="xs" variant="ghost" disabled={!guides.length} onClick={() => selectGuides(true)}>
                All
              </Button>
              <Button size="xs" variant="ghost" disabled={!guides.length} onClick={() => selectGuides(false)}>
                None
              </Button>
              <Button size="xs" variant="ghost" disabled={!guides.length} onClick={() => changeGuides([])}>
                Clear
              </Button>
            </>
          )}
          <Button size="xs" variant="ghost" loading={detectingLines} onClick={() => void detectGuides()}>
            Detect
          </Button>
          <Button size="xs" variant="ghost" onClick={cancelGuides}>
            <X /> Cancel
          </Button>
          <Button size="xs" colorPalette="orange" onClick={applyGuides}>
            <Check /> Apply
          </Button>
        </ModeBar>
      )}
      {cropDraft && (
        <ModeBar
          {...ZEN_HIDE}
          data-mode-bar="crop"
          hint={phone ? 'Drag to crop' : 'Drag to crop · Enter to apply · Esc to cancel'}
        >
          <Button size="xs" variant="ghost" onClick={() => setCropDraft(null)}>
            <X /> Cancel
          </Button>
          <Button size="xs" variant="ghost" onClick={() => setCropDraft(FULL_CROP)}>
            Reset
          </Button>
          <Button size="xs" colorPalette="orange" onClick={applyCrop}>
            <Check /> Apply
          </Button>
        </ModeBar>
      )}
      {/* On a phone, what's compared and the way out, which a header's menu hides (and
          there's no Esc). Under another mode's bar, that bar alone. */}
      {phone &&
        compareOn &&
        !(showShapes && shapeUi.tool !== 'select') &&
        !(pickOn && pickTool) &&
        !guides &&
        !cropDraft && (
          <ModeBar data-mode-bar="compare" hint={`Comparing with ${compareLabel}`}>
            <Button size="xs" variant="ghost" onClick={() => setPhoneMenu('compare')}>
              Change…
            </Button>
            <ModeBarDone title="Stop comparing" onClick={() => setCompareOn(false)} />
          </ModeBar>
        )}
    </>
  );

  return (
    <SampleContext.Provider value={samples}>
      <ThumbnailContext.Provider value={thumbnails}>
        {/* At the root: the path tool's bar is portalled from the image's overlay. */}
        <ModeBarCompact.Provider value={phone ? 'phone' : 'column'}>
          {/* One grid whatever the layout (`LAYOUTS`): turning a phone moves its areas, and
            nothing is mounted again (the canvases, the zoom's listeners). */}
          <Grid ref={grid} h="full" minH="0" {...LAYOUTS[phone ?? 'wide']} {...phoneTracks}>
            <Flex
              ref={sidebar}
              {...ZEN_HIDE}
              as="aside"
              gridArea={phone ? 'panel' : 'left'}
              display={phone && phonePanel === 'modules' ? 'none' : 'flex'}
              direction="column"
              w={phone ? undefined : '56'}
              borderRightWidth={phone ? undefined : '1px'}
              borderTopWidth={phone === 'portrait' ? '1px' : undefined}
              borderLeftWidth={phone === 'landscape' ? '1px' : undefined}
              bg="bg.panel"
              minH="0"
              minW="0"
              css={NO_SELECT}
              inert={!ready || undefined}
            >
              <Box display={phone && phonePanel !== 'scopes' ? 'none' : undefined}>
                <ScopePanel
                  settings={phone ? phoneScopes : scopes}
                  onChange={phone ? onPhoneScopes : setScopes}
                  onClose={phone ? closePhonePanel : undefined}
                  width={scopeWidth}
                  height={scopeCssHeight}
                  canvasRef={scopeCanvas}
                />
              </Box>
              <Box flex="1" minH="0" display={phone && phonePanel !== 'history' ? 'none' : undefined}>
                <HistoryPanel
                  original={original}
                  entries={history.entries}
                  end={history.end}
                  open={phone ? true : historyOpen}
                  onToggle={phone ? closePhonePanel : toggleHistory}
                  onClose={phone ? closePhonePanel : undefined}
                  onSelect={onSelectEntry}
                  onUndo={onUndo}
                  onRedo={onRedo}
                  onCompress={onCompress}
                  onReset={onReset}
                  compared={comparedSeq}
                  onCompare={onCompareEntry}
                />
              </Box>
              <ConfirmDialog
                text={
                  confirmReset
                    ? {
                        title: 'Reset history?',
                        body: 'Every edit is dropped: the history starts again from the original and the automatic recipe, as when the photo was imported.',
                      }
                    : null
                }
                confirm="Reset history"
                onConfirm={() => {
                  setConfirmReset(false);
                  resetHistory();
                }}
                onClose={() => setConfirmReset(false)}
              />
            </Flex>
            <Box ref={header} gridArea="header" minW="0">
              <Toolbar
                filename={filename}
                metadata={metadata}
                loading={!ready}
                versions={versionsNode}
                styles={stylesNode}
                compare={compareNode}
                exporting={exporting}
                actions={actionsNode}
                onExport={openExport}
                phone={phone !== null}
                onBack={onBack}
                panel={phone ? phonePanel : null}
                onPanel={showPhonePanel}
                onMenu={setPhoneMenu}
                undo={phone ? phoneUndo : undefined}
              />
              {metadata && (
                <ImportNotice
                  edits={importedEdits}
                  metadata={metadata}
                  label={history.entries[history.end - 1]?.label}
                />
              )}
            </Box>
            {exportInfo && (
              <ExportDialog
                open={exportOpen}
                source={canvas}
                imageSize={exportImageSize}
                initial={exportSetup.initial}
                presets={exportSetup.presets}
                filenameFields={exportInfo.filename}
                onClose={closeExport}
                onExport={onExport}
                server={!!serverExport}
                onSavePreset={exportSetup.savePreset}
                onDeletePreset={exportSetup.deletePreset}
                onRemember={exportSetup.remember}
              />
            )}

            <Center
              ref={viewport}
              gridArea="image"
              data-image-area=""
              minW="0"
              minH="0"
              bg="canvas"
              position="relative"
              overflow="hidden"
            >
              {/* The edited image's pane, and the compared image's (roadmap M5): over it in a split
                  view, beside it otherwise. */}
              <Grid
                position="absolute"
                inset="0"
                gap={`${COMPARE_GAP}px`}
                templateColumns={sideBySide ? '1fr 1fr' : '1fr'}
                templateRows="100%"
              >
                <Center
                  position="relative"
                  minW="0"
                  minH="0"
                  overflow="hidden"
                  gridRow="1"
                  gridColumn={sideBySide ? 2 : 1}
                >
                  {/* Always mounted: it holds the zoom's event listeners. */}
                  <Box
                    ref={zoomWindow}
                    data-image-window=""
                    position={assessment ? 'relative' : 'absolute'}
                    inset={assessment ? undefined : '0'}
                    boxSizing="content-box"
                    // The image is clipped inside it (below); the shapes being edited may reach
                    // past it, over assessment's frame and surround.
                    overflow="visible"
                    touchAction="none"
                    borderWidth={`${frameWidth}px`}
                    borderStyle="solid"
                    borderColor={frameWidth ? 'white' : 'transparent'}
                    visibility={frame ? 'visible' : 'hidden'}
                    style={assessment ? { width: fitWidth, height: fitHeight } : undefined}
                  >
                    <Box position="absolute" inset="0" overflow="hidden">
                      {/* The fitted image, moved and scaled by the zoom (its transform is set by `useZoom`). */}
                      <Box
                        ref={stage}
                        position="absolute"
                        top="0"
                        left="0"
                        lineHeight="0"
                        transformOrigin="0 0"
                        cursor={pinning ? 'crosshair' : undefined}
                        // The pipette's clicks pin samples: a double click isn't a zoom then.
                        data-no-zoom={pinning || undefined}
                        style={{ width: fitWidth, height: fitHeight }}
                      >
                        <canvas
                          ref={canvas}
                          data-image="edited"
                          style={{ width: '100%', height: '100%', display: 'block' }}
                        />
                        <canvas ref={regionCanvas} style={regionStyle(region, regionFrame)} />
                        {focus && !framing && !comparing && <FocusOverlay view={focus} />}
                        {guides && !comparing && frame && layout && (
                          <GuideOverlay
                            lines={guides}
                            mapping={frame.mapping}
                            width={fitWidth}
                            height={fitHeight}
                            zoom={zoom ? Math.max(1, zoom.scale / layout.fitScale) : 1}
                            onChange={onGuidesChange}
                          />
                        )}
                        {!framing && !comparing && layout && (
                          <PinMarkers places={pinPlaces} zoom={zoom ? Math.max(1, zoom.scale / layout.fitScale) : 1} />
                        )}
                        {pickOn && (
                          <PickOverlay
                            onPick={onPickArea}
                            zoom={zoom && layout ? Math.max(1, zoom.scale / layout.fitScale) : 1}
                          />
                        )}
                        {cropDraft && !comparing && <CropShade rect={cropDraft} />}
                      </Box>
                    </Box>
                    {/* The shapes and the crop's handles: moved with the image, not clipped with
                        it. Only the overlays' own parts take the pointer. */}
                    <Box
                      ref={shapeStage}
                      position="absolute"
                      top="0"
                      left="0"
                      lineHeight="0"
                      transformOrigin="0 0"
                      pointerEvents="none"
                      style={{ width: fitWidth, height: fitHeight }}
                    >
                      {/* The crop's rectangle and handles, whole over assessment's frame. */}
                      {cropDraft && !comparing && (
                        <CropOverlay
                          rect={cropDraft}
                          aspect={aspectRatio(aspect, originalAspect)}
                          frameAspect={frameAspect}
                          onChange={setCropDraft}
                        />
                      )}
                      {shapeUi.editing && frame && layout && (
                        <ShapeOverlay
                          hidden={!showShapes}
                          params={params}
                          mapping={frame.mapping}
                          width={fitWidth}
                          height={fitHeight}
                          zoom={zoom ? Math.max(1, zoom.scale / layout.fitScale) : 1}
                          ui={shapeUi}
                          onUi={onShapeUi}
                          onChange={onLiveChange}
                          onCommit={onShapeCommit}
                          bar={pathBar}
                        />
                      )}
                    </Box>
                  </Box>
                  {sideBySide && <PaneLabel>Current</PaneLabel>}
                </Center>
                {/* Always mounted, like the edited image's: side by side, it holds the zoom's
                    listeners too. Split, the pointer goes through to the edited image. */}
                <Center
                  position="relative"
                  minW="0"
                  minH="0"
                  overflow="hidden"
                  gridRow="1"
                  gridColumn="1"
                  display={comparison ? 'flex' : 'none'}
                  pointerEvents={sideBySide ? undefined : 'none'}
                >
                  <Box
                    ref={compareWindow}
                    position={assessment ? 'relative' : 'absolute'}
                    inset={assessment ? undefined : '0'}
                    boxSizing="content-box"
                    overflow="hidden"
                    touchAction="none"
                    borderWidth={`${frameWidth}px`}
                    borderStyle="solid"
                    borderColor={frameWidth ? 'white' : 'transparent'}
                    visibility={compareShown ? 'visible' : 'hidden'}
                    style={{
                      ...(assessment ? { width: fitWidth, height: fitHeight } : undefined),
                      // Split: only left of the divider (in the window's border box).
                      clipPath: sideBySide ? undefined : splitClip(split, pane.width, compareWindowWidth),
                    }}
                  >
                    <Box
                      ref={compareStage}
                      position="absolute"
                      top="0"
                      left="0"
                      lineHeight="0"
                      transformOrigin="0 0"
                      style={{ width: fitWidth, height: fitHeight }}
                    >
                      <canvas
                        ref={compareCanvas}
                        data-image="compared"
                        style={{ width: '100%', height: '100%', display: 'block' }}
                      />
                      <canvas ref={compareRegionCanvas} style={regionStyle(compareRegion, compareRegionFrame)} />
                      {/* The edited image's shapes, the same on both: the framing is the same. */}
                      {comparison && showShapes && frame && layout && (
                        <div inert style={{ position: 'absolute', inset: 0 }}>
                          <ShapeOverlay
                            readOnly
                            params={params}
                            mapping={frame.mapping}
                            width={fitWidth}
                            height={fitHeight}
                            zoom={zoom ? Math.max(1, zoom.scale / layout.fitScale) : 1}
                            ui={shapeUi}
                            onUi={onShapeUi}
                            onChange={onLiveChange}
                            onCommit={onShapeCommit}
                          />
                        </div>
                      )}
                    </Box>
                  </Box>
                  {sideBySide && <PaneLabel>{compareLabel}</PaneLabel>}
                </Center>
                {comparison && !sideBySide && frame && (
                  <Center position="relative" minW="0" minH="0" gridRow="1" gridColumn="1" pointerEvents="none">
                    <SplitDivider split={split} onChange={setSplit} before={compareLabel} />
                  </Center>
                )}
              </Grid>
              {/* Over the image, not under it: pinning the first sample doesn't move the image. */}
              {pins.length > 0 && !framing && (
                <PinnedSamples
                  count={pins.length}
                  onRemove={(i) => setPins((ps) => ps.filter((_, j) => j !== i))}
                  // Done sampling: the pipette goes off too.
                  onClear={() => {
                    setPins([]);
                    setPipette(false);
                  }}
                />
              )}
              {/* Until the first frame: the photo's download and decoding, then its first render. */}
              {!frame && !error && (
                <LoadingStatus
                  state={loading?.state ?? 'decoding'}
                  progress={loading?.state === 'downloading' ? loading.progress : null}
                />
              )}
              {frame && (
                // While a render is overdue: a slow zoomed-in view, or slow frames during a drag.
                <WaitSpinner
                  position="absolute"
                  top="3"
                  right="3"
                  title="Rendering…"
                  busy={zoom ? regionPending || compareRegionPending : pending || comparePending}
                  progress={zoom ? regionProgress : frameProgress}
                />
              )}
              {error && (
                <Text position="absolute" bottom="3" color="fg.error" textStyle="sm">
                  {error}
                </Text>
              )}
            </Center>
            {phone && (
              <Box gridArea="mode" minW="0">
                {modeBars}
              </Box>
            )}
            <StatusBar
              gridArea="status"
              compact={phone !== null}
              pipette={pipette}
              onPipette={() => setPipette((p) => !p)}
              save={saveState}
              fast={fast}
              // Past what a sample of the copy stands for, with some leeway: it shows less detail there.
              zoomedPast={fastShown && !!zoom && zoom.scale * (fast?.block ?? 1) > ZOOMED_PAST}
              ms={region ? regionMs : frameMs}
              engine={region ? regionEngine : frameEngine}
              zoom={zoom ? zoom.scale : null}
              fitScale={layout?.fitScale ?? 1}
              onZoom={cropDraft ? undefined : zoomTo}
              clipping={clipping}
              onClippingChange={setClipping}
              assessment={assessment}
              onAssessmentChange={setAssessment}
              focus={showFocus}
              onFocusChange={setShowFocus}
              zen={phone ? undefined : <ZenButton state={zen.state} onStart={zen.start} onEnd={zen.end} />}
            />

            <Box
              ref={spotlight.aside}
              {...ZEN_HIDE}
              as="aside"
              gridArea={phone ? 'panel' : 'right'}
              display={phone && phonePanel !== 'modules' ? 'none' : undefined}
              w={phone ? undefined : '80'}
              minW="0"
              minH="0"
              borderLeftWidth={phone === 'portrait' ? undefined : '1px'}
              borderTopWidth={phone === 'portrait' ? '1px' : undefined}
              bg="bg"
              overflowY="auto"
              // Its scrolls stop at its ends, never handed to the page (pull-to-refresh).
              overscrollBehavior="contain"
              style={phone ? undefined : { paddingBottom: modeBarHeight }}
              // Not anchored by the browser: the spotlight keeps the module in place itself.
              overflowAnchor="none"
              css={NO_SELECT}
              onScroll={spotlight.onScroll}
            >
              {/* Usable while the photo loads: a style or preset picked then waits for it (`queuedApply`). */}
              {spotlight.open && (
                <Box position="sticky" top="0" zIndex="2">
                  <Spotlight
                    params={params}
                    imageFormat={metadata?.imageFormat ?? null}
                    applies={spotlightApplies}
                    panel={spotlight.panel}
                    onFocus={spotlight.setFocus}
                    onPreview={onSpotlightPreview}
                    onApply={onSpotlightApply}
                    onClose={onSpotlightClose}
                  />
                </Box>
              )}
              <div ref={spotlight.above} data-space="above" />
              <Box ref={spotlight.panel} inert={!ready || undefined}>
                <ModulePanel
                  only={spotlight.focus}
                  reveal={speedReveal}
                  revealed={spotlight.revealed}
                  params={params}
                  denoise={panelDenoise}
                  onHighRes={highRes}
                  lensCorrection={metadata?.lensCorrection ?? null}
                  lensShot={lensShot}
                  asShotIlluminant={metadata?.asShotIlluminant ?? null}
                  imageFormat={metadata?.imageFormat ?? null}
                  iso={metadata?.iso ?? null}
                  original={original}
                  onChange={onLiveChange}
                  onCommit={onPanelCommit}
                  presets={presets.modulePresets}
                  onSavePreset={presets.save}
                  onRenamePreset={presets.rename}
                  onDeletePreset={presets.remove}
                  luts={luts}
                  missingLuts={missingLuts}
                  onAddLut={onAddLut}
                  onChooseExposure={onChooseExposure}
                  missingExposures={missingExposures}
                  maps={maps}
                  onRetryMap={onRetryMap}
                  onRenameLut={luts.rename}
                  onRemoveLut={onRemoveLut}
                  cropping={!!cropDraft}
                  aspect={aspect}
                  onAspectChange={onAspectChange}
                  onCustomAspectChange={onCustomAspectChange}
                  onFlipAspect={onFlipAspect}
                  onStartCrop={onStartCrop}
                  guides={guides !== null}
                  onStartGuides={onStartGuides}
                  onFitPerspective={onFitPerspective}
                  fittingPerspective={fittingPerspective}
                  onAutoTuneFilmic={onAutoTuneFilmic}
                  autoTuning={autoTuning}
                  onDetectIlluminant={onDetectIlluminant}
                  detecting={detecting}
                  toneInputs={toneInputs}
                  onFitToneCurve={onFitToneCurve}
                  fittingTone={fittingTone}
                  toneView={toneOverlay}
                  onToneView={onToneView}
                  rangeView={rangeOverlay}
                  onRangeView={onRangeView}
                  shapeUi={shapeUi}
                  onShapeUi={onShapeUi}
                />
              </Box>
              <div ref={spotlight.below} data-space="below" />
            </Box>
            {/* Wide, a mode's bar is at the bottom of the controls, over them: they scroll
                past it, their last one above it. Hidden in zen, its shadow too. */}
            {!phone && (
              <Box
                ref={columnBar}
                {...ZEN_HIDE}
                gridArea="right"
                w="80"
                alignSelf="end"
                zIndex="3"
                minW="0"
                // It slides from the controls' bottom edge, never over what's below the
                // developer (the film roll); its shadow still reaches up and over the image.
                clipPath="inset(-24px -24px 0 -24px)"
              >
                {/* Slides up as a mode starts; from one mode to another, it stays. Only the
                    slide moves: nothing in it fades in. */}
                {modeBarShown && (
                  <Box
                    p="2.5"
                    animationName="slide-from-bottom-full"
                    animationDuration="moderate"
                    animationTimingFunction="ease-out"
                    css={{ '@media (prefers-reduced-motion: reduce)': { animation: 'none' } }}
                  >
                    {/* Inset and in the light theme, so it stands out from the controls (its
                        palette declared again, or buttons keep the page's dark one). */}
                    <Box
                      className="light"
                      colorPalette="gray"
                      bg="bg.panel"
                      color="fg"
                      borderRadius="l3"
                      overflow="hidden"
                      boxShadow="0 4px 16px rgba(0,0,0,0.5)"
                      css={{ '& *': { transition: 'none !important' } }}
                    >
                      {modeBars}
                    </Box>
                  </Box>
                )}
              </Box>
            )}
            {copying && (
              <CopyEditsDialog
                recipe={store.getState().live}
                initial={lastSelection(store.getState().live)}
                onClose={() => setCopying(false)}
                onCopy={onCopyPicked}
              />
            )}
            {creatingStyle && presets.save && (
              <CreateStyleDialog
                recipe={params}
                existing={presets.styles}
                onClose={() => setCreatingStyle(false)}
                onSave={presets.save}
              />
            )}
          </Grid>
        </ModeBarCompact.Provider>
      </ThumbnailContext.Provider>
    </SampleContext.Provider>
  );
}
