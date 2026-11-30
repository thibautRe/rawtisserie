/**
 * What an agent may do (roadmap 8.17): the scopes a token for an agent is given, as the
 * settings' token dialog and the page where an application signs in offer them.
 */
import { Checkbox, Stack, Text } from '@chakra-ui/react';
import { AGENT_SCOPES, type TokenScope } from '@rawtisserie/api';

/** What each agent scope allows. */
export const SCOPE_TEXT: Record<(typeof AGENT_SCOPES)[number], { label: string; detail: string }> = {
  read: { label: 'Read', detail: 'Search the library, see photos, their metadata and edits' },
  curate: {
    label: 'Curate',
    detail:
      'Rate, flag, label, tag and title photos, sort them into collections, and rename or reorganise tags and collections',
  },
  edit: {
    label: 'Edit',
    detail:
      'Apply presets, styles and LUTs, set modules and mask them, crop, auto-tune, copy edits between photos, save presets and styles, make new versions',
  },
  delete: {
    label: 'Delete',
    detail:
      'Move photos to the trash and back, delete and merge tags and collections, delete presets and styles. Never deletes photos for good.',
  },
};

/** The agent scopes to tick; Read always is (the others act on what it finds). */
export function ScopeChecklist({
  scopes,
  onChange,
  asked,
}: {
  scopes: TokenScope[];
  onChange: (scopes: TokenScope[]) => void;
  /** The scopes the application asked for, said by the others (shown when given). */
  asked?: TokenScope[];
}) {
  return (
    <Stack gap="2" data-token-scopes>
      <Text textStyle="sm" fontWeight="medium">
        It may
      </Text>
      {AGENT_SCOPES.map((scope) => (
        <Checkbox.Root
          key={scope}
          size="sm"
          alignItems="flex-start"
          checked={scopes.includes(scope)}
          disabled={scope === 'read'}
          onCheckedChange={(e) => onChange(e.checked ? [...scopes, scope] : scopes.filter((x) => x !== scope))}
        >
          <Checkbox.HiddenInput />
          <Checkbox.Control />
          <Checkbox.Label>
            <Text as="span" fontWeight="medium">
              {SCOPE_TEXT[scope].label}
              {asked && !asked.includes(scope) && (
                <Text as="span" color="fg.subtle" fontWeight="normal">
                  {' '}
                  · not asked for
                </Text>
              )}
            </Text>
            <Text as="span" display="block" color="fg.muted" fontWeight="normal">
              {SCOPE_TEXT[scope].detail}
            </Text>
          </Checkbox.Label>
        </Checkbox.Root>
      ))}
    </Stack>
  );
}
