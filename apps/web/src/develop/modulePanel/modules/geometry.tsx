/** Geometry (crop, rotation, perspective): its controls in the module panel (`ModulePanel.tsx`, see `panel.ts`). */
import { Button, ButtonGroup, HStack, IconButton, Input, NativeSelect } from '@chakra-ui/react';
import {
  ArrowLeftRight,
  Crop,
  Ruler,
  TrianglesCenterlineDashedVertical,
  RotateCcwSquare,
  RotateCwSquare,
} from 'lucide-react';
import { ASPECTS, aspectLabel, isCropped, parseAspect } from '../../aspect.ts';
import { ParamSlider, fmt } from '../../ParamSlider.tsx';
import { SelectRow } from '../chrome.tsx';
import { degrees } from '../mixer.ts';
import { AutoCropSelect, PerspectiveTools, flipRatioText } from '../geometry.tsx';
import { type ControlsProps, type ModulePanelProps, usePanel } from '../panel.ts';
import { defaultModuleParams } from '@rawtisserie/pipeline';

/** Geometry's header buttons: crop and guides, which stay at hand while the module is folded. */
export function GeometryActions({
  e,
  cropping,
  guides,
}: ControlsProps<'geometry', Pick<ModulePanelProps, 'cropping' | 'aspect' | 'guides' | 'fittingPerspective'>>) {
  const { latest } = usePanel();
  // Starting a mode shows the module's settings, which go with it (aspect, perspective).
  const unfold = () => e.setView({ folded: false });
  return (
    <>
      <IconButton
        aria-label="Crop"
        title={cropping ? 'Cropping…' : 'Crop'}
        size="2xs"
        variant={cropping ? 'solid' : 'ghost'}
        colorPalette={cropping ? 'orange' : 'gray'}
        onClick={() => {
          if (!cropping) unfold();
          latest.current.onStartCrop();
        }}
      >
        <Crop />
      </IconButton>
      <IconButton
        aria-label="Guides"
        title={
          guides
            ? 'Editing guides…'
            : 'Guides: show the lines found in the image, pick those that should be straight, or draw your own'
        }
        size="2xs"
        variant={guides ? 'solid' : 'ghost'}
        colorPalette={guides ? 'orange' : 'gray'}
        onClick={() => {
          if (!guides) unfold();
          latest.current.onStartGuides();
        }}
      >
        <Ruler />
      </IconButton>
    </>
  );
}

export function GeometryControls({
  e,
  aspect,
  fittingPerspective,
}: ControlsProps<'geometry', Pick<ModulePanelProps, 'cropping' | 'aspect' | 'guides' | 'fittingPerspective'>>) {
  const { latest } = usePanel();
  return (
    <>
      <HStack>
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
      <PerspectiveTools fitting={fittingPerspective} onFit={(mode) => latest.current.onFitPerspective(mode)} />
      <ParamSlider label="Vertical keystone" min={-40} max={40} step={0.1} format={degrees} {...e.bind('vertical')} />
      <ParamSlider
        label="Horizontal keystone"
        min={-40}
        max={40}
        step={0.1}
        format={degrees}
        {...e.bind('horizontal')}
      />
      <ParamSlider label="Shear" min={-0.5} max={0.5} step={0.005} format={(v) => v.toFixed(3)} {...e.bind('shear')} />
      <ParamSlider label="Aspect" min={-1} max={1} step={0.01} format={fmt.fixed2} {...e.bind('aspect')} />
      <AutoCropSelect value={e.values.autoCrop} onChange={(autoCrop) => e.set({ autoCrop })} />
    </>
  );
}
