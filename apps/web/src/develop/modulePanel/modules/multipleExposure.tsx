/** Multiple exposure: its controls in the module panel (`ModulePanel.tsx`, see `panel.ts`). */
import { Button, ButtonGroup, IconButton, NativeSelect, Text } from '@chakra-ui/react';
import { updateInstance, EXPOSURE_BLENDS, type ExposureBlend } from '@rawtisserie/pipeline';
import { TrianglesCenterlineDashedVertical, RotateCcwSquare, RotateCwSquare } from 'lucide-react';
import { ParamSlider, fmt } from '../../ParamSlider.tsx';
import { tracks } from '../../slider.ts';
import { SelectRow } from '../chrome.tsx';
import { EXPOSURE_BLEND_HINTS, EXPOSURE_BLEND_LABELS } from '../curves.ts';
import { type ControlsProps, type ModulePanelProps, usePanel } from '../panel.ts';

export function MultipleExposureControls({
  e,
  missingExposures,
}: ControlsProps<'multipleExposure', Pick<ModulePanelProps, 'missingExposures'>>) {
  const { latest, commit } = usePanel();
  const photo = e.values.photo;
  const title = e.title;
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
          “{photo.name || 'This photo'}” isn’t available: it was deleted, or opened from another file. Choose it again
          to blend it in.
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
}
