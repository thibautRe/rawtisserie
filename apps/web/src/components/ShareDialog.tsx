/**
 * Share a selection of the library (roadmap 8.18): a name, whether viewers get the
 * originals and see the photos' metadata, and the share is made; who it's for is chosen in the settings' Sharing tab,
 * where it opens.
 */
import { Button, Checkbox, CloseButton, Dialog, HStack, Input, Portal, Stack, Text } from '@chakra-ui/react';
import type { Target } from '@rawtisserie/api';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useCreateShare } from '../api/shares.ts';
import { photoCount } from '../library/selectionText.ts';
import { toaster } from './toaster.tsx';

export interface ShareRequest {
  target: Target;
  count: number;
  /** A name to start with (the collection shown, say). */
  name: string;
}

export const SHARING_PATH = '/settings/sharing';

export function ShareDialog({ request, onClose }: { request: ShareRequest | null; onClose: () => void }) {
  const create = useCreateShare();
  const navigate = useNavigate();
  const [allowOriginals, setAllowOriginals] = useState(false);
  const [showMetadata, setShowMetadata] = useState(false);
  const byFilter = !!request && 'filter' in request.target && !request.target.except.length;
  return (
    <Dialog.Root open={!!request} onOpenChange={(e) => !e.open && onClose()} size="sm">
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content asChild>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!request) return;
                const name = String(new FormData(e.currentTarget).get('name') ?? '').trim() || request.name;
                create.mutate(
                  { name, target: request.target, allowOriginals, showMetadata },
                  {
                    onSuccess: () => {
                      onClose();
                      void navigate(SHARING_PATH);
                    },
                    onError: (err) =>
                      toaster.create({ type: 'error', title: 'Could not share them', description: err.message }),
                  },
                );
              }}
            >
              <Dialog.Header>
                <Dialog.Title>Share {request ? photoCount(request.count) : ''}</Dialog.Title>
              </Dialog.Header>
              <Dialog.Body>
                <Stack gap="4">
                  <Input name="name" defaultValue={request?.name ?? ''} placeholder="Name" maxLength={200} autoFocus />
                  <Text textStyle="xs" color="fg.muted">
                    {byFilter
                      ? 'Shared as the filters select them: photos that match them later are shared too, and those you move to the trash leave at once.'
                      : 'These photos only. Those you move to the trash leave the share at once.'}{' '}
                    People see them as your current edits render them, with each edit’s history, without their location,
                    and can change nothing.
                  </Text>
                  <Checkbox.Root checked={allowOriginals} onCheckedChange={(e) => setAllowOriginals(!!e.checked)}>
                    <Checkbox.HiddenInput />
                    <Checkbox.Control />
                    <Checkbox.Label>
                      <Text textStyle="sm">Give the original files</Text>
                      <Text textStyle="xs" color="fg.muted">
                        They can then open photos in the developer (saving nothing) and export them. The files keep
                        everything the camera recorded, location included.
                      </Text>
                    </Checkbox.Label>
                  </Checkbox.Root>
                  <Checkbox.Root checked={showMetadata} onCheckedChange={(e) => setShowMetadata(!!e.checked)}>
                    <Checkbox.HiddenInput />
                    <Checkbox.Control />
                    <Checkbox.Label>
                      <Text textStyle="sm">Show tags, ratings and collections</Text>
                      <Text textStyle="xs" color="fg.muted">
                        Their tags, rating, pick or reject, colour label and collection, which they can then filter by.
                      </Text>
                    </Checkbox.Label>
                  </Checkbox.Root>
                  <Text textStyle="xs" color="fg.muted">
                    Next, choose who it’s for: accounts here, or a link.
                  </Text>
                </Stack>
              </Dialog.Body>
              <Dialog.Footer>
                <HStack>
                  <Dialog.ActionTrigger asChild>
                    <Button variant="outline">Cancel</Button>
                  </Dialog.ActionTrigger>
                  <Button type="submit" colorPalette="orange" loading={create.isPending}>
                    Share
                  </Button>
                </HStack>
              </Dialog.Footer>
              <Dialog.CloseTrigger asChild>
                <CloseButton size="sm" />
              </Dialog.CloseTrigger>
            </form>
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
}
