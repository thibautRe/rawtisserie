import { Checkbox } from '@chakra-ui/react';
import { displayTag } from '../lib/tags.ts';

/**
 * Whether a rename or a deletion leaves a tag redirect behind (roadmap 8.19): tags
 * arriving later by the old name (imported files, other instances) follow it, or are
 * dropped (`to` null). On by default where it's offered.
 */
export function KeepRedirect({
  checked,
  onChange,
  from,
  to,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  from: string;
  to: string | null;
}) {
  return (
    <Checkbox.Root size="sm" checked={checked} onCheckedChange={(e) => onChange(!!e.checked)} data-keep-redirect>
      <Checkbox.HiddenInput />
      <Checkbox.Control />
      <Checkbox.Label fontWeight="normal">
        {to === null
          ? `Keep it out: ${displayTag(from)} arriving later from files or other instances is dropped`
          : `Redirect: ${displayTag(from)} arriving later from files or other instances becomes ${displayTag(to)}`}
      </Checkbox.Label>
    </Checkbox.Root>
  );
}
