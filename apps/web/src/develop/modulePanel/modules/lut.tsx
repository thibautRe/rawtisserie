/** LUT: its controls in the module panel (`ModulePanel.tsx`, see `panel.ts`). */
import { NativeSelect, Stack, Text } from '@chakra-ui/react';
import { type EditParams, updateInstance, LUT_INTERPOLATIONS, type LutInterpolation } from '@rawtisserie/pipeline';
import { LutMenu } from '../../LutMenu.tsx';
import type { LutChoice } from '../../luts.ts';
import { ParamSlider } from '../../ParamSlider.tsx';
import { SelectRow } from '../chrome.tsx';
import { INTERPOLATION_LABELS } from '../curves.ts';
import { type ControlsProps, type ModulePanelProps, usePanel } from '../panel.ts';

export function LutControls({
  e,
  luts,
  missingLuts,
}: ControlsProps<'lut', Pick<ModulePanelProps, 'luts' | 'missingLuts'>>) {
  const { latest, commit, preview, endPreview, beforePreview } = usePanel();
  const current = e.values.lut;
  const known = current && [...luts.builtIn, ...luts.own].find((l) => l.id === current.id);
  const title = e.title;
  /** The recipe with this instance using `lut`. */
  const withLut = (p: EditParams, lut: LutChoice) =>
    updateInstance(p, 'lut', e.id, { enabled: true, params: { lut: { id: lut.id, name: lut.name } } });
  return (
    <Stack gap="2" py="1">
      <SelectRow label="LUT">
        {(id) => (
          <LutMenu
            triggerId={id}
            title={title}
            current={current}
            builtIn={luts.builtIn}
            own={luts.own}
            local={luts.local}
            onPick={(lut) => latest.current.onCommit(withLut(endPreview(), lut), `${title}: ${lut.name}`)}
            onPreview={(lut) => preview(lut === undefined ? null : (p) => withLut(p, lut))}
            onEndPreview={endPreview}
            recipeFor={(lut) => withLut(beforePreview(), lut)}
            onAdd={(file) =>
              void latest.current.onAddLut(file).then((lut) => {
                if (lut) commit((p) => withLut(p, lut), `${title}: ${lut.name}`);
              })
            }
            onRename={(lut, name) => latest.current.onRenameLut(lut, name)}
            onRemove={(lut) => latest.current.onRemoveLut(lut)}
          />
        )}
      </SelectRow>
      <SelectRow label="Interp.">
        {(id) => (
          <NativeSelect.Root size="xs" flex="1" title="How colours between the LUT’s nodes are computed">
            <NativeSelect.Field
              id={id}
              value={e.values.interpolation}
              onChange={(ev) => e.set({ interpolation: ev.target.value as LutInterpolation })}
            >
              {LUT_INTERPOLATIONS.map((i) => (
                <option key={i} value={i}>
                  {INTERPOLATION_LABELS[i]}
                </option>
              ))}
            </NativeSelect.Field>
            <NativeSelect.Indicator />
          </NativeSelect.Root>
        )}
      </SelectRow>
      <ParamSlider
        label="Strength"
        min={0}
        max={1}
        step={0.01}
        scale={100}
        format={(s) => `${(s * 100).toFixed(0)} %`}
        {...e.bind('strength')}
      />
      {current && !current.id && (
        <Text textStyle="xs" color="fg.warning" data-lut-waiting>
          “{current.name}” isn’t one of your LUTs yet
          {current.path ? ` (where this photo was edited: ${current.path})` : ''}: add that file to use it. Photos
          waiting for it pick it up.
        </Text>
      )}
      {current && current.id && missingLuts.has(current.id) && (
        <Text textStyle="xs" color="fg.warning">
          “{current.name || 'This LUT'}” isn’t available{luts.local ? ' in this browser' : ''}: add its file again to
          use it.
        </Text>
      )}
      {known?.credit && (
        <Text textStyle="2xs" color="fg.subtle">
          {known.credit}
        </Text>
      )}
    </Stack>
  );
}
