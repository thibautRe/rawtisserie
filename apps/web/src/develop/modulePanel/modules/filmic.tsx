/** Filmic: its controls in the module panel (`ModulePanel.tsx`, see `panel.ts`). */
import { IconButton } from '@chakra-ui/react';
import { BLEACH_LEVELS, defaultModuleParams, filmicAutoHardness } from '@rawtisserie/pipeline';
import { UnfoldVertical, WandSparkles } from 'lucide-react';
import { useRef } from 'react';
import { type FilmicRange, moveRange, pickRange } from '../../filmicRange.ts';
import { ParamSlider, fmt } from '../../ParamSlider.tsx';
import { tracks } from '../../slider.ts';
import { BLACK_TARGET_CURVE, BLEACH_LABELS, WHITE_TARGET_CURVE } from '../curves.ts';
import { type ControlsProps, type Editor, type ModulePanelProps, usePanel } from '../panel.ts';

export function FilmicControls({ e }: ControlsProps<'filmic', Pick<ModulePanelProps, 'autoTuning'>>) {
  const { latest } = usePanel();
  /** Props for the slider that steps through filmic's bleach levels. */
  const bindBleach = (e: Editor<'filmic'>) => {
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
  const bindHardness = (e: Editor<'filmic'>) => {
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
  const bindRange = (e: Editor<'filmic'>, key: keyof FilmicRange) => {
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
      <ParamSlider label="Toe" min={0} max={100} step={0.5} format={(v) => `${v.toFixed(1)} %`} {...e.bind('toe')} />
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
  );
}

export function FilmicActions({ e, autoTuning }: ControlsProps<'filmic', Pick<ModulePanelProps, 'autoTuning'>>) {
  const { latest } = usePanel();
  return (
    <>
      <IconButton
        aria-label="Filmic max range"
        title="Max range: white and black on the image's brightest and darkest values, so that it fills the display"
        size="2xs"
        variant="ghost"
        disabled={!e.enabled || autoTuning === 'auto'}
        loading={autoTuning === 'max'}
        onClick={() => latest.current.onAutoTuneFilmic(true)}
      >
        <UnfoldVertical />
      </IconButton>
      <IconButton
        aria-label="Auto-tune filmic"
        title="Auto-tune: the default white and black relative exposures, widened where the image goes past them (A: all the auto-tunes)"
        size="2xs"
        variant="ghost"
        disabled={!e.enabled || autoTuning === 'max'}
        loading={autoTuning === 'auto'}
        onClick={() => latest.current.onAutoTuneFilmic()}
      >
        <WandSparkles />
      </IconButton>
    </>
  );
}
