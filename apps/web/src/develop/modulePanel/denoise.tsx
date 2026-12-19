import { Box, Button, HStack, Spinner, Stack, Text } from '@chakra-ui/react';
import {
  DENOISE_MODEL_BYTES,
  type DenoiseModel,
  type DenoiseSize,
  denoiseModelId,
  denoiseUpgradable,
} from '@rawtisserie/pipeline';
import { Zap } from 'lucide-react';
import { InfoTip } from '../../components/InfoTip.tsx';
import type { DenoiseStatus } from '../protocol.ts';

export const DENOISE_SIZE_LABELS: Record<DenoiseSize, string> = { quarter: 'Fast', half: 'Balanced', large: 'Best' };

/** A model's download size, e.g. "15 MB". */
export const megabytes = (model: DenoiseModel) =>
  `${Math.round((DENOISE_MODEL_BYTES[denoiseModelId(model)] ?? 0) / 1e6)} MB`;

/** What raw denoise is doing, when there's something to say. */
export function DenoiseState({
  status,
  model,
  onUpgrade,
  onHighRes,
}: {
  status: DenoiseStatus | null;
  model: DenoiseModel;
  onUpgrade: () => void;
  onHighRes: () => void;
}) {
  const lines: React.ReactNode[] = [];
  // Work going on, in a box of its own (the selects' fill), with its count on the right.
  const working = (text: string, tip?: React.ReactNode, count?: string, kind = 'cpu') => (
    <HStack gap="1.5" bg="bg.muted" rounded="l2" px="2" py="1" data-denoise-working={kind}>
      <Spinner size="xs" color="fg.subtle" />
      <Text>{text}</Text>
      {tip && <InfoTip label="About denoising">{tip}</InfoTip>}
      {kind === 'gpu' && (
        <InfoTip label="GPU denoising" icon={<Zap />}>
          GPU denoising
        </InfoTip>
      )}
      {count && (
        <Text ms="auto" fontFamily="numeric" fontVariantNumeric="tabular-nums" whiteSpace="nowrap">
          {count}
        </Text>
      )}
    </HStack>
  );
  if (status?.error) lines.push(<Text color="fg.error">{status.error}</Text>);
  else if (status?.state === 'needsModel')
    lines.push(
      working(
        `Downloading the model (${megabytes(model)})…`,
        'Once, the first time a model is used: it stays in the browser.',
        status.download === undefined ? undefined : `${Math.round(status.download * 100)} %`,
      ),
    );
  else if (status?.looking) lines.push(working('Looking for a denoised copy kept from before…'));
  else if (status?.state === 'unsupported') lines.push("This photo's sensor can't be denoised (not Bayer or X-Trans).");
  else if (status?.state === 'needsHighRes')
    lines.push(
      <HStack gap="2">
        <Text>Fast mode: denoising needs the high-res file.</Text>
        <Button size="2xs" variant="outline" onClick={onHighRes}>
          Switch to High-res
        </Button>
      </HStack>,
    );
  else if (status?.state === 'pending') {
    const { done = 0, total = 1 } = status;
    lines.push(
      working(
        'Denoising…',
        "The image is shown without denoising until it's done. Keep editing the rest of the picture meanwhile." +
          (status.device === 'cpu'
            ? ' Here it runs on the processor: a browser with WebGPU denoises on the graphics card, dozens of times faster.'
            : ''),
        `${done} / ${total}`,
        status.device ?? 'working',
      ),
    );
  }
  if (status && !status.profileMatched && status.state !== 'unsupported' && status.state !== 'needsHighRes')
    lines.push('No noise profile for this camera: a generic one is used. Adjust the noise corrections if needed.');
  if (denoiseUpgradable(model))
    lines.push(
      <HStack gap="2">
        <Text>A newer model is available.</Text>
        <Button size="2xs" variant="outline" onClick={onUpgrade}>
          Upgrade
        </Button>
      </HStack>,
    );
  if (!lines.length) return null;
  return (
    <Stack gap="1" textStyle="xs" color="fg.muted">
      {lines.map((line, i) => (
        <Box key={i}>{line}</Box>
      ))}
    </Stack>
  );
}
