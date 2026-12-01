/**
 * Sharing (roadmap 8.18): the user's shares, with who they're for (accounts of this
 * instance, links) and whether they give the originals; and the shares other accounts
 * made for them. A share is made from the library (a selection's "Share…").
 */
import {
  Badge,
  Box,
  Button,
  Card,
  Clipboard,
  Code,
  HStack,
  Heading,
  IconButton,
  Input,
  Link as ChakraLink,
  Skeleton,
  Stack,
  Switch,
  Text,
} from '@chakra-ui/react';
import type { Share, ShareMember } from '@rawtisserie/api';
import { Eye, Link2, Trash2, UserPlus, X } from 'lucide-react';
import { useState } from 'react';
import { Link, useLocation } from 'react-router';
import {
  shareLinkUrl,
  useAddShareMember,
  useCreateShareLink,
  useDeleteShare,
  useLeaveShare,
  useRemoveShareMember,
  useSharedWithMe,
  useShares,
  useUpdateShare,
} from '../api/shares.ts';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { toaster } from '../components/toaster.tsx';
import { formatDateTime } from '../lib/format.ts';
import { photoCount } from '../library/selectionText.ts';

const failed = (title: string) => (err: Error) => toaster.create({ type: 'error', title, description: err.message });

export function SharingSettings() {
  return (
    <Stack gap="6">
      <OwnShares />
      <SharedWithMe />
    </Stack>
  );
}

function OwnShares() {
  const { data: shares } = useShares();
  // Just made in the library: it's the one to set up.
  const made = (useLocation().state as { share?: string } | null)?.share;
  return (
    <Stack gap="3">
      <Heading size="md">Your shares</Heading>
      {!shares ? (
        <Skeleton h="24" />
      ) : !shares.length ? (
        <Text color="fg.muted" textStyle="sm">
          Nothing shared yet. Select photos in the library, or select all (Ctrl+A) under filters, and choose Share in
          the side panel.
        </Text>
      ) : (
        shares.map((s) => <ShareCard key={s.id} share={s} highlight={s.id === made} />)
      )}
    </Stack>
  );
}

function ShareCard({ share, highlight }: { share: Share; highlight: boolean }) {
  const update = useUpdateShare();
  const remove = useDeleteShare();
  const addMember = useAddShareMember();
  const createLink = useCreateShareLink();
  const removeMember = useRemoveShareMember();
  const [email, setEmail] = useState('');
  const [newLink, setNewLink] = useState<string | null>(null);
  const [expires, setExpires] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);

  const memberLabel = (m: ShareMember) =>
    m.kind === 'account' ? `${m.displayName} (${m.email})` : m.label ? `Link: ${m.label}` : 'Link';
  const memberNote = (m: ShareMember) =>
    [
      m.kind === 'account' && !m.acceptedAt && 'not opened yet',
      m.lastSeenAt && `last opened ${formatDateTime(m.lastSeenAt)}`,
      m.expiresAt && `expires ${formatDateTime(m.expiresAt)}`,
    ]
      .filter(Boolean)
      .join(' · ');

  return (
    <Card.Root variant="outline" borderColor={highlight ? 'orange.solid' : undefined}>
      <Card.Header>
        <HStack justify="space-between" align="start" gap="3">
          <Box minW="0">
            <Heading size="sm" truncate>
              {share.name}
            </Heading>
            <Text textStyle="xs" color="fg.muted">
              {photoCount(share.photos)} · view only · shared {formatDateTime(share.createdAt)}
            </Text>
          </Box>
          <HStack gap="1">
            <Button asChild size="xs" variant="outline" title="See it as the people you shared it with do">
              <Link to={`/shared/${share.id}`}>
                <Eye /> Open
              </Link>
            </Button>
            <IconButton
              size="xs"
              variant="ghost"
              colorPalette="red"
              aria-label="Stop sharing"
              title="Stop sharing"
              onClick={() => setConfirmDelete(true)}
            >
              <Trash2 />
            </IconButton>
          </HStack>
        </HStack>
      </Card.Header>
      <Card.Body pt="0">
        <Stack gap="4">
          <Switch.Root
            size="sm"
            checked={share.allowOriginals}
            onCheckedChange={(e) =>
              update.mutate(
                { id: share.id, patch: { allowOriginals: e.checked } },
                { onError: failed('Could not change it') },
              )
            }
          >
            <Switch.HiddenInput />
            <Switch.Control />
            <Switch.Label>
              <Text textStyle="sm">Give the original files</Text>
              <Text textStyle="xs" color="fg.muted">
                To open photos in the developer and export them. The files keep their location.
              </Text>
            </Switch.Label>
          </Switch.Root>

          <Stack gap="1.5">
            <Text textStyle="sm" fontWeight="medium">
              Shared with
            </Text>
            {!share.members.length && (
              <Text textStyle="xs" color="fg.muted">
                Nobody yet.
              </Text>
            )}
            {share.members.map((m) => (
              <HStack key={m.id} gap="2" justify="space-between">
                <Box minW="0">
                  <Text textStyle="sm" truncate>
                    {memberLabel(m)}
                  </Text>
                  {memberNote(m) && (
                    <Text textStyle="xs" color="fg.muted">
                      {memberNote(m)}
                    </Text>
                  )}
                </Box>
                <IconButton
                  size="2xs"
                  variant="ghost"
                  aria-label={m.kind === 'link' ? 'Revoke this link' : 'Stop sharing with them'}
                  title={m.kind === 'link' ? 'Revoke this link' : 'Stop sharing with them'}
                  onClick={() =>
                    removeMember.mutate({ id: share.id, memberId: m.id }, { onError: failed('Could not remove it') })
                  }
                >
                  <X />
                </IconButton>
              </HStack>
            ))}
          </Stack>

          <HStack
            as="form"
            gap="2"
            onSubmit={(e) => {
              e.preventDefault();
              if (!email.trim()) return;
              addMember.mutate(
                { id: share.id, email: email.trim() },
                { onSuccess: () => setEmail(''), onError: failed('Could not share with them') },
              );
            }}
          >
            <Input
              size="sm"
              type="email"
              placeholder="Email of an account here"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
            <Button size="sm" variant="outline" type="submit" loading={addMember.isPending}>
              <UserPlus /> Add
            </Button>
          </HStack>

          <HStack
            as="form"
            gap="2"
            wrap="wrap"
            onSubmit={(e) => {
              e.preventDefault();
              const label = String(new FormData(e.target as HTMLFormElement).get('label') ?? '').trim();
              createLink.mutate(
                {
                  id: share.id,
                  link: {
                    label: label || null,
                    expiresAt: expires ? new Date(`${expires}T23:59:59`).toISOString() : null,
                  },
                },
                {
                  onSuccess: ({ token }) => {
                    setNewLink(shareLinkUrl(token));
                    setExpires('');
                    (e.target as HTMLFormElement).reset();
                  },
                  onError: failed('Could not make a link'),
                },
              );
            }}
          >
            <Input size="sm" name="label" placeholder="Link name (optional)" maxLength={200} flex="1" minW="40" />
            <Input
              size="sm"
              type="date"
              w="auto"
              title="Expires after this day (optional)"
              aria-label="Expires after"
              value={expires}
              onChange={(e) => setExpires(e.target.value)}
            />
            <Button size="sm" variant="outline" type="submit" loading={createLink.isPending}>
              <Link2 /> New link
            </Button>
          </HStack>
          {newLink && (
            <Stack gap="1" p="3" borderWidth="1px" borderRadius="md" bg="bg.muted">
              <Text textStyle="xs" color="fg.muted">
                Anyone with this link sees the share, without an account. It’s shown only now: copy it.
              </Text>
              <HStack gap="2">
                <Code flex="1" truncate textStyle="xs">
                  {newLink}
                </Code>
                <Clipboard.Root value={newLink}>
                  <Clipboard.Trigger asChild>
                    <Button size="xs" variant="outline">
                      <Clipboard.Indicator />
                      Copy
                    </Button>
                  </Clipboard.Trigger>
                </Clipboard.Root>
              </HStack>
            </Stack>
          )}
        </Stack>
      </Card.Body>
      <ConfirmDialog
        text={
          confirmDelete
            ? {
                title: `Stop sharing “${share.name}”?`,
                body: 'Everyone it’s shared with, and every link, loses it at once. Your photos aren’t touched.',
              }
            : null
        }
        confirm="Stop sharing"
        onConfirm={() => {
          setConfirmDelete(false);
          remove.mutate(share.id, { onError: failed('Could not stop sharing it') });
        }}
        onClose={() => setConfirmDelete(false)}
      />
    </Card.Root>
  );
}

function SharedWithMe() {
  const { data: shares } = useSharedWithMe();
  const leave = useLeaveShare();
  return (
    <Stack gap="3">
      <Heading size="md">Shared with you</Heading>
      {!shares ? (
        <Skeleton h="12" />
      ) : !shares.length ? (
        <Text color="fg.muted" textStyle="sm">
          Nobody has shared photos with you yet.
        </Text>
      ) : (
        shares.map((s) => (
          <HStack key={s.id} justify="space-between" gap="3" p="3" borderWidth="1px" borderRadius="md">
            <Box minW="0">
              <HStack gap="2">
                <ChakraLink asChild fontWeight="medium">
                  <Link to={`/shared/${s.id}`}>{s.name}</Link>
                </ChakraLink>
                {!s.acceptedAt && (
                  <Badge size="xs" colorPalette="orange">
                    New
                  </Badge>
                )}
              </HStack>
              <Text textStyle="xs" color="fg.muted">
                {s.ownerName} · {photoCount(s.photos)} · {formatDateTime(s.createdAt)}
              </Text>
            </Box>
            <Button
              size="xs"
              variant="ghost"
              onClick={() => leave.mutate(s.id, { onError: failed('Could not leave it') })}
              title="Take it out of your shares (its owner can share it again)"
            >
              Leave
            </Button>
          </HStack>
        ))
      )}
    </Stack>
  );
}
