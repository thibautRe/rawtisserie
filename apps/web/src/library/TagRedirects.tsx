/**
 * Tag redirects (roadmap 8.19), from the Tags filter's header: tags arriving from elsewhere
 * (an import's files, another instance) by an old name arrive by the user's own instead,
 * or are dropped. Renames and deletions leave them (`KeepRedirect`); here they're listed,
 * removed, and made by hand.
 */
import {
  Box,
  Button,
  CloseButton,
  Dialog,
  Field,
  HStack,
  IconButton,
  Input,
  Portal,
  Stack,
  Text,
} from '@chakra-ui/react';
import { ArrowRight, X } from 'lucide-react';
import { useState } from 'react';
import { useTagRedirectChange, useTagRedirects } from '../api/hooks.ts';
import { toaster } from '../components/toaster.tsx';
import { displayTag, normalizeTag } from '../lib/tags.ts';

export function TagRedirects({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog.Root open={open} onOpenChange={(e) => !e.open && onClose()} size="md">
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content data-tag-redirects>
            <Dialog.Header>
              <Dialog.Title>Tag redirects</Dialog.Title>
            </Dialog.Header>
            <Dialog.Body>{open && <RedirectsBody />}</Dialog.Body>
            <Dialog.CloseTrigger asChild>
              <CloseButton size="sm" />
            </Dialog.CloseTrigger>
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
}

function RedirectsBody() {
  const { data: redirects } = useTagRedirects();
  const change = useTagRedirectChange();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const failed = (err: Error) =>
    toaster.create({ type: 'error', title: 'Could not change it', description: err.message });
  const add = () => {
    const f = normalizeTag(from);
    if (!f) return;
    change.mutate(
      { from: f, to: normalizeTag(to) || null },
      {
        onSuccess: () => {
          setFrom('');
          setTo('');
        },
        onError: failed,
      },
    );
  };
  return (
    <Stack gap="4">
      <Text textStyle="sm" color="fg.muted">
        Tags arriving from imported files or other instances by a name on the left (or under it) arrive by the name on
        the right instead, or are dropped. Tags already in the library don’t change: renaming a tag does that, and can
        leave a redirect behind.
      </Text>
      {redirects?.length ? (
        <Stack gap="1" maxH="72" overflowY="auto">
          {redirects.map((r) => (
            <HStack key={r.from} gap="2" textStyle="sm" data-redirect={r.from}>
              <Text flex="1" minW="0" truncate title={displayTag(r.from)}>
                {displayTag(r.from)}
              </Text>
              <Box color="fg.subtle" flexShrink={0}>
                <ArrowRight size={14} />
              </Box>
              <Text
                flex="1"
                minW="0"
                truncate
                color={r.to === null ? 'fg.muted' : undefined}
                fontStyle={r.to === null ? 'italic' : undefined}
              >
                {r.to === null ? 'dropped' : displayTag(r.to)}
              </Text>
              <IconButton
                size="2xs"
                variant="ghost"
                aria-label={`Remove the redirect from ${displayTag(r.from)}`}
                onClick={() => change.mutate({ remove: r.from }, { onError: failed })}
              >
                <X />
              </IconButton>
            </HStack>
          ))}
        </Stack>
      ) : (
        redirects && (
          <Text textStyle="sm" color="fg.subtle">
            No redirects yet.
          </Text>
        )
      )}
      <Stack
        as="form"
        gap="2"
        onSubmit={(e: React.FormEvent) => {
          e.preventDefault();
          add();
        }}
      >
        <HStack gap="2" align="end">
          <Field.Root flex="1">
            <Field.Label textStyle="xs">Arriving as</Field.Label>
            <Input size="sm" placeholder="Lieux" value={from} onChange={(e) => setFrom(e.target.value)} />
          </Field.Root>
          <Field.Root flex="1">
            <Field.Label textStyle="xs">Becomes</Field.Label>
            <Input size="sm" placeholder="Places (empty: dropped)" value={to} onChange={(e) => setTo(e.target.value)} />
          </Field.Root>
          <Button size="sm" type="submit" variant="outline" disabled={!normalizeTag(from)} loading={change.isPending}>
            Add
          </Button>
        </HStack>
      </Stack>
    </Stack>
  );
}
