/** Exposure: its controls in the module panel (`ModulePanel.tsx`, see `panel.ts`). */
import { ParamSlider } from '../../ParamSlider.tsx';
import { EXPOSURE_BLACK, EXPOSURE_EV } from '../sliderSpecs.ts';
import { type ControlsProps } from '../panel.ts';

export function ExposureControls({ e }: ControlsProps<'exposure'>) {
  return (
    <>
      <ParamSlider label="Exposure" {...EXPOSURE_EV} speedTarget="exposure" {...e.bind('ev')} />
      <ParamSlider label="Black level" {...EXPOSURE_BLACK} speedTarget="blackLevel" {...e.bind('black')} />
    </>
  );
}
