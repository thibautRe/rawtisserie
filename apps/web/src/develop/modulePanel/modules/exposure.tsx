/** Exposure: its controls in the module panel (`ModulePanel.tsx`, see `panel.ts`). */
import { ParamSlider, fmt } from '../../ParamSlider.tsx';
import { tracks } from '../../slider.ts';
import { type ControlsProps } from '../panel.ts';

export function ExposureControls({ e }: ControlsProps<'exposure'>) {
  return (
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
  );
}
