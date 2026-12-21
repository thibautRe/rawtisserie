import { Stack, Text } from '@chakra-ui/react';
import {
  type EditParams,
  type ModuleInstance,
  type ModuleKind,
  type ModuleParams,
  PRESET_KINDS,
  type ModulePresetPayload,
  SINGLE_INSTANCE_KINDS,
  MASKABLE_KINDS,
  addInstance,
  applyModulePreset,
  defaultMask,
  defaultModuleParams,
  instanceDefaults,
  hasKind,
  isInstanceModified,
  moveInstance,
  removeInstance,
  resetInstance,
  updateInstance,
  type RasterShape,
  type ShapeType,
  isRasterShape,
  rasterSources,
  removeMask,
  updateMask,
} from '@rawtisserie/pipeline';
import { memo, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { RenameDialog } from '../components/RenameDialog.tsx';
import { commandLabel } from '../lib/keys.ts';
import { MODULE_TITLES, instanceTitle } from './changes.ts';
import type { PresetInput } from '../api/hooks.ts';
import { NO_PRESETS, PresetMenu, SavePresetDialog } from './presets.tsx';
import { isEditing } from './retouch.ts';
import { MaskEditor, type RasterSource } from './MaskEditor.tsx';
import { MaskFold } from './MaskFold.tsx';
import { useRecipePreview } from './preview.ts';
import { RANGE_KEYS, maskSummary } from './masks.ts';
import { type ShapeSettings, shapeSettings } from './shapeSettings.ts';
import { useStableCallback } from './useStableCallback.ts';
import {
  DEFAULT_VIEW,
  InstanceMenu,
  Module,
  Section,
  presetTarget,
  scrollToInstance,
  spotlightViewState,
  type InstanceView,
} from './modulePanel/chrome.tsx';

import { ExposureControls } from './modulePanel/modules/exposure.tsx';
import { ColorCalibrationControls } from './modulePanel/modules/colorCalibration.tsx';
import { ColorBalanceControls } from './modulePanel/modules/colorBalance.tsx';
import { ColorPrimariesControls } from './modulePanel/modules/colorPrimaries.tsx';
import { ToneCurveControls, ToneCurveActions } from './modulePanel/modules/toneCurve.tsx';
import { ContrastEqualizerControls } from './modulePanel/modules/contrastEqualizer.tsx';
import { FilmicControls, FilmicActions } from './modulePanel/modules/filmic.tsx';
import { LutControls } from './modulePanel/modules/lut.tsx';
import { GlowControls } from './modulePanel/modules/glow.tsx';
import { GrainControls } from './modulePanel/modules/grain.tsx';
import { DiffuseControls } from './modulePanel/modules/diffuse.tsx';
import { LensControls } from './modulePanel/modules/lens.tsx';
import { GeometryActions, GeometryControls } from './modulePanel/modules/geometry.tsx';
import { RetouchControls } from './modulePanel/modules/retouch.tsx';
import { activeBindings, panelSpeedKeys, speedEditSettings, subscribeSpeedEdit } from './speedEdit.ts';
import { SpeedKeysContext, useKeyLayout } from './speedKeys.ts';
import { MultipleExposureControls } from './modulePanel/modules/multipleExposure.tsx';
import { RawDenoiseControls } from './modulePanel/modules/rawDenoise.tsx';
import {
  type Controls,
  type Editor,
  type ModulePanelProps,
  type PanelApi,
  PanelContext,
  type SpotShapes,
  useJsonStable,
} from './modulePanel/panel.ts';

type Props = ModulePanelProps;

/** Kinds folded to their header even when on or changed: their settings rarely matter. */
const ALWAYS_FOLDABLE: readonly ModuleKind[] = ['lens'];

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
  const depth = props.depth ?? null;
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
  // Speed edit's instance, on its slider's tabs and unfolded.
  const reveal = props.reveal;
  useLayoutEffect(() => {
    if (!reveal) return;
    const patch = { ...reveal.view, folded: false } as Partial<InstanceView>;
    setViews((v) => ({ ...v, [reveal.id]: { ...DEFAULT_VIEW, ...v[reveal.id], ...patch } }));
  }, [reveal?.seq]); // eslint-disable-line react-hooks/exhaustive-deps

  // The same angles, for handlers: updated as soon as they are set.
  const angles = useRef<Record<string, Record<string, number>>>({});
  const setAngle = useStableCallback((id: string, key: string, value: number) => {
    if (angles.current[id]?.[key] === value) return;
    const next = { ...angles.current[id], [key]: value };
    angles.current[id] = next;
    setViews((v) => ({ ...v, [id]: { ...DEFAULT_VIEW, ...v[id], angles: next } }));
  });

  const [renaming, setRenaming] = useState<string | null>(null);
  const renamed = params.modules.find((m) => m.id === renaming);
  // Stable, so that the (memoised) dialog stays out of slider drags.
  const onRenameClose = useStableCallback(() => setRenaming(null));
  const onRename = useStableCallback(
    (label: string | null) => renamed && commit((p) => updateInstance(p, renamed.kind, renamed.id, { label })),
  );

  const commit = useStableCallback((change: (p: EditParams) => EditParams, label?: string) =>
    latest.current.onCommit(change(latest.current.params), label),
  );

  // The instance (or the empty kind's future one) being saved as a preset.
  const [savingPreset, setSavingPreset] = useState<{ kind: ModuleKind; id: string; title: string } | null>(null);
  const onSavePresetClose = useStableCallback(() => setSavingPreset(null));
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
  function editor<K extends ModuleKind>(
    kind: K,
    m: ModuleInstance<K> | undefined,
    position: number,
    title: string,
  ): Editor<K> {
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
      instance: m,
      title,
      pick: shapeUi.pick?.id === id ? shapeUi.pick : null,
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

  // What the controls' handlers read of the panel: stable, so it never re-renders them.
  const api = useMemo<PanelApi>(
    () => ({ latest, commit, angles, setAngle, preview, endPreview, beforePreview }),
    [commit, setAngle, preview, endPreview, beforePreview],
  );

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
        depth={kind === 'multipleExposure' ? null : depth}
        onRetryDepth={() => latest.current.onRetryDepth?.()}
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
  function sections<K extends ModuleKind, X extends object>(
    kind: K,
    Controls: Controls<K, X>,
    extra: X,
    Actions?: Controls<K, X>,
  ) {
    // The controls' props besides the editor are the section's dependencies: what they
    // read, they take, so a section can't show it stale.
    const deps = Object.values(extra);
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
            depth,
          ]
        : [];
      // Picking from the image for this instance (a mask range, calibration's neutral area).
      const pickDeps = [shapeUi.pick?.id === id ? shapeUi.pick : null];
      return (
        <Section
          key={id}
          deps={[
            m,
            position,
            count,
            title,
            views[id],
            presets,
            canSave,
            original,
            only?.id === id,
            props.revealed === id,
            ...maskDeps,
            ...pickDeps,
            ...deps,
          ]}
          render={() => {
            const e = editor(kind, m, position, title);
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
            /** Folded: nothing of it stays on the image (its mask, spots, picking, tone or range view). */
            const hideAllOnImage = () => {
              hideOnImage();
              const { shapeUi: ui, toneView, rangeView } = latest.current;
              if (isEditing(ui, 'retouch', id))
                latest.current.onShapeUi({ editing: false, tool: 'select', selected: null });
              if (ui.pick?.id === id) latest.current.onShapeUi({ pick: null });
              if (toneView?.id === id) latest.current.onToneView(null);
              if (rangeView?.id === id) latest.current.onRangeView(null);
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
            const enabled = m?.enabled ?? false;
            const modified = isInstanceModified(params, kind, id, original);
            // Folded by default when off with its default settings and no mask (or a kind
            // whose settings rarely matter); any module folds or unfolds by its title, and
            // the spotlight shows a folded one meanwhile.
            const foldedByDefault =
              ALWAYS_FOLDABLE.includes(kind) ||
              (!enabled && (!m || (!m.mask && JSON.stringify(m.params) === JSON.stringify(e.defaults))));
            const folded = e.view.folded ?? foldedByDefault;
            return (
              <Module
                instanceId={id}
                viewState={spotlightViewState(kind, e.view)}
                title={title}
                enabled={enabled}
                inMode={
                  (kind === 'geometry' && (cropping || guides)) ||
                  ((isEditing(shapeUi, 'retouch', id) || isEditing(shapeUi, 'mask', id)) &&
                    shapeUi.tool !== 'select') ||
                  shapeUi.pick?.id === id
                }
                modified={modified}
                fold={{
                  collapsed: folded && only?.id !== id && props.revealed !== id,
                  onChange: (collapsed) => {
                    if (collapsed) hideAllOnImage();
                    e.setView({ folded: collapsed });
                  },
                }}
                // The spotlight's Enter focuses a control: it stays unfolded once the spotlight closes.
                onFocusControls={folded ? () => e.setView({ folded: false }) : undefined}
                // A header button the spotlight closed on (Geometry's Guides, Crop): its module
                // unfolds too, as it would for a control. Clicked, Crop and Guides unfold it themselves.
                onFocusActions={folded && props.revealed === id ? () => e.setView({ folded: false }) : undefined}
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
                            if (added) {
                              // Shown open, though off and unchanged: it was added to be edited.
                              setViews((v) => ({
                                ...v,
                                [added.id]: { ...DEFAULT_VIEW, ...v[added.id], folded: false },
                              }));
                              scrollToInstance(added.id);
                            }
                          } else if (action === 'rename') setRenaming(id);
                          else if (action === 'up') commit((p) => moveInstance(p, id, -1));
                          else if (action === 'down') commit((p) => moveInstance(p, id, 1));
                          else commit((p) => removeInstance(p, id));
                        }}
                      />
                    )}
                  </>
                }
                actions={Actions && <Actions e={e} {...extra} />}
              >
                <Controls e={e} {...extra} />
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
                    selective={
                      !!mask &&
                      (mask.drawn.length > 0 || !!mask.depth || RANGE_KEYS.some((k) => mask[k]) || mask.opacity < 1)
                    }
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

  // What retouch shows of its spots' shapes (see `SpotShapes`).
  const spotShapes = useJsonStable<SpotShapes>({
    types: Object.fromEntries(
      params.modules.flatMap((m) =>
        m.kind === 'retouch'
          ? m.params.spots.flatMap((x) => {
              const type = params.shapes?.[x.shape]?.type;
              return type ? [[x.shape, type]] : [];
            })
          : [],
      ),
    ),
    selected: (() => {
      const edited = params.modules.find((m) => m.id === shapeUi.instance);
      const id =
        edited?.kind === 'retouch' && shapeUi.selected !== null
          ? edited.params.spots[shapeUi.selected]?.shape
          : undefined;
      return shapeSettings(id === undefined ? undefined : params.shapes?.[id]);
    })(),
  });

  // Speed edit's keys, on the sliders they'd drive (`speedKeys.ts`): a new object only when they move.
  const { layout } = useKeyLayout();
  const speedSettings = useSyncExternalStore(subscribeSpeedEdit, speedEditSettings);
  const bindings = activeBindings(speedSettings);
  // Not on every drag: which instance a key drives changes only with these.
  const speedSignature = params.modules
    .map((m) => {
      const light = m.kind === 'colorCalibration' ? `${m.params.illuminant}/${m.params.adaptation}` : '';
      return `${m.id}:${m.kind}:${m.label ?? ''}:${m.enabled}:${!!m.mask}:${light}`;
    })
    .join('|');
  const speedKeys = useJsonStable(
    useMemo(
      () => panelSpeedKeys(params, bindings, { original, asShotIlluminant, imageFormat }, layout),
      [speedSignature, bindings, original, asShotIlluminant, imageFormat, layout], // eslint-disable-line react-hooks/exhaustive-deps -- `params` as far as `speedSignature` says
    ),
  );

  return (
    <PanelContext value={api}>
      <SpeedKeysContext value={speedKeys}>
        {/* No gap above the first module (a dark line there); room below the last to scroll it
          up: half the screen, a quarter on a phone held upright (the panel is half of it). */}
        <Stack gap="1.5" pb={props.only ? '1.5' : { base: '25vh', md: '50vh' }}>
          {sections('exposure', ExposureControls, {})}

          {sections('colorCalibration', ColorCalibrationControls, { asShotIlluminant, detecting })}

          {sections('colorBalance', ColorBalanceControls, { rangeView })}

          {sections('colorPrimaries', ColorPrimariesControls, {})}

          {sections('toneCurve', ToneCurveControls, { toneInputs, fittingTone, toneView }, ToneCurveActions)}

          {sections('contrastEqualizer', ContrastEqualizerControls, {})}

          {sections('filmic', FilmicControls, { autoTuning }, FilmicActions)}

          {sections('lut', LutControls, { luts, missingLuts })}

          {sections('glow', GlowControls, {})}

          {sections('grain', GrainControls, {})}

          {sections('diffuse', DiffuseControls, {})}

          {sections('lens', LensControls, { lensCorrection, lensShot })}

          {sections('geometry', GeometryControls, { cropping, aspect, guides, fittingPerspective }, GeometryActions)}
          {sections('retouch', RetouchControls, { shapeUi, spotShapes })}
          {sections('multipleExposure', MultipleExposureControls, { missingExposures })}
          {sections('rawDenoise', RawDenoiseControls, { denoise, iso })}
          {/* In the room below the last module: how to reach any control (not without a keyboard). */}
          {!props.only && (
            <Text
              textStyle="xs"
              color="fg.subtle"
              textAlign="center"
              pt="6"
              css={{ '@media (hover: none)': { display: 'none' } }}
            >
              {commandLabel('Ctrl+K')} for quick access
            </Text>
          )}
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
      </SpeedKeysContext>
    </PanelContext>
  );
});
