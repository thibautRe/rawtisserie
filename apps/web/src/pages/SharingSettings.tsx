/**
 * Sharing (roadmap 8.18): the user's shares, with who they're for (accounts of this
 * instance, links) and whether they give the originals; and the shares other accounts
 * made for them. A share is made from the library (a selection's "Share…"); its filters
 * are seen and changed there too ("See filters": `EDIT_SHARE_PARAM`).
 */
import {
  Badge,
  Box,
  Button,
  Checkbox,
  Clipboard,
  CloseButton,
  Code,
  Dialog,
  Field,
  HStack,
  Heading,
  IconButton,
  Input,
  Link as ChakraLink,
  Menu,
  Portal,
  Skeleton,
  Stack,
  Text,
} from '@chakra-ui/react';
import { MAX_FILTER_IDS, type Share, type ShareMember } from '@rawtisserie/api';
import { ChevronDown, ChevronRight, Eye, Filter, Link2, Pencil, Plus, Trash2, UserPlus, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import {
  shareLinkUrl,
  useAddShareMember,
  useCreateShareLink,
  useDeleteShare,
  useLeaveShare,
  useRemoveShareMember,
  useRenameShareLink,
  useSharedWithMe,
  useShares,
  useUpdateShare,
} from '../api/shares.ts';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { RenameDialog } from '../components/RenameDialog.tsx';
import { toaster } from '../components/toaster.tsx';
import { formatDateTime } from '../lib/format.ts';
import { audienceText, photoCount } from '../library/selectionText.ts';
import { EDIT_SHARE_PARAM } from '../library/useLibrarySearch.ts';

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
  // A photo's info panel links to the shares it's in: that one opens, in view.
  const [search] = useSearchParams();
  const linked = search.get('share');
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
        <Stack gap="1.5">
          {shares.map((s) => (
            <ShareCard key={s.id} share={s} linked={s.id === linked} />
          ))}
        </Stack>
      )}
    </Stack>
  );
}

/**
 * Where "See filters" opens: the library on the share's filters, to change them. Photos
 * picked one by one are a filter by id, which the library's address holds up to
 * `MAX_FILTER_IDS` of: null past that.
 */
function filtersPath(share: Share): string | null {
  const params = new URLSearchParams(share.query);
  if (params.getAll('id').length > MAX_FILTER_IDS) return null;
  params.set(EDIT_SHARE_PARAM, share.id);
  return `/?${params}`;
}

function ShareCard({ share, linked }: { share: Share; linked: boolean }) {
  const update = useUpdateShare();
  const remove = useDeleteShare();
  const removeMember = useRemoveShareMember();
  const renameLink = useRenameShareLink();
  const [adding, setAdding] = useState<'account' | 'link' | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [renaming, setRenaming] = useState(false);
  /** Its options and audience, shown: folded, a share is one line. */
  const [open, setOpen] = useState(linked);
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!linked) return;
    setOpen(true);
    row.current?.scrollIntoView({ block: 'nearest' });
  }, [linked]);
  /** The link being renamed. */
  const [naming, setNaming] = useState<ShareMember | null>(null);
  /** The account or link about to be taken off (kept while the dialog closes). */
  const [removing, setRemoving] = useState<ShareMember | null>(null);
  const filters = filtersPath(share);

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
    <Box
      ref={row}
      borderWidth="1px"
      borderRadius="md"
      borderColor={linked ? 'border.emphasized' : undefined}
      px="3"
      py="2"
      data-share={share.id}
    >
      <HStack justify="space-between" gap="3">
        <HStack gap="1" minW="0" align="start">
          <IconButton
            size="2xs"
            variant="ghost"
            color="fg.muted"
            aria-label={open ? 'Hide its settings' : 'Show its settings'}
            aria-expanded={open}
            title={open ? 'Hide its settings' : 'Show its settings and who it’s shared with'}
            onClick={() => setOpen((o) => !o)}
          >
            {open ? <ChevronDown /> : <ChevronRight />}
          </IconButton>
          <Box minW="0">
            <HStack gap="1" minW="0">
              <Text textStyle="sm" fontWeight="medium" truncate>
                {share.name}
              </Text>
              <IconButton
                size="2xs"
                variant="ghost"
                color="fg.muted"
                aria-label="Rename the share"
                title="Rename the share"
                onClick={() => setRenaming(true)}
              >
                <Pencil />
              </IconButton>
            </HStack>
            <Text textStyle="xs" color="fg.muted">
              {photoCount(share.photos)} · {audience(share.members)}
              {share.allowOriginals && ' · originals'} · {formatDateTime(share.createdAt)}
            </Text>
          </Box>
        </HStack>
        <HStack gap="1" flexShrink="0">
          <Button asChild size="xs" variant="outline" title="See it as the people you shared it with do">
            <Link to={`/shared/${share.id}`} aria-label="Open">
              <Eye />
              <Box as="span" hideBelow="sm">
                Open
              </Box>
            </Link>
          </Button>
          {filters ? (
            <Button
              asChild
              size="xs"
              variant="outline"
              title="Open your library on the share’s filters, to see or change them"
            >
              <Link to={filters} aria-label="See filters">
                <Filter />
                <Box as="span" hideBelow="sm">
                  See filters
                </Box>
              </Link>
            </Button>
          ) : (
            <Button
              size="xs"
              variant="outline"
              disabled
              title={`More than ${MAX_FILTER_IDS} photos picked one by one: the library can’t show them as filters`}
              aria-label="See filters"
            >
              <Filter />
              <Box as="span" hideBelow="sm">
                See filters
              </Box>
            </Button>
          )}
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
      {open && (
        <Stack gap="4" pt="3" pb="1" pl="7">
          <Checkbox.Root
            size="sm"
            checked={share.allowOriginals}
            onCheckedChange={(e) =>
              update.mutate(
                { id: share.id, patch: { allowOriginals: e.checked === true } },
                { onError: failed('Could not change it') },
              )
            }
            title="To open photos in the developer and export them. The files keep their location."
          >
            <Checkbox.HiddenInput />
            <Checkbox.Control />
            <Checkbox.Label>Give the original files</Checkbox.Label>
          </Checkbox.Root>
          <Checkbox.Root
            size="sm"
            checked={share.showMetadata}
            onCheckedChange={(e) =>
              update.mutate(
                { id: share.id, patch: { showMetadata: e.checked === true } },
                { onError: failed('Could not change it') },
              )
            }
            title="Their tags, rating, pick or reject, colour label and collection, which they can then filter by."
          >
            <Checkbox.HiddenInput />
            <Checkbox.Control />
            <Checkbox.Label>Show tags, ratings and collections</Checkbox.Label>
          </Checkbox.Root>

          <Stack gap="1.5">
            <HStack justify="space-between">
              <Text textStyle="sm" fontWeight="medium">
                Shared with
              </Text>
              <Menu.Root onSelect={({ value }) => setAdding(value as 'account' | 'link')}>
                <Menu.Trigger asChild>
                  <IconButton
                    size="2xs"
                    variant="solid"
                    colorPalette="orange"
                    aria-label="Share with…"
                    title="Share with…"
                  >
                    <Plus />
                  </IconButton>
                </Menu.Trigger>
                <Portal>
                  <Menu.Positioner>
                    <Menu.Content>
                      <Menu.Item value="account">
                        <UserPlus /> An account…
                      </Menu.Item>
                      <Menu.Item value="link">
                        <Link2 /> A link…
                      </Menu.Item>
                    </Menu.Content>
                  </Menu.Positioner>
                </Portal>
              </Menu.Root>
            </HStack>
            {!share.members.length && (
              <Text textStyle="xs" color="fg.muted">
                Nobody yet: add an account, or make a link.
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
                <HStack gap="0.5" flexShrink="0">
                  {m.kind === 'link' && (
                    <IconButton
                      size="2xs"
                      variant="ghost"
                      color="fg.muted"
                      aria-label="Rename this link"
                      title="Rename this link"
                      onClick={() => setNaming(m)}
                    >
                      <Pencil />
                    </IconButton>
                  )}
                  <IconButton
                    size="2xs"
                    variant="ghost"
                    colorPalette="red"
                    aria-label={m.kind === 'link' ? 'Revoke this link' : 'Stop sharing with them'}
                    title={m.kind === 'link' ? 'Revoke this link' : 'Stop sharing with them'}
                    onClick={() => setRemoving(m)}
                  >
                    <X />
                  </IconButton>
                </HStack>
              </HStack>
            ))}
          </Stack>
        </Stack>
      )}
      <AddAccountDialog share={share} open={adding === 'account'} onClose={() => setAdding(null)} />
      <NewLinkDialog share={share} open={adding === 'link'} onClose={() => setAdding(null)} />
      <RenameDialog
        title="Rename the share"
        hint="Everyone it’s shared with sees this name."
        maxLength={200}
        open={renaming}
        name={share.name}
        placeholder="Name"
        onClose={() => setRenaming(false)}
        onRename={(name) =>
          name &&
          name !== share.name &&
          update.mutate({ id: share.id, patch: { name } }, { onError: failed('Could not rename it') })
        }
      />
      <RenameDialog
        title="Rename the link"
        hint="For you only, to tell your links apart. Whoever opens the link never sees it."
        maxLength={200}
        open={!!naming}
        name={naming?.label ?? null}
        placeholder="Family, Clients…"
        onClose={() => setNaming(null)}
        onRename={(label) =>
          naming &&
          label !== naming.label &&
          renameLink.mutate(
            { id: share.id, memberId: naming.id, label },
            { onError: failed('Could not rename the link') },
          )
        }
      />
      <ConfirmDialog
        text={
          removing
            ? removing.kind === 'link'
              ? {
                  title: `Revoke ${removing.label ? `the link “${removing.label}”` : 'this link'}?`,
                  body: 'Whoever has it can no longer open the share. A link revoked can’t be brought back: make another.',
                }
              : {
                  title: `Stop sharing “${share.name}” with ${removing.displayName}?`,
                  body: 'They lose it at once. You can share it with them again later.',
                }
            : null
        }
        confirm={removing?.kind === 'link' ? 'Revoke' : 'Stop sharing'}
        onConfirm={() => {
          const m = removing!;
          setRemoving(null);
          removeMember.mutate({ id: share.id, memberId: m.id }, { onError: failed('Could not remove it') });
        }}
        onClose={() => setRemoving(null)}
      />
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
    </Box>
  );
}

/** Who a share is for, in a few words: `2 accounts, 1 link`. */
function audience(members: ShareMember[]): string {
  const accounts = members.filter((m) => m.kind === 'account').length;
  return audienceText(accounts, members.length - accounts);
}

/** A dialog's frame: a title, a form's body, and its buttons. */
function FormDialog({
  open,
  title,
  onClose,
  onSubmit,
  children,
  footer,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  onSubmit: (form: HTMLFormElement) => void;
  children: React.ReactNode;
  footer: React.ReactNode;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={(e) => !e.open && onClose()} size="sm">
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content asChild>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                onSubmit(e.currentTarget);
              }}
            >
              <Dialog.Header>
                <Dialog.Title>{title}</Dialog.Title>
              </Dialog.Header>
              <Dialog.Body>
                <Stack gap="4">{children}</Stack>
              </Dialog.Body>
              <Dialog.Footer>
                <HStack>{footer}</HStack>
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

function AddAccountDialog({ share, open, onClose }: { share: Share; open: boolean; onClose: () => void }) {
  const add = useAddShareMember();
  return (
    <FormDialog
      open={open}
      title={`Share “${share.name}” with an account`}
      onClose={onClose}
      onSubmit={(form) => {
        const email = String(new FormData(form).get('email') ?? '').trim();
        if (!email) return;
        add.mutate(
          { id: share.id, email },
          {
            onSuccess: (m) => {
              toaster.create({ type: 'success', title: `Shared with ${m.displayName}`, duration: 3000 });
              onClose();
            },
            onError: failed('Could not share with them'),
          },
        );
      }}
      footer={
        <>
          <Dialog.ActionTrigger asChild>
            <Button variant="outline">Cancel</Button>
          </Dialog.ActionTrigger>
          <Button type="submit" colorPalette="orange" loading={add.isPending}>
            Share
          </Button>
        </>
      }
    >
      <Field.Root required>
        <Field.Label>Email</Field.Label>
        <Input name="email" type="email" placeholder="name@example.com" autoFocus />
        <Field.HelperText>
          The email of their account. Once signed in, they find the share in Settings › Sharing, under “Shared with
          you”.
        </Field.HelperText>
      </Field.Root>
      <Text textStyle="xs" color="fg.muted">
        Someone without an account? Make a link instead.
      </Text>
    </FormDialog>
  );
}

function NewLinkDialog({ share, open, onClose }: { share: Share; open: boolean; onClose: () => void }) {
  const create = useCreateShareLink();
  /** The link made, shown once. */
  const [made, setMade] = useState<string | null>(null);
  const close = () => {
    setMade(null);
    onClose();
  };
  return (
    <FormDialog
      open={open}
      title={made ? 'Your new link' : `A link to “${share.name}”`}
      onClose={close}
      onSubmit={(form) => {
        if (made) return close();
        const data = new FormData(form);
        const label = String(data.get('label') ?? '').trim();
        const expires = String(data.get('expires') ?? '');
        create.mutate(
          {
            id: share.id,
            link: {
              label: label || null,
              expiresAt: expires ? new Date(`${expires}T23:59:59`).toISOString() : null,
            },
          },
          { onSuccess: ({ token }) => setMade(shareLinkUrl(token)), onError: failed('Could not make a link') },
        );
      }}
      footer={
        made ? (
          <Button type="submit" colorPalette="orange">
            Done
          </Button>
        ) : (
          <>
            <Dialog.ActionTrigger asChild>
              <Button variant="outline">Cancel</Button>
            </Dialog.ActionTrigger>
            <Button type="submit" colorPalette="orange" loading={create.isPending}>
              Make the link
            </Button>
          </>
        )
      }
    >
      {made ? (
        <>
          <Text textStyle="sm">
            Anyone with this link sees the share, without an account. It’s shown only now: copy it and send it.
          </Text>
          <HStack gap="2">
            <Code flex="1" truncate textStyle="xs" data-share-link>
              {made}
            </Code>
            <Clipboard.Root value={made}>
              <Clipboard.Trigger asChild>
                <Button size="xs" variant="outline">
                  <Clipboard.Indicator />
                  Copy
                </Button>
              </Clipboard.Trigger>
            </Clipboard.Root>
          </HStack>
          <Text textStyle="xs" color="fg.muted">
            Lost it? Revoke it here and make another.
          </Text>
        </>
      ) : (
        <>
          <Text textStyle="sm" color="fg.muted">
            Anyone with the link can see the share, without an account. You can revoke it at any time.
          </Text>
          <Field.Root>
            <Field.Label>Name</Field.Label>
            <Input name="label" placeholder="Family, Clients…" maxLength={200} autoFocus />
            <Field.HelperText>
              For you only, to tell your links apart. Whoever opens the link never sees it.
            </Field.HelperText>
          </Field.Root>
          <Field.Root>
            <Field.Label>Expires after</Field.Label>
            <Input name="expires" type="date" w="auto" />
            <Field.HelperText>
              The link stops working at the end of this day. Leave it empty for a link that works until you revoke it.
            </Field.HelperText>
          </Field.Root>
        </>
      )}
    </FormDialog>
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
          <HStack key={s.id} justify="space-between" gap="3" px="3" py="2" borderWidth="1px" borderRadius="md">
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
