/**
 * What a module's controls (`modules/`) get from the panel (`ModulePanel.tsx`).
 *
 * A module's section re-renders only when what it shows changes (`Section`): its
 * instance and view, given by the panel, and the props its controls take besides the
 * editor, which the panel compares as the section's dependencies. So controls read the
 * recipe and the panel's state in render only through those props: whatever they don't
 * take, they can't show stale. Handlers, which run later, read the latest through
 * `usePanel()`.
 */
import type { ComponentType } from 'react';
import type { MapStates } from '../../api/maps.ts';
import type { MapKind } from '@rawtisserie/pipeline';
import { createContext, useContext, useRef } from 'react';
import type {
  EditParams,
  LensfunShot,
  ModuleInstance,
  ModuleKind,
  ModuleParams,
  ModulePreset,
  PhotoRef,
  Xy,
} from '@rawtisserie/pipeline';
import type { CropAspect } from '../aspect.ts';
import type { LutChoice, LutLibrary } from '../luts.ts';
import type { PresetLibrary } from '../presets.tsx';
import type {
  DenoiseStatus,
  IlluminantDetection,
  PerspectiveFit,
  ToneCurveInput,
  ToneCurveView,
  ToneRangeView,
} from '../protocol.ts';
import type { ShapeUi } from '../retouch.ts';
import type { ShapeSettings } from '../shapeSettings.ts';
import type { ShapeType } from '@rawtisserie/pipeline';
import type { InstanceView, PanelFocus } from './chrome.tsx';

/** What the module panel gets from the developer. */
/** The auto-tune running, if any: filmic's "Max range" (`max`), or any other (`auto`). */
export type AutoTuning = 'auto' | 'max' | null;

export interface ModulePanelProps {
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
  /**
   * Measure filmic's white/black relative exposures on the image: the default range
   * widened to the scene's, or with `fit` the scene's alone ("Max range").
   */
  onAutoTuneFilmic: (fit?: boolean) => void;
  autoTuning: AutoTuning;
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
  /** Switch to High-res mode (roadmap 10.4): raw denoise `needsHighRes`. */
  onHighRes?: () => void;
  /** Ask the user for another photo to blend in (multiple exposure); null if they didn't pick one. */
  onChooseExposure: (current: PhotoRef | null) => Promise<PhotoRef | null>;
  /** The other photos recipes refer to that can't be had, by SHA-256. */
  missingExposures: ReadonlySet<string>;
  /**
   * Where the photo's maps stand (roadmap 4.23: depth, sky), when it can have them (a
   * library version, or a photo of the public developer with WebGPU): masks offer depth
   * and sky parts then.
   */
  maps?: MapStates | null;
  /** Ask for a map again, after it failed. */
  onRetryMap?: (kind: MapKind) => void;
  /**
   * Only this instance (the kind, for its future one), showing these views (tabs): the
   * spotlight's (roadmap 2.6).
   */
  /**
   * The instance the spotlight is closing on, which it focuses a control of: shown unfolded
   * for that render even if it's off and unchanged (the focus then keeps it so).
   */
  revealed?: string | null;
  only?: PanelFocus | null;
  /**
   * An instance to show (speed edit's): unfolded, on these views (tabs), each time `seq`
   * changes. Focusing its control is the caller's, once that's on the page.
   */
  reveal?: (PanelFocus & { seq: number }) | null;
}

/** Reads and edits one instance (or, without any, the kind's future one). */
export interface Editor<K extends ModuleKind> {
  /** The instance's id (the kind's, for its future one). */
  id: string;
  /** The instance, if there is one. */
  instance: ModuleInstance<K> | undefined;
  /** Its title (`instanceTitle`). */
  title: string;
  view: InstanceView;
  setView: (patch: Partial<InstanceView>) => void;
  values: ModuleParams[K];
  defaults: ModuleParams[K];
  /** The parameters now, for handlers (sliders keep their first ones). */
  current: () => ModuleParams[K];
  enabled: boolean;
  /** The recipe with this patch (which switches the module on). */
  edit: (patch: Partial<ModuleParams[K]>) => EditParams;
  /** Commit this patch. */
  set: (patch: Partial<ModuleParams[K]>) => void;
  /** Props for a slider bound to a numeric parameter. */
  bind: (key: keyof ModuleParams[K] & string) => {
    value: number;
    defaultValue: number;
    onChange: (v: number) => void;
    onCommit: (v: number) => void;
  };
  /** Picking from the image for this instance, if it is. */
  pick: ShapeUi['pick'];
}

/** A module's controls: the editor, and the props the panel compares (`extra` in `sections`). */
export type ControlsProps<K extends ModuleKind, X extends object = object> = { e: Editor<K> } & X;
export type Controls<K extends ModuleKind, X extends object = object> = ComponentType<ControlsProps<K, X>>;

/** What handlers need of the panel, stable for its lifetime. */
export interface PanelApi {
  /** The panel's latest props. For handlers: render reads its props instead. */
  latest: { readonly current: ModulePanelProps };
  /** Commit a change of the latest recipe. */
  commit: (change: (p: EditParams) => EditParams, label?: string) => void;
  /**
   * Remembered angles (a hue whose chroma went to zero, a mixer's), by instance or mixer
   * id. Setting one updates that instance's view, so its section re-renders.
   */
  angles: { readonly current: Record<string, Record<string, number>> };
  setAngle: (id: string, key: string, value: number) => void;
  /** Show a change on the image while a menu item is highlighted (`useRecipePreview`). */
  preview: (change: ((p: EditParams) => EditParams) | null) => void;
  /** End previews, and answer the recipe from before them. */
  endPreview: () => EditParams;
  /** The recipe from before any preview. */
  beforePreview: () => EditParams;
}

export const PanelContext = createContext<PanelApi | null>(null);

export function usePanel(): PanelApi {
  const api = useContext(PanelContext);
  if (!api) throw new Error('usePanel outside the module panel');
  return api;
}

/**
 * What retouch shows of its spots' shapes: their types (by shape id), and the selected
 * spot's settings (feather, a stroke's size…). Not the shapes, which change on every move
 * of a spot drag: a section showing them would re-render all through it.
 */
export interface SpotShapes {
  types: Readonly<Record<string, ShapeType>>;
  selected: ShapeSettings | null;
}

/** `value`, or the one before while it's the same as JSON: a stable prop for a section. */
export function useJsonStable<T>(value: T): T {
  const key = JSON.stringify(value);
  const kept = useRef({ key, value });
  if (kept.current.key !== key) kept.current = { key, value };
  return kept.current.value;
}
