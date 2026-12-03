import { Button, ButtonGroup, HStack, NativeSelect, Text } from '@chakra-ui/react';
import { type AutoCrop } from '@rawtisserie/pipeline';
import { Ruler } from 'lucide-react';
import { memo } from 'react';
import { parseAspect } from '../aspect.ts';
import type { PerspectiveFit } from '../protocol.ts';
import { SelectRow } from './chrome.tsx';

/** Colour calibration's tabs, as Ansel's: the light, the mix, and what is done with it. */
/**
 * A select with its label on the left. The label isn't part of the options, so typing
 * on the focused select jumps to the option starting with the typed letters.
 */
/**
 * Geometry's perspective header (the guides button) and fit buttons. Memoised, like
 * `InstanceMenu`: handlers go through `latest` and are left out when comparing, so that
 * dragging the geometry sliders doesn't restyle these.
 */
export const PerspectiveTools = memo(
  ({
    guides,
    fitting,
    onGuides,
    onFit,
  }: {
    guides: boolean;
    fitting: PerspectiveFit | null;
    onGuides: () => void;
    onFit: (mode: PerspectiveFit) => void;
  }) => (
    <>
      <HStack justify="space-between" pt="1">
        <Text textStyle="2xs" fontWeight="medium" color="fg.muted">
          Perspective
        </Text>
        <Button
          size="xs"
          variant={guides ? 'solid' : 'outline'}
          colorPalette={guides ? 'orange' : 'gray'}
          title="Show the lines found in the image: pick those that should be straight, or draw your own"
          onClick={onGuides}
        >
          <Ruler /> {guides ? 'Editing guides…' : 'Guides'}
        </Button>
      </HStack>
      <HStack gap="2">
        <Text textStyle="xs" color="fg.muted" w="20" flexShrink={0}>
          Fit
        </Text>
        <ButtonGroup size="xs" variant="outline" attached flex="1">
          {PERSPECTIVE_FITS.map((f) => (
            <Button
              key={f.mode}
              flex="1"
              title={f.hint}
              loading={fitting === f.mode}
              disabled={fitting !== null}
              onClick={() => onFit(f.mode)}
            >
              {f.label}
            </Button>
          ))}
        </ButtonGroup>
      </HStack>
    </>
  ),
  (a, b) => a.guides === b.guides && a.fitting === b.fitting,
);

/** Geometry's auto-crop mode ('off' is offered only when set). Memoised like `PerspectiveTools`. */
export const AutoCropSelect = memo(
  ({ value, onChange }: { value: AutoCrop; onChange: (v: AutoCrop) => void }) => (
    <SelectRow label="Auto-crop">
      {(id) => (
        <NativeSelect.Root size="xs" flex="1">
          <NativeSelect.Field id={id} value={value} onChange={(ev) => onChange(ev.target.value as AutoCrop)}>
            <option value="aspect">Keep the aspect ratio</option>
            <option value="area">Largest area</option>
            {value === 'off' && <option value="off">None (empty borders)</option>}
          </NativeSelect.Field>
          <NativeSelect.Indicator />
        </NativeSelect.Root>
      )}
    </SelectRow>
  ),
  (a, b) => a.value === b.value,
);

const PERSPECTIVE_FITS: readonly { mode: PerspectiveFit; label: string; hint: string }[] = [
  { mode: 'vertical', label: 'Vertical', hint: 'Make the vertical guides vertical (and parallel)' },
  { mode: 'horizontal', label: 'Horizontal', hint: 'Make the horizontal guides horizontal (and parallel)' },
  { mode: 'both', label: 'Both', hint: 'Make the vertical guides vertical and the horizontal ones horizontal' },
];

/** A typed ratio the other way round (`51:48` → `48:51`), as shown once swapped. */
export function flipRatioText(text: string): string {
  const m = /^\s*([^:/x×*]+?)\s*([:/x×*])\s*(.+?)\s*$/i.exec(text);
  if (m) return `${m[3]}${m[2]}${m[1]}`;
  const r = parseAspect(text);
  return r ? `1:${text.trim()}` : text;
}
