/** Contrast equalizer: its controls in the module panel (`ModulePanel.tsx`, see `panel.ts`). */
import { NativeSelect } from '@chakra-ui/react';
import { EQUALIZER_CURVES, type EqualizerCurve, defaultModuleParams } from '@rawtisserie/pipeline';
import { CurveEditor } from '../../CurveEditor.tsx';
import { ParamSlider, fmt } from '../../ParamSlider.tsx';
import { EQUALIZER_LABELS } from '../../panelCatalog.ts';
import { EQUALIZER_SCALES } from '../curves.ts';
import { type ControlsProps, usePanel } from '../panel.ts';

export function ContrastEqualizerControls({ e }: ControlsProps<'contrastEqualizer'>) {
  const { latest } = usePanel();
  return (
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
  );
}
