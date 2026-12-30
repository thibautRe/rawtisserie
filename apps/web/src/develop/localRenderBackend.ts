import { gpuAllowed } from './gpu/allowed.ts';
import {
  EXPORT_FORMATS,
  type EditParams,
  type ExportMetadata,
  type ExportOptions,
  type FocusMap,
  type PhotoMetadata,
  exposurePhotos,
  MAP_KINDS,
  type MapKind,
  mapsUsed,
  lutIds,
} from '@rawtisserie/pipeline';
import type {
  DenoiseEvent,
  DenoiseStatus,
  GuideLine,
  KeptDenoiseStatus,
  IlluminantDetection,
  Overlays,
  ParsedLut,
  PerspectiveCorrection,
  PerspectiveFit,
  PickArea,
  PickWhat,
  PixelSample,
  Region,
  ToneCurveInput,
  WorkerRequest,
  WorkerResponse,
} from './protocol.ts';
import {
  type DenoiseSource,
  type MapNet,
  type MapSource,
  type ExposureSource,
  type Frame,
  type LutSource,
  PipelineCrash,
  type RenderBackend,
} from './renderBackend.ts';
import { displaySpace } from './displaySpace.ts';
import { presentsWithWebgl } from './presentCanvas.ts';
import { recordFrame } from './timings.ts';
import { startWorker } from './startWorker.ts';
import type { ScopeRequest } from './scopes.ts';

type Pending = { resolve: (r: WorkerResponse) => void; reject: (e: Error) => void };
type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;

/** What the worker opened last, to open again in another one after a crash. */
type Opened = { file: Blob };

/**
 * Renders in the browser: promise-based RPC to the pipeline worker. When WebAssembly
 * traps (out of memory, mostly), the worker is started again and the photo opened again
 * in it, as it was last (`Opened`); the calls in flight fail with a `PipelineCrash`.
 */
export class LocalRenderBackend implements RenderBackend {
  /** The pipeline worker, once it said it's alive (and, after a crash, reopened the photo). */
  /** Set by `create`, which starts it. */
  private worker!: Promise<Worker>;
  /** The worker whose answers count: another one's (crashed) are dropped. */
  private current: Worker | null = null;
  private readonly pool: boolean;
  private readonly recover: boolean;
  private opened: Opened | null = null;
  /**
   * The raw denoise the worker made of the photo opened (roadmap 3.12), given back when
   * it asks again (after a crash, or the recipe went back to it), before the page's.
   */
  private keptHere: { key: string; file: Blob } | null = null;
  private lastPins: [number, number][] = [];
  /** A crash while the photo is opened again isn't recovered from: it would only crash again. */
  private reopening = false;
  private pending = new Map<number, Pending>();
  private nextId = 1;
  private lutSource: LutSource | null = null;
  /** The LUTs sent to the worker, or being fetched for it, by id. */
  private luts = new Map<string, Promise<void>>();
  private exposureSource: ExposureSource | null = null;
  /** The other photos sent to the worker, or being fetched for it, by SHA-256. */
  private exposures = new Map<string, Promise<void>>();
  private mapSource: MapSource | null = null;
  /** The open photo's maps sent to the worker, or being fetched for it, by kind. */
  private mapsSent = new Map<MapKind, Promise<void>>();
  private disposed = new AbortController();
  private denoiseSource: DenoiseSource | null = null;
  private denoiseListeners = new Set<(status: DenoiseStatus) => void>();
  private denoiseStatus: DenoiseStatus | null = null;
  private sampleListeners = new Set<(sample: PixelSample | null, pins: (PixelSample | null)[]) => void>();

  private constructor({ pool = true, recover = true }: { pool?: boolean; recover?: boolean }) {
    this.pool = pool;
    this.recover = recover;
  }

  /**
   * A backend, its worker starting at once. Without `pool`, renders run on the pipeline
   * worker alone (exports, several at once). Without `recover`, a crash only fails what's
   * in flight, and every call after it (library exports start another backend instead:
   * nothing kept to open again).
   */
  static create(options: { pool?: boolean; recover?: boolean } = {}): LocalRenderBackend {
    const backend = new LocalRenderBackend(options);
    backend.worker = backend.start();
    return backend;
  }

  private start(): Promise<Worker> {
    return startWorker(
      () =>
        new Worker(new URL('./pipeline.worker.ts', import.meta.url), {
          type: 'module',
          name: this.pool ? 'pipeline' : 'export',
        }),
      'pipeline worker',
      this.disposed.signal,
    ).then((worker) => {
      this.current = worker;
      // `startWorker` resolved: from here, every message is an answer.
      worker.onmessage = (e: MessageEvent<WorkerResponse>) => {
        if (worker !== this.current) return;
        if (e.data.type === 'crashed') return this.crashed(worker, e.data.message);
        if (e.data.type === 'denoise') return this.onDenoiseEvent(e.data.event);
        if (e.data.type === 'sample') {
          for (const l of this.sampleListeners) l(e.data.sample, e.data.pins);
          return;
        }
        const p = this.pending.get(e.data.id);
        if (!p) return;
        this.pending.delete(e.data.id);
        if (e.data.type === 'error') p.reject(new Error(e.data.message));
        else p.resolve(e.data);
      };
      worker.onerror = (e) => {
        if (worker !== this.current) return;
        // A trap the worker couldn't tell (`crashed` covers the rest).
        if (/RuntimeError/.test(e.message)) return this.crashed(worker, e.message);
        for (const p of this.pending.values()) p.reject(new Error(e.message || 'Pipeline worker crashed'));
        this.pending.clear();
      };
      return worker;
    });
  }

  /**
   * `worker` crashed: what's in flight fails, and another worker opens the photo again
   * (LUTs and other photos are sent again as renders ask for them, denoise models and
   * the RAW file as the new worker asks for them).
   */
  private crashed(worker: Worker, message: string) {
    this.current = null;
    worker.terminate();
    console.warn('The pipeline crashed:', message);
    this.luts.clear();
    this.exposures.clear();
    this.mapsSent.clear();
    this.denoiseStatus = null;
    let reopened: Promise<void>;
    if (this.recover && !this.reopening && !this.disposed.signal.aborted) {
      const opened = this.opened;
      this.reopening = true;
      this.worker = this.start().then(async (w) => {
        if (opened) {
          const bytes = await opened.file.arrayBuffer();
          await this.send(w, { type: 'load', bytes }, [bytes]);
        }
        this.reopening = false;
        if (this.lastPins.length) w.postMessage({ type: 'pins', id: 0, pins: this.lastPins } satisfies WorkerRequest);
        return w;
      });
      reopened = this.worker.then(() => {});
    } else {
      reopened = Promise.reject(new Error('The pipeline crashed'));
      this.worker = reopened.then(() => worker);
    }
    // Handled here: whoever waits on it sees it too.
    reopened.catch(() => {});
    this.worker.catch(() => {});
    const crash = new PipelineCrash('The pipeline ran out of memory', reopened);
    for (const p of this.pending.values()) p.reject(crash);
    this.pending.clear();
  }

  /** Post `msg` to `worker` (whether or not it's the one calls wait on yet). */
  private send<T extends WorkerResponse>(
    worker: Worker,
    msg: DistributiveOmit<WorkerRequest, 'id'>,
    transfer: Transferable[] = [],
  ) {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (r: WorkerResponse) => void, reject });
      worker.postMessage({ ...msg, id }, transfer);
    });
  }

  private call<T extends WorkerResponse>(msg: DistributiveOmit<WorkerRequest, 'id'>, transfer: Transferable[] = []) {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (r: WorkerResponse) => void, reject });
      this.worker.then(
        (worker) => worker.postMessage({ ...msg, id }, transfer),
        (err: Error) => {
          this.pending.delete(id);
          reject(err);
        },
      );
    });
  }

  setLutSource(source: LutSource) {
    this.lutSource = source;
  }

  setExposureSource(source: ExposureSource) {
    this.exposureSource = source;
    this.exposures.clear();
  }

  hasExposure(sha256: string): Promise<boolean> {
    return this.sendExposure(sha256).then(
      () => true,
      () => false,
    );
  }

  setMapSource(source: MapSource | null) {
    this.mapSource = source;
    this.mapsSent.clear();
  }

  /**
   * Send the worker the open photo's map of `kind`, unless it was already (or is on its
   * way). One that comes once another photo is open is dropped.
   */
  private sendMap(kind: MapKind): Promise<void> {
    let sent = this.mapsSent.get(kind);
    if (!sent) {
      const source = this.mapSource;
      const generation = this.generation;
      const sending = (source ? source(kind) : Promise.resolve(null)).then(async (bytes) => {
        if (!bytes) throw new Error(`No ${kind} map`);
        if (generation !== this.generation) return;
        // A copy: the source keeps its own.
        const copy = bytes.slice(0);
        await this.call({ type: 'map', bytes: copy }, [copy]);
      });
      sending.catch(() => {
        if (this.mapsSent.get(kind) === sending) this.mapsSent.delete(kind);
      });
      this.mapsSent.set(kind, (sent = sending));
    }
    return sent;
  }

  /** Send the worker another photo, unless it was already (or is on its way). */
  private sendExposure(sha256: string): Promise<void> {
    let sent = this.exposures.get(sha256);
    if (!sent) {
      const source = this.exposureSource;
      sent = (source ? source(sha256) : Promise.resolve(null)).then(async (bytes) => {
        if (!bytes) throw new Error(`Photo ${sha256} unavailable`);
        // A copy: the source may keep its own.
        const copy = bytes.slice(0);
        await this.call({ type: 'exposure', sha256, bytes: copy }, [copy]);
      });
      sent.catch(() => this.exposures.delete(sha256));
      this.exposures.set(sha256, sent);
    }
    return sent;
  }

  /**
   * What renders of `params` need sent first: its LUTs, other photos, and the photo's
   * maps it reads (or `overlays` show).
   */
  private prepare(params: EditParams, overlays?: Overlays): Promise<unknown> {
    const kinds = new Set(mapsUsed(params));
    const part = overlays?.maskView?.part;
    for (const kind of MAP_KINDS) if (part === kind) kinds.add(kind);
    return Promise.all([
      this.sendLuts(params),
      ...exposurePhotos(params).map((sha) => this.sendExposure(sha).catch(() => {})),
      ...[...kinds].map((kind) => this.sendMap(kind).catch(() => {})),
    ]);
  }

  pointer(at: [number, number] | null, zoomed: boolean) {
    // Fire and forget: the answer comes as `sample` events.
    void this.worker.then((worker) =>
      worker.postMessage({ type: 'pointer', id: 0, at, zoomed } satisfies WorkerRequest),
    );
  }

  pins(pins: [number, number][]) {
    this.lastPins = pins;
    void this.worker.then((worker) => worker.postMessage({ type: 'pins', id: 0, pins } satisfies WorkerRequest));
  }

  onSample(listener: (sample: PixelSample | null, pins: (PixelSample | null)[]) => void) {
    this.sampleListeners.add(listener);
    return () => void this.sampleListeners.delete(listener);
  }

  setDenoiseSource(source: DenoiseSource) {
    this.denoiseSource = source;
  }

  onDenoiseStatus(listener: (status: DenoiseStatus) => void) {
    this.denoiseListeners.add(listener);
    if (this.denoiseStatus) listener(this.denoiseStatus);
    return () => void this.denoiseListeners.delete(listener);
  }

  /** Kept raw denoise of the photo opened, by key (roadmap 3.12): told with its status. */
  private kept = new Map<string, KeptDenoiseStatus>();
  /** Bumped by every photo loaded: what a kept denoise of an earlier one did is dropped. */
  private generation = 0;

  private setKept(key: string, kept: KeptDenoiseStatus) {
    this.kept.set(key, kept);
    const now = this.denoiseStatus;
    if (now?.key === key) this.tellDenoise(now);
  }

  private tellDenoise(status: DenoiseStatus) {
    const kept = status.key === undefined ? undefined : this.kept.get(status.key);
    const told = { ...status, kept };
    this.denoiseStatus = told;
    for (const l of this.denoiseListeners) l(told);
  }

  private onDenoiseEvent(event: DenoiseEvent) {
    const source = this.denoiseSource;
    const tell = (status: DenoiseStatus) => this.tellDenoise(status);
    if (event.kind === 'status') {
      // The download's progress is the page's to know: kept until the worker moves on.
      const download = this.denoiseStatus?.state === 'needsModel' ? this.denoiseStatus.download : undefined;
      tell(event.status.state === 'needsModel' ? { ...event.status, download } : event.status);
    } else if (event.kind === 'needModel') {
      const model = event.model;
      const progress = (download: number) => {
        const now = this.denoiseStatus;
        if (now?.state === 'needsModel' && now.model === model) tell({ ...now, download });
      };
      void (source?.model(model, progress) ?? Promise.resolve(null))
        .catch(() => null)
        .then((bytes) => this.call({ type: 'denoiseModel', model, bytes }, bytes ? [bytes] : []))
        .catch((err) => console.warn('Sending a denoise model failed', err));
    } else if (event.kind === 'needKept') {
      const { key, ask } = event;
      // The backend's own copy (after a crash): its state stays as it was.
      const here = this.keptHere?.key === key ? this.keptHere.file.arrayBuffer() : null;
      const generation = this.generation;
      const progress = (fraction: number) => {
        if (generation === this.generation) this.setKept(key, { state: 'downloading', progress: fraction });
      };
      const asked = async () => {
        const kept = (await source?.kept?.(key, progress)) ?? null;
        if (generation === this.generation) {
          if (kept) this.setKept(key, { state: kept.from === 'server' ? 'downloaded' : 'cached' });
          else if (this.kept.get(key)?.state === 'downloading') this.kept.delete(key);
        }
        return kept?.bytes ?? null;
      };
      void (here ?? asked())
        .catch(() => null)
        .then((bytes) => this.call({ type: 'keptDenoise', ask, bytes }, bytes ? [bytes] : []))
        .catch((err) => console.warn('Sending a kept raw denoise failed', err));
    } else if (event.kind === 'denoised') {
      const { key } = event;
      if (this.recover) this.keptHere = { key, file: new Blob([event.file]) };
      const keeping = source?.keep?.(key, event.file);
      if (!keeping) return;
      const generation = this.generation;
      const settle = (kept: KeptDenoiseStatus) => {
        if (generation === this.generation) this.setKept(key, kept);
      };
      settle({ state: 'uploading' });
      keeping.then(
        (where) => settle({ state: where === 'server' ? 'uploaded' : 'browserOnly' }),
        (err: unknown) => settle({ state: 'failed', error: err instanceof Error ? err.message : String(err) }),
      );
    }
  }

  async parseLut(bytes: ArrayBuffer): Promise<ParsedLut> {
    const r = await this.call<Extract<WorkerResponse, { type: 'parsedLut' }>>({ type: 'parseLut', bytes }, [bytes]);
    return { lutId: r.lutId, size: r.size, bitDepth: r.bitDepth, packed: r.packed };
  }

  /**
   * Send the worker the LUTs `params` uses that it doesn't have yet. One that can't be
   * had is skipped (and asked for again next time).
   */
  private sendLuts(params: EditParams): Promise<unknown> {
    const source = this.lutSource;
    if (!source) return Promise.resolve();
    return Promise.all(
      lutIds(params).map((lutId) => {
        let sent = this.luts.get(lutId);
        if (!sent) {
          sent = source(lutId).then(async (bytes) => {
            if (!bytes) throw new Error(`LUT ${lutId} unavailable`);
            // A copy: the source keeps its own.
            const copy = bytes.slice(0);
            await this.call({ type: 'lut', lutId, bytes: copy }, [copy]);
          });
          sent.catch(() => this.luts.delete(lutId));
          this.luts.set(lutId, sent);
        }
        return sent.catch(() => {});
      }),
    );
  }

  /**
   * What a sample of the photo loaded stands for, along each side, in the original's
   * photosites: its fast copy's block (roadmap 10.4), or 1 for the file itself.
   */
  fastBlock = 1;

  /**
   * Decode a RAW file, or its fast copy (roadmap 10.4). The buffer is transferred (and
   * becomes unusable here).
   */
  async load(bytes: ArrayBuffer): Promise<PhotoMetadata> {
    this.denoiseStatus = null;
    this.keptHere = null;
    this.kept.clear();
    this.generation++;
    // The new developer has none: sent again as renders need it.
    this.mapsSent.clear();
    // A copy kept to open again after a crash (the buffer goes to the worker). A blob:
    // the browser may keep it out of the page's memory.
    const file = this.recover ? new Blob([bytes]) : null;
    const r = await this.call<Extract<WorkerResponse, { type: 'loaded' }>>({ type: 'load', bytes }, [bytes]);
    this.opened = file && { file };
    this.fastBlock = r.fastBlock;
    return r.metadata;
  }

  async render(
    params: EditParams,
    maxWidth: number,
    maxHeight: number,
    overlays: Overlays = {},
    full?: { width: number; height: number; region?: Region | null },
    region: Region | null = null,
    scope: ScopeRequest | null = null,
    compare = false,
  ): Promise<Frame> {
    full ??= { width: maxWidth, height: maxHeight, region };
    await this.prepare(params, overlays);
    const display = displaySpace();
    const r = await this.call<Extract<WorkerResponse, { type: 'rendered' }>>({
      type: 'render',
      params,
      maxWidth,
      maxHeight,
      region,
      fullWidth: full.width,
      fullHeight: full.height,
      fullRegion: full.region ?? null,
      overlays,
      scope,
      compare,
      display,
      untagged: presentsWithWebgl(),
      gpu: gpuAllowed(),
    });
    const timings = r.timings && {
      steps: r.timings,
      width: r.width,
      height: r.height,
      engine: r.engine,
      ms: r.ms,
      gpuFault: r.gpuFault,
    };
    // Every frame, also those presented without a React render (drags), but compared ones.
    if (timings && !compare) recordFrame(timings);
    return {
      image: r.bitmap,
      space: display,
      fullWidth: r.fullWidth,
      fullHeight: r.fullHeight,
      placement: r.placement,
      sourceWidth: r.sourceWidth,
      sourceHeight: r.sourceHeight,
      mapping: r.mapping,
      scope: r.scope && { mode: r.scope.mode, image: r.scope.bitmap },
      engine: r.engine,
      ms: r.ms,
      timings,
    };
  }

  async thumbnail(params: EditParams, maxWidth: number, maxHeight: number): Promise<ImageBitmap> {
    await this.prepare(params);
    const r = await this.call<Extract<WorkerResponse, { type: 'thumbnail' }>>({
      type: 'thumbnail',
      params,
      maxWidth,
      maxHeight,
    });
    return r.bitmap;
  }

  async export(params: EditParams, options: ExportOptions, metadata: ExportMetadata): Promise<Blob> {
    await this.prepare(params);
    const r = await this.call<Extract<WorkerResponse, { type: 'exported' }>>({
      type: 'export',
      params,
      options,
      metadata,
      gpu: gpuAllowed(),
    });
    const type = EXPORT_FORMATS.find((f) => f.value === options.format)?.mimeType ?? 'application/octet-stream';
    return new Blob([r.file], { type });
  }

  async autoTuneFilmic(
    params: EditParams,
    maxWidth: number,
    maxHeight: number,
    fit = false,
  ): Promise<{ white: number; black: number } | null> {
    await this.prepare(params);
    const r = await this.call<Extract<WorkerResponse, { type: 'autoTunedFilmic' }>>({
      type: 'autoTuneFilmic',
      params,
      maxWidth,
      maxHeight,
      fit,
    });
    return r.white === null || r.black === null ? null : { white: r.white, black: r.black };
  }

  async detectIlluminant(
    params: EditParams,
    instance: string,
    method: IlluminantDetection,
    maxWidth: number,
    maxHeight: number,
  ): Promise<[number, number] | null> {
    await this.prepare(params);
    const r = await this.call<Extract<WorkerResponse, { type: 'detectedIlluminant' }>>({
      type: 'detectIlluminant',
      params,
      instance,
      method,
      maxWidth,
      maxHeight,
    });
    return r.xy;
  }

  async pickMaskValues(
    params: EditParams,
    instance: string,
    area: PickArea,
    maxWidth: number,
    maxHeight: number,
  ): Promise<Float32Array | null> {
    return (await this.pick(params, instance, 'maskValues', area, maxWidth, maxHeight)).values;
  }

  async pickNeutral(
    params: EditParams,
    instance: string,
    area: PickArea,
    maxWidth: number,
    maxHeight: number,
  ): Promise<[number, number] | null> {
    return (await this.pick(params, instance, 'neutral', area, maxWidth, maxHeight)).xy;
  }

  private async pick(
    params: EditParams,
    instance: string,
    what: PickWhat,
    area: PickArea,
    maxWidth: number,
    maxHeight: number,
  ) {
    await this.prepare(params);
    return this.call<Extract<WorkerResponse, { type: 'picked' }>>({
      type: 'pick',
      params,
      instance,
      what,
      area,
      maxWidth,
      maxHeight,
    });
  }

  async toneCurveInput(
    params: EditParams,
    instance: string,
    maxWidth: number,
    maxHeight: number,
  ): Promise<ToneCurveInput | null> {
    await this.prepare(params);
    const r = await this.call<Extract<WorkerResponse, { type: 'toneCurveInput' }>>({
      type: 'toneCurveInput',
      params,
      instance,
      maxWidth,
      maxHeight,
    });
    return r.input;
  }

  async colorPositions(params: EditParams, instance: string, maxWidth: number, maxHeight: number) {
    await this.prepare(params);
    const r = await this.call<Extract<WorkerResponse, { type: 'colorPositions' }>>({
      type: 'colorPositions',
      params,
      instance,
      maxWidth,
      maxHeight,
    });
    return r.positions;
  }

  async detectLines(params: EditParams, maxWidth: number, maxHeight: number): Promise<GuideLine[]> {
    await this.prepare(params);
    const r = await this.call<Extract<WorkerResponse, { type: 'detectedLines' }>>({
      type: 'detectLines',
      params,
      maxWidth,
      maxHeight,
    });
    return r.lines;
  }

  async estimateMap(kind: MapKind, net: MapNet): Promise<ArrayBuffer> {
    const generation = this.generation;
    const same = () => {
      if (generation !== this.generation) throw new Error('Another photo opened');
    };
    const input = await this.call<Extract<WorkerResponse, { type: 'mapInput' }>>({ type: 'mapInput', map: kind });
    same();
    const values = await net(input);
    same();
    const { width, height } = input;
    const map = await this.call<Extract<WorkerResponse, { type: 'encodedMap' }>>(
      { type: 'encodeMap', map: kind, values, width, height },
      [values.buffer],
    );
    same();
    return map.bytes;
  }

  async focusMap(): Promise<FocusMap> {
    const r = await this.call<Extract<WorkerResponse, { type: 'focusMap' }>>({ type: 'focusMap' });
    return r.map;
  }

  async fitPerspective(
    params: EditParams,
    lines: GuideLine[],
    mode: PerspectiveFit,
  ): Promise<PerspectiveCorrection | null> {
    const r = await this.call<Extract<WorkerResponse, { type: 'fittedPerspective' }>>({
      type: 'fitPerspective',
      params,
      lines,
      mode,
    });
    return r.fit;
  }

  dispose() {
    // Ends the worker if it's still starting.
    this.disposed.abort();
    this.worker.then(
      (w) => w.terminate(),
      () => {},
    );
    for (const p of this.pending.values()) p.reject(new Error('Pipeline disposed'));
    this.pending.clear();
  }
}
