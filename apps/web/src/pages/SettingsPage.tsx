import { SpeedEditKeys } from '../develop/SpeedEdit.tsx';
import {
  Box,
  Button,
  Card,
  Checkbox,
  Code,
  CloseButton,
  Dialog,
  Field,
  Fieldset,
  Flex,
  HStack,
  Heading,
  IconButton,
  Input,
  Menu,
  Portal,
  SegmentGroup,
  Separator,
  Skeleton,
  Stack,
  Text,
} from '@chakra-ui/react';
import {
  Ban,
  Bot,
  ChevronRight,
  Copy,
  Download,
  Ellipsis,
  KeyRound,
  Pencil,
  RefreshCw,
  Send,
  Server,
  Trash2,
  Unplug,
} from 'lucide-react';
import { useState } from 'react';
import { Link, Outlet, useNavigate } from 'react-router';
import {
  useAccessTokens,
  useChangePassword,
  useDeleteAccount,
  useConnectInstance,
  useCreateAccessToken,
  useDisconnectInstance,
  useEditInstance,
  useInstances,
  useMe,
  useEditAccessToken,
  useRevokeAccessToken,
  useStorage,
  useTrashSummary,
} from '../api/hooks.ts';
import {
  type AccessToken,
  INSTANCE_SCOPES,
  type InstanceScope,
  type RemoteInstance,
  SYNC_KINDS,
  type SyncKind,
  type TokenScope,
} from '@rawtisserie/api';
import { SCOPE_TEXT, ScopeChecklist } from '../components/agentScopes.tsx';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { hostOf, startPull, startSync, startTransfer } from '../components/transfer.tsx';
import { TabbedPage } from '../components/PageLayout.tsx';
import { StorageBreakdown } from '../components/StorageMeter.tsx';
import { toaster } from '../components/toaster.tsx';
import { TRASH_PATH } from '../components/trash.tsx';
import { type Appearance, setAppearance, useAppearance } from '../lib/documentLook.ts';
import { formatBytes, formatDateTime } from '../lib/format.ts';

/** The user's own settings: their account and password, their storage, and the trash. */
export const SETTINGS_TABS = [
  { label: 'Profile', to: '/settings' },
  { label: 'Sharing', to: '/settings/sharing' },
  { label: 'Keyboard', to: '/settings/keyboard' },
];

/** The user's settings, in tabs (`Outlet`): their profile and storage. */
export function SettingsLayout() {
  return (
    <TabbedPage title="Settings" label="Settings pages" tabs={SETTINGS_TABS} maxW="3xl">
      <Outlet />
    </TabbedPage>
  );
}

/** Appearance, storage, account, other instances. */
export function ProfileSettings() {
  return (
    <Stack gap="6">
      <AppearanceSection />
      <StorageSection />
      <AccountSection />
      <InstancesSection />
      <AgentsSection />
    </Stack>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Card.Root variant="outline">
      <Card.Header>
        <Heading size="md">{title}</Heading>
      </Card.Header>
      <Card.Body>{children}</Card.Body>
    </Card.Root>
  );
}

const APPEARANCES: { value: Appearance; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'dark', label: 'Dark' },
  { value: 'light', label: 'Light' },
];

/** Dark or light, on this device only (kept in the browser, `lib/documentLook.ts`). */
function AppearanceSection() {
  const appearance = useAppearance();
  return (
    <Section title="Appearance">
      <SegmentGroup.Root
        size="sm"
        alignSelf="flex-start"
        value={appearance}
        onValueChange={(e) => setAppearance(e.value as Appearance)}
        aria-label="Appearance"
      >
        <SegmentGroup.Indicator />
        <SegmentGroup.Items items={APPEARANCES} />
      </SegmentGroup.Root>
    </Section>
  );
}

function StorageSection() {
  const { data: storage } = useStorage();
  const { data: trash } = useTrashSummary();
  return (
    <Section title="Storage">
      <Stack gap="5">
        {storage ? <StorageBreakdown usage={storage} /> : <Skeleton h="24" />}
        <HStack
          asChild
          justify="space-between"
          gap="3"
          p="3"
          borderWidth="1px"
          borderRadius="md"
          _hover={{ bg: 'bg.muted' }}
          focusRing="outside"
        >
          <Link to={TRASH_PATH}>
            <HStack gap="3">
              <Trash2 size={18} />
              <Box>
                <Text fontWeight="medium">Trash</Text>
                <Text textStyle="sm" color="fg.muted">
                  {trash
                    ? trash.total
                      ? `${trash.total === 1 ? '1 item' : `${trash.total} items`}, ${formatBytes(trash.bytes)} · deleted for good after ${trash.days} days`
                      : `Empty · what you delete stays there for ${trash.days} days`
                    : '…'}
                </Text>
              </Box>
            </HStack>
            <ChevronRight size={16} />
          </Link>
        </HStack>
      </Stack>
    </Section>
  );
}

/**
 * Deleting the account, at the bottom of its section: a dialog says what goes and asks
 * for the password again. Then signed out, on the home page.
 */
function DeleteAccount() {
  const remove = useDeleteAccount();
  const navigate = useNavigate();
  const { data: storage } = useStorage();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!password) return;
    remove.mutate({ password }, { onSuccess: () => void navigate('/', { replace: true }) });
  };
  return (
    <>
      <HStack justify="space-between" gap="4" wrap="wrap" mt="5" pt="5" borderTopWidth="1px">
        <Box>
          <Text fontWeight="medium">Delete account</Text>
          <Text textStyle="sm" color="fg.muted">
            Your photos, edits and everything else in your library, for good.
          </Text>
        </Box>
        <Button size="sm" variant="outline" colorPalette="red" onClick={() => setOpen(true)}>
          Delete account…
        </Button>
      </HStack>
      <Dialog.Root
        open={open}
        onOpenChange={(e) => !e.open && setOpen(false)}
        onExitComplete={() => {
          setPassword('');
          remove.reset();
        }}
        size="sm"
        role="alertdialog"
      >
        <Portal>
          <Dialog.Backdrop />
          <Dialog.Positioner>
            <Dialog.Content asChild>
              <form onSubmit={submit}>
                <Dialog.Header>
                  <Dialog.Title>Delete your account?</Dialog.Title>
                </Dialog.Header>
                <Dialog.Body>
                  <Stack gap="4">
                    <Text>
                      Your photos
                      {storage ? ` (${formatBytes(storage.used)} of originals)` : ''}, their edits and versions, your
                      tags, collections, presets, styles, LUTs, shares and connections are deleted, and you’re signed
                      out. This can’t be undone: download what you want to keep first.
                    </Text>
                    <Field.Root invalid={remove.isError}>
                      <Field.Label>Your password</Field.Label>
                      <Input
                        autoFocus
                        type="password"
                        autoComplete="current-password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                      />
                      <Field.ErrorText>{remove.error?.message}</Field.ErrorText>
                    </Field.Root>
                  </Stack>
                </Dialog.Body>
                <Dialog.Footer>
                  <Dialog.ActionTrigger asChild>
                    <Button variant="outline">Cancel</Button>
                  </Dialog.ActionTrigger>
                  <Button type="submit" colorPalette="red" loading={remove.isPending} disabled={!password}>
                    Delete my account
                  </Button>
                </Dialog.Footer>
                <Dialog.CloseTrigger asChild>
                  <CloseButton size="sm" />
                </Dialog.CloseTrigger>
              </form>
            </Dialog.Content>
          </Dialog.Positioner>
        </Portal>
      </Dialog.Root>
    </>
  );
}

/** A section's own action (Change password…, Connect an instance…): raised off the card. */
const SECTION_BUTTON = {
  variant: 'outline',
  bg: 'bg.emphasized',
  borderColor: 'border.emphasized',
  _hover: { bg: 'bg.muted' },
} as const;

function AccountSection() {
  const { data: me } = useMe();
  const change = useChangePassword();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [submitted, setSubmitted] = useState(false);
  /** The password dialog is open. */
  const [editing, setEditing] = useState(false);
  const tooShort = next.length > 0 && next.length < 8;
  const mismatch = submitted && confirm !== next;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitted(true);
    if (!current || next.length < 8 || confirm !== next) return;
    change.mutate(
      { currentPassword: current, newPassword: next },
      {
        onSuccess: () => {
          toaster.create({
            type: 'success',
            title: 'Password changed',
          });
          close();
        },
      },
    );
  };

  const close = () => setEditing(false);
  // Once it's closed: emptied while it fades out, it would flash.
  const reset = () => {
    setCurrent('');
    setNext('');
    setConfirm('');
    setSubmitted(false);
    change.reset();
  };

  return (
    <Section title="Account">
      <HStack justify="space-between" gap="4" wrap="wrap">
        <Box>
          <Text fontWeight="medium">{me?.displayName}</Text>
          <Text textStyle="sm" color="fg.muted">
            {me?.email}
          </Text>
        </Box>
        <Button size="sm" {...SECTION_BUTTON} onClick={() => setEditing(true)}>
          Change password…
        </Button>
      </HStack>
      <DeleteAccount />

      <Dialog.Root open={editing} onOpenChange={(e) => !e.open && close()} onExitComplete={reset} size="sm">
        <Portal>
          <Dialog.Backdrop />
          <Dialog.Positioner>
            <Dialog.Content asChild>
              <form onSubmit={submit}>
                <Dialog.Header>
                  <Dialog.Title>Change password</Dialog.Title>
                </Dialog.Header>
                <Dialog.Body>
                  <Stack gap="4">
                    <Field.Root invalid={change.isError}>
                      <Field.Label>Current password</Field.Label>
                      <Input
                        autoFocus
                        type="password"
                        autoComplete="current-password"
                        value={current}
                        onChange={(e) => setCurrent(e.target.value)}
                      />
                      <Field.ErrorText>{change.error?.message}</Field.ErrorText>
                    </Field.Root>
                    <Field.Root invalid={tooShort}>
                      <Field.Label>New password</Field.Label>
                      <Input
                        type="password"
                        autoComplete="new-password"
                        value={next}
                        onChange={(e) => setNext(e.target.value)}
                      />
                      {!tooShort && <Field.HelperText>At least 8 characters.</Field.HelperText>}
                      <Field.ErrorText>At least 8 characters.</Field.ErrorText>
                    </Field.Root>
                    <Field.Root invalid={mismatch}>
                      <Field.Label>Repeat the new password</Field.Label>
                      <Input
                        type="password"
                        autoComplete="new-password"
                        value={confirm}
                        onChange={(e) => setConfirm(e.target.value)}
                      />
                      <Field.ErrorText>The two passwords differ.</Field.ErrorText>
                    </Field.Root>
                    <Text textStyle="sm" color="fg.muted">
                      Your other sessions will be signed out.
                    </Text>
                  </Stack>
                </Dialog.Body>
                <Dialog.Footer>
                  <Dialog.ActionTrigger asChild>
                    <Button variant="outline">Cancel</Button>
                  </Dialog.ActionTrigger>
                  <Button
                    type="submit"
                    colorPalette="orange"
                    loading={change.isPending}
                    disabled={!current || !next || !confirm}
                  >
                    Change password
                  </Button>
                </Dialog.Footer>
                <Dialog.CloseTrigger asChild>
                  <CloseButton size="sm" />
                </Dialog.CloseTrigger>
              </form>
            </Dialog.Content>
          </Dialog.Positioner>
        </Portal>
      </Dialog.Root>
    </Section>
  );
}

/**
 * A row of a list in a section: an icon, what it is, and its actions. Its `menu` stays
 * beside what it is, even when the actions go under it.
 */
function ItemRow({
  icon,
  title,
  detail,
  menu,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  detail: string;
  menu?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    // The actions go under what it is when there's no room beside it (a narrow column).
    <HStack gap="3" p="3" borderWidth="1px" borderRadius="md" justify="space-between" flexWrap="wrap">
      <HStack gap="3" flex="1" minW="40">
        <Box color="fg.muted">{icon}</Box>
        <Box minW="0" flex="1">
          <Text textStyle="sm" fontWeight="medium" truncate>
            {title}
          </Text>
          <Text textStyle="xs" color="fg.muted" truncate>
            {detail}
          </Text>
        </Box>
        {menu}
      </HStack>
      {children && (
        <HStack gap="2" flexShrink={0}>
          {children}
        </HStack>
      )}
    </HStack>
  );
}

/** Sending photos to other instances, and receiving them from there. */
function InstancesSection() {
  return (
    <Section title="Other instances">
      {/* Side by side from md, stacked on phones. */}
      <Flex direction={{ base: 'column', md: 'row' }} gap="6">
        <Box flex="1" minW="0">
          <SendingPart />
        </Box>
        <Separator orientation={{ base: 'horizontal', md: 'vertical' }} />
        <Box flex="1" minW="0">
          <ReceivingPart />
        </Box>
      </Flex>
    </Section>
  );
}

function PartHeading({ children }: { children: React.ReactNode }) {
  return (
    <Heading size="sm" mb="-1">
      {children}
    </Heading>
  );
}

/** The instances connected here: to send photos to, to pull from, or kept in step with. */
function SendingPart() {
  const { data: instances } = useInstances();
  const disconnect = useDisconnectInstance();
  const [connecting, setConnecting] = useState(false);
  const [disconnecting, setDisconnecting] = useState<RemoteInstance | null>(null);
  const [editing, setEditing] = useState<RemoteInstance | null>(null);
  const [sending, setSending] = useState<RemoteInstance | null>(null);
  return (
    <>
      <Stack gap="3">
        <PartHeading>Connected instances</PartHeading>
        <Text textStyle="sm" color="fg.muted">
          Send photos to another RAWtisserie (with their edits, culling and metadata), from the library or all at once;
          pull what changed there; or keep both in step, both ways, every {LINK_MINUTES} minutes.
        </Text>
        {instances?.map((i) => (
          <ItemRow
            key={i.id}
            icon={<Server size={18} />}
            title={hostOf(i.url)}
            detail={
              i.account +
              (i.link
                ? ` · kept in step${i.linkedAt ? `, last ${formatDateTime(i.linkedAt)}` : ''}`
                : i.can.includes('transfer')
                  ? ''
                  : ' · pull only')
            }
            menu={
              <Menu.Root
                onSelect={({ value }) => {
                  if (value === 'edit') setEditing(i);
                  else if (value === 'disconnect') setDisconnecting(i);
                  else if (value === 'everything') setSending(i);
                }}
              >
                <Menu.Trigger asChild>
                  <IconButton size="xs" variant="ghost" aria-label={`Manage ${hostOf(i.url)}`}>
                    <Ellipsis />
                  </IconButton>
                </Menu.Trigger>
                <Portal>
                  <Menu.Positioner>
                    <Menu.Content minW="44">
                      <Menu.Item value="edit">
                        <Pencil /> Edit…
                      </Menu.Item>
                      {i.can.includes('transfer') && (
                        <Menu.Item value="everything">
                          <Send /> Send everything…
                        </Menu.Item>
                      )}
                      <Menu.Separator />
                      <Menu.Item
                        value="disconnect"
                        color="fg.error"
                        _highlighted={{ bg: 'bg.error', color: 'fg.error' }}
                      >
                        <Unplug /> Disconnect…
                      </Menu.Item>
                    </Menu.Content>
                  </Menu.Positioner>
                </Portal>
              </Menu.Root>
            }
          >
            {i.link ? (
              <Button size="xs" variant="outline" onClick={() => void startSync(i)}>
                <RefreshCw /> Sync now
              </Button>
            ) : i.can.includes('pull') ? (
              <Button size="xs" variant="outline" onClick={() => void startPull(i)}>
                <Download /> Pull
              </Button>
            ) : (
              <Button size="xs" variant="outline" onClick={() => setSending(i)}>
                <Send /> Send everything…
              </Button>
            )}
          </ItemRow>
        ))}
        <Button size="sm" {...SECTION_BUTTON} alignSelf="start" onClick={() => setConnecting(true)}>
          Connect an instance…
        </Button>
      </Stack>
      <ConnectDialog open={connecting} onClose={() => setConnecting(false)} />
      <EditInstanceDialog instance={editing} onClose={() => setEditing(null)} />
      <ConfirmDialog
        text={
          sending && {
            title: `Send everything to ${hostOf(sending.url)}?`,
            body:
              `Every photo of your library (not the trash) goes to ${sending.account} there, with its edits, ` +
              'culling and metadata. Photos sent before are updated, keeping what was changed there since. ' +
              (sending.sync.length
                ? `Your ${syncText(sending.sync)} follow, as with every sending.`
                : 'Nothing else follows (Edit… says what may).'),
          }
        }
        confirm="Send everything"
        danger={false}
        onConfirm={() => {
          void startTransfer(sending!, { everything: true });
          setSending(null);
        }}
        onClose={() => setSending(null)}
      />
      <ConfirmDialog
        text={
          disconnecting && {
            title: `Disconnect ${hostOf(disconnecting.url)}?`,
            body:
              `You won’t be able to send photos to ${disconnecting.account} there any more. ` +
              'What you sent stays there. To send again, connect it with a new token from there.',
          }
        }
        confirm="Disconnect"
        onConfirm={() => {
          disconnect.mutate(disconnecting!.id);
          setDisconnecting(null);
        }}
        onClose={() => setDisconnecting(null)}
      />
    </>
  );
}

/** What each kind of settings that follows a sending is called (roadmap 8.24). */
const SYNC_LABELS: Record<SyncKind, string> = {
  presets: 'presets and styles',
  luts: 'LUTs',
  tags: 'tags (kept without photos, shortcuts, redirects)',
  searches: 'saved searches',
  trash: 'trash (photos moved to it, and back)',
};
/** How often a link pulls and sends (the server's `LINK_MINUTES`). */
const LINK_MINUTES = 5;
const syncText = (kinds: readonly SyncKind[]) =>
  kinds
    .map((k) => SYNC_LABELS[k].replace(/ \(.*\)$/, ''))
    .join(', ')
    .replace(/, ([^,]*)$/, ' and $1');

/**
 * A connected instance's new address (it moved) or token (it must still be the same
 * instance), and what follows each sending there.
 */
function EditInstanceDialog({ instance, onClose }: { instance: RemoteInstance | null; onClose: () => void }) {
  const edit = useEditInstance();
  const [url, setUrl] = useState('');
  const [token, setToken] = useState('');
  const [sync, setSync] = useState<SyncKind[]>([]);
  const [link, setLink] = useState(false);
  // Kept while the dialog closes, so its text doesn't change under the animation.
  const [shown, setShown] = useState<RemoteInstance | null>(null);
  if (instance && instance !== shown) {
    setShown(instance);
    setUrl(instance.url);
    setToken('');
    setSync(instance.sync);
    setLink(instance.link);
    edit.reset();
  }
  const changedUrl = shown !== null && url.trim() !== '' && url.trim() !== shown.url;
  const changedSync = shown !== null && sync.join() !== shown.sync.join();
  const changedLink = shown !== null && link !== shown.link;
  return (
    <Dialog.Root open={instance !== null} onOpenChange={(e) => !e.open && onClose()} size="sm">
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content asChild>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!shown) return;
                edit.mutate(
                  {
                    id: shown.id,
                    ...(changedUrl && { url }),
                    ...(token && { token }),
                    ...(changedSync && { sync }),
                    ...(changedLink && { link }),
                  },
                  {
                    onSuccess: (i) => {
                      toaster.create({ type: 'success', title: `Updated ${hostOf(i.url)}`, description: i.account });
                      onClose();
                    },
                  },
                );
              }}
            >
              <Dialog.Header>
                <Dialog.Title>Edit {shown && hostOf(shown.url)}</Dialog.Title>
              </Dialog.Header>
              <Dialog.Body>
                <Stack gap="4">
                  <Text textStyle="sm" color="fg.muted">
                    When the instance moved to another address, or for a new token from there. It must be the same
                    instance: what you sent there stays known.
                  </Text>
                  <Field.Root invalid={edit.isError}>
                    <Field.Label>Address</Field.Label>
                    <Input
                      autoFocus
                      placeholder="photos.example.com"
                      value={url}
                      onChange={(e) => setUrl(e.target.value)}
                    />
                  </Field.Root>
                  <Field.Root invalid={edit.isError}>
                    <Field.Label>Access token</Field.Label>
                    <Input
                      type="password"
                      autoComplete="off"
                      placeholder="Unchanged"
                      value={token}
                      onChange={(e) => setToken(e.target.value)}
                    />
                    <Field.HelperText>Leave it empty to keep the current one.</Field.HelperText>
                    <Field.ErrorText>{edit.error?.message}</Field.ErrorText>
                  </Field.Root>
                  <Checkbox.Root
                    size="sm"
                    checked={link}
                    onCheckedChange={(e) => setLink(!!e.checked)}
                    alignItems="start"
                    data-instance-link
                  >
                    <Checkbox.HiddenInput />
                    <Checkbox.Control mt="0.5" />
                    <Checkbox.Label fontWeight="normal">
                      Keep in step: every {LINK_MINUTES} minutes,{' '}
                      {shown?.can.includes('pull') && shown.can.includes('transfer')
                        ? 'pull what changed there, then send what changed here'
                        : shown?.can.includes('pull')
                          ? 'pull what changed there'
                          : 'send what changed here'}
                      . A photo changed on both sides keeps both changes, unless the same thing changed (then the last
                      one wins).
                    </Checkbox.Label>
                  </Checkbox.Root>
                  <Fieldset.Root>
                    <Fieldset.Legend textStyle="sm">With every sending and pull</Fieldset.Legend>
                    <Fieldset.HelperText textStyle="xs">
                      What changed since the last one goes too, and what was removed is removed on the other side.
                    </Fieldset.HelperText>
                    <Stack gap="1.5" mt="2" data-instance-sync>
                      {SYNC_KINDS.map((k) => (
                        <Checkbox.Root
                          key={k}
                          size="sm"
                          checked={sync.includes(k)}
                          onCheckedChange={(e) =>
                            setSync(SYNC_KINDS.filter((x) => (x === k ? !!e.checked : sync.includes(x))))
                          }
                        >
                          <Checkbox.HiddenInput />
                          <Checkbox.Control />
                          <Checkbox.Label fontWeight="normal">Your {SYNC_LABELS[k]}</Checkbox.Label>
                        </Checkbox.Root>
                      ))}
                    </Stack>
                  </Fieldset.Root>
                </Stack>
              </Dialog.Body>
              <Dialog.Footer>
                <Dialog.ActionTrigger asChild>
                  <Button variant="outline">Cancel</Button>
                </Dialog.ActionTrigger>
                <Button
                  type="submit"
                  colorPalette="orange"
                  loading={edit.isPending}
                  disabled={!changedUrl && !token.trim() && !changedSync && !changedLink}
                >
                  Save
                </Button>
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

function ConnectDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const connect = useConnectInstance();
  const [url, setUrl] = useState('');
  const [token, setToken] = useState('');
  const close = onClose;
  const reset = () => {
    setUrl('');
    setToken('');
    connect.reset();
  };
  return (
    <Dialog.Root open={open} onOpenChange={(e) => !e.open && close()} onExitComplete={reset} size="sm">
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content asChild>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                connect.mutate(
                  { url, token },
                  {
                    onSuccess: (i) => {
                      toaster.create({
                        type: 'success',
                        title: `Connected to ${hostOf(i.url)}`,
                        description: i.account,
                      });
                      close();
                    },
                  },
                );
              }}
            >
              <Dialog.Header>
                <Dialog.Title>Connect an instance</Dialog.Title>
              </Dialog.Header>
              <Dialog.Body>
                <Stack gap="4">
                  <Text textStyle="sm" color="fg.muted">
                    On the other instance, make an access token (Settings, Access tokens), then paste it here.
                  </Text>
                  <Field.Root>
                    <Field.Label>Address</Field.Label>
                    <Input
                      autoFocus
                      placeholder="photos.example.com"
                      value={url}
                      onChange={(e) => setUrl(e.target.value)}
                    />
                  </Field.Root>
                  <Field.Root invalid={connect.isError}>
                    <Field.Label>Access token</Field.Label>
                    <Input
                      type="password"
                      autoComplete="off"
                      placeholder="rtt_…"
                      value={token}
                      onChange={(e) => setToken(e.target.value)}
                    />
                    <Field.ErrorText>{connect.error?.message}</Field.ErrorText>
                  </Field.Root>
                </Stack>
              </Dialog.Body>
              <Dialog.Footer>
                <Dialog.ActionTrigger asChild>
                  <Button variant="outline">Cancel</Button>
                </Dialog.ActionTrigger>
                <Button type="submit" colorPalette="orange" loading={connect.isPending} disabled={!url || !token}>
                  Connect
                </Button>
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

/** Receiving: tokens another instance uses to send photos here. */
function ReceivingPart() {
  const { data: tokens } = useAccessTokens();
  const revoke = useRevokeAccessToken();
  const [creating, setCreating] = useState(false);
  const [revoking, setRevoking] = useState<AccessToken | null>(null);
  return (
    <>
      <Stack gap="3">
        <PartHeading>Access tokens for other instances</PartHeading>
        <Text textStyle="sm" color="fg.muted">
          For another instance to send photos here (it can only add to your library), or to pull from here (it reads
          your whole library, originals included, to keep a copy).
        </Text>
        {tokens
          ?.filter((t) => t.scopes.some((s) => isInstanceScope(s)))
          .map((t) => (
            <ItemRow
              key={t.id}
              icon={<KeyRound size={18} />}
              title={t.name}
              detail={
                INSTANCE_SCOPES.filter((s) => t.scopes.includes(s))
                  .map((s) => INSTANCE_SCOPE_TEXT[s])
                  .join(', ') +
                ` · made ${formatDateTime(t.createdAt)}` +
                (t.lastUsedAt ? ` · last used ${formatDateTime(t.lastUsedAt)}` : ' · never used')
              }
            >
              <Button size="xs" variant="ghost" colorPalette="red" onClick={() => setRevoking(t)}>
                Revoke
              </Button>
            </ItemRow>
          ))}
        <Button size="sm" {...SECTION_BUTTON} alignSelf="start" onClick={() => setCreating(true)}>
          New token…
        </Button>
      </Stack>
      <NewTokenDialog open={creating} onClose={() => setCreating(false)} />
      <ConfirmDialog
        text={
          revoking && {
            title: `Revoke “${revoking.name}”?`,
            body:
              'Any instance using this token won’t be able to send photos here, or pull from here, any more. ' +
              'What it sent stays in your library, and what it pulled stays there.',
          }
        }
        confirm="Revoke"
        onConfirm={() => {
          revoke.mutate(revoking!.id);
          setRevoking(null);
        }}
        onClose={() => setRevoking(null)}
      />
    </>
  );
}

/** The command adding this instance's MCP server to Claude Code with `token`. */
const claudeCodeSetup = (token: string) =>
  `claude mcp add --transport http rawtisserie ${window.location.origin}/mcp --header "Authorization: Bearer ${token}"`;

/** What an instance's token allows, as its row says. */
const INSTANCE_SCOPE_TEXT: Record<InstanceScope, string> = { transfer: 'sends here', pull: 'pulls from here' };
const INSTANCE_SCOPE_DETAIL: Record<InstanceScope, string> = {
  transfer: 'Send photos here (it can only add to your library)',
  pull: 'Pull from here (it reads your whole library, originals included, and your settings)',
};
const isInstanceScope = (s: TokenScope): s is InstanceScope => (INSTANCE_SCOPES as readonly TokenScope[]).includes(s);

/** Delete is never preset: it's asked for. */
const DEFAULT_SCOPES: TokenScope[] = ['read', 'curate', 'edit'];

/** A new token: for another instance (`transfer`), or for an agent (`agent`), with the scopes picked. */
function NewTokenDialog({ open, onClose, agent }: { open: boolean; onClose: () => void; agent?: boolean }) {
  const create = useCreateAccessToken();
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<TokenScope[]>(DEFAULT_SCOPES);
  const [instanceScopes, setInstanceScopes] = useState<InstanceScope[]>(['transfer']);
  const [made, setMade] = useState<AccessToken | null>(null);
  const close = onClose;
  // Once it's closed, not while it closes: the first step would show again meanwhile.
  const reset = () => {
    setName('');
    setScopes(DEFAULT_SCOPES);
    setInstanceScopes(['transfer']);
    setMade(null);
    create.reset();
  };
  const copy = (text: string, what: string) =>
    void navigator.clipboard
      .writeText(text)
      .then(() => toaster.create({ type: 'success', title: `${what} copied`, duration: 2000 }));
  return (
    <Dialog.Root open={open} onOpenChange={(e) => !e.open && close()} onExitComplete={reset} size="sm">
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content asChild>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (made) return close();
                create.mutate({ name, scopes: agent ? scopes : instanceScopes }, { onSuccess: setMade });
              }}
            >
              <Dialog.Header>
                <Dialog.Title>
                  {made ? 'Your new token' : agent ? 'New token for an agent' : 'New access token'}
                </Dialog.Title>
              </Dialog.Header>
              <Dialog.Body>
                {made ? (
                  <Stack gap="3">
                    <Text textStyle="sm" color="fg.muted">
                      {agent
                        ? 'Your agent sends it in an Authorization: Bearer header. It won’t be shown again.'
                        : 'Paste it into the other instance (Settings, Other instances). It won’t be shown again.'}
                    </Text>
                    <HStack gap="2">
                      <Input readOnly value={made.token} fontFamily="mono" onFocus={(e) => e.target.select()} />
                      <Button variant="outline" onClick={() => copy(made.token!, 'Token')}>
                        <Copy /> Copy
                      </Button>
                    </HStack>
                    {agent && (
                      <Stack gap="1.5">
                        <Text textStyle="sm" color="fg.muted">
                          In Claude Code, add it with:
                        </Text>
                        <Code
                          display="block"
                          whiteSpace="pre-wrap"
                          wordBreak="break-all"
                          p="2"
                          textStyle="xs"
                          data-mcp-setup
                        >
                          {claudeCodeSetup(made.token!)}
                        </Code>
                        <Button
                          size="xs"
                          variant="outline"
                          alignSelf="start"
                          onClick={() => copy(claudeCodeSetup(made.token!), 'Command')}
                        >
                          <Copy /> Copy the command
                        </Button>
                      </Stack>
                    )}
                  </Stack>
                ) : (
                  <Stack gap="4">
                    <Field.Root invalid={create.isError}>
                      <Field.Label>Name</Field.Label>
                      <Input
                        autoFocus
                        placeholder={agent ? 'Claude Code' : 'My laptop'}
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                      />
                      <Field.HelperText>
                        {agent
                          ? 'The agent’s edits say it in their history, and you know which to revoke.'
                          : 'Where it will be used, to know which to revoke.'}
                      </Field.HelperText>
                      <Field.ErrorText>{create.error?.message}</Field.ErrorText>
                    </Field.Root>
                    {agent ? (
                      <ScopeChecklist scopes={scopes} onChange={setScopes} />
                    ) : (
                      <Stack gap="2" data-instance-scopes>
                        {INSTANCE_SCOPES.map((s) => (
                          <Checkbox.Root
                            key={s}
                            size="sm"
                            alignItems="start"
                            checked={instanceScopes.includes(s)}
                            onCheckedChange={(e) =>
                              setInstanceScopes(
                                INSTANCE_SCOPES.filter((x) => (x === s ? !!e.checked : instanceScopes.includes(x))),
                              )
                            }
                          >
                            <Checkbox.HiddenInput />
                            <Checkbox.Control mt="0.5" />
                            <Checkbox.Label fontWeight="normal">{INSTANCE_SCOPE_DETAIL[s]}</Checkbox.Label>
                          </Checkbox.Root>
                        ))}
                      </Stack>
                    )}
                  </Stack>
                )}
              </Dialog.Body>
              <Dialog.Footer>
                {made ? (
                  <Button type="submit" colorPalette="orange">
                    Done
                  </Button>
                ) : (
                  <>
                    <Dialog.ActionTrigger asChild>
                      <Button variant="outline">Cancel</Button>
                    </Dialog.ActionTrigger>
                    <Button
                      type="submit"
                      colorPalette="orange"
                      loading={create.isPending}
                      disabled={!name.trim() || (!agent && !instanceScopes.length)}
                    >
                      Create token
                    </Button>
                  </>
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

/** An agent's name and what it may do, changed: it applies to the agent's next request. */
function EditAgentDialog({ token, onClose }: { token: AccessToken | null; onClose: () => void }) {
  const edit = useEditAccessToken();
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<TokenScope[]>([]);
  // Kept while the dialog closes, so its text doesn't change under the animation.
  const [shown, setShown] = useState<AccessToken | null>(null);
  if (token && token !== shown) {
    setShown(token);
    setName(token.name);
    setScopes(token.scopes);
    edit.reset();
  }
  const sameScopes = (a: TokenScope[], b: TokenScope[]) => a.length === b.length && a.every((s) => b.includes(s));
  const renamed = shown !== null && name.trim() !== shown.name;
  const rescoped = shown !== null && !sameScopes(scopes, shown.scopes);
  return (
    <Dialog.Root open={token !== null} onOpenChange={(e) => !e.open && onClose()} size="sm">
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content asChild>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!shown || !(renamed || rescoped)) return;
                edit.mutate(
                  { id: shown.id, ...(renamed && { name }), ...(rescoped && { scopes }) },
                  {
                    onSuccess: (t) => {
                      toaster.create({ type: 'success', title: `Updated “${t.name}”` });
                      onClose();
                    },
                  },
                );
              }}
            >
              <Dialog.Header>
                <Dialog.Title>Edit “{shown?.name}”</Dialog.Title>
              </Dialog.Header>
              <Dialog.Body>
                <Stack gap="4">
                  <Field.Root invalid={edit.isError}>
                    <Field.Label>Name</Field.Label>
                    <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} />
                    <Field.HelperText>The agent’s edits say it in their history.</Field.HelperText>
                    <Field.ErrorText>{edit.error?.message}</Field.ErrorText>
                  </Field.Root>
                  <ScopeChecklist scopes={scopes} onChange={setScopes} />
                  <Text textStyle="xs" color="fg.muted">
                    It applies from the agent’s next request. Some apps read what they may do when a conversation
                    starts: start a new one there to use what you allowed.
                  </Text>
                </Stack>
              </Dialog.Body>
              <Dialog.Footer>
                <Dialog.ActionTrigger asChild>
                  <Button variant="outline">Cancel</Button>
                </Dialog.ActionTrigger>
                <Button
                  type="submit"
                  colorPalette="orange"
                  loading={edit.isPending}
                  disabled={!(renamed || rescoped) || !name.trim()}
                >
                  Save
                </Button>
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

/** Tokens for agents (an MCP client such as Claude Code) to reach the library through `/mcp` (roadmap 8.17). */
function AgentsSection() {
  const { data: tokens } = useAccessTokens();
  const revoke = useRevokeAccessToken();
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<AccessToken | null>(null);
  const [revoking, setRevoking] = useState<AccessToken | null>(null);
  return (
    <Section title="Agents">
      <Stack gap="3">
        <Text textStyle="sm" color="fg.muted">
          For an AI agent (Claude, Claude Code, any MCP client) to search your library, look at photos, and curate or
          edit them with you. Add <Code>{`${location.origin}/mcp`}</Code> as a connector in Claude (Settings →
          Connectors): you sign in here and choose what it may do. Or make a token for a client that takes one.
        </Text>
        {tokens
          ?.filter((t) => !t.scopes.some((s) => isInstanceScope(s)))
          .map((t) => (
            <ItemRow
              key={t.id}
              icon={<Bot size={18} />}
              title={t.name}
              detail={
                t.scopes.map((s) => (isInstanceScope(s) ? s : SCOPE_TEXT[s].label)).join(', ') +
                (t.client ? ` · signed in from ${t.client} ${formatDateTime(t.createdAt)}` : '') +
                (t.client ? '' : ` · made ${formatDateTime(t.createdAt)}`) +
                (t.lastUsedAt ? ` · last used ${formatDateTime(t.lastUsedAt)}` : ' · never used')
              }
              menu={
                <Menu.Root
                  onSelect={({ value }) => {
                    if (value === 'edit') setEditing(t);
                    else if (value === 'revoke') setRevoking(t);
                  }}
                >
                  <Menu.Trigger asChild>
                    <IconButton size="xs" variant="ghost" aria-label={`Manage ${t.name}`}>
                      <Ellipsis />
                    </IconButton>
                  </Menu.Trigger>
                  <Portal>
                    <Menu.Positioner>
                      <Menu.Content minW="44">
                        <Menu.Item value="edit">
                          <Pencil /> Edit…
                        </Menu.Item>
                        <Menu.Separator />
                        <Menu.Item value="revoke" color="fg.error" _highlighted={{ bg: 'bg.error', color: 'fg.error' }}>
                          <Ban /> Revoke…
                        </Menu.Item>
                      </Menu.Content>
                    </Menu.Positioner>
                  </Portal>
                </Menu.Root>
              }
            />
          ))}
        <Button size="sm" {...SECTION_BUTTON} alignSelf="start" onClick={() => setCreating(true)}>
          New token for an agent…
        </Button>
      </Stack>
      <NewTokenDialog agent open={creating} onClose={() => setCreating(false)} />
      <EditAgentDialog token={editing} onClose={() => setEditing(null)} />
      <ConfirmDialog
        text={
          revoking && {
            title: `Revoke “${revoking.name}”?`,
            body: revoking.client
              ? 'It won’t reach your library any more, until you connect it again. What it did stays.'
              : 'The agent using this token won’t reach your library any more. What it did stays.',
          }
        }
        confirm="Revoke"
        onConfirm={() => {
          revoke.mutate(revoking!.id);
          setRevoking(null);
        }}
        onClose={() => setRevoking(null)}
      />
    </Section>
  );
}

/** Speed edit's keys (roadmap 2.6), on this device only (`develop/speedEdit.ts`). */
export function KeyboardSettings() {
  return (
    <Stack gap="6">
      <Section title="Speed edit">
        <SpeedEditKeys />
      </Section>
    </Stack>
  );
}
