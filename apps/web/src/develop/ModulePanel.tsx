import {
  Box,
  Button,
  ButtonGroup,
  HStack,
  IconButton,
  Input,
  Menu,
  NativeSelect,
  Portal,
  Stack,
  Switch,
  Tabs,
  Text,
} from '@chakra-ui/react';
import { CompactTab, CompactTabs } from '../components/CompactTabs.tsx';
import {
  ADAPTATIONS,
  type Adaptation,
  DENOISE_SIZES,
  type DenoiseSize,
  type DenoiseVariant,
  LATEST_DENOISE_VERSION,
  BLEACH_LEVELS,
  GLOW_SHAPES,
  FLUORESCENTS,
  type Fluorescent,
  ILLUMINANTS,
  type Illuminant,
  type MixerRows,
  RGB_WHITE,
  NEUTRAL_TEMPERATURE,
  TONE_RANGES,
  type ToneRange,
  LEDS,
  type Led,
  TEMPERATURE_MAX,
  TEMPERATURE_MIN,
  type Xy,
  hueChromaToXy,
  asShotTemperature,
  illuminantXy,
  mixerMatrix,
  mixerRows,
  mixerWhite,
  primariesFromMatrix,
  setTemperature,
  switchIlluminant,
  whitePreservingFromMatrix,
  withoutWhiteShift,
  xyToHueChroma,
  type EditParams,
  EQUALIZER_CURVES,
  type EqualizerCurve,
  type ModuleInstance,
  type ModuleKind,
  type ModuleParams,
  PRIMARIES,
  type Primary,
  RGB_NORMS,
  type RgbNorm,
  TONE_EDGE_RANGE,
  TONE_SMOOTHING_RANGE,
  TONE_STRENGTH_MAX,
  toneCurveRange,
  type PrimaryName,
  PRESET_KINDS,
  type ModulePreset,
  type ModulePresetPayload,
  SINGLE_INSTANCE_KINDS,
  MASKABLE_KINDS,
  addInstance,
  applyModulePreset,
  defaultMask,
  defaultModuleParams,
  filmicAutoHardness,
  instanceDefaults,
  hasKind,
  isInstanceModified,
  moveInstance,
  removeInstance,
  resetInstance,
  updateInstance,
  LUT_INTERPOLATIONS,
  type LutInterpolation,
  EXPOSURE_BLENDS,
  type ExposureBlend,
  type PhotoRef,
  SPOT_MODES,
  type RasterShape,
  type ShapeType,
  type SpotMode,
  isRasterShape,
  rasterSources,
  defaultSpot,
  removeSpot,
  updateShape,
  updateSpot,
  removeMask,
  updateMask,
  type LensfunShot,
  setLensProfile,
} from '@rawtisserie/pipeline';
import {
  ArrowLeftRight,
  ChevronDown,
  ChevronRight,
  Crop,
  TrianglesCenterlineDashedVertical,
  Pipette,
  RotateCcwSquare,
  RotateCwSquare,
  Trash2,
  WandSparkles,
  Eye,
} from 'lucide-react';
import { Fragment, memo, useLayoutEffect, useRef, useState } from 'react';
import { RenameDialog } from '../components/RenameDialog.tsx';
import { ASPECTS, type CropAspect, aspectLabel, isCropped, parseAspect } from './aspect.ts';
import { MODULE_TITLES, instanceTitle } from './changes.ts';
import { CurveEditor } from './CurveEditor.tsx';
import type { PresetInput } from '../api/hooks.ts';
import { type FilmicRange, moveRange, pickRange } from './filmicRange.ts';
import { NO_PRESETS, type PresetLibrary, PresetMenu, SavePresetDialog } from './presets.tsx';
import { ParamSlider, fmt } from './ParamSlider.tsx';
import { type ShapeUi, hexToRec2020, isEditing, rec2020ToHex } from './retouch.ts';
import { MaskEditor, type RasterSource } from './MaskEditor.tsx';
import { MaskFold } from './MaskFold.tsx';
import { LutMenu } from './LutMenu.tsx';
import { LensSource } from './LensPicker.tsx';
import { useRecipePreview } from './preview.ts';
import type { LutChoice, LutLibrary } from './luts.ts';
import { RANGE_KEYS, maskSummary } from './masks.ts';
import { BrushSettings, ShapeSettingsSliders, ShapeToolBar } from './ShapeTools.tsx';
import { type ShapeSettings, shapeSettings, withShapeSettings } from './shapeSettings.ts';
import type {
  DenoiseStatus,
  IlluminantDetection,
  PerspectiveFit,
  ToneCurveInput,
  ToneCurveView,
  ToneRangeView,
} from './protocol.ts';
import { useStableCallback } from './useStableCallback.ts';
import {
  BALANCE_GRADING,
  BALANCE_PAGE_LABELS,
  BALANCE_PAGES,
  CALIBRATION_PAGE_LABELS,
  CALIBRATION_PAGES,
  type CalibrationPage,
  CHANNELS,
  DIFFUSE_ORDERS,
  EQUALIZER_LABELS,
  GRADING_LABELS,
  MIXER_VIEW_LABELS,
  MIXER_VIEWS,
  type MixerView,
  OUTPUT_GROUPS,
  RANGE_LABELS,
} from './panelCatalog.ts';
import { tracks } from './slider.ts';
import {
  DEFAULT_VIEW,
  GroupTitle,
  InstanceMenu,
  Module,
  PageTabs,
  Section,
  SelectRow,
  presetTarget,
  scrollIntoList,
  scrollToInstance,
  spotlightViewState,
  type InstanceView,
  type PanelFocus,
} from './modulePanel/chrome.tsx';
import {
  ADAPTATION_LABELS,
  CALIBRATION_PAGE_KEYS,
  CALIBRATION_PAGE_TITLES,
  CHANNEL_TRACKS,
  FLUORESCENT_LABELS,
  ILLUMINANT_LABELS,
  LED_LABELS,
  MIXER_VIEW_TITLES,
  NORMALIZE_KEYS,
  TEMPERATURE_SOFT,
  TEMPERATURE_TRACK,
  type Calibration,
} from './modulePanel/calibration.ts';
import {
  MIXER_ANGLES,
  MIXER_MODES,
  PRIMARY_CSS_HUES,
  ZERO_MAGNITUDE,
  degrees,
  shiftDegrees,
  type MixerKey,
  type MixerMode,
  type MixerTarget,
  type Vec3,
} from './modulePanel/mixer.ts';
import {
  BALANCE_PAGE_KEYS,
  BALANCE_PAGE_TITLES,
  GRADING_COLOR_TRACKS,
  GRADING_GREY_TRACKS,
  GRADING_HARD,
  RANGE_COLORS,
  RangeGraph,
  mean3,
  sameValues,
} from './modulePanel/colorBalance.tsx';
import {
  RGB_NORM_LABELS,
  TONE_CHANNELS,
  TONE_CHANNEL_COLORS,
  TONE_FLAT,
  ToneMarks,
  signedEv,
  toneFromUnit,
  toneHistogram,
  toneNodeEv,
  toneToUnit,
  type ToneChannel,
} from './modulePanel/toneCurve.tsx';
import { AutoCropSelect, PerspectiveTools, flipRatioText } from './modulePanel/geometry.tsx';
import { DENOISE_SIZE_LABELS, DenoiseState, megabytes } from './modulePanel/denoise.tsx';
import {
  BLACK_TARGET_CURVE,
  BLEACH_LABELS,
  DIFFUSE_RADIUS_CURVE,
  EQUALIZER_SCALES,
  EXPOSURE_BLEND_HINTS,
  EXPOSURE_BLEND_LABELS,
  GLOW_RADIUS_CURVE,
  GLOW_SHAPE_LABELS,
  GLOW_SHAPE_TITLES,
  HUE_SHIFT_180,
  HUE_SHIFT_90,
  INTERPOLATION_LABELS,
  LOG_CURVE,
  PRIMARY_BRIGHTNESS,
  PRIMARY_HUES,
  PRIMARY_SATURATION,
  PRIMARY_SWATCHES,
  SHAPE_LABELS,
  SPOT_MODE_LABELS,
  WHITE_TARGET_CURVE,
} from './modulePanel/curves.ts';

interface Props {
  params: EditParams;
  /** Source of the file's embedded lens correction data (`PhotoMetadata.lensCorrection`). */
  lensCorrection: string | null;
  /** What lensfun needs of the photo, to pick a lens for it (stable: memoised). */
  lensShot: LensfunShot;
  /** The photo's format if it isn't a RAW file: it has no filmic or lens correction (`RAW_ONLY_KINDS`). */
  imageFormat: string | null;
  /** The photo's ISO (`PhotoMetadata.iso`), shown by raw denoise: noise grows with it. */
  iso: number | null;
  /** The photo's original (history at 0): what modules compare with and reset to. */
  original: EditParams;
  /** The file's as-shot light (`PhotoMetadata.asShotIlluminant`). */
  asShotIlluminant: Xy | null;
  onChange: (p: EditParams) => void;
  /** With a `label`, the change gets its own history entry under it. */
  onCommit: (p: EditParams, label?: string) => void;
  /** Module presets by kind (`PresetLibrary.modulePresets`). */
  presets: PresetLibrary['modulePresets'];
  /** Save a preset; null without an account. */
  onSavePreset: PresetLibrary['save'];
  onRenamePreset: (preset: ModulePreset, name: string) => Promise<unknown>;
  onDeletePreset: (preset: ModulePreset) => void;
  cropping: boolean;
  aspect: CropAspect;
  /** Pick a value of `ASPECTS`. */
  onAspectChange: (preset: string) => void;
  /** Set the custom ratio's text. */
  onCustomAspectChange: (text: string) => void;
  /** Swap the crop's width and height. */
  onFlipAspect: () => void;
  onStartCrop: () => void;
  /** Perspective guides are being edited over the image. */
  guides: boolean;
  /** Edit the perspective guides (or apply them, when they are being edited). */
  onStartGuides: () => void;
  /** Fit the perspective to the guides (detected first, when they aren't being edited). */
  onFitPerspective: (mode: PerspectiveFit) => void;
  /** The perspective fit running, if any. */
  fittingPerspective: PerspectiveFit | null;
  /** Measure filmic's white/black relative exposures on the image. */
  onAutoTuneFilmic: () => void;
  autoTuning: boolean;
  /** Measure the scene's light for a colour calibration instance. */
  onDetectIlluminant: (id: string, method: IlluminantDetection) => void;
  /** The instance whose light is being measured. */
  detecting: string | null;
  /** What each tone curve instance reads on its input, by id, when measured. */
  toneInputs: Readonly<Record<string, ToneCurveInput>>;
  /** Fit a tone curve instance's nodes to its input. */
  onFitToneCurve: (id: string) => void;
  /** The tone curve instance being fitted. */
  fittingTone: string | null;
  /** What a tone curve instance reads, shown over the image (null: nothing shown). */
  toneView: ToneCurveView | null;
  onToneView: (view: ToneCurveView | null) => void;
  /** Where a colour balance range applies, shown over the image (null: nothing shown). */
  rangeView: ToneRangeView | null;
  onRangeView: (view: ToneRangeView | null) => void;
  /** Retouch tools and selection, shared with the overlay on the image. */
  shapeUi: ShapeUi;
  onShapeUi: (patch: Partial<ShapeUi>) => void;
  /** Built-in and user LUTs (`useLutLibrary`), and those whose table couldn't be had. */
  luts: LutLibrary;
  missingLuts: ReadonlySet<string>;
  /** Decode and store a LUT file as the user's; null if it failed (and was reported). */
  onAddLut: (file: File) => Promise<LutChoice | null>;
  onRenameLut: (lut: LutChoice, name: string) => Promise<unknown>;
  onRemoveLut: (lut: LutChoice) => unknown;
  /** Where the recipe's raw denoise stands (null: nothing heard yet). */
  denoise: DenoiseStatus | null;
  /** Ask the user for another photo to blend in (multiple exposure); null if they didn't pick one. */
  onChooseExposure: (current: PhotoRef | null) => Promise<PhotoRef | null>;
  /** The other photos recipes refer to that can't be had, by SHA-256. */
  missingExposures: ReadonlySet<string>;
  /**
   * Only this instance (the kind, for its future one), showing these views (tabs): the
   * spotlight's (roadmap 2.6).
   */
  only?: PanelFocus | null;
}

export const ModulePanel = memo(function ModulePanel(props: Props) {
  const {
    params,
    lensCorrection,
    lensShot,
    denoise,
    asShotIlluminant,
    imageFormat,
    iso,
    original,
    cropping,
    aspect,
    autoTuning,
    detecting,
    shapeUi,
  } = props;
  const { guides, fittingPerspective } = props;
  const { toneInputs, fittingTone, toneView, rangeView } = props;
  const { luts, missingLuts, missingExposures } = props;
  // Handlers of a section that didn't re-render must still see the latest recipe and callbacks.
  const latest = useRef(props);
  useLayoutEffect(() => {
    latest.current = props;
  });
  // What each instance shows, by id.
  const [views, setViews] = useState<Record<string, InstanceView>>({});
  // The spotlight's views, set on the instance (they stay once it's gone).
  const only = props.only;
  const onlyView = JSON.stringify(only?.view ?? {});
  useLayoutEffect(() => {
    if (!only?.view) return;
    // Folds are 'true' in the spotlight's views.
    const patch = Object.fromEntries(
      Object.entries(only.view).map(([k, v]) => [k, v === 'true' ? true : v === 'false' ? false : v]),
    ) as Partial<InstanceView>;
    setViews((v) => ({ ...v, [only.id]: { ...DEFAULT_VIEW, ...v[only.id], ...patch } }));
  }, [only?.id, onlyView]); // eslint-disable-line react-hooks/exhaustive-deps

  // The same angles, for handlers: updated as soon as they are set.
  const angles = useRef<Record<string, Record<string, number>>>({});
  const setAngle = (id: string, key: string, value: number) => {
    if (angles.current[id]?.[key] === value) return;
    const next = { ...angles.current[id], [key]: value };
    angles.current[id] = next;
    setViews((v) => ({ ...v, [id]: { ...DEFAULT_VIEW, ...v[id], angles: next } }));
  };

  const [renaming, setRenaming] = useState<string | null>(null);
  const renamed = params.modules.find((m) => m.id === renaming);
  // Stable, so that the (memoised) dialog stays out of slider drags.
  const onRenameClose = useStableCallback(() => setRenaming(null));
  const onRename = useStableCallback(
    (label: string | null) => renamed && commit((p) => updateInstance(p, renamed.kind, renamed.id, { label })),
  );

  const commit = (change: (p: EditParams) => EditParams, label?: string) =>
    latest.current.onCommit(change(latest.current.params), label);

  // The instance (or the empty kind's future one) being saved as a preset.
  const [savingPreset, setSavingPreset] = useState<{ kind: ModuleKind; id: string; title: string } | null>(null);
  const onSavePresetClose = useStableCallback(() => setSavingPreset(null));
  // A colour balance Global slider being dragged: the ranges it started from (see `bindGrading`).
  const globalDrag = useRef<{ id: string; key: string; from: number[]; wrote: readonly number[] } | null>(null);
  const onSavePreset = useStableCallback((input: PresetInput) => latest.current.onSavePreset?.(input));

  // While a preset or LUT menu item is highlighted, it's shown on the image.
  const {
    preview,
    end: endPreview,
    before: beforePreview,
  } = useRecipePreview(
    () => latest.current.params,
    (p) => latest.current.onChange(p),
  );

  /** Lets the content of one instance read and edit it. Without an instance, this is its future one. */
  function editor<K extends ModuleKind>(kind: K, m: ModuleInstance<K> | undefined, position: number) {
    const defaults = instanceDefaults(kind, position, original);
    const id = m?.id ?? kind;
    const values = m?.params ?? defaults;
    // Editing a module switches it on, as in Ansel. Its future instance starts from its defaults.
    const edit = (patch: Partial<ModuleParams[K]>) =>
      updateInstance(latest.current.params, kind, id, { enabled: true, params: { ...current(), ...patch } });
    /** Props for a slider bound to a numeric parameter. */
    const bind = (key: keyof ModuleParams[K] & string) => {
      const with_ = (v: number) => edit({ [key]: v } as Partial<ModuleParams[K]>);
      return {
        value: values[key] as number,
        defaultValue: defaults[key] as number,
        onChange: (v: number) => latest.current.onChange(with_(v)),
        onCommit: (v: number) => latest.current.onCommit(with_(v)),
      };
    };
    /** The parameters now, for handlers (sliders keep their first ones). */
    const current = () =>
      (latest.current.params.modules.find((x) => x.id === id) as ModuleInstance<K> | undefined)?.params ?? defaults;
    const setView = (patch: Partial<InstanceView>) =>
      setViews((v) => ({ ...v, [id]: { ...DEFAULT_VIEW, ...v[id], ...patch } }));
    return {
      id,
      view: views[id] ?? DEFAULT_VIEW,
      setView,
      values,
      defaults,
      current,
      enabled: m?.enabled ?? false,
      edit,
      set: (patch: Partial<ModuleParams[K]>) => latest.current.onCommit(edit(patch)),
      bind,
    };
  }

  /** An instance's mask editor, in its module's fold. */
  function maskEditor(
    kind: ModuleKind,
    id: string,
    mask: NonNullable<ModuleInstance['mask']>,
    shapeTypes: (ShapeType | undefined)[],
    rasters: (RasterShape | null)[],
    settings: (ShapeSettings | null)[],
    sources: RasterSource[],
    view: InstanceView,
  ) {
    return (
      <MaskEditor
        kind={kind}
        id={id}
        mask={mask}
        shapeTypes={shapeTypes}
        rasters={rasters}
        settings={settings}
        sources={sources}
        ui={shapeUi}
        params={() => latest.current.params}
        title={() => {
          const now = latest.current.params.modules.find((x) => x.id === id);
          return now ? instanceTitle(latest.current.params, now) : MODULE_TITLES[kind];
        }}
        onChange={(p) => latest.current.onChange(p)}
        onCommit={(p, label) => latest.current.onCommit(p, label)}
        onUi={(patch) => latest.current.onShapeUi(patch)}
        remembered={view.maskRanges}
        onRemember={(key, range) =>
          setViews((v) => {
            const next = { ...DEFAULT_VIEW, ...v[id] };
            return { ...v, [id]: { ...next, maskRanges: { ...next.maskRanges, [key]: range } } };
          })
        }
      />
    );
  }

  /**
   * A section per instance of a kind (or one for the kind, without any). Sections are
   * keyed by instance id and an empty kind's first instance takes the kind as its id,
   * so a slider dragged there stays mounted, bound to that id.
   */
  function sections<K extends ModuleKind>(
    kind: K,
    deps: readonly unknown[],
    content: (e: ReturnType<typeof editor<K>>) => React.ReactNode,
    actions?: (e: ReturnType<typeof editor<K>>) => React.ReactNode,
  ) {
    if (!hasKind({ imageFormat }, kind)) return null;
    const list = params.modules.filter((m) => m.kind === kind) as ModuleInstance<K>[];
    const count = list.length;
    const only = props.only;
    if (only && only.id !== kind && !list.some((m) => m.id === only.id)) return null;
    const presets = props.presets[kind] ?? NO_PRESETS;
    const canSave = !!props.onSavePreset;
    const maskable = MASKABLE_KINDS.includes(kind);
    return (count ? list : [undefined]).map((m, position) => {
      const id = m?.id ?? kind;
      if (only && only.id !== id) return null;
      const title = m ? instanceTitle(params, m) : MODULE_TITLES[kind];
      // What the mask editor shows besides the instance: its shapes' types (not the
      // shapes, which change on every move of a drag), and the shape tools' state while
      // they edit this mask.
      const maskTypes = m?.mask?.drawn.map((d) => params.shapes?.[d.shape]?.type);
      // Its raster shapes (other instances' masks), and the instances they can read.
      const maskRasters = (m?.mask?.drawn ?? []).map((d) => {
        const shape = params.shapes?.[d.shape];
        return shape && isRasterShape(shape) ? shape : null;
      });
      // Its shapes' settings (opacity, feather…), which a drag on the image doesn't change.
      const maskSettings = (m?.mask?.drawn ?? []).map((d) => shapeSettings(params.shapes?.[d.shape]));
      const rasterFrom: RasterSource[] =
        maskable && m ? rasterSources(params, id).map((s) => ({ id: s.id, title: instanceTitle(params, s) })) : [];
      const maskDeps = maskable
        ? [
            maskTypes?.join(),
            JSON.stringify(maskRasters),
            JSON.stringify(maskSettings),
            rasterFrom.map((s) => `${s.id}:${s.title}`).join('|'),
            isEditing(shapeUi, 'mask', id) ? shapeUi : null,
            shapeUi.maskOverlay?.id === id ? shapeUi.maskOverlay : null,
          ]
        : [];
      // Picking from the image for this instance (a mask range, calibration's neutral area).
      const pickDeps = [shapeUi.pick?.id === id ? shapeUi.pick : null];
      return (
        <Section
          key={id}
          deps={[m, position, count, title, views[id], presets, canSave, original, ...maskDeps, ...pickDeps, ...deps]}
          render={() => {
            const e = editor(kind, m, position);
            const mask = m?.mask;
            const maskState = mask ? (mask.enabled ? 'on' : 'off') : 'none';
            const overlay = shapeUi.maskOverlay?.id === id ? shapeUi.maskOverlay : null;
            /**
             * Stop showing this mask on the image: its shapes, and what its overlays show.
             * Picking one of its ranges stops too.
             */
            const hideOnImage = () => {
              const ui = latest.current.shapeUi;
              if (isEditing(ui, 'mask', id))
                latest.current.onShapeUi({ editing: false, tool: 'select', selected: null });
              if (ui.maskOverlay?.id === id) latest.current.onShapeUi({ maskOverlay: null });
              if (ui.pick?.kind === 'maskRange' && ui.pick.id === id) latest.current.onShapeUi({ pick: null });
            };
            const onMaskOpen = (open: boolean) => {
              if (!open) hideOnImage();
              e.setView({ maskOpen: open });
            };
            /** The mask as a new one would be, apart from whether it's on. */
            const isUnset = (x: NonNullable<typeof mask>) =>
              JSON.stringify({ ...defaultMask, ...x, enabled: true }) === JSON.stringify(defaultMask);
            // Back to a new mask's settings: kept on if it is, else dropped.
            const onMaskReset = () => {
              const now = latest.current.params.modules.find((x) => x.id === id)?.mask;
              if (!now) return;
              hideOnImage();
              if (now.enabled)
                commit((p) => updateMask(p, kind, id, { ...defaultMask, enabled: true }), `${title}: mask reset`);
              else commit((p) => removeMask(p, id), `${title}: mask reset`);
            };
            // On adds the mask (opened); off keeps its settings, or drops it if it has none.
            const onMaskSwitch = (on: boolean) => {
              // Read when switched: the fold keeps its first handler.
              const now = latest.current.params.modules.find((x) => x.id === id)?.mask;
              if (on) {
                if (!now) e.setView({ maskOpen: true });
                commit((p) => updateMask(p, kind, id, { enabled: true }), `${title}: mask on`);
              } else if (now) {
                if (isUnset(now)) {
                  hideOnImage();
                  commit((p) => removeMask(p, id), `${title}: mask off`);
                } else commit((p) => updateMask(p, kind, id, { enabled: false }), `${title}: mask off`);
              }
            };
            return (
              <Module
                instanceId={id}
                viewState={spotlightViewState(kind, e.view)}
                title={title}
                enabled={m?.enabled ?? false}
                modified={isInstanceModified(params, kind, id, original)}
                onToggle={(on) =>
                  commit((p) => updateInstance(p, kind, id, { enabled: on, params: m ? undefined : e.defaults }))
                }
                onReset={() => commit((p) => resetInstance(p, kind, id, original))}
                menu={
                  <>
                    {PRESET_KINDS.includes(kind) && (
                      <PresetMenu
                        title={title}
                        presets={presets}
                        canSave={canSave}
                        canAppend={!!m && !SINGLE_INSTANCE_KINDS.includes(kind)}
                        onApply={(preset, asNew) => {
                          const [next, target] = presetTarget(endPreview(), kind, id, asNew);
                          latest.current.onCommit(
                            applyModulePreset(next, kind, target, preset.payload as ModulePresetPayload<K>),
                            `${title}: preset ${preset.name}${asNew ? ' (new instance)' : ''}`,
                          );
                          if (target !== id) scrollToInstance(target);
                        }}
                        onPreview={(preset, asNew) =>
                          preview(
                            preset &&
                              ((p) => {
                                const [next, target] = presetTarget(p, kind, id, asNew);
                                return applyModulePreset(next, kind, target, preset.payload as ModulePresetPayload<K>);
                              }),
                          )
                        }
                        onEndPreview={endPreview}
                        recipeFor={(preset) =>
                          applyModulePreset(beforePreview(), kind, id, preset.payload as ModulePresetPayload<K>)
                        }
                        onSave={() => setSavingPreset({ kind, id, title })}
                        onRename={(preset, name) => latest.current.onRenamePreset(preset, name)}
                        onDelete={(preset) => latest.current.onDeletePreset(preset)}
                      />
                    )}
                    {!SINGLE_INSTANCE_KINDS.includes(kind) && (
                      <InstanceMenu
                        title={title}
                        position={position}
                        count={count}
                        disabled={!m}
                        onAction={(action) => {
                          if (action === 'new') {
                            const before = latest.current.params;
                            const next = addInstance(before, id);
                            commit(() => next);
                            const added = next.modules.find((m) => !before.modules.some((o) => o.id === m.id));
                            if (added) scrollToInstance(added.id);
                          } else if (action === 'rename') setRenaming(id);
                          else if (action === 'up') commit((p) => moveInstance(p, id, -1));
                          else if (action === 'down') commit((p) => moveInstance(p, id, 1));
                          else commit((p) => removeInstance(p, id));
                        }}
                      />
                    )}
                  </>
                }
                actions={actions?.(e)}
              >
                {content(e)}
                {maskable && (
                  <MaskFold
                    title={title}
                    summary={mask ? maskSummary(mask) : null}
                    state={maskState}
                    open={e.view.maskOpen}
                    onOpen={onMaskOpen}
                    onSwitch={onMaskSwitch}
                    showing={overlay?.part === 'mask' && !overlay.values}
                    modified={!!mask && !isUnset(mask)}
                    onReset={onMaskReset}
                    selective={!!mask && (mask.drawn.length > 0 || RANGE_KEYS.some((k) => mask[k]) || mask.opacity < 1)}
                    onShow={(show) =>
                      latest.current.onShapeUi({ maskOverlay: show ? { id, part: 'mask', values: false } : null })
                    }
                  >
                    {mask &&
                      e.view.maskOpen &&
                      maskEditor(kind, id, mask, maskTypes ?? [], maskRasters, maskSettings, rasterFrom, e.view)}
                  </MaskFold>
                )}
              </Module>
            );
          }}
        />
      );
    });
  }

  // What the retouch section shows of the spots' shapes: their types, and the selected
  // one's settings (feather, a stroke's size…). Not the shapes themselves, which change on every move of a spot drag.
  const retouchShapes = (() => {
    const types = params.modules
      .flatMap((m) => (m.kind === 'retouch' ? [m.params.spots.map((x) => params.shapes?.[x.shape]?.type).join()] : []))
      .join('|');
    const edited = params.modules.find((m) => m.id === shapeUi.instance);
    const id =
      edited?.kind === 'retouch' && shapeUi.selected !== null
        ? edited.params.spots[shapeUi.selected]?.shape
        : undefined;
    const selected = id === undefined ? undefined : params.shapes?.[id];
    return `${types}/${JSON.stringify(shapeSettings(selected))}`;
  })();

  // Lens correction strengths: 0 … 200 % of the camera's correction.
  const percent = { min: 0, max: 2, step: 0.01, scale: 100, format: (v: number) => `${Math.round(v * 100)} %` };

  /** Props for a slider bound to one field of a colour primary. */
  function bindPrimary(e: ReturnType<typeof editor<'colorPrimaries'>>, name: PrimaryName, key: keyof Primary) {
    const with_ = (v: number) => e.edit({ [name]: { ...e.current()[name], [key]: v } });
    return {
      value: e.values[name][key],
      defaultValue: defaultModuleParams.colorPrimaries[name][key],
      onChange: (v: number) => latest.current.onChange(with_(v)),
      onCommit: (v: number) => latest.current.onCommit(with_(v)),
    };
  }

  /** Props for a slider bound to one end of a tone curve's node range. */
  function bindToneRange(e: ReturnType<typeof editor<'toneCurve'>>, i: 0 | 1) {
    const with_ = (v: number) => e.edit({ range: e.current().range.map((r, j) => (j === i ? v : r)) });
    return {
      value: e.values.range[i]!,
      defaultValue: e.defaults.range[i]!,
      onChange: (v: number) => latest.current.onChange(with_(v)),
      onCommit: (v: number) => latest.current.onCommit(with_(v)),
    };
  }

  type CalibrationEditor = ReturnType<typeof editor<'colorCalibration'>>;
  type Channels = 'red' | 'green' | 'blue' | 'colorfulness' | 'brightness' | 'grey';

  type BalanceEditor = ReturnType<typeof editor<'colorBalance'>>;

  /** Props for a slider bound to one entry of a colour balance grading array. */
  /**
   * Props for colour balance grading slider `i` of `GRADING_LABELS`. Global shows the
   * ranges' average and moves all three by as much (the weights add up to 1, so that's
   * the same as the global value v7 had); a range moving moves it by a third as much.
   */
  function bindGrading(e: BalanceEditor, key: 'chroma' | 'saturation' | 'brilliance', i: number) {
    if (i > 0) {
      const with_ = (v: number) => e.edit({ [key]: e.current()[key].map((c, j) => (j === i - 1 ? v : c)) });
      return {
        value: e.values[key][i - 1]!,
        defaultValue: e.defaults[key][i - 1]!,
        onChange: (v: number) => latest.current.onChange(with_(v)),
        onCommit: (v: number) => latest.current.onCommit(with_(v)),
      };
    }
    // Shifted from where the ranges were when the drag started, so that one that hits
    // the limit gets back to where it was when the others come back.
    const with_ = (v: number) => {
      const current = e.current()[key];
      let o = globalDrag.current;
      if (!o || o.id !== e.id || o.key !== key || !sameValues(current, o.wrote))
        o = globalDrag.current = { id: e.id, key, from: [...current], wrote: current };
      const shift = v - mean3(o.from);
      const clamp = (x: number) => Math.min(GRADING_HARD, Math.max(-GRADING_HARD, x));
      o.wrote = o.from.map((x) => Math.round(clamp(x + shift) * 1e4) / 1e4);
      return e.edit({ [key]: o.wrote });
    };
    return {
      value: mean3(e.values[key]),
      defaultValue: mean3(e.defaults[key]),
      onChange: (v: number) => latest.current.onChange(with_(v)),
      onCommit: (v: number) => {
        const p = with_(v);
        globalDrag.current = null;
        latest.current.onCommit(p);
      },
    };
  }

  /** Props for the temperature slider of a colour balance range's mixer. */
  function bindRangeTemperature(e: BalanceEditor, range: ToneRange) {
    const with_ = (temperature: number) => e.edit({ [range]: { ...e.current()[range], temperature } });
    return {
      value: e.values[range].temperature,
      defaultValue: NEUTRAL_TEMPERATURE,
      onChange: (v: number) => latest.current.onChange(with_(v)),
      onCommit: (v: number) => latest.current.onCommit(with_(v)),
    };
  }

  /** Props for a slider bound to one coefficient of a colour calibration array. */
  function bindChannel(e: CalibrationEditor, key: Channels, i: number) {
    const with_ = (v: number) => e.edit({ [key]: e.current()[key].map((c, j) => (j === i ? v : c)) });
    return {
      value: e.values[key][i]!,
      defaultValue: e.defaults[key][i]!,
      onChange: (v: number) => latest.current.onChange(with_(v)),
      onCommit: (v: number) => latest.current.onCommit(with_(v)),
    };
  }

  /**
   * The custom illuminant's hue and chroma. Without chroma the light has no hue: the last
   * one set is kept, so that the hue can be chosen before the chroma.
   */
  function hueChroma(id: string, p: Calibration) {
    const hc = xyToHueChroma([p.x, p.y]);
    return hc.chroma < 0.05 ? { hue: angles.current[id]?.illuminantHue ?? 0, chroma: 0 } : hc;
  }

  /** Props for the custom illuminant's hue (degrees) or chroma sliders, which set its x and y. */
  function bindHueChroma(e: CalibrationEditor, key: 'hue' | 'chroma') {
    const with_ = (v: number) => {
      const hc = { ...hueChroma(e.id, e.current()), [key]: v };
      setAngle(e.id, 'illuminantHue', hc.hue);
      const [x, y] = hueChromaToXy(hc.hue, hc.chroma).map((c) => Math.round(c * 1e4) / 1e4) as Xy;
      return e.edit({ x, y });
    };
    return {
      value: hueChroma(e.id, e.values)[key],
      defaultValue: key === 'hue' ? 0 : xyToHueChroma([e.defaults.x, e.defaults.y]).chroma,
      onChange: (v: number) => latest.current.onChange(with_(v)),
      onCommit: (v: number) => latest.current.onCommit(with_(v)),
    };
  }

  /** Colour calibration's mixer. */
  function calibrationMixer(e: CalibrationEditor): MixerTarget {
    return {
      id: e.id,
      keyPrefix: '',
      white: mixerWhite(e.values),
      values: e.values,
      current: () => {
        const p = e.current();
        return { white: mixerWhite(p), rows: p };
      },
      edit: (rows) => e.edit(rows),
      set: (rows) => e.set(rows),
    };
  }

  /** One of colour balance's ranges' mixer, in linear Rec.2020. */
  function balanceMixer(e: ReturnType<typeof editor<'colorBalance'>>, range: ToneRange): MixerTarget {
    const edit = (rows: Partial<MixerRows>) => e.edit({ [range]: { ...e.current()[range], ...rows } });
    return {
      id: `${e.id}.${range}`,
      keyPrefix: `${range}-`,
      white: RGB_WHITE,
      values: e.values[range],
      current: () => ({ white: RGB_WHITE, rows: e.current()[range] }),
      edit,
      set: (rows) => latest.current.onCommit(edit(rows)),
    };
  }

  /**
   * Props for a slider of a mixer primaries mode. The recipe keeps the matrix: the value
   * is read from it, and a change rebuilds it (a degenerate mix is ignored, as in Ansel).
   */
  function bindMixer(t: MixerTarget, mode: MixerMode, key: MixerKey) {
    const { read, write, identity } = MIXER_MODES[mode];
    const with_ = (v: number) => {
      const { white, rows } = t.current();
      const next = mixerValues(t.id, mode, white, rows);
      if (!next) return latest.current.params;
      next[key] = v;
      // Remember the angles, so that one survives its magnitude going through zero.
      for (const [angle] of MIXER_ANGLES[mode]) setAngle(t.id, `${mode}.${angle}`, next[angle]);
      const m = write(white, next as never);
      // A mix this mode can't read back (e.g. a primary on the white, at purity 0, or a
      // hue that makes it singular) would replace the sliders with a message mid-drag:
      // the slider stops at the last mix it can show instead.
      return m && read(white, m) ? t.edit(mixerRows(m)) : latest.current.params;
    };
    const defaultValue = (identity as Record<MixerKey, number>)[key];
    return {
      value: mixerValues(t.id, mode, t.white, t.values)?.[key] ?? defaultValue,
      defaultValue,
      onChange: (v: number) => latest.current.onChange(with_(v)),
      onCommit: (v: number) => latest.current.onCommit(with_(v)),
    };
  }

  /** Props for a slider bound to one coefficient of a mixer's row. */
  function bindRow(t: MixerTarget, row: 'red' | 'green' | 'blue', i: number) {
    const with_ = (v: number) => t.edit({ [row]: t.current().rows[row].map((c, j) => (j === i ? v : c)) });
    return {
      value: t.values[row][i]!,
      defaultValue: i === ['red', 'green', 'blue'].indexOf(row) ? 1 : 0,
      onChange: (v: number) => latest.current.onChange(with_(v)),
      onCommit: (v: number) => latest.current.onCommit(with_(v)),
    };
  }

  /** A "normalize" switch for a mixer's row. */
  const rowSwitch = (t: MixerTarget, row: 'red' | 'green' | 'blue', hint: string) => {
    const key = NORMALIZE_KEYS[row];
    return (
      <Switch.Root
        size="xs"
        colorPalette="orange"
        checked={t.values[key]}
        onCheckedChange={(d) => t.set({ [key]: d.checked })}
        title={hint}
      >
        <Switch.HiddenInput />
        <Switch.Control />
        <Switch.Label textStyle="2xs" color="fg.muted">
          Normalize
        </Switch.Label>
      </Switch.Root>
    );
  };

  /** A mixer mode's values, with the remembered angles (of mixer `id`) where they are undefined. */
  function mixerValues(id: string, mode: MixerMode, white: Vec3, rows: MixerRows) {
    const values = MIXER_MODES[mode].read(white, mixerMatrix(rows)) as Record<MixerKey, number> | null;
    if (!values) return null;
    for (const [angle, magnitude, zero] of MIXER_ANGLES[mode]) {
      if (Math.abs(values[magnitude] - zero) < ZERO_MAGNITUDE)
        values[angle] = angles.current[id]?.[`${mode}.${angle}`] ?? 0;
    }
    return values;
  }

  /**
   * The channel mixer's controls (Ansel's mixer modes) for a mixer: colour calibration's,
   * or one of colour balance's ranges.
   */
  function mixerControls(t: MixerTarget, view: MixerView, setView: (view: MixerView) => void) {
    const { white } = t;
    const matrix = mixerMatrix(t.values);
    return (
      <>
        {
          <HStack gap="2" alignItems="baseline">
            <Text textStyle="2xs" color="fg.subtle" flexShrink={0}>
              Edit as
            </Text>
            <CompactTabs label="Mixer view" value={view} onChange={setView}>
              {MIXER_VIEWS.map((m) => (
                <CompactTab key={m} value={m} title={MIXER_VIEW_TITLES[m]}>
                  {MIXER_VIEW_LABELS[m]}
                </CompactTab>
              ))}
            </CompactTabs>
          </HStack>
        }
        {view === 'primaries' && !primariesFromMatrix(white, matrix) && (
          <Text textStyle="2xs" color="fg.subtle">
            This mix is singular, so it can’t be shown as primaries. Edit it as channels, or reset the module.
          </Text>
        )}
        {view === 'primaries' && primariesFromMatrix(white, matrix) && (
          <>
            <ParamSlider
              key={`${t.keyPrefix}primaries-whiteHue`}
              label="White hue"
              min={-180}
              max={180}
              step={0.1}
              track={tracks.hue(0)}
              format={degrees}
              {...bindMixer(t, 'primaries', 'whiteHue')}
            />
            <ParamSlider
              key={`${t.keyPrefix}primaries-whitePurity`}
              label="White purity"
              min={0}
              max={0.1}
              hardMax={2}
              step={0.0005}
              format={(p) => p.toFixed(4)}
              {...bindMixer(t, 'primaries', 'whitePurity')}
            />
            {CHANNELS.map((c, i) => {
              const name = c.toLowerCase() as 'red' | 'green' | 'blue';
              return (
                <Fragment key={name}>
                  <ParamSlider
                    key={`${t.keyPrefix}primaries-${name}Hue`}
                    label={`${c} hue`}
                    min={-90}
                    max={90}
                    hardMin={-180}
                    hardMax={180}
                    step={0.1}
                    curve={HUE_SHIFT_90}
                    track={tracks.hueShift(PRIMARY_CSS_HUES[i]!, 90, HUE_SHIFT_90)}
                    format={shiftDegrees}
                    {...bindMixer(t, 'primaries', `${name}Hue`)}
                  />
                  <ParamSlider
                    key={`${t.keyPrefix}primaries-${name}Purity`}
                    label={`${c} purity`}
                    min={0}
                    max={2}
                    origin={1}
                    step={0.01}
                    track={tracks.saturation(PRIMARY_CSS_HUES[i]!)}
                    format={fmt.fixed2}
                    {...bindMixer(t, 'primaries', `${name}Purity`)}
                  />
                </Fragment>
              );
            })}
            <ParamSlider
              key={`${t.keyPrefix}primaries-gain`}
              label="Gain"
              min={0}
              max={2}
              origin={1}
              hardMin={-8}
              hardMax={8}
              step={0.01}
              track={tracks.grey}
              format={fmt.fixed2}
              {...bindMixer(t, 'primaries', 'gain')}
            />
          </>
        )}
        {view === 'whitePreserving' &&
          !whitePreservingFromMatrix(white, matrix) &&
          (() => {
            const clamped = withoutWhiteShift(white, matrix);
            return (
              <>
                <Text textStyle="2xs" color="fg.subtle">
                  This mix also shifts the white (a tint or a brightness change), which white-preserving primaries can’t
                  show.
                  {clamped && ' Removing the shift keeps each primary’s hue and saturation.'}
                </Text>
                {clamped && (
                  <Button size="2xs" variant="outline" alignSelf="start" onClick={() => t.set(mixerRows(clamped))}>
                    Remove the white shift
                  </Button>
                )}
              </>
            );
          })()}
        {view === 'whitePreserving' && whitePreservingFromMatrix(white, matrix) && (
          <>
            {CHANNELS.map((c, i) => {
              const name = c.toLowerCase() as 'red' | 'green' | 'blue';
              return (
                <Fragment key={name}>
                  <ParamSlider
                    key={`${t.keyPrefix}whitePreserving-${name}Rotation`}
                    label={`${c} rotation`}
                    min={-90}
                    max={90}
                    hardMin={-180}
                    hardMax={180}
                    step={0.1}
                    curve={HUE_SHIFT_90}
                    track={tracks.hueShift(PRIMARY_CSS_HUES[i]!, 90, HUE_SHIFT_90)}
                    format={shiftDegrees}
                    {...bindMixer(t, 'whitePreserving', `${name}Rotation`)}
                  />
                  <ParamSlider
                    key={`${t.keyPrefix}whitePreserving-${name}Saturation`}
                    label={`${c} saturation`}
                    min={-1}
                    max={1}
                    hardMax={2}
                    step={0.01}
                    track={tracks.saturation(PRIMARY_CSS_HUES[i]!)}
                    {...bindMixer(t, 'whitePreserving', `${name}Saturation`)}
                  />
                </Fragment>
              );
            })}
          </>
        )}
        {view === 'channels' &&
          (['red', 'green', 'blue'] as const).map((row, r) => (
            <Fragment key={row}>
              <HStack justify="space-between" pt={r ? '1' : '0'}>
                <Text textStyle="2xs" fontWeight="medium" color="fg.muted">
                  {CHANNELS[r]} output
                </Text>
                {rowSwitch(t, row, 'Scale the coefficients so that they add up to 1 (greys stay grey)')}
              </HStack>
              {CHANNELS.map((c, i) => (
                <ParamSlider
                  key={`${t.keyPrefix}channels-${row}-${i}`}
                  label={`Input ${c.toLowerCase()}`}
                  min={-2}
                  max={2}
                  step={0.01}
                  track={CHANNEL_TRACKS[i]}
                  format={fmt.fixed2}
                  {...bindRow(t, row, i)}
                />
              ))}
            </Fragment>
          ))}
      </>
    );
  }

  /** A "normalize" switch for a colour calibration page. */
  const normalizeSwitch = (e: CalibrationEditor, page: Channels, hint: string) => {
    const key = NORMALIZE_KEYS[page];
    return (
      <Switch.Root
        size="xs"
        colorPalette="orange"
        checked={e.values[key]}
        onCheckedChange={(d) => e.set({ [key]: d.checked })}
        title={hint}
      >
        <Switch.HiddenInput />
        <Switch.Control />
        <Switch.Label textStyle="2xs" color="fg.muted">
          Normalize
        </Switch.Label>
      </Switch.Root>
    );
  };

  /** Props for the slider that steps through filmic's bleach levels. */
  const bindBleach = (e: ReturnType<typeof editor<'filmic'>>) => {
    const with_ = (i: number) => e.edit({ bleach: BLEACH_LEVELS[i]! });
    return {
      value: BLEACH_LEVELS.indexOf(e.values.bleach),
      defaultValue: BLEACH_LEVELS.indexOf(defaultModuleParams.filmic.bleach),
      onChange: (i: number) => latest.current.onChange(with_(i)),
      onCommit: (i: number) => latest.current.onCommit(with_(i)),
    };
  };

  /**
   * Props for filmic's hardness slider: it shows the automatic one until moved, and
   * resetting it (to that value) goes back to automatic.
   */
  const bindHardness = (e: ReturnType<typeof editor<'filmic'>>) => {
    const auto = filmicAutoHardness(e.values);
    const with_ = (v: number) => {
      const reset = v === filmicAutoHardness(e.current());
      return e.edit(reset ? { autoHardness: true } : { autoHardness: false, hardness: v });
    };
    return {
      value: e.values.autoHardness ? auto : e.values.hardness,
      defaultValue: auto,
      onChange: (v: number) => latest.current.onChange(with_(v)),
      onCommit: (v: number) => latest.current.onCommit(with_(v)),
    };
  };

  // A drag on a filmic range slider works from the values it started with, so that a
  // clamped white or black doesn't drift.
  const rangeDrag = useRef<{ id: string; key: keyof FilmicRange; from: FilmicRange } | null>(null);

  /** Props for filmic's white, black and dynamic range scaling sliders, which move each other. */
  const bindRange = (e: ReturnType<typeof editor<'filmic'>>, key: keyof FilmicRange) => {
    const with_ = (v: number, done: boolean) => {
      const drag = rangeDrag.current;
      const from = drag && drag.id === e.id && drag.key === key ? drag.from : pickRange(e.current());
      rangeDrag.current = done ? null : { id: e.id, key, from };
      return e.edit(moveRange(from, key, v));
    };
    return {
      value: e.values[key],
      defaultValue: e.defaults[key],
      onChange: (v: number) => latest.current.onChange(with_(v, false)),
      onCommit: (v: number) => latest.current.onCommit(with_(v, true)),
    };
  };

  return (
    <Stack gap="1.5" py="1.5">
      {sections('exposure', [], (e) => (
        <>
          <ParamSlider
            label="Exposure"
            min={-4}
            max={4}
            hardMin={-10}
            hardMax={10}
            step={0.05}
            format={fmt.ev}
            track={tracks.grey}
            {...e.bind('ev')}
          />
          <ParamSlider
            label="Black level"
            min={0}
            max={0.1}
            hardMax={1}
            step={0.001}
            format={(v) => v.toFixed(3)}
            {...e.bind('black')}
          />
        </>
      ))}

      {sections('colorCalibration', [asShotIlluminant, detecting], (e) => {
        const page = e.view.calibration;
        const v = e.values;
        const light = illuminantXy(v, asShotIlluminant);
        const asShotStart = v.illuminant === 'asShot' ? asShotTemperature(asShotIlluminant) : null;
        // Handlers read the instance and the as-shot light when called (sliders keep their first ones).
        const temperaturePatch = (t: number) => setTemperature(e.current(), t, latest.current.asShotIlluminant);
        const adapts = v.illuminant === 'asShot' || v.adaptation !== 'none';
        const picksNeutral = shapeUi.pick?.kind === 'neutral' && shapeUi.pick.id === e.id;
        const white = mixerWhite(v);
        const matrix = mixerMatrix(v);
        const modified = (p: CalibrationPage) =>
          CALIBRATION_PAGE_KEYS[p].some((k) => JSON.stringify(v[k]) !== JSON.stringify(e.defaults[k]));
        return (
          <>
            {/* Tabs, not a select: they choose what the panel shows, not the image. */}
            <Tabs.Root
              size="sm"
              variant="line"
              value={page}
              onValueChange={(d) => e.setView({ calibration: d.value as CalibrationPage })}
            >
              <Tabs.List aria-label="Color calibration tabs" gap="0">
                {CALIBRATION_PAGES.map((p) => (
                  <Tabs.Trigger
                    key={p}
                    value={p}
                    title={CALIBRATION_PAGE_TITLES[p]}
                    h="7"
                    px="1.5"
                    flex="auto"
                    justifyContent="center"
                    textStyle="2xs"
                    position="relative"
                  >
                    {CALIBRATION_PAGE_LABELS[p]}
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
            {page === 'illuminant' && (
              <>
                {adapts && (
                  <>
                    <HStack gap="1.5">
                      <SelectRow label="Illuminant">
                        {(id) => (
                          <NativeSelect.Root size="xs" flex="1">
                            <NativeSelect.Field
                              id={id}
                              value={v.illuminant}
                              onChange={(ev) =>
                                e.set(switchIlluminant(e.current(), ev.target.value as Illuminant, asShotIlluminant))
                              }
                            >
                              {ILLUMINANTS.map((i) => (
                                <option key={i} value={i}>
                                  {ILLUMINANT_LABELS[i]}
                                </option>
                              ))}
                            </NativeSelect.Field>
                            <NativeSelect.Indicator />
                          </NativeSelect.Root>
                        )}
                      </SelectRow>
                      <Menu.Root
                        lazyMount
                        unmountOnExit
                        onSelect={(d) => latest.current.onDetectIlluminant(e.id, d.value as IlluminantDetection)}
                      >
                        <Menu.Trigger asChild>
                          <IconButton
                            aria-label="Detect the illuminant"
                            title="Detect the light from the image (like Ansel's AI detection)"
                            size="2xs"
                            variant="outline"
                            disabled={!e.enabled}
                            loading={detecting === e.id}
                          >
                            <WandSparkles />
                          </IconButton>
                        </Menu.Trigger>
                        <Portal>
                          <Menu.Positioner>
                            <Menu.Content minW="48">
                              <Menu.Item value="surfaces">Detect from surfaces</Menu.Item>
                              <Menu.Item value="edges">Detect from edges</Menu.Item>
                            </Menu.Content>
                          </Menu.Positioner>
                        </Portal>
                      </Menu.Root>
                      <IconButton
                        aria-label="Pick a neutral area"
                        title={
                          picksNeutral
                            ? 'Click or drag over something that should be neutral: gray, white or black (Esc to stop)'
                            : 'Pick the light from an area that should be neutral (gray, white or black)'
                        }
                        size="2xs"
                        variant={picksNeutral ? 'solid' : 'outline'}
                        colorPalette={picksNeutral ? 'orange' : undefined}
                        aria-pressed={picksNeutral}
                        disabled={!e.enabled}
                        onClick={() =>
                          latest.current.onShapeUi({ pick: picksNeutral ? null : { kind: 'neutral', id: e.id } })
                        }
                      >
                        <Pipette />
                      </IconButton>
                    </HStack>
                    {/* Under "as shot" too, at the camera light's temperature: dragging it
                        switches to daylight or black body. The same slider stays mounted
                        through the switch, so the drag goes on. */}
                    {(v.illuminant === 'daylight' || v.illuminant === 'blackBody' || asShotStart) && (
                      <ParamSlider
                        label="Temperature"
                        min={TEMPERATURE_SOFT[0]}
                        max={TEMPERATURE_SOFT[1]}
                        hardMin={TEMPERATURE_MIN}
                        hardMax={TEMPERATURE_MAX}
                        step={10}
                        track={TEMPERATURE_TRACK}
                        format={(t) => `${t.toFixed(0)} K`}
                        {...e.bind('temperature')}
                        value={asShotStart?.temperature ?? v.temperature}
                        onChange={(t) => latest.current.onChange(e.edit(temperaturePatch(t)))}
                        onCommit={(t) => latest.current.onCommit(e.edit(temperaturePatch(t)))}
                      />
                    )}
                    {v.illuminant === 'fluorescent' && (
                      <NativeSelect.Root size="xs">
                        <NativeSelect.Field
                          value={v.fluorescent}
                          onChange={(ev) => e.set({ fluorescent: ev.target.value as Fluorescent })}
                          aria-label="Fluorescent illuminant"
                        >
                          {FLUORESCENTS.map((f) => (
                            <option key={f} value={f}>
                              {FLUORESCENT_LABELS[f]}
                            </option>
                          ))}
                        </NativeSelect.Field>
                        <NativeSelect.Indicator />
                      </NativeSelect.Root>
                    )}
                    {v.illuminant === 'led' && (
                      <NativeSelect.Root size="xs">
                        <NativeSelect.Field
                          value={v.led}
                          onChange={(ev) => e.set({ led: ev.target.value as Led })}
                          aria-label="LED illuminant"
                        >
                          {LEDS.map((l) => (
                            <option key={l} value={l}>
                              {LED_LABELS[l]}
                            </option>
                          ))}
                        </NativeSelect.Field>
                        <NativeSelect.Indicator />
                      </NativeSelect.Root>
                    )}
                    {v.illuminant === 'custom' && (
                      <>
                        <ParamSlider
                          label="Hue"
                          min={0}
                          max={360}
                          step={0.1}
                          track={tracks.hue(180)}
                          format={(h) => `${h.toFixed(1)}°`}
                          {...bindHueChroma(e, 'hue')}
                        />
                        <ParamSlider
                          label="Chroma"
                          min={0}
                          max={100}
                          hardMax={200}
                          step={0.5}
                          format={(c) => c.toFixed(1)}
                          {...bindHueChroma(e, 'chroma')}
                        />
                      </>
                    )}
                  </>
                )}
                <Button
                  size="2xs"
                  variant="ghost"
                  alignSelf="start"
                  px="0"
                  onClick={() => e.setView({ calibrationAdvanced: !e.view.calibrationAdvanced })}
                >
                  {e.view.calibrationAdvanced ? <ChevronDown /> : <ChevronRight />} Adaptation and gamut
                </Button>
                {e.view.calibrationAdvanced && (
                  <>
                    <SelectRow label="Adaptation">
                      {(id) => (
                        <NativeSelect.Root size="xs" flex="1" disabled={v.illuminant === 'asShot'}>
                          <NativeSelect.Field
                            id={id}
                            value={v.illuminant === 'asShot' ? 'cat16' : v.adaptation}
                            onChange={(ev) => e.set({ adaptation: ev.target.value as Adaptation })}
                            title="Chromatic adaptation transform (as shot always uses CAT16)"
                          >
                            {ADAPTATIONS.map((a) => (
                              <option key={a} value={a}>
                                {ADAPTATION_LABELS[a]}
                              </option>
                            ))}
                          </NativeSelect.Field>
                          <NativeSelect.Indicator />
                        </NativeSelect.Root>
                      )}
                    </SelectRow>
                    <ParamSlider
                      label="Gamut compression"
                      min={0}
                      max={5}
                      hardMax={12}
                      step={0.01}
                      format={fmt.fixed2}
                      {...e.bind('gamut')}
                    />
                    <Switch.Root
                      size="xs"
                      colorPalette="orange"
                      checked={v.clip}
                      onCheckedChange={(d) => e.set({ clip: d.checked })}
                    >
                      <Switch.HiddenInput />
                      <Switch.Control />
                      <Switch.Label textStyle="2xs" color="fg.muted">
                        Clip negative RGB from gamut
                      </Switch.Label>
                    </Switch.Root>
                  </>
                )}
              </>
            )}
            {page === 'mixer' && mixerControls(calibrationMixer(e), e.view.mixer, (mixer) => e.setView({ mixer }))}
            {page === 'output' &&
              OUTPUT_GROUPS.map((g, r) => (
                <Fragment key={g.key}>
                  <HStack justify="space-between" pt={r ? '1' : '0'}>
                    <Text textStyle="2xs" fontWeight="medium" color="fg.muted">
                      {g.title}
                    </Text>
                    {normalizeSwitch(e, g.key, g.hint)}
                  </HStack>
                  {CHANNELS.map((c, i) => (
                    <ParamSlider
                      key={`output-${g.key}-${i}`}
                      label={c}
                      min={g.min}
                      max={g.max}
                      hardMin={g.hardMin}
                      hardMax={g.hardMax}
                      step={0.01}
                      track={CHANNEL_TRACKS[i]}
                      format={fmt.fixed2}
                      {...bindChannel(e, g.key, i)}
                    />
                  ))}
                </Fragment>
              ))}
          </>
        );
      })}

      {sections('colorBalance', [rangeView], (e) => {
        const page = e.view.balance;
        const range = e.view.balanceRange;
        const v = e.values;
        const differs = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);
        const shown = rangeView?.id === e.id ? rangeView.range : null;
        return (
          <>
            <PageTabs
              label="Color balance tabs"
              pages={BALANCE_PAGES}
              labels={BALANCE_PAGE_LABELS}
              titles={BALANCE_PAGE_TITLES}
              value={page}
              modified={(p) => BALANCE_PAGE_KEYS[p].some((k) => differs(v[k], e.defaults[k]))}
              onChange={(balance) => e.setView({ balance })}
            />
            {page === 'master' && (
              <>
                <ParamSlider
                  label="Hue shift"
                  min={-180}
                  max={180}
                  step={0.1}
                  curve={HUE_SHIFT_180}
                  track={tracks.hueShift(0, 180, HUE_SHIFT_180)}
                  format={shiftDegrees}
                  {...e.bind('hueShift')}
                />
                <ParamSlider label="Vibrance" min={-1} max={1} step={0.01} {...e.bind('vibrance')} />
                {BALANCE_GRADING.map((g) => (
                  <Fragment key={g.key}>
                    <Text
                      textStyle="xs"
                      fontFamily="label"
                      fontWeight="medium"
                      textTransform="uppercase"
                      letterSpacing="wider"
                      color="fg.subtle"
                      pt="2"
                      title={g.hint}
                    >
                      {g.title}
                    </Text>
                    {GRADING_LABELS.map((label, i) => (
                      <ParamSlider
                        key={`${g.key}-${i}`}
                        label={label}
                        min={-1}
                        max={1}
                        hardMin={-GRADING_HARD}
                        hardMax={GRADING_HARD}
                        step={0.01}
                        track={(g.key === 'brilliance' ? GRADING_GREY_TRACKS : GRADING_COLOR_TRACKS)[i]}
                        {...bindGrading(e, g.key, i)}
                      />
                    ))}
                  </Fragment>
                ))}
              </>
            )}
            {page === 'mixer' && (
              <>
                <HStack gap="2" alignItems="baseline">
                  <Text textStyle="2xs" color="fg.subtle" flexShrink={0}>
                    Range
                  </Text>
                  <CompactTabs label="Range" value={range} onChange={(r) => e.setView({ balanceRange: r })}>
                    {TONE_RANGES.map((r) => (
                      <CompactTab key={r} value={r} position="relative">
                        {RANGE_LABELS[r]}
                        {differs(v[r], e.defaults[r]) && (
                          <Box
                            position="absolute"
                            top="0.5"
                            right="0"
                            boxSize="1"
                            borderRadius="full"
                            bg="orange.solid"
                            aria-label="modified"
                          />
                        )}
                      </CompactTab>
                    ))}
                  </CompactTabs>
                </HStack>
                <ParamSlider
                  key={`${range}-temperature`}
                  label="Temperature"
                  min={TEMPERATURE_SOFT[0]}
                  max={TEMPERATURE_SOFT[1]}
                  hardMin={TEMPERATURE_MIN}
                  hardMax={TEMPERATURE_MAX}
                  step={10}
                  track={TEMPERATURE_TRACK}
                  format={(t) => `${t.toFixed(0)} K`}
                  {...bindRangeTemperature(e, range)}
                />
                {mixerControls(balanceMixer(e, range), e.view.mixer, (mixer) => e.setView({ mixer }))}
              </>
            )}
            {page === 'settings' && (
              <>
                <RangeGraph id={e.id} p={v} />
                {/* The graph's legend, and toggles for the overlay. */}
                <ButtonGroup size="2xs" variant="outline" attached w="full">
                  {TONE_RANGES.map((r, i) => (
                    <Button
                      key={r}
                      flex="1"
                      minW="0"
                      px="1"
                      gap="1"
                      variant={shown === i ? 'solid' : 'outline'}
                      colorPalette={shown === i ? 'orange' : 'gray'}
                      aria-pressed={shown === i}
                      disabled={!e.enabled}
                      title={`Show where the ${RANGE_LABELS[r].toLowerCase()} are over the image (on the module's input)`}
                      onClick={() => latest.current.onRangeView(shown === i ? null : { id: e.id, range: i })}
                    >
                      <Box boxSize="2" borderRadius="full" bg={RANGE_COLORS[r]} />
                      {RANGE_LABELS[r]}
                    </Button>
                  ))}
                </ButtonGroup>
                <ParamSlider
                  label="Fulcrum"
                  min={-4}
                  max={4}
                  hardMin={-10}
                  hardMax={10}
                  step={0.05}
                  format={fmt.ev}
                  {...e.bind('fulcrum')}
                />
                <ParamSlider
                  label="Mid-tones range"
                  min={0}
                  max={8}
                  hardMax={16}
                  step={0.05}
                  format={(r) => `${r.toFixed(2)} EV`}
                  {...e.bind('midtonesRange')}
                />
                <ParamSlider
                  label="Shadows fall-off"
                  min={0.1}
                  max={6}
                  hardMin={0.01}
                  hardMax={12}
                  step={0.05}
                  format={(r) => `${r.toFixed(2)} EV`}
                  {...e.bind('shadowsFalloff')}
                />
                <ParamSlider
                  label="Highlights fall-off"
                  min={0.1}
                  max={6}
                  hardMin={0.01}
                  hardMax={12}
                  step={0.05}
                  format={(r) => `${r.toFixed(2)} EV`}
                  {...e.bind('highlightsFalloff')}
                />
                <ParamSlider
                  label="White fulcrum"
                  min={0}
                  max={8}
                  hardMin={-6}
                  hardMax={16}
                  step={0.05}
                  format={fmt.ev}
                  {...e.bind('whiteFulcrum')}
                />
              </>
            )}
          </>
        );
      })}

      {sections('colorPrimaries', [], (e) => (
        <>
          <HStack gap="1" justify="space-between" role="radiogroup" aria-label="Primary">
            {PRIMARIES.map((name) => {
              const p = e.values[name];
              const edited = p.hue !== 0 || p.saturation !== 0 || p.brightness !== 0;
              return (
                <Box
                  key={name}
                  as="button"
                  role="radio"
                  aria-checked={e.view.primary === name}
                  aria-label={name}
                  title={name}
                  flex="1"
                  h="5"
                  borderRadius="sm"
                  bg={PRIMARY_SWATCHES[name]}
                  cursor="pointer"
                  position="relative"
                  outline={e.view.primary === name ? '2px solid' : 'none'}
                  outlineColor="fg"
                  outlineOffset="1px"
                  onClick={() => e.setView({ primary: name })}
                >
                  {edited && (
                    <Box
                      position="absolute"
                      top="1"
                      right="1"
                      boxSize="1.5"
                      borderRadius="full"
                      bg="white"
                      boxShadow="xs"
                    />
                  )}
                </Box>
              );
            })}
          </HStack>
          <ParamSlider
            key={`${e.view.primary}-hue`}
            label="Hue"
            min={-180}
            max={180}
            step={0.1}
            curve={HUE_SHIFT_180}
            track={tracks.hueShift(PRIMARY_HUES[e.view.primary], 180, HUE_SHIFT_180)}
            format={shiftDegrees}
            {...bindPrimary(e, e.view.primary, 'hue')}
          />
          <ParamSlider
            key={`${e.view.primary}-saturation`}
            label="Saturation"
            min={-100}
            max={100}
            step={0.1}
            curve={PRIMARY_SATURATION}
            track={tracks.saturation(PRIMARY_HUES[e.view.primary])}
            format={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} %`}
            {...bindPrimary(e, e.view.primary, 'saturation')}
          />
          <ParamSlider
            key={`${e.view.primary}-brightness`}
            label="Brightness"
            min={-0.25}
            max={0.25}
            hardMin={-1}
            hardMax={1}
            step={0.001}
            scale={100}
            curve={PRIMARY_BRIGHTNESS}
            track={tracks.brightness(PRIMARY_HUES[e.view.primary])}
            format={(v) => `${v > 0 ? '+' : ''}${(v * 100).toFixed(1)} %`}
            {...bindPrimary(e, e.view.primary, 'brightness')}
          />
          <Button
            size="2xs"
            variant="ghost"
            alignSelf="start"
            px="0"
            onClick={() => e.setView({ primariesAdvanced: !e.view.primariesAdvanced })}
          >
            {e.view.primariesAdvanced ? <ChevronDown /> : <ChevronRight />} Gamut and smoothing
          </Button>
          {e.view.primariesAdvanced && (
            <>
              <ParamSlider
                label="White level"
                min={-2}
                max={16}
                step={0.05}
                format={fmt.ev}
                {...e.bind('whiteLevel')}
              />
              <ParamSlider
                label="Gamut coverage"
                min={0}
                max={100}
                step={0.5}
                format={(v) => `${v.toFixed(1)} %`}
                {...e.bind('gamutCoverage')}
              />
              <ParamSlider
                label="Neutral protection"
                min={0}
                max={2}
                step={0.01}
                format={fmt.fixed2}
                {...e.bind('neutralProtection')}
              />
              <ParamSlider
                label="Brightness smoothing"
                min={1}
                max={100}
                step={0.5}
                format={(v) => `${v.toFixed(1)} %`}
                {...e.bind('brightnessSmoothing')}
              />
              <ParamSlider
                label="Saturation smoothing"
                min={0.01}
                max={2}
                step={0.01}
                format={fmt.fixed2}
                {...e.bind('saturationSmoothing')}
              />
              <ParamSlider
                label="Hue smoothing"
                min={0.01}
                max={6.28}
                step={0.01}
                scale={180 / Math.PI}
                format={(v) => `${((v * 180) / Math.PI).toFixed(0)}°`}
                {...e.bind('hueSmoothing')}
              />
            </>
          )}
        </>
      ))}

      {sections(
        'toneCurve',
        [toneInputs, fittingTone, toneView],
        (e) => {
          const v = e.values;
          const local = v.preserveDetail;
          // Preserving detail, the curve is linked and reads a norm.
          const independent = v.channels === 'independent' && !local;
          const norms = local ? RGB_NORMS.filter((n) => n !== 'none') : RGB_NORMS;
          const norm = local && v.preserveColors === 'none' ? 'norm' : v.preserveColors;
          const key = independent ? e.view.toneChannel : 'rgb';
          const channel = TONE_CHANNELS.indexOf(e.view.toneChannel);
          const range = toneCurveRange(v);
          const input = toneInputs[e.id];
          const bins = input?.bins.length === 3 ? input.bins[channel] : input?.bins[0];
          const showing = toneView?.id === e.id;
          /** Update the overlay, if it shows this instance. */
          const updateView = (patch: Partial<ToneCurveView>) => {
            const now = latest.current.toneView;
            if (now?.id === e.id) latest.current.onToneView({ ...now, ...patch });
          };
          const others = independent
            ? TONE_CHANNELS.filter((c) => c !== key).map((c) => ({
                values: toneToUnit(v[c]),
                color: TONE_CHANNEL_COLORS[c],
              }))
            : [];
          return (
            <>
              <HStack gap="2">
                {!local && (
                  <NativeSelect.Root size="xs" flex="1">
                    <NativeSelect.Field
                      value={v.channels}
                      onChange={(ev) => e.set({ channels: ev.target.value as ModuleParams['toneCurve']['channels'] })}
                      aria-label="Channels"
                    >
                      <option value="linked">RGB, linked</option>
                      <option value="independent">RGB, independent</option>
                    </NativeSelect.Field>
                    <NativeSelect.Indicator />
                  </NativeSelect.Root>
                )}
                {!independent && (
                  <NativeSelect.Root size="xs" flex="1">
                    <NativeSelect.Field
                      value={norm}
                      onChange={(ev) => e.set({ preserveColors: ev.target.value as RgbNorm })}
                      aria-label="Preserve colors"
                      title={
                        local
                          ? 'Preserve colors: what the mask is made of; the pixel is scaled as a whole, keeping its hue and saturation'
                          : 'Preserve colors: what the curve reads; the pixel is scaled as a whole, keeping its hue and saturation'
                      }
                    >
                      {norms.map((n) => (
                        <option key={n} value={n}>
                          {RGB_NORM_LABELS[n]}
                        </option>
                      ))}
                    </NativeSelect.Field>
                    <NativeSelect.Indicator />
                  </NativeSelect.Root>
                )}
                <IconButton
                  aria-label={showing ? 'Hide what the curve reads' : 'Show what the curve reads on the image'}
                  title={`Show what the curve reads on the image${local ? ' (its mask)' : ''}: black at the darkest node, white at the brightest; the selected node's tones in yellow`}
                  size="2xs"
                  variant={showing ? 'subtle' : 'outline'}
                  colorPalette={showing ? 'orange' : 'gray'}
                  aria-pressed={showing}
                  disabled={!e.enabled}
                  onClick={() =>
                    latest.current.onToneView(showing ? null : { id: e.id, channel: Math.max(0, channel), node: null })
                  }
                >
                  <Eye />
                </IconButton>
              </HStack>
              <Switch.Root
                size="xs"
                colorPalette="orange"
                checked={local}
                onCheckedChange={(d) => e.set({ preserveDetail: d.checked })}
                title="Preserve detail: read each area's tone from a smoothed, edge-aware mask rather than each pixel's own, so that areas move as a whole and keep their texture (tone equalizer). Best for shadows and highlights; contrast curves work best without it."
              >
                <Switch.HiddenInput />
                <Switch.Control />
                <Switch.Label textStyle="xs">Preserve detail</Switch.Label>
              </Switch.Root>
              {independent && (
                <CompactTabs
                  label="Channel"
                  value={e.view.toneChannel}
                  onChange={(c) => {
                    e.setView({ toneChannel: c });
                    updateView({ channel: TONE_CHANNELS.indexOf(c), node: null });
                  }}
                >
                  {TONE_CHANNELS.map((c) => (
                    <CompactTab key={c} value={c} textTransform="capitalize">
                      <Box boxSize="2" borderRadius="full" bg={TONE_CHANNEL_COLORS[c]} />
                      {c}
                    </CompactTab>
                  ))}
                </CompactTabs>
              )}
              <CurveEditor
                key={key}
                label={independent ? `Tones, ${key}` : 'Tones'}
                values={toneToUnit(v[key])}
                defaults={TONE_FLAT}
                neutral={0.5}
                left={signedEv(range[0])}
                right={signedEv(range[1])}
                histogram={bins && toneHistogram(bins, range)}
                overlay={
                  <ToneMarks
                    id={e.id}
                    range={range}
                    values={toneToUnit(v[key])}
                    channel={independent ? TONE_CHANNELS.indexOf(key as ToneChannel) : null}
                  />
                }
                onFocusChange={(node) => updateView({ node })}
                color={independent ? TONE_CHANNEL_COLORS[key as ToneChannel] : undefined}
                others={
                  v.strength === 1
                    ? others
                    : [
                        ...others,
                        // What applies, at this strength.
                        { values: toneToUnit(v[key].map((o) => o * v.strength)), color: 'var(--chakra-colors-fg)' },
                      ]
                }
                format={(i, value) => `${signedEv(toneNodeEv(i, range))}: ${signedEv(toneFromUnit([value])[0]!)}`}
                onChange={(values) => latest.current.onChange(e.edit({ [key]: toneFromUnit(values) }))}
                onCommit={(values) => e.set({ [key]: toneFromUnit(values) })}
              />
              <ParamSlider
                label="Darkest node"
                min={-14}
                max={0}
                hardMin={-16}
                hardMax={8}
                step={0.1}
                format={fmt.ev}
                track={tracks.grey}
                {...bindToneRange(e, 0)}
              />
              <ParamSlider
                label="Brightest node"
                min={-2}
                max={8}
                hardMin={-16}
                hardMax={8}
                step={0.1}
                format={fmt.ev}
                track={tracks.grey}
                {...bindToneRange(e, 1)}
              />
              <ParamSlider
                label="Strength"
                min={0}
                max={TONE_STRENGTH_MAX}
                step={0.01}
                scale={100}
                format={(s) => `${(s * 100).toFixed(0)} %`}
                {...e.bind('strength')}
              />
              {local && (
                <>
                  <ParamSlider
                    label="Smoothing"
                    min={0.005}
                    max={0.25}
                    hardMin={TONE_SMOOTHING_RANGE[0]}
                    hardMax={TONE_SMOOTHING_RANGE[1]}
                    step={0.001}
                    scale={100}
                    curve={LOG_CURVE}
                    format={(s) => `${(s * 100).toFixed(1)} %`}
                    {...e.bind('smoothing')}
                  />
                  <ParamSlider
                    label="Edge refinement"
                    min={0.1}
                    max={100}
                    hardMin={TONE_EDGE_RANGE[0]}
                    hardMax={TONE_EDGE_RANGE[1]}
                    step={0.01}
                    curve={LOG_CURVE}
                    format={fmt.fixed2}
                    {...e.bind('edgeRefinement')}
                  />
                </>
              )}
            </>
          );
        },
        (e) => (
          <IconButton
            aria-label="Auto-tune: fit the nodes to the image"
            title="Auto-tune: spread the nodes from the image's darkest to its brightest tones (A: all the auto-tunes)"
            size="2xs"
            variant="ghost"
            loading={fittingTone === e.id}
            onClick={() => latest.current.onFitToneCurve(e.id)}
          >
            <WandSparkles />
          </IconButton>
        ),
      )}

      {sections('contrastEqualizer', [], (e) => (
        <>
          <NativeSelect.Root size="xs">
            <NativeSelect.Field
              value={e.view.curve}
              onChange={(ev) => e.setView({ curve: ev.target.value as EqualizerCurve })}
              aria-label="Curve"
            >
              {EQUALIZER_CURVES.map((c) => (
                <option key={c} value={c}>
                  {EQUALIZER_LABELS[c]}
                </option>
              ))}
            </NativeSelect.Field>
            <NativeSelect.Indicator />
          </NativeSelect.Root>
          <CurveEditor
            label={EQUALIZER_LABELS[e.view.curve]}
            values={e.values[e.view.curve]}
            defaults={defaultModuleParams.contrastEqualizer[e.view.curve]}
            neutral={defaultModuleParams.contrastEqualizer[e.view.curve][0]!}
            // Finer around neutral: a detail gain is (2y)², ×2.25 a quarter of the way up.
            scale={EQUALIZER_SCALES[e.view.curve]}
            left="coarse"
            right="fine"
            onChange={(v) => latest.current.onChange(e.edit({ [e.view.curve]: v }))}
            onCommit={(v) => e.set({ [e.view.curve]: v })}
          />
          <ParamSlider label="Mix" min={-2} max={2} step={0.01} format={fmt.fixed2} {...e.bind('mix')} />
        </>
      ))}

      {sections(
        'filmic',
        [autoTuning],
        (e) => (
          <>
            <ParamSlider
              label="White relative exposure"
              min={1}
              max={10}
              hardMin={0.1}
              hardMax={16}
              step={0.05}
              format={fmt.ev}
              track={tracks.grey}
              {...bindRange(e, 'whiteExposure')}
            />
            <ParamSlider
              label="Black relative exposure"
              min={-14}
              max={-3}
              hardMin={-16}
              hardMax={-0.1}
              step={0.05}
              format={fmt.ev}
              track={tracks.grey}
              {...bindRange(e, 'blackExposure')}
            />
            <ParamSlider
              label="Dynamic range scaling"
              min={-50}
              max={200}
              step={1}
              origin={0}
              format={(v) => `${v > 0 ? '+' : ''}${v.toFixed(0)} %`}
              {...bindRange(e, 'dynamicRangeScaling')}
            />
            <ParamSlider
              label="Contrast"
              min={0.5}
              max={3}
              hardMin={0}
              hardMax={5}
              step={0.01}
              format={fmt.fixed2}
              {...e.bind('contrast')}
            />
            <ParamSlider
              label="Toe"
              min={0}
              max={100}
              step={0.5}
              format={(v) => `${v.toFixed(1)} %`}
              {...e.bind('toe')}
            />
            <ParamSlider
              label="Shoulder"
              min={0}
              max={100}
              step={0.5}
              format={(v) => `${v.toFixed(1)} %`}
              {...e.bind('shoulder')}
            />
            <ParamSlider
              label="Hue preservation"
              min={-100}
              max={100}
              step={1}
              format={(v) => `${v > 0 ? '+' : ''}${v.toFixed(0)} %`}
              {...e.bind('huePreservation')}
            />
            <ParamSlider
              label="AgX bleach"
              min={0}
              max={BLEACH_LEVELS.length - 1}
              step={1}
              detents
              format={(i) => BLEACH_LABELS[BLEACH_LEVELS[i]!]}
              {...bindBleach(e)}
            />
            <ParamSlider
              label={e.values.autoHardness ? 'Hardness (auto)' : 'Hardness'}
              min={1}
              max={10}
              step={0.01}
              format={fmt.fixed2}
              {...bindHardness(e)}
            />
            <ParamSlider
              label="Target black luminance"
              min={0}
              max={5}
              hardMax={20}
              step={0.001}
              curve={BLACK_TARGET_CURVE}
              format={(v) => `${v.toFixed(v < 1 ? 3 : 2)} %`}
              {...e.bind('blackTarget')}
            />
            <ParamSlider
              label="Target white luminance"
              min={50}
              max={100}
              hardMin={20}
              step={0.1}
              curve={WHITE_TARGET_CURVE}
              format={(v) => `${v.toFixed(1)} %`}
              {...e.bind('whiteTarget')}
            />
          </>
        ),
        (e) => (
          <IconButton
            aria-label="Auto-tune filmic"
            title="Auto-tune: set white and black relative exposure from the image (A: all the auto-tunes)"
            size="2xs"
            variant="ghost"
            disabled={!e.enabled}
            loading={autoTuning}
            onClick={() => latest.current.onAutoTuneFilmic()}
          >
            <WandSparkles />
          </IconButton>
        ),
      )}

      {sections('lut', [luts, missingLuts], (e) => {
        const current = e.values.lut;
        const known = current && [...luts.builtIn, ...luts.own].find((l) => l.id === current.id);
        const instance = params.modules.find((m) => m.id === e.id);
        const title = instance ? instanceTitle(params, instance) : MODULE_TITLES.lut;
        /** The recipe with this instance using `lut`. */
        const withLut = (p: EditParams, lut: LutChoice) =>
          updateInstance(p, 'lut', e.id, { enabled: true, params: { lut: { id: lut.id, name: lut.name } } });
        return (
          <Stack gap="2" py="1">
            <SelectRow label="LUT">
              {(id) => (
                <LutMenu
                  triggerId={id}
                  title={title}
                  current={current}
                  builtIn={luts.builtIn}
                  own={luts.own}
                  local={luts.local}
                  onPick={(lut) => latest.current.onCommit(withLut(endPreview(), lut), `${title}: ${lut.name}`)}
                  onPreview={(lut) => preview(lut === undefined ? null : (p) => withLut(p, lut))}
                  onEndPreview={endPreview}
                  recipeFor={(lut) => withLut(beforePreview(), lut)}
                  onAdd={(file) =>
                    void latest.current.onAddLut(file).then((lut) => {
                      if (lut) commit((p) => withLut(p, lut), `${title}: ${lut.name}`);
                    })
                  }
                  onRename={(lut, name) => latest.current.onRenameLut(lut, name)}
                  onRemove={(lut) => latest.current.onRemoveLut(lut)}
                />
              )}
            </SelectRow>
            <SelectRow label="Interp.">
              {(id) => (
                <NativeSelect.Root size="xs" flex="1" title="How colours between the LUT’s nodes are computed">
                  <NativeSelect.Field
                    id={id}
                    value={e.values.interpolation}
                    onChange={(ev) => e.set({ interpolation: ev.target.value as LutInterpolation })}
                  >
                    {LUT_INTERPOLATIONS.map((i) => (
                      <option key={i} value={i}>
                        {INTERPOLATION_LABELS[i]}
                      </option>
                    ))}
                  </NativeSelect.Field>
                  <NativeSelect.Indicator />
                </NativeSelect.Root>
              )}
            </SelectRow>
            {current && !current.id && (
              <Text textStyle="xs" color="fg.warning" data-lut-waiting>
                “{current.name}” isn’t one of your LUTs yet
                {current.path ? ` (where this photo was edited: ${current.path})` : ''}: add that file to use it. Photos
                waiting for it pick it up.
              </Text>
            )}
            {current && current.id && missingLuts.has(current.id) && (
              <Text textStyle="xs" color="fg.warning">
                “{current.name || 'This LUT'}” isn’t available{luts.local ? ' in this browser' : ''}: add its file again
                to use it.
              </Text>
            )}
            {known?.credit && (
              <Text textStyle="2xs" color="fg.subtle">
                {known.credit}
              </Text>
            )}
          </Stack>
        );
      })}

      {sections('glow', [], (e) => (
        <>
          <HStack gap="2" alignItems="baseline">
            <Text textStyle="2xs" color="fg.subtle" flexShrink={0}>
              Shape
            </Text>
            <CompactTabs label="Glow shape" value={e.values.shape} onChange={(shape) => e.set({ shape })}>
              {GLOW_SHAPES.map((s) => (
                <CompactTab key={s} value={s} title={GLOW_SHAPE_TITLES[s]}>
                  {GLOW_SHAPE_LABELS[s]}
                </CompactTab>
              ))}
            </CompactTabs>
          </HStack>
          <ParamSlider
            label="Threshold"
            min={-4}
            max={5}
            hardMin={-8}
            hardMax={8}
            step={0.05}
            format={fmt.ev}
            track={tracks.grey}
            {...e.bind('threshold')}
          />
          <ParamSlider label="Threshold softness" {...percent} max={1} {...e.bind('softness')} />
          <ParamSlider
            label="Radius"
            min={0}
            max={500}
            hardMax={2000}
            step={1}
            curve={GLOW_RADIUS_CURVE}
            format={(v) => `${v.toFixed(0)} px`}
            {...e.bind('radius')}
          />
          <ParamSlider
            label="Falloff"
            min={-1}
            max={1}
            step={0.01}
            format={(v) =>
              v < -0.005 ? `tight ${Math.round(-v * 100)} %` : v > 0.005 ? `long ${Math.round(v * 100)} %` : 'even'
            }
            {...e.bind('falloff')}
          />
          {e.values.shape !== 'round' && (
            <>
              <ParamSlider
                key={`angle-${e.values.shape}`}
                label="Angle"
                min={e.values.shape === 'streak' ? -90 : -180}
                max={e.values.shape === 'streak' ? 90 : 180}
                hardMin={-180}
                hardMax={180}
                step={0.1}
                format={degrees}
                {...e.bind('angle')}
              />
              <ParamSlider
                label="Thickness"
                {...percent}
                max={0.5}
                hardMax={1}
                step={0.005}
                format={(v) => `${(v * 100).toFixed(1)} %`}
                {...e.bind('thickness')}
              />
            </>
          )}
          <ParamSlider
            label="Strength"
            min={0}
            max={5}
            hardMax={20}
            step={0.05}
            format={fmt.fixed2}
            {...e.bind('strength')}
          />
          <ParamSlider
            label="Tint hue"
            min={-180}
            max={180}
            step={0.1}
            track={tracks.hue(0)}
            format={degrees}
            {...e.bind('hue')}
          />
          <ParamSlider
            label="Tint saturation"
            {...percent}
            max={1}
            track={tracks.saturation(e.values.hue)}
            {...e.bind('saturation')}
          />
        </>
      ))}

      {sections('diffuse', [], (e) => {
        const px = (v: number) => `${v.toFixed(0)} px`;
        return (
          <>
            <ParamSlider
              label="Iterations"
              min={1}
              max={8}
              hardMax={500}
              step={1}
              format={(v) => v.toFixed(0)}
              {...e.bind('iterations')}
            />
            <ParamSlider
              label="Central radius"
              min={0}
              max={1024}
              hardMax={4096}
              step={1}
              curve={DIFFUSE_RADIUS_CURVE}
              format={px}
              {...e.bind('radiusCenter')}
            />
            <ParamSlider
              label="Radius span"
              min={0}
              max={1024}
              hardMax={4096}
              step={1}
              curve={DIFFUSE_RADIUS_CURVE}
              format={px}
              {...e.bind('radius')}
            />
            <GroupTitle hint="Negative sharpens, positive diffuses. 1st and 2nd act on the low frequencies, 3rd and 4th on the details; odd orders follow the low frequencies' edges, even ones the details'.">
              Speed (sharpen ↔ diffuse)
            </GroupTitle>
            {DIFFUSE_ORDERS.map((label, i) => (
              <ParamSlider
                key={label}
                label={label}
                min={-1}
                max={1}
                step={0.005}
                format={fmt.signed2}
                {...e.bind(`speed${i + 1}` as 'speed1')}
              />
            ))}
            <Button
              size="2xs"
              variant="ghost"
              alignSelf="start"
              px="0"
              onClick={() => e.setView({ diffuseAdvanced: !e.view.diffuseAdvanced })}
            >
              {e.view.diffuseAdvanced ? <ChevronDown /> : <ChevronRight />} Direction, edges and inpainting
            </Button>
            {e.view.diffuseAdvanced && (
              <>
                <GroupTitle hint="0 diffuses in every direction; positive along edges, negative across them.">
                  Direction
                </GroupTitle>
                {DIFFUSE_ORDERS.map((label, i) => (
                  <ParamSlider
                    key={label}
                    label={label}
                    min={-10}
                    max={10}
                    step={0.05}
                    format={fmt.signed2}
                    {...e.bind(`anisotropy${i + 1}` as 'anisotropy1')}
                  />
                ))}
                <GroupTitle>Edge management</GroupTitle>
                <ParamSlider
                  label="Sharpness"
                  min={-1}
                  max={1}
                  step={0.01}
                  format={fmt.signed2}
                  {...e.bind('sharpness')}
                />
                <ParamSlider
                  label="Edge sensitivity"
                  min={0}
                  max={6}
                  step={0.01}
                  format={fmt.fixed2}
                  {...e.bind('edgeSensitivity')}
                />
                <ParamSlider
                  label="Edge threshold"
                  min={-2}
                  max={2}
                  step={0.01}
                  format={fmt.signed2}
                  {...e.bind('edgeThreshold')}
                />
                <GroupTitle hint="Only diffuse where a channel is brighter than this, starting from noise: reconstructs clipped highlights.">
                  Inpainting
                </GroupTitle>
                <ParamSlider
                  label="Luminance threshold"
                  min={0}
                  max={8}
                  step={0.01}
                  format={(v) => (v > 0 ? v.toFixed(2) : 'off')}
                  {...e.bind('luminanceThreshold')}
                />
              </>
            )}
          </>
        );
      })}

      {sections('lens', [lensCorrection, lensShot], (e) => {
        const lensfun = e.values.lensfun ?? null;
        // Lensfun's profiles may lack a part (no calibration of it for this shot).
        const off = (part: 'distortion' | 'tca' | 'vignetting') => (lensfun ? !lensfun[part] : !lensCorrection);
        return (
          <>
            <LensSource
              embedded={lensCorrection}
              lensfun={lensfun}
              shot={lensShot}
              onPick={(profile) =>
                commit(
                  (p) => setLensProfile(p, e.id, profile),
                  `${MODULE_TITLES.lens}: ${profile ? profile.lens : 'camera data'}`,
                )
              }
            />
            <ParamSlider label="Distortion" disabled={off('distortion')} {...percent} {...e.bind('distortion')} />
            <ParamSlider label="Chromatic aberration" disabled={off('tca')} {...percent} {...e.bind('tca')} />
            <ParamSlider label="Vignetting" disabled={off('vignetting')} {...percent} {...e.bind('vignetting')} />
          </>
        );
      })}

      {sections('geometry', [cropping, aspect, guides, fittingPerspective], (e) => (
        <>
          <HStack justify="space-between">
            <ButtonGroup size="xs" variant="outline" attached>
              <IconButton aria-label="Rotate left" onClick={() => e.set({ rotation: (e.values.rotation + 3) % 4 })}>
                <RotateCcwSquare />
              </IconButton>
              <IconButton aria-label="Rotate right" onClick={() => e.set({ rotation: (e.values.rotation + 1) % 4 })}>
                <RotateCwSquare />
              </IconButton>
              <IconButton
                aria-label="Flip horizontally"
                variant={e.values.flipHorizontal ? 'solid' : 'outline'}
                onClick={() => e.set({ flipHorizontal: !e.values.flipHorizontal })}
              >
                <TrianglesCenterlineDashedVertical />
              </IconButton>
            </ButtonGroup>
            <Button
              size="xs"
              variant={cropping ? 'solid' : 'outline'}
              colorPalette={cropping ? 'orange' : 'gray'}
              onClick={() => latest.current.onStartCrop()}
            >
              <Crop /> {cropping ? 'Cropping…' : 'Crop'}
            </Button>
          </HStack>
          <HStack>
            <SelectRow label="Aspect">
              {(id) => (
                <NativeSelect.Root size="xs" flex="1">
                  <NativeSelect.Field
                    id={id}
                    value={aspect.preset}
                    onChange={(e) => latest.current.onAspectChange(e.target.value)}
                  >
                    {ASPECTS.map((a) => (
                      <option key={a.value} value={a.value}>
                        {a.value === 'custom' ? a.label : aspectLabel(a.label, aspect.flipped)}
                      </option>
                    ))}
                  </NativeSelect.Field>
                  <NativeSelect.Indicator />
                </NativeSelect.Root>
              )}
            </SelectRow>
            <IconButton
              size="xs"
              variant="outline"
              aria-label="Swap crop width and height"
              title="Swap crop width and height"
              onClick={() => latest.current.onFlipAspect()}
            >
              <ArrowLeftRight />
            </IconButton>
            <Button
              size="xs"
              variant="ghost"
              disabled={!isCropped(e.values.crop)}
              onClick={() => e.set({ crop: { ...defaultModuleParams.geometry.crop } })}
            >
              Uncrop
            </Button>
          </HStack>
          {aspect.preset === 'custom' && (
            <Input
              // Uncontrolled, applied on Enter or blur: half-typed ratios would reshape the
              // crop. The key resets it when the ratio changes elsewhere (e.g. swapped).
              key={`${aspect.custom}-${aspect.flipped}`}
              size="xs"
              variant="subtle"
              defaultValue={aspect.flipped ? flipRatioText(aspect.custom) : aspect.custom}
              placeholder="Ratio, e.g. 51:48 or 16/9"
              aria-label="Custom crop aspect ratio"
              aria-invalid={aspect.custom.trim() !== '' && parseAspect(aspect.custom) === null}
              onBlur={(e) => {
                const field = e.currentTarget;
                if (field.value !== field.defaultValue) latest.current.onCustomAspectChange(field.value);
              }}
              onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
            />
          )}
          <ParamSlider
            label="Straighten"
            min={-45}
            max={45}
            step={0.1}
            format={(v) => `${v.toFixed(1)}°`}
            {...e.bind('angle')}
          />
          <PerspectiveTools
            guides={guides}
            fitting={fittingPerspective}
            onGuides={() => latest.current.onStartGuides()}
            onFit={(mode) => latest.current.onFitPerspective(mode)}
          />
          <ParamSlider label="Vertical" min={-40} max={40} step={0.1} format={degrees} {...e.bind('vertical')} />
          <ParamSlider label="Horizontal" min={-40} max={40} step={0.1} format={degrees} {...e.bind('horizontal')} />
          <ParamSlider
            label="Shear"
            min={-0.5}
            max={0.5}
            step={0.005}
            format={(v) => v.toFixed(3)}
            {...e.bind('shear')}
          />
          <ParamSlider label="Aspect" min={-1} max={1} step={0.01} format={fmt.fixed2} {...e.bind('aspect')} />
          <AutoCropSelect value={e.values.autoCrop} onChange={(autoCrop) => e.set({ autoCrop })} />
        </>
      ))}
      {sections('retouch', [shapeUi, retouchShapes], (e) => {
        const ui = shapeUi;
        const setUi = (patch: Partial<ShapeUi>) => latest.current.onShapeUi(patch);
        // The overlay edits one instance at a time.
        const editing = isEditing(ui, 'retouch', e.id);
        const spots = e.values.spots;
        const sel = editing && ui.selected !== null && ui.selected < spots.length ? ui.selected : null;
        const spot = sel === null ? null : spots[sel]!;
        const shape = spot ? params.shapes?.[spot.shape] : undefined;
        const name = () => {
          const m = latest.current.params.modules.find((x) => x.id === e.id);
          return m ? instanceTitle(latest.current.params, m) : MODULE_TITLES.retouch;
        };
        /** Props for a slider bound to a field of the selected spot. */
        const bindSpot = (index: number, key: 'opacity' | 'radius') => {
          const with_ = (v: number) => updateSpot(latest.current.params, e.id, index, { [key]: v });
          return {
            value: spots[index]![key],
            defaultValue: defaultSpot[key],
            onChange: (v: number) => latest.current.onChange(with_(v)),
            onCommit: (v: number) => latest.current.onCommit(with_(v)),
          };
        };
        /** The recipe with the settings of shape `id` (the selected spot's) patched. */
        const withSettings = (id: string, patch: Partial<ShapeSettings>) => {
          const current = latest.current.params.shapes?.[id];
          return current
            ? updateShape(latest.current.params, id, withShapeSettings(current, patch))
            : latest.current.params;
        };
        const settings = shapeSettings(shape);
        return (
          <>
            <ShapeToolBar ui={ui} target="retouch" id={e.id} kind="retouch" noun="spots" onUi={setUi} />
            <SelectRow label="New spots">
              {(id) => (
                <NativeSelect.Root size="xs" flex="1">
                  <NativeSelect.Field
                    id={id}
                    value={ui.mode}
                    onChange={(ev) => setUi({ mode: ev.target.value as SpotMode })}
                  >
                    {SPOT_MODES.map((mode) => (
                      <option key={mode} value={mode}>
                        {SPOT_MODE_LABELS[mode]}
                      </option>
                    ))}
                  </NativeSelect.Field>
                  <NativeSelect.Indicator />
                </NativeSelect.Root>
              )}
            </SelectRow>
            {ui.tool === 'brush' && editing && <BrushSettings ui={ui} onUi={setUi} />}
            {spots.length === 0 ? (
              <Text textStyle="2xs" color="fg.subtle">
                Pick a shape, then click or drag on the image to add a spot
              </Text>
            ) : (
              // Scrolls on its own: some images have many spots.
              <Stack
                gap="0"
                maxH="44"
                position="relative"
                overflowY="auto"
                borderWidth={spots.length > 7 ? '1px' : 0}
                borderRadius="l2"
              >
                {spots.map((s, i) => (
                  <HStack key={i} gap="0" ref={i === sel ? scrollIntoList : undefined}>
                    <Button
                      size="2xs"
                      flex="1"
                      justifyContent="flex-start"
                      variant={i === sel ? 'subtle' : 'ghost'}
                      colorPalette={i === sel ? 'orange' : 'gray'}
                      onClick={() =>
                        setUi({ editing: true, target: 'retouch', instance: e.id, kind: 'retouch', selected: i })
                      }
                    >
                      {i + 1}. {SPOT_MODE_LABELS[s.mode]}
                      <Text as="span" color="fg.subtle">
                        {params.shapes?.[s.shape] ? SHAPE_LABELS[params.shapes[s.shape]!.type] : ''}
                      </Text>
                    </Button>
                    <IconButton
                      size="2xs"
                      variant="ghost"
                      aria-label={`Delete spot ${i + 1}`}
                      onClick={() => {
                        commit((p) => removeSpot(p, e.id, i), `${name()}: spot removed`);
                        if (sel !== null && sel >= i) setUi({ selected: sel === i ? null : sel - 1 });
                      }}
                    >
                      <Trash2 />
                    </IconButton>
                  </HStack>
                ))}
              </Stack>
            )}
            {spot && sel !== null && (
              <Stack gap="1.5" key={sel}>
                <SelectRow label={`Spot ${sel + 1}`}>
                  {(id) => (
                    <NativeSelect.Root size="xs" flex="1">
                      <NativeSelect.Field
                        id={id}
                        value={spot.mode}
                        onChange={(ev) =>
                          commit(
                            (p) => updateSpot(p, e.id, sel, { mode: ev.target.value as SpotMode }),
                            `${name()}: spot mode`,
                          )
                        }
                      >
                        {SPOT_MODES.map((mode) => (
                          <option key={mode} value={mode}>
                            {SPOT_MODE_LABELS[mode]}
                          </option>
                        ))}
                      </NativeSelect.Field>
                      <NativeSelect.Indicator />
                    </NativeSelect.Root>
                  )}
                </SelectRow>
                <ParamSlider
                  label="Opacity"
                  min={0}
                  max={1}
                  step={0.01}
                  scale={100}
                  format={(v) => `${Math.round(v * 100)} %`}
                  {...bindSpot(sel, 'opacity')}
                />
                {settings && (
                  <ShapeSettingsSliders
                    settings={settings}
                    opacity={false}
                    onChange={(patch) => latest.current.onChange(withSettings(spot.shape, patch))}
                    onCommit={(patch, what) =>
                      latest.current.onCommit(withSettings(spot.shape, patch), `${name()}: spot ${what}`)
                    }
                  />
                )}
                {spot.mode === 'blur' && (
                  <ParamSlider
                    label="Blur radius"
                    min={0}
                    max={100}
                    step={0.5}
                    format={(v) => `${v.toFixed(1)} px`}
                    {...bindSpot(sel, 'radius')}
                  />
                )}
                {spot.mode === 'fill' && (
                  <HStack justify="space-between">
                    <Text textStyle="xs">Fill color</Text>
                    <input
                      type="color"
                      aria-label="Fill color"
                      value={rec2020ToHex(spot.color)}
                      onChange={(ev) =>
                        latest.current.onCommit(
                          updateSpot(latest.current.params, e.id, sel, { color: hexToRec2020(ev.target.value) }),
                        )
                      }
                    />
                  </HStack>
                )}
              </Stack>
            )}
          </>
        );
      })}
      {sections('multipleExposure', [missingExposures], (e) => {
        const photo = e.values.photo;
        const instance = params.modules.find((m) => m.id === e.id);
        const title = instance ? instanceTitle(params, instance) : MODULE_TITLES.multipleExposure;
        const choose = () =>
          void latest.current.onChooseExposure(photo).then((picked) => {
            if (picked)
              commit(
                (p) => updateInstance(p, 'multipleExposure', e.id, { enabled: true, params: { photo: picked } }),
                `${title}: ${picked.name}`,
              );
          });
        return (
          <>
            <SelectRow label="Photo">
              {(id) => (
                <Button
                  id={id}
                  size="xs"
                  variant="outline"
                  flex="1"
                  minW="0"
                  justifyContent="start"
                  onClick={choose}
                  title="The photo to blend in"
                  data-exposure-photo
                >
                  <Text truncate>{photo ? photo.name || 'Unnamed photo' : 'Choose a photo…'}</Text>
                </Button>
              )}
            </SelectRow>
            {photo && missingExposures.has(photo.sha256) && (
              <Text textStyle="xs" color="fg.warning">
                “{photo.name || 'This photo'}” isn’t available: it was deleted, or opened from another file. Choose it
                again to blend it in.
              </Text>
            )}
            <SelectRow label="Blend">
              {(id) => (
                <NativeSelect.Root size="xs" flex="1" title={EXPOSURE_BLEND_HINTS[e.values.blend]}>
                  <NativeSelect.Field
                    id={id}
                    value={e.values.blend}
                    onChange={(ev) => e.set({ blend: ev.target.value as ExposureBlend })}
                  >
                    {EXPOSURE_BLENDS.map((b) => (
                      <option key={b} value={b}>
                        {EXPOSURE_BLEND_LABELS[b]}
                      </option>
                    ))}
                  </NativeSelect.Field>
                  <NativeSelect.Indicator />
                </NativeSelect.Root>
              )}
            </SelectRow>
            <ParamSlider
              label="Balance"
              min={-4}
              max={4}
              hardMin={-10}
              hardMax={10}
              step={0.05}
              format={fmt.ev}
              track={tracks.grey}
              {...e.bind('balance')}
            />
            {(e.values.blend === 'lighten' || e.values.blend === 'darken') && (
              <ParamSlider
                label="Transition"
                min={0}
                max={4}
                hardMax={10}
                step={0.05}
                format={fmt.ev}
                {...e.bind('transition')}
              />
            )}
            <SelectRow label="Turn">
              {(id) => (
                <ButtonGroup id={id} size="xs" variant="outline" attached>
                  <IconButton
                    aria-label="Rotate the other photo left"
                    title="Rotate left"
                    onClick={() => e.set({ rotation: (e.values.rotation + 3) % 4 })}
                  >
                    <RotateCcwSquare />
                  </IconButton>
                  <IconButton
                    aria-label="Rotate the other photo right"
                    title="Rotate right"
                    onClick={() => e.set({ rotation: (e.values.rotation + 1) % 4 })}
                  >
                    <RotateCwSquare />
                  </IconButton>
                  <IconButton
                    aria-label="Flip the other photo horizontally"
                    title="Flip horizontally"
                    variant={e.values.flipHorizontal ? 'solid' : 'outline'}
                    onClick={() => e.set({ flipHorizontal: !e.values.flipHorizontal })}
                  >
                    <TrianglesCenterlineDashedVertical />
                  </IconButton>
                </ButtonGroup>
              )}
            </SelectRow>
          </>
        );
      })}
      {sections('rawDenoise', [denoise, iso], (e) => {
        const v = e.values;
        const corrections = (['Red', 'Green', 'Blue'] as const).map((label, c) => {
          const with_ = (x: number) =>
            e.edit({ corrections: v.corrections.map((y, i) => (i === c ? x : y)) as [number, number, number] });
          return (
            <ParamSlider
              key={label}
              label={`${label} correction`}
              min={0.5}
              max={8}
              step={0.01}
              format={fmt.fixed2}
              value={v.corrections[c]!}
              defaultValue={e.defaults.corrections[c]!}
              // Read when moved: the slider keeps its first handlers.
              onChange={(x) => latest.current.onChange(with_(x))}
              onCommit={(x) => latest.current.onCommit(with_(x))}
            />
          );
        });
        return (
          <>
            {e.enabled && (
              <DenoiseState
                status={denoise}
                model={v.model}
                onUpgrade={() => e.set({ model: { ...v.model, version: LATEST_DENOISE_VERSION } })}
              />
            )}
            {iso !== null && (
              <Text textStyle="xs" color="fg.muted" data-denoise-iso>
                Shot at{' '}
                <Text as="span" fontFamily="numeric" fontVariantNumeric="tabular-nums" color="fg">
                  ISO {iso}
                </Text>
              </Text>
            )}
            <ParamSlider label="Strength" {...percent} max={1} {...e.bind('strength')} />
            <SelectRow label="Model">
              {(id) => (
                <NativeSelect.Root size="xs" flex="1">
                  <NativeSelect.Field
                    id={id}
                    value={v.model.size}
                    onChange={(ev) => e.set({ model: { ...v.model, size: ev.target.value as DenoiseSize } })}
                    title="Larger models remove noise better, and take longer"
                  >
                    {DENOISE_SIZES.map((size) => (
                      <option key={size} value={size}>
                        {DENOISE_SIZE_LABELS[size]} ({megabytes({ ...v.model, size })})
                      </option>
                    ))}
                  </NativeSelect.Field>
                  <NativeSelect.Indicator />
                </NativeSelect.Root>
              )}
            </SelectRow>
            <SelectRow label="Variant">
              {(id) => (
                <NativeSelect.Root size="xs" flex="1">
                  <NativeSelect.Field
                    id={id}
                    value={v.model.variant}
                    onChange={(ev) => e.set({ model: { ...v.model, variant: ev.target.value as DenoiseVariant } })}
                    title="Multiscale also looks at a downscaled image: less blotchy colour noise"
                  >
                    <option value="multi">Multiscale</option>
                    <option value="single">Single scale</option>
                  </NativeSelect.Field>
                  <NativeSelect.Indicator />
                </NativeSelect.Root>
              )}
            </SelectRow>
            <Button
              size="2xs"
              variant="ghost"
              alignSelf="start"
              px="0"
              onClick={() => e.setView({ denoiseAdvanced: !e.view.denoiseAdvanced })}
            >
              {e.view.denoiseAdvanced ? <ChevronDown /> : <ChevronRight />} Noise corrections
            </Button>
            {e.view.denoiseAdvanced && (
              <>
                <ParamSlider label="Noise level" {...percent} {...e.bind('noiseLevel')} />
                {corrections}
              </>
            )}
          </>
        );
      })}
      <RenameDialog
        title={`Rename ${renamed ? MODULE_TITLES[renamed.kind].toLowerCase() : 'module'}`}
        hint="Leave empty to number it automatically."
        maxLength={60}
        open={!!renamed}
        name={renamed?.label ?? null}
        placeholder={renamed ? MODULE_TITLES[renamed.kind] : ''}
        onClose={onRenameClose}
        onRename={onRename}
      />
      {savingPreset && (
        <SavePresetDialog
          key={savingPreset.id}
          kind={savingPreset.kind}
          title={savingPreset.title}
          params={
            params.modules.find((m) => m.id === savingPreset.id)?.params ?? defaultModuleParams[savingPreset.kind]
          }
          mask={params.modules.find((m) => m.id === savingPreset.id)?.mask}
          shapes={params.shapes}
          existing={props.presets[savingPreset.kind] ?? NO_PRESETS}
          onClose={onSavePresetClose}
          onSave={onSavePreset}
        />
      )}
    </Stack>
  );
});
