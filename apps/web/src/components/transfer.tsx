import { Box, Button, CloseButton, HStack, Link, Progress, Spinner, Stack, Text } from '@chakra-ui/react';
import {
  ChevronDown,
  ChevronUp,
  CircleAlert,
  CircleCheck,
  CircleX,
  ExternalLink,
  Equal,
  Plus,
  RefreshCw,
} from 'lucide-react';
import { type ReactNode, useState } from 'react';
import {
  pullFromInstance,
  sendToInstance,
  syncInstance,
  useCancelTransfer,
  useRetryTransfer,
  useTransfer,
} from '../api/hooks.ts';
import type { RemoteInstance, Target, Transfer } from '@rawtisserie/api';
import { IMPORT_SORT } from '../library/sortParams.ts';
import { toaster } from './toaster.tsx';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const hostOf = (url: string) => new URL(url).host;

/**
 * Send versions (or everything) to another instance: the server does it, this toast
 * follows it until closed.
 */
export async function startTransfer(instance: RemoteInstance, what: Target | { everything: true }) {
  try {
    const transfer = await sendToInstance(instance.id, what);
    follow(transfer);
    return transfer;
  } catch (err) {
    failed(`Could not send to ${hostOf(instance.url)}`, err);
    return null;
  }
}

/** Pull from another instance (roadmap 8.24): followed like a sending. */
export async function startPull(instance: RemoteInstance) {
  try {
    follow(await pullFromInstance(instance.id));
  } catch (err) {
    failed(`Could not pull from ${hostOf(instance.url)}`, err);
  }
}

/** A linked instance's round now: its pull and its sending, each followed. */
export async function startSync(instance: RemoteInstance) {
  try {
    const { transfers } = await syncInstance(instance.id);
    transfers.forEach(follow);
  } catch (err) {
    failed(`Could not keep ${hostOf(instance.url)} in step`, err);
  }
}

function follow(transfer: Transfer) {
  toaster.create({
    id: `transfer-${transfer.id}`,
    type: 'info',
    duration: Infinity,
    closable: false,
    meta: { render: () => <LiveTransfer id={transfer.id} /> },
  });
}

function failed(title: string, err: unknown) {
  toaster.create({ type: 'error', title, description: err instanceof Error ? err.message : undefined });
}

function LiveTransfer({ id }: { id: string }) {
  const { data } = useTransfer(id);
  const retry = useRetryTransfer();
  const cancel = useCancelTransfer();
  if (!data) return null;
  return (
    <TransferSummary
      transfer={data}
      onRetry={() => retry.mutate(id)}
      onCancel={() => cancel.mutate(id)}
      onClose={() => toaster.dismiss(`transfer-${id}`)}
    />
  );
}

/**
 * A transfer's progress, then its outcome: new there, updated, already up to date,
 * failed (to retry), with a link to see what arrived there (as one import).
 */
export function TransferSummary({
  transfer: t,
  onRetry,
  onCancel,
  onClose,
}: {
  transfer: Transfer;
  onRetry: () => void;
  onCancel: () => void;
  onClose: () => void;
}) {
  const busy = t.status === 'running';
  const host = hostOf(t.url);
  const finished = t.total - t.waiting;
  const problems = t.failed > 0 || t.status === 'failed';
  const pull = t.direction === 'pull';
  const title = pull
    ? busy
      ? `Pulling from ${host}`
      : t.status === 'failed'
        ? `Couldn’t pull from ${host}`
        : t.status === 'cancelled'
          ? `Stopped pulling from ${host}`
          : `Pulled from ${host}`
    : busy
      ? `Sending ${plural(t.total, 'photo')} to ${host}`
      : t.status === 'failed'
        ? `Couldn’t send to ${host}`
        : t.status === 'cancelled'
          ? `Stopped sending to ${host}`
          : `Sent to ${host}`;
  // What arrived, as one import: as soon as something has (it fills in there too).
  const openThere = pull ? (
    <Button size="2xs" variant="outline" asChild flexShrink={0}>
      <Link href={`/?import=${t.id}&sort=${IMPORT_SORT}`}>Show</Link>
    </Button>
  ) : (
    <Button size="2xs" variant="outline" asChild flexShrink={0}>
      <Link href={`${t.url}/?import=${t.id}&sort=${IMPORT_SORT}`} target="_blank" rel="noreferrer">
        Open there <ExternalLink />
      </Link>
    </Button>
  );

  return (
    <HStack align="start" gap="3" w="full" data-transfer-state={busy ? 'busy' : 'done'}>
      <Box pt="0.5" color={busy ? 'fg.subtle' : problems ? 'orange.fg' : 'green.fg'}>
        {busy ? (
          <Spinner size="sm" color="fg.subtle" />
        ) : problems ? (
          <CircleAlert size={18} />
        ) : (
          <CircleCheck size={18} />
        )}
      </Box>
      <Stack gap="2" flex="1" minW="0">
        <HStack gap="2" justify="space-between">
          <Text fontWeight="semibold" textStyle="sm">
            {title}
          </Text>
          {busy && <Action onClick={onCancel}>Stop</Action>}
        </HStack>
        {busy && (
          <Stack gap="1">
            <Progress.Root
              size="xs"
              colorPalette="orange"
              value={t.total ? (100 * finished) / t.total : 0}
              aria-label="Transfer progress"
            >
              <Progress.Track>
                <Progress.Range />
              </Progress.Track>
            </Progress.Root>
            <Text textStyle="xs" color="fg.muted" fontFamily="numeric" fontVariantNumeric="tabular-nums">
              {finished} of {t.total}
            </Text>
          </Stack>
        )}
        <Stack gap="1" textStyle="sm">
          {t.error && (
            <Line
              icon={<CircleX size={14} />}
              color="red.fg"
              action={!busy && <Action onClick={onRetry}>Retry</Action>}
            >
              {t.error}
            </Line>
          )}
          {t.created > 0 && (
            <Line icon={<Plus size={14} />} action={openThere}>
              {plural(t.created, 'new photo')} {pull ? 'here' : 'there'}
            </Line>
          )}
          {t.updated > 0 && (
            <Line icon={<RefreshCw size={14} />} action={!t.created && openThere}>
              {plural(t.updated, 'photo')} updated
            </Line>
          )}
          {t.unchanged > 0 && <Line icon={<Equal size={14} />}>{plural(t.unchanged, 'photo')} already up to date</Line>}
          {t.extrasSent > 0 && (
            <Line icon={<Plus size={14} />}>
              {plural(t.extrasSent, 'setting')} {pull ? 'taken' : 'sent'} or removed (presets, LUTs, tags, saved
              searches)
            </Line>
          )}
          {t.failed > 0 && (
            <Line
              icon={<CircleX size={14} />}
              color="red.fg"
              action={!busy && !t.error && <Action onClick={onRetry}>Retry</Action>}
            >
              {plural(t.failed, 'photo')} failed
            </Line>
          )}
        </Stack>
        {!busy && t.failures.length > 0 && <Failures items={t.failures} />}
      </Stack>
      {!busy && <CloseButton size="2xs" onClick={onClose} aria-label="Close" mt="-1" me="-1" />}
    </HStack>
  );
}

/** One outcome, with what can be done about it on the same line. */
function Line({
  icon,
  color = 'fg.muted',
  action,
  children,
}: {
  icon: ReactNode;
  color?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <HStack gap="2" minH="6" align="start">
      <Box color={color} flexShrink={0} pt="1">
        {icon}
      </Box>
      <Text flex="1" pt="0.5">
        {children}
      </Text>
      {action || null}
    </HStack>
  );
}

function Action({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <Button size="2xs" variant="outline" onClick={onClick} flexShrink={0}>
      {children}
    </Button>
  );
}

/** Shown at once, not animated: the toaster measures a toast when its content changes. */
function Failures({ items }: { items: Transfer['failures'] }) {
  const [open, setOpen] = useState(false);
  return (
    <Stack gap="1">
      <Button size="2xs" variant="ghost" color="fg.muted" alignSelf="start" px="1" onClick={() => setOpen((o) => !o)}>
        Details {open ? <ChevronUp /> : <ChevronDown />}
      </Button>
      {open && (
        <Stack gap="1" maxH="40" overflowY="auto" textStyle="xs">
          {items.map((i) => (
            <Box key={i.versionId} minW="0">
              <Text truncate title={i.filename} fontWeight="medium">
                {i.filename}
              </Text>
              <Text color="fg.muted">{i.error}</Text>
            </Box>
          ))}
        </Stack>
      )}
    </Stack>
  );
}
