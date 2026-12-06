/** Diffuse: its controls in the module panel (`ModulePanel.tsx`, see `panel.ts`). */
import { Button } from '@chakra-ui/react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { ParamSlider, fmt } from '../../ParamSlider.tsx';
import { DIFFUSE_ORDERS } from '../../panelCatalog.ts';
import { GroupTitle } from '../chrome.tsx';
import { DIFFUSE_RADIUS_CURVE } from '../curves.ts';
import { type ControlsProps } from '../panel.ts';

export function DiffuseControls({ e }: ControlsProps<'diffuse'>) {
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
          <ParamSlider label="Sharpness" min={-1} max={1} step={0.01} format={fmt.signed2} {...e.bind('sharpness')} />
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
}
