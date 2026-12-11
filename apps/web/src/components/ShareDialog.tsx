/**
 * Share a selection of the library (roadmap 8.18) in one step: a name, whether viewers
 * get the originals and see the photos' metadata, and Share makes the share and a link to
 * it, shown at once. With the originals, a few photos (`FEW_SHARED`) are listed too, each
 * with a link to its developer. Accounts, more links and expiries are in the
 * settings' Sharing tab (Manage).
 */
import {
  Box,
  Button,
  Checkbox,
  Clipboard,
  CloseButton,
  Code,
  Dialog,
  HStack,
  IconButton,
  Input,
  Portal,
  Stack,
  Text,
} from '@chakra-ui/react';
import type { Target } from '@rawtisserie/api';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { shareLinkUrl, useCreateShare, useCreateShareLink } from '../api/shares.ts';
import { photoCount, photoName, type NamedPhoto } from '../library/selectionText.ts';
import { toaster } from './toaster.tsx';

export interface ShareRequest {
  target: Target;
  count: number;
  /** A name to start with (the collection shown, say). */
  name: string;
  /** The photos, when they're few (`FEW_SHARED`): listed with a link to each one's developer. */
  photos: (NamedPhoto & { id: string })[] | null;
}

export const SHARING_PATH = '/settings/sharing';

/** A share just made: its link, and whether it gives the originals (the developer's links need them). */
interface Made {
  url: string;
  originals: boolean;
}

export function ShareDialog({ request, onClose }: { request: ShareRequest | null; onClose: () => void }) {
  const create = useCreateShare();
  const createLink = useCreateShareLink();
  const navigate = useNavigate();
  const [allowOriginals, setAllowOriginals] = useState(false);
  const [showMetadata, setShowMetadata] = useState(false);
  const [made, setMade] = useState<Made | null>(null);
  const close = () => {
    setMade(null);
    onClose();
  };
  const byFilter = !!request && 'filter' in request.target && !request.target.except.length;

  const share = async (name: string) => {
    if (!request) return;
    let id: string;
    try {
      ({ id } = await create.mutateAsync({ name, target: request.target, allowOriginals, showMetadata }));
    } catch (err) {
      toaster.create({ type: 'error', title: 'Could not share them', description: (err as Error).message });
      return;
    }
    try {
      const { token } = await createLink.mutateAsync({ id, link: { label: null, expiresAt: null } });
      setMade({ url: shareLinkUrl(token), originals: allowOriginals });
    } catch (err) {
      // Shared, without a link: the settings make one.
      toaster.create({
        type: 'error',
        title: 'Shared, but could not make a link',
        description: (err as Error).message,
      });
      close();
      void navigate(SHARING_PATH);
    }
  };

  return (
    <Dialog.Root open={!!request} onOpenChange={(e) => !e.open && close()} size="sm">
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content asChild>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (made || !request) return close();
                const name = String(new FormData(e.currentTarget).get('name') ?? '').trim() || request.name;
                void share(name);
              }}
            >
              <Dialog.Header>
                <Dialog.Title>{made ? 'Shared' : `Share ${request ? photoCount(request.count) : ''}`}</Dialog.Title>
              </Dialog.Header>
              <Dialog.Body>
                {made ? (
                  <Shared made={made} photos={request?.photos ?? null} />
                ) : (
                  <Stack gap="4">
                    <Input
                      name="name"
                      defaultValue={request?.name ?? ''}
                      placeholder="Name"
                      maxLength={200}
                      autoFocus
                    />
                    <Text textStyle="xs" color="fg.muted">
                      {byFilter
                        ? 'Shared as the filters select them: photos that match them later are shared too, and those you move to the trash leave at once.'
                        : 'These photos only. Those you move to the trash leave the share at once.'}{' '}
                      People see them as your current edits render them, with each edit’s history, without their
                      location, and can change nothing.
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
                          Their tags, rating, pick or reject, colour label and collection, which they can then filter
                          by.
                        </Text>
                      </Checkbox.Label>
                    </Checkbox.Root>
                    <Text textStyle="xs" color="fg.muted">
                      Share makes a link for anyone who has it. Accounts, more links and expiries are in Settings ›
                      Sharing.
                    </Text>
                  </Stack>
                )}
              </Dialog.Body>
              <Dialog.Footer>
                {made ? (
                  <HStack>
                    <Button
                      variant="outline"
                      onClick={() => {
                        close();
                        void navigate(SHARING_PATH);
                      }}
                      title="Share it with accounts, make more links, set an expiry"
                    >
                      Manage
                    </Button>
                    <Button type="submit" colorPalette="orange">
                      Done
                    </Button>
                  </HStack>
                ) : (
                  <HStack>
                    <Dialog.ActionTrigger asChild>
                      <Button variant="outline">Cancel</Button>
                    </Dialog.ActionTrigger>
                    <Button type="submit" colorPalette="orange" loading={create.isPending || createLink.isPending}>
                      Share
                    </Button>
                  </HStack>
                )}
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

/** A button copying a link. */
function CopyLink({ url, label }: { url: string; label: string }) {
  return (
    <Clipboard.Root value={url}>
      <Clipboard.Trigger asChild>
        <IconButton size="xs" variant="outline" aria-label={label} title={label}>
          <Clipboard.Indicator />
        </IconButton>
      </Clipboard.Trigger>
    </Clipboard.Root>
  );
}

function Shared({ made, photos }: { made: Made; photos: ShareRequest['photos'] }) {
  return (
    <Stack gap="4">
      <Text textStyle="sm">
        Anyone with this link sees the share, without an account. It’s shown only now: copy it and send it.
      </Text>
      <HStack gap="2">
        <Code flex="1" truncate textStyle="xs" data-share-link>
          {made.url}
        </Code>
        <CopyLink url={made.url} label="Copy the link" />
      </HStack>
      {photos && made.originals && (
        <Stack gap="1.5">
          <Text textStyle="sm" fontWeight="medium">
            Or a link to one photo’s developer
          </Text>
          {photos.map((p) => (
            <HStack key={p.id} gap="2" justify="space-between" data-shared-photo>
              <Box minW="0">
                <Text textStyle="sm" truncate>
                  {photoName(p)}
                </Text>
              </Box>
              <CopyLink url={`${made.url}/versions/${p.id}/develop`} label={`Copy the link to ${photoName(p)}`} />
            </HStack>
          ))}
        </Stack>
      )}
      <Text textStyle="xs" color="fg.muted">
        Lost it? Revoke it in Manage and make another.
      </Text>
    </Stack>
  );
}
