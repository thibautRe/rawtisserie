/** Lens correction: its controls in the module panel (`ModulePanel.tsx`, see `panel.ts`). */
import { setLensProfile } from '@rawtisserie/pipeline';
import { MODULE_TITLES } from '../../changes.ts';
import { ParamSlider } from '../../ParamSlider.tsx';
import { LensSource } from '../../LensPicker.tsx';
import { type ControlsProps, type ModulePanelProps, usePanel } from '../panel.ts';
import { percent } from '../curves.ts';

export function LensControls({
  e,
  lensCorrection,
  lensShot,
}: ControlsProps<'lens', Pick<ModulePanelProps, 'lensCorrection' | 'lensShot'>>) {
  const { commit } = usePanel();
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
}
