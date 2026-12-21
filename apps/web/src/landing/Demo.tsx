/**
 * The landing page's developer: a sample RAW file developed in the page by the real
 * pipeline (`LocalRenderBackend`, the wasm worker, the GPU or the pool, as in the
 * developer), with a handful of the developer's controls, and how long each frame took
 * and on what (`FrameTime`): the page says it's as fast as native, and this shows it.
 * Mounted only once the visitor scrolls near it: the worker, the wasm module and the RAW
 * file are several MB.
 */
import {
  Box,
  Button,
  type ButtonProps,
  Center,
  Flex,
  HStack,
  Image,
  Kbd,
  Progress,
  Spinner,
  Stack,
  Tabs,
  Text,
} from '@chakra-ui/react';
import {
  AUTO_TUNE_SIZE,
  type EditParams,
  IDENTITY_WHITE_PRESERVING,
  type MixerWhitePreserving,
  type ModuleInstance,
  type ModuleKind,
  type ModuleParams,
  type PhotoMetadata,
  asShotTemperature,
  mixerRows,
  mixerWhite,
  defaultRecipe,
  resolveAutoTunes,
  roundFilmicExposure,
  setTemperature,
  updateInstance,
  whitePreservingToMatrix,
} from '@rawtisserie/pipeline';
import { ArrowRight, Plus, RotateCcw, SquareSplitHorizontal, WandSparkles } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { fetchBytes } from '../api/client.ts';
import { backendMeasures } from '../develop/autoTune.ts';
import { LocalRenderBackend } from '../develop/localRenderBackend.ts';
import { moveRange, pickRange } from '../develop/filmicRange.ts';
import { TEMPERATURE_SOFT, TEMPERATURE_TRACK } from '../develop/modulePanel/calibration.ts';
import { FILMIC_RANGE_SCALING } from '../develop/modulePanel/sliderSpecs.ts';
import { sinhCurve, tracks } from '../develop/slider.ts';
import type { Engine } from '../develop/gpu/allowed.ts';
import type { Frame } from '../develop/renderBackend.ts';
import { useRenderLoop, type Job } from '../develop/useRenderLoop.ts';
import { PHOTO_ACCEPT } from '../lib/format.ts';
import { useElementSize } from '../lib/useElementSize.ts';
import { DemoSlider } from './DemoSlider.tsx';
import { type DemoSpeedTarget, useDemoSpeedEdit } from './demoSpeedEdit.ts';
import { type SpeedCode, SPEED_KEYS, keyLabel, useSpeedLayout } from './speedKeys.ts';
import { demoSearch, pickFile, showcasePath } from './handoff.ts';
import { SAMPLES, type Sample } from './samples.ts';
import { ShowcaseLink } from './ShowcaseLink.tsx';

/** Where a sample stands: what the overlay says until the first render. */
type Stage =
  | { step: 'starting' }
  | { step: 'downloading'; progress: number }
  | { step: 'decoding' }
  | { step: 'ready'; metadata: PhotoMetadata; start: EditParams }
  | { step: 'failed'; message: string };

const NO_OVERLAYS = {};
/** Renders are capped: past this the sample has no more detail to show. */
const MAX_RENDER = 2400;
/**
 * Frames rendered again once a sample is in, the same recipe each time: the first also
 * makes what later ones reuse, as a drag's frames do, so the time shown is the last of these.
 */
const WARM_FRAMES = 3;
/** Speed edit's sliders in the demo: which tab each is on (A auto-tunes). */
const SPEED_TABS: Partial<Record<SpeedCode, string>> = {
  KeyQ: 'light',
  KeyR: 'light',
  KeyW: 'tone',
  KeyS: 'tone',
  KeyD: 'tone',
  KeyF: 'tone',
  KeyE: 'color',
};
/** Only with a mouse: there's no speed edit without a keyboard and a pointer that hovers. */
const FINE_POINTER = '(hover: hover) and (pointer: fine)';
const TOUCH_ONLY = '@media not ((hover: hover) and (pointer: fine))';

/**
 * How far the mixer's hues turn: a primary turned past its neighbour (57.5° for the
 * closest pair) makes a channel's own coefficient negative, and the image falls apart.
 */
const HUE_LIMIT = 55;
/** As fine around 0 as the developer's hue shifts (`HUE_SHIFT_90`), over the shorter range. */
const HUE_CURVE = sinhCurve(HUE_LIMIT, 3.8);
const HUE_TRACKS = [0, 120, 240].map((hue) => tracks.hueShift(hue, HUE_LIMIT, HUE_CURVE));

const MIXER_CHANNELS = [
  { key: 'red', label: 'Red', hue: 0 },
  { key: 'green', label: 'Green', hue: 120 },
  { key: 'blue', label: 'Blue', hue: 240 },
] as const;

/** The ranges speed edit drives the sliders over: the sliders' own, below. */
const SPEED_SLIDERS = {
  exposure: { min: -3, max: 4, step: 0.05 },
  contrast: { min: 0.5, max: 3, step: 0.01 },
  saturation: { min: -1, max: 1, step: 0.01 },
  temperature: { min: TEMPERATURE_SOFT[0], max: TEMPERATURE_SOFT[1], step: 10 },
  toe: { min: 0, max: 60, step: 0.5 },
  shoulder: { min: 0, max: 60, step: 0.5 },
  range: { min: FILMIC_RANGE_SCALING.min, max: FILMIC_RANGE_SCALING.max, step: FILMIC_RANGE_SCALING.step },
} as const;

const signed =
  (digits: number, unit = '') =>
  (v: number) =>
    `${v > 0 ? '+' : v < 0 ? '−' : '±'}${Math.abs(v).toFixed(digits)}${unit}`;
const percent = (v: number) => `${signed(0)(v * 100)} %`;

/** How the hint over the photo shows each slider's value, as the sliders do. */
const SPEED_FORMATS: Partial<Record<SpeedCode, (v: number) => string>> = {
  KeyQ: signed(2, ' EV'),
  KeyW: (v) => v.toFixed(2),
  KeyE: percent,
  KeyR: (t) => `${t.toFixed(0)} K`,
  KeyS: (v) => `${v.toFixed(1)} %`,
  KeyD: (v) => `${v.toFixed(1)} %`,
  KeyF: FILMIC_RANGE_SCALING.format,
};

function instanceOf<K extends ModuleKind>(recipe: EditParams, kind: K): ModuleInstance<K> | undefined {
  return recipe.modules.find((m) => m.kind === kind) as ModuleInstance<K> | undefined;
}

/** Patch the first instance of `kind` (made if the recipe has none, as `updateInstance` does). */
function patch<K extends ModuleKind>(recipe: EditParams, kind: K, params: Partial<ModuleParams[K]>): EditParams {
  return updateInstance(recipe, kind, instanceOf(recipe, kind)?.id ?? kind, { params });
}

export function Demo() {
  const [sample, setSample] = useState<Sample>(SAMPLES[0]!);
  const [backend, setBackend] = useState<LocalRenderBackend | null>(null);
  const [stage, setStage] = useState<Stage>({ step: 'starting' });
  const [recipe, setRecipe] = useState<EditParams | null>(null);
  // The mixer as its sliders show it: colour calibration stores the matrix it makes.
  // Also in a ref, for handlers (sliders keep their first ones).
  const [mixer, setMixerState] = useState<MixerWhitePreserving>(IDENTITY_WHITE_PRESERVING);
  const mixerRef = useRef(mixer);
  const setMixer = useCallback((m: MixerWhitePreserving) => {
    mixerRef.current = m;
    setMixerState(m);
  }, []);
  const [comparing, setComparing] = useState(false);
  const [autoTuning, setAutoTuning] = useState(false);
  /** How many frames of the sample as it came in have been rendered again (`WARM_FRAMES`). */
  const [warm, setWarm] = useState(0);
  const [tab, setTab] = useState('light');

  useEffect(() => {
    const b = LocalRenderBackend.create();
    setBackend(b);
    return () => b.dispose();
  }, []);

  // Load the sample, and start from scratch as a new import would (the default recipe,
  // auto-tuned), in its version's framing (`samples.ts`).
  useEffect(() => {
    if (!backend) return;
    const abort = new AbortController();
    setStage({ step: 'downloading', progress: 0 });
    setRecipe(null);
    setWarm(0);
    setMixer(IDENTITY_WHITE_PRESERVING);
    (async () => {
      const bytes = await fetchBytes(
        sample.raw,
        (progress) => abort.signal.aborted || setStage({ step: 'downloading', progress }),
        abort.signal,
      );
      if (abort.signal.aborted) return;
      setStage({ step: 'decoding' });
      const metadata = await backend.load(bytes);
      // Without lensfun's database (2 MB more): these files' lens corrections were in maker notes.
      let recipe = defaultRecipe(metadata);
      if (sample.geometry) recipe = updateInstance(recipe, 'geometry', 'geometry', { params: sample.geometry });
      // Auto-tuned on the framed image, as in the developer once it's framed.
      const start = await resolveAutoTunes(recipe, backendMeasures(backend));
      if (abort.signal.aborted) return;
      setRecipe(start);
      setStage({ step: 'ready', metadata, start });
    })().catch((err: unknown) => {
      if (!abort.signal.aborted)
        setStage({ step: 'failed', message: err instanceof Error ? err.message : String(err) });
    });
    return () => abort.abort();
  }, [backend, sample, setMixer]);

  const ready = stage.step === 'ready' ? stage : null;
  const asShot = ready?.metadata.asShotIlluminant;

  // ── The stage: renders fitted to it, in device pixels ──────────────────────────
  const [stageRef, stageSize] = useElementSize<HTMLDivElement>();
  const dpr = typeof window === 'undefined' ? 1 : Math.min(2, window.devicePixelRatio || 1);
  const shown = comparing && ready ? ready.start : recipe;
  const job = useMemo<Job | null>(
    () =>
      shown && stageSize.width > 0 && stageSize.height > 0
        ? {
            params: shown,
            width: Math.min(MAX_RENDER, Math.floor(stageSize.width * dpr)),
            height: Math.min(MAX_RENDER, Math.floor(stageSize.height * dpr)),
            scale: 1,
            overlays: NO_OVERLAYS,
          }
        : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `warm`: a new job while warming up, the same recipe rendered again.
    [shown, stageSize.width, stageSize.height, dpr, warm],
  );
  const { frame, error: renderError, ms, engine } = useRenderLoop(ready ? backend : null, job);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [frameSize, setFrameSize] = useState<{ width: number; height: number } | null>(null);
  // Which sample the canvas shows: after a switch, the placeholder stays until a frame of
  // the new one (none is rendered until it's ready, and renders run in order).
  const [framedSample, setFramedSample] = useState<string | null>(null);
  const current = useRef({ sample: sample.id, ready: false });
  current.current = { sample: sample.id, ready: !!ready };
  useLayoutEffect(() => {
    const c = canvas.current;
    // A bitmap already handed over has no size left (effects run twice in development).
    if (!c || !frame || frame.image.width === 0) return;
    setFrameSize({ width: frame.image.width / dpr, height: frame.image.height / dpr });
    c.getContext('bitmaprenderer')!.transferFromImageBitmap(frame.image);
    if (current.current.ready) setFramedSample(current.current.sample);
  }, [frame, dpr]);
  const showsFrame = framedSample === sample.id && !!frameSize;
  // Warming up: each frame of the ready sample asks for the next, up to `WARM_FRAMES`.
  const counted = useRef<Frame | null>(null);
  useEffect(() => {
    if (!frame || frame === counted.current || !ready || !showsFrame || warm >= WARM_FRAMES) return;
    counted.current = frame;
    setWarm(warm + 1);
  }, [frame, ready, showsFrame, warm]);

  // ── Edits (handlers read the recipe when called: sliders keep their first ones) ──
  const edit = useCallback((f: (r: EditParams) => EditParams) => setRecipe((r) => r && f(r)), []);
  const exposure = recipe && instanceOf(recipe, 'exposure')?.params;
  const calibration = recipe && instanceOf(recipe, 'colorCalibration')?.params;
  const balance = recipe && instanceOf(recipe, 'colorBalance')?.params;
  const filmic = recipe && instanceOf(recipe, 'filmic')?.params;
  const start = ready?.start;
  const startOf = <K extends ModuleKind>(kind: K) => (start ? instanceOf(start, kind)?.params : undefined);
  const asShotT = asShotTemperature(asShot)?.temperature ?? 6504;
  // The light's temperature: the camera's under "as shot" (moving the slider switches to it).
  const temperatureOf = (cal: ModuleParams['colorCalibration'] | undefined) =>
    cal && cal.illuminant !== 'asShot' ? cal.temperature : asShotT;
  const temperature = temperatureOf(calibration ?? undefined);
  const startSaturation = startOf('colorBalance')?.saturation ?? [0, 0, 0];
  const saturation = balance ? balance.saturation[0]! - startSaturation[0]! : 0;

  const setMixerValue = (key: keyof MixerWhitePreserving, v: number) => {
    const next = { ...mixerRef.current, [key]: v };
    setMixer(next);
    edit((r) => {
      const cal = instanceOf(r, 'colorCalibration')?.params;
      const matrix = cal && whitePreservingToMatrix(mixerWhite(cal), next);
      return matrix ? patch(r, 'colorCalibration', mixerRows(matrix)) : r;
    });
  };

  const autoTune = async () => {
    if (!backend || !recipe) return;
    setAutoTuning(true);
    try {
      // At a fixed size, as the developer does: the result doesn't depend on the window.
      const result = await backend.autoTuneFilmic(recipe, AUTO_TUNE_SIZE, AUTO_TUNE_SIZE);
      if (result) {
        edit((r) =>
          patch(r, 'filmic', {
            whiteExposure: roundFilmicExposure(result.white),
            blackExposure: roundFilmicExposure(result.black),
          }),
        );
      }
    } finally {
      setAutoTuning(false);
    }
  };

  const reset = () => {
    if (!ready) return;
    setRecipe(ready.start);
    setMixer(IDENTITY_WHITE_PRESERVING);
  };
  const edited = !!recipe && !!start && recipe !== start;
  // Dynamic range scaling moves white and black with it, from where they are (`filmicRange.ts`).
  const setRange = (v: number) =>
    edit((r) => {
      const f = instanceOf(r, 'filmic')?.params;
      return f ? patch(r, 'filmic', moveRange(pickRange(f), 'dynamicRangeScaling', v)) : r;
    });

  // ── Speed edit: a key takes a slider, the mouse drives it (`demoSpeedEdit.ts`) ──
  const [layout] = useSpeedLayout();
  const root = useRef<HTMLDivElement>(null);
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const el = root.current;
    if (!el || !matchMedia(FINE_POINTER).matches) return;
    const io = new IntersectionObserver(([entry]) => setInView(!!entry?.isIntersecting), { threshold: 0.3 });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  const targets: Partial<Record<SpeedCode, DemoSpeedTarget>> = ready
    ? {
        KeyQ: {
          ...SPEED_SLIDERS.exposure,
          value: exposure?.ev ?? 0,
          set: (ev) => edit((r) => patch(r, 'exposure', { ev })),
        },
        KeyW: {
          ...SPEED_SLIDERS.contrast,
          value: filmic?.contrast ?? 1.18,
          set: (contrast) => edit((r) => patch(r, 'filmic', { contrast })),
        },
        KeyE: {
          ...SPEED_SLIDERS.saturation,
          value: saturation,
          set: (v) => edit((r) => patch(r, 'colorBalance', { saturation: startSaturation.map((x) => x + v) })),
        },
        KeyR: {
          ...SPEED_SLIDERS.temperature,
          value: temperature,
          set: (t) =>
            edit((r) => {
              const cal = instanceOf(r, 'colorCalibration')?.params;
              return cal ? patch(r, 'colorCalibration', setTemperature(cal, t, asShot)) : r;
            }),
        },
        KeyA: { run: () => void autoTune() },
        KeyS: {
          ...SPEED_SLIDERS.toe,
          value: filmic?.toe ?? 10,
          set: (toe) => edit((r) => patch(r, 'filmic', { toe })),
        },
        KeyD: {
          ...SPEED_SLIDERS.shoulder,
          value: filmic?.shoulder ?? 10,
          set: (shoulder) => edit((r) => patch(r, 'filmic', { shoulder })),
        },
        KeyF: { ...SPEED_SLIDERS.range, value: filmic?.dynamicRangeScaling ?? 0, set: setRange },
      }
    : {};
  const speed = useDemoSpeedEdit(targets, inView && !!ready);
  // A key opens its slider's tab, so the slider shows it moving.
  useEffect(() => {
    const t = speed && SPEED_TABS[speed.code];
    if (t) setTab(t);
  }, [speed]);
  /** What the hint over the photo says of the slider a key drives. */
  const speedShown = (code: SpeedCode) => {
    const t = targets[code];
    const name = SPEED_KEYS.find((k) => k.code === code)!.name;
    if (!t || !('set' in t)) return name;
    return `${name} ${SPEED_FORMATS[code]!(t.value)}`;
  };
  /** A slider's key, beside its name (`DemoSlider`'s `speedKey`), as the developer shows it. */
  const keyOf = (code: SpeedCode) => keyLabel(code, layout);

  const loading = !showsFrame && stage.step !== 'failed';
  const disabled = !ready;
  const failure = stage.step === 'failed' ? stage.message : renderError;

  return (
    <Stack gap="4" ref={root}>
      {/* The samples */}
      {/* Padded: a scrolling row clips on every side, and the ring reaches 4px out. */}
      <HStack gap="2" overflowX="auto" p="1" m="-1" role="group" aria-label="Sample photos">
        {SAMPLES.map((s) => (
          <Box
            key={s.id}
            as="button"
            flexShrink={0}
            w={{ base: '16', md: '20' }}
            h={{ base: '12', md: '14' }}
            borderRadius="md"
            overflow="hidden"
            outline="2px solid"
            outlineOffset="2px"
            outlineColor={s.id === sample.id ? 'orange.solid' : 'transparent'}
            opacity={s.id === sample.id ? 1 : 0.7}
            transition="opacity 0.15s"
            _hover={{ opacity: 1 }}
            _focusVisible={{ outlineColor: 'orange.focusRing' }}
            aria-pressed={s.id === sample.id}
            aria-label={s.title}
            title={s.title}
            onClick={() => setSample(s)}
          >
            <Image src={s.thumb} alt="" w="full" h="full" objectFit="cover" />
          </Box>
        ))}
        <OpenOwn />
      </HStack>

      <Flex direction={{ base: 'column', md: 'row' }} gap={{ base: '4', md: '6' }} align="stretch">
        {/* The image, and what compares and resets it: below it beside the controls; on phones
            above it, and only the image stays under the header while the controls scroll, so
            it shows as they move. A sticky element sticks within its parent: there this column
            gives way (`contents`), its children laid out with the controls. */}
        <Stack flex="1" minW="0" gap="3" display={{ base: 'contents', md: 'flex' }}>
          <Box
            ref={stageRef}
            bg="bg.muted"
            borderRadius="xl"
            overflow="hidden"
            // The photo's shape, short enough to keep the controls in view beside (or below) it.
            style={{ aspectRatio: sample.rawAspect }}
            maxH={{ base: '45vh', md: 'min(72vh, 620px)' }}
            order={{ base: 1, md: 0 }}
            position={{ base: 'sticky', md: 'relative' }}
            top={{ base: '14', md: 'auto' }}
            zIndex="1"
          >
            {!showsFrame && (
              <Image
                src={sample.thumb}
                alt=""
                position="absolute"
                inset="0"
                w="full"
                h="full"
                objectFit="contain"
                filter="blur(16px) brightness(0.45)"
                transform="scale(1.05)"
              />
            )}
            <Center position="absolute" inset="0">
              <canvas
                ref={canvas}
                role="img"
                aria-label={`${sample.title}, as developed with the settings beside it`}
                style={{
                  display: showsFrame ? 'block' : 'none',
                  width: frameSize?.width,
                  height: frameSize?.height,
                  maxWidth: '100%',
                  maxHeight: '100%',
                }}
              />
            </Center>
            {loading && (
              <Center position="absolute" inset="0" p="6">
                <Stack align="center" gap="3" w="full" maxW="xs" textAlign="center">
                  <Spinner color="orange.solid" />
                  <Text textStyle="sm" color="fg">
                    {stage.step === 'downloading'
                      ? 'Downloading the RAW file…'
                      : stage.step === 'decoding'
                        ? 'Decoding and auto-tuning…'
                        : 'Starting the developer…'}
                  </Text>
                  {stage.step === 'downloading' && (
                    <Progress.Root value={stage.progress * 100} w="full" size="xs" colorPalette="orange">
                      <Progress.Track>
                        <Progress.Range />
                      </Progress.Track>
                    </Progress.Root>
                  )}
                </Stack>
              </Center>
            )}
            {failure && (
              <Center position="absolute" inset="0" p="6">
                <Text textStyle="sm" color="fg.error" textAlign="center">
                  The demo couldn’t develop this photo: {failure}
                </Text>
              </Center>
            )}
            {/* Once edited: the first frame also makes what a drag reuses, and isn't what the corner is for. */}
            {/* Once warmed up (or edited): a frame as a drag's are. */}
            {showsFrame && (warm >= WARM_FRAMES || edited) && ms !== null && <FrameTime ms={ms} engine={engine} />}
            {speed && <SpeedHint keyName={keyOf(speed.code)} text={speedShown(speed.code)} held={speed.held} />}
            {comparing && showsFrame && (
              <Text
                position="absolute"
                top="3"
                left="3"
                px="2"
                py="0.5"
                borderRadius="sm"
                bg="blackAlpha.700"
                color="white"
                textStyle="xs"
                fontFamily="label"
                textTransform="uppercase"
                letterSpacing="wider"
              >
                Before
              </Text>
            )}
          </Box>
          <HStack gap="2" order={{ base: 0, md: 1 }}>
            <Button
              size="sm"
              variant="outline"
              borderRadius="full"
              disabled={disabled || !edited}
              // Held: the photo as it started, until released.
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                setComparing(true);
              }}
              onPointerUp={() => setComparing(false)}
              onPointerCancel={() => setComparing(false)}
              onKeyDown={(e) => (e.key === ' ' || e.key === 'Enter') && setComparing(true)}
              onKeyUp={() => setComparing(false)}
              onBlur={() => setComparing(false)}
              onContextMenu={(e) => e.preventDefault()}
              title="Hold to see the photo as it started"
            >
              <SquareSplitHorizontal /> Hold to compare
            </Button>
            <Button size="sm" variant="ghost" borderRadius="full" disabled={disabled || !edited} onClick={reset}>
              <RotateCcw /> Reset
            </Button>
            <Continue
              sample={sample}
              settings={ready ? recipe : null}
              display={{ base: 'none', md: 'flex' }}
              ml="auto"
            />
          </HStack>
        </Stack>

        {/* The controls */}
        <Box
          order={{ base: 2, md: 0 }}
          // As tall as its sliders, not the photo.
          alignSelf={{ md: 'start' }}
          w={{ base: 'full', md: '80' }}
          flexShrink={0}
          bg="bg.panel"
          borderRadius="xl"
          borderWidth="1px"
          borderColor="border.muted"
          p="4"
        >
          <Tabs.Root value={tab} onValueChange={(e) => setTab(e.value)} variant="subtle" size="sm" fitted>
            <Tabs.List mb="3">
              <Tabs.Trigger value="light">Light</Tabs.Trigger>
              <Tabs.Trigger value="tone">Tone</Tabs.Trigger>
              <Tabs.Trigger value="color">Color</Tabs.Trigger>
              <Tabs.Trigger value="mixer">Mixer</Tabs.Trigger>
            </Tabs.List>
            <Tabs.Content value="light" p="0">
              <Stack gap="3">
                <DemoSlider
                  label="Exposure"
                  speedKey={keyOf('KeyQ')}
                  min={-3}
                  max={4}
                  step={0.05}
                  value={exposure?.ev ?? 0}
                  defaultValue={startOf('exposure')?.ev ?? 0}
                  format={signed(2, ' EV')}
                  track={tracks.grey}
                  disabled={disabled}
                  onChange={(ev) => edit((r) => patch(r, 'exposure', { ev }))}
                />
                <DemoSlider
                  label="White balance"
                  speedKey={keyOf('KeyR')}
                  min={TEMPERATURE_SOFT[0]}
                  max={TEMPERATURE_SOFT[1]}
                  step={10}
                  value={temperature}
                  defaultValue={temperatureOf(startOf('colorCalibration'))}
                  format={(t) => `${t.toFixed(0)} K`}
                  track={TEMPERATURE_TRACK}
                  disabled={disabled}
                  onChange={(t) =>
                    edit((r) => {
                      const cal = instanceOf(r, 'colorCalibration')?.params;
                      return cal ? patch(r, 'colorCalibration', setTemperature(cal, t, asShot)) : r;
                    })
                  }
                />
              </Stack>
            </Tabs.Content>
            <Tabs.Content value="tone" p="0">
              <Stack gap="3">
                <Button
                  size="sm"
                  variant="subtle"
                  colorPalette="orange"
                  loading={autoTuning}
                  disabled={disabled}
                  onClick={() => void autoTune()}
                  mb="2"
                >
                  <WandSparkles /> Auto-tune filmic
                  <SpeedKbd>{keyOf('KeyA')}</SpeedKbd>
                </Button>
                <DemoSlider
                  label="Contrast"
                  speedKey={keyOf('KeyW')}
                  min={0.5}
                  max={3}
                  step={0.01}
                  value={filmic?.contrast ?? 1.18}
                  defaultValue={startOf('filmic')?.contrast ?? 1.18}
                  format={(v) => v.toFixed(2)}
                  disabled={disabled}
                  onChange={(contrast) => edit((r) => patch(r, 'filmic', { contrast }))}
                />
                <DemoSlider
                  label="Toe"
                  speedKey={keyOf('KeyS')}
                  min={0}
                  max={60}
                  step={0.5}
                  value={filmic?.toe ?? 10}
                  defaultValue={startOf('filmic')?.toe ?? 10}
                  format={(v) => `${v.toFixed(1)} %`}
                  info="How softly the shadows roll off into black: the part of the range below middle grey left straight, the rest curving down."
                  disabled={disabled}
                  onChange={(toe) => edit((r) => patch(r, 'filmic', { toe }))}
                />
                <DemoSlider
                  label="Shoulder"
                  speedKey={keyOf('KeyD')}
                  min={0}
                  max={60}
                  step={0.5}
                  value={filmic?.shoulder ?? 10}
                  defaultValue={startOf('filmic')?.shoulder ?? 10}
                  format={(v) => `${v.toFixed(1)} %`}
                  info="How softly the highlights roll off into white: the part of the range above middle grey left straight, the rest curving up."
                  disabled={disabled}
                  onChange={(shoulder) => edit((r) => patch(r, 'filmic', { shoulder }))}
                />
                <DemoSlider
                  label="Dynamic range"
                  speedKey={keyOf('KeyF')}
                  min={FILMIC_RANGE_SCALING.min}
                  max={FILMIC_RANGE_SCALING.max}
                  step={FILMIC_RANGE_SCALING.step}
                  value={filmic?.dynamicRangeScaling ?? 0}
                  defaultValue={startOf('filmic')?.dynamicRangeScaling ?? 0}
                  format={FILMIC_RANGE_SCALING.format!}
                  info="How much wider or narrower than measured the range between black and white is: more keeps the highlights and shadows, less makes the photo punchier."
                  disabled={disabled}
                  onChange={setRange}
                />
              </Stack>
            </Tabs.Content>
            <Tabs.Content value="color" p="0">
              <Stack gap="3">
                <DemoSlider
                  label="Vibrance"
                  min={-1}
                  max={1}
                  step={0.01}
                  value={balance?.vibrance ?? 0}
                  defaultValue={startOf('colorBalance')?.vibrance ?? 0}
                  format={percent}
                  disabled={disabled}
                  onChange={(vibrance) => edit((r) => patch(r, 'colorBalance', { vibrance }))}
                />
                <DemoSlider
                  label="Saturation"
                  speedKey={keyOf('KeyE')}
                  min={-1}
                  max={1}
                  step={0.01}
                  value={saturation}
                  defaultValue={0}
                  format={percent}
                  track={tracks.saturation(25)}
                  disabled={disabled}
                  onChange={(s) =>
                    edit((r) => patch(r, 'colorBalance', { saturation: startSaturation.map((v) => v + s) }))
                  }
                />
              </Stack>
            </Tabs.Content>
            <Tabs.Content value="mixer" p="0">
              <Stack gap="3">
                {MIXER_CHANNELS.map(({ key, label, hue }) => (
                  <Stack key={key} gap="2" role="group" aria-label={`${label} channel`}>
                    <Text
                      fontFamily="label"
                      textStyle="2xs"
                      textTransform="uppercase"
                      letterSpacing="wider"
                      color="fg.subtle"
                      pt="1"
                    >
                      {label}
                    </Text>
                    <DemoSlider
                      label="Hue"
                      min={-HUE_LIMIT}
                      max={HUE_LIMIT}
                      step={0.1}
                      curve={HUE_CURVE}
                      value={mixer[`${key}Rotation`]}
                      defaultValue={0}
                      format={signed(1, '°')}
                      track={HUE_TRACKS[hue / 120]}
                      disabled={disabled}
                      onChange={(v) => setMixerValue(`${key}Rotation`, v)}
                    />
                    <DemoSlider
                      label="Saturation"
                      min={-1}
                      max={1}
                      step={0.01}
                      value={mixer[`${key}Saturation`]}
                      defaultValue={0}
                      format={percent}
                      track={tracks.saturation(hue)}
                      disabled={disabled}
                      onChange={(v) => setMixerValue(`${key}Saturation`, v)}
                    />
                  </Stack>
                ))}
              </Stack>
            </Tabs.Content>
          </Tabs.Root>
        </Box>
      </Flex>
      <Continue
        sample={sample}
        settings={ready ? recipe : null}
        display={{ base: 'flex', md: 'none' }}
        alignSelf="start"
      />
    </Stack>
  );
}

/** A key, as the sliders show theirs: on computers only (there's no speed edit on touch screens). */
function SpeedKbd({ children }: { children: string }) {
  return (
    <Kbd size="sm" variant="plain" fontFamily="numeric" color="fg.subtle" css={{ [TOUCH_ONLY]: { display: 'none' } }}>
      {children}
    </Kbd>
  );
}

/** Over the photo while a key drives a slider: which, its value, and how to finish. */
function SpeedHint({ keyName, text, held }: { keyName: string; text: string; held: boolean }) {
  return (
    <HStack
      data-testid="speed-hint"
      position="absolute"
      bottom="3"
      left="3"
      gap="2"
      px="3"
      py="1.5"
      borderRadius="full"
      bg="blackAlpha.700"
      color="white"
      backdropFilter="blur(6px)"
      textStyle="sm"
      pointerEvents="none"
    >
      <Kbd size="sm" fontFamily="numeric" bg="orange.solid" color="orange.contrast" borderColor="transparent">
        {keyName}
      </Kbd>
      <Text as="span" fontFamily="numeric">
        {text}
      </Text>
      <Text as="span" color="whiteAlpha.700" textStyle="xs" display={{ base: 'none', md: 'inline' }}>
        {held ? 'move or scroll · let go to apply' : 'move or scroll · click to apply'}
      </Text>
    </HStack>
  );
}

/** What each engine is called to visitors: the pool is the CPU too, on several threads. */
const ENGINE_LABELS: Record<Engine, string> = { gpu: 'GPU', pool: 'CPU', cpu: 'CPU' };

/**
 * How long the last frame took to render (the worker's measure, `Frame.ms`) and on what,
 * over the photo's corner. Tenths under 10 ms, where the GPU's frames are.
 */
function FrameTime({ ms, engine }: { ms: number; engine: Engine | null }) {
  return (
    <HStack
      data-testid="frame-time"
      position="absolute"
      top="3"
      right="3"
      gap="1.5"
      px="2.5"
      py="1"
      borderRadius="full"
      bg="blackAlpha.700"
      color="white"
      backdropFilter="blur(6px)"
      textStyle="xs"
      pointerEvents="none"
      title="How long the last frame took to render, in this browser"
    >
      {engine && (
        <Text as="span" fontFamily="label" textTransform="uppercase" letterSpacing="wider" fontWeight="semibold">
          {ENGINE_LABELS[engine]}
        </Text>
      )}
      {/* As wide whatever the number (9.0, 10, 120): nothing moves as it changes. */}
      <Text as="span" fontFamily="numeric" fontVariantNumeric="tabular-nums">
        <Box as="span" display="inline-block" minW="3ch" textAlign="end">
          {ms < 10 ? ms.toFixed(1) : Math.round(ms)}
        </Box>{' '}
        ms
      </Text>
    </HStack>
  );
}

/**
 * On to the app: the sample's version in the developer (through the showcase's share),
 * with the demo's settings in a history entry of their own (`landing/handoff.ts`). Beside
 * compare and reset on wide screens, below the controls on phones.
 */
function Continue({ sample, settings, ...props }: { sample: Sample; settings: EditParams | null } & ButtonProps) {
  return (
    <Button size="sm" colorPalette="orange" borderRadius="full" disabled={!settings} asChild={!!settings} {...props}>
      {settings ? (
        <ShowcaseLink path={showcasePath(sample.version, demoSearch(sample.version, settings))}>
          Continue editing in RAWtisserie <ArrowRight />
        </ShowcaseLink>
      ) : (
        <>
          Continue editing in RAWtisserie <ArrowRight />
        </>
      )}
    </Button>
  );
}

/**
 * The samples' last tile: one's own RAW file (or image), picked here and opened in the
 * public developer, which develops it in the browser too.
 */
function OpenOwn() {
  const navigate = useNavigate();
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        accept={PHOTO_ACCEPT}
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file) return;
          pickFile(file);
          void navigate('/develop');
        }}
      />
      <Center
        as="button"
        flexShrink={0}
        w={{ base: '16', md: '20' }}
        h={{ base: '12', md: '14' }}
        borderRadius="md"
        borderWidth="2px"
        borderStyle="dashed"
        borderColor="border.emphasized"
        color="fg.muted"
        transition="color 0.15s, border-color 0.15s"
        _hover={{ color: 'orange.fg', borderColor: 'orange.solid' }}
        _focusVisible={{ outline: '2px solid', outlineColor: 'orange.focusRing', outlineOffset: '2px' }}
        aria-label="Open your own RAW file"
        title="Open your own RAW file"
        onClick={() => input.current?.click()}
      >
        <Plus />
      </Center>
    </>
  );
}
