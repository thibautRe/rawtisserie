/**
 * Zoomed-in views for the culling loupe: tiles of a version at 100 % (and at powers of
 * two below, down to the stored preview's size), rendered on demand by one worker
 * thread (`zoomWorker.ts`) that keeps the last file decoded. Requests the client gave
 * up on (it moved on) are dropped before they're rendered. The worker is stopped when
 * idle, which frees the memory a full-resolution decode takes.
 */
import { Worker } from 'node:worker_threads';
import type { FastifyBaseLogger } from 'fastify';
import { readFocus } from '../photos/focus.ts';
import type { RenderSource } from './source.ts';
import type { FocusMap, MapKind, SensorMapping } from '@rawtisserie/pipeline';
import type { InspectOverlay, MaskAreaMeasures, MaskMeasureArea } from '@rawtisserie/api';
import type { ZoomJob, ZoomLevels, ZoomRequest, ZoomResponse, ZoomSource } from './zoomTypes.ts';

const IDLE_MS = 2 * 60_000;

interface Job {
  body: ZoomJob;
  source: ZoomSource;
  signal: AbortSignal | undefined;
  resolve: (r: ZoomResponse) => void;
}

export class ZoomError extends Error {
  /** No such tile; or the client went away before it was rendered. */
  reason: 'notFound' | 'cancelled' | 'failed';
  constructor(message: string, reason: ZoomError['reason']) {
    super(message);
    this.reason = reason;
  }
}

const CANCELLED = 'Cancelled';

/** What a job on the file alone reads: no recipe, LUTs or photos blended in. */
const fileSource = (sourceKey: string): ZoomSource => ({
  sourceKey,
  params: null,
  autoDefaults: false,
  importedEdits: null,
  userLuts: [],
  luts: [],
  exposures: [],
  focus: null,
  kept: null,
  maps: [],
});

export class ZoomRenderer {
  private worker: Worker | null = null;
  private queue: Job[] = [];
  private running: { jobId: number; resolve: (r: ZoomResponse) => void } | null = null;
  private nextJobId = 1;
  private idle: ReturnType<typeof setTimeout> | undefined;
  private log: FastifyBaseLogger;

  constructor(log: FastifyBaseLogger) {
    this.log = log;
  }

  /** The zoom levels, where the photo is in focus on them, and the focus map if it was measured for this. */
  async levels(
    source: RenderSource,
    signal?: AbortSignal,
  ): Promise<{
    levels: ZoomLevels;
    focus: { map: FocusMap; mapping: SensorMapping } | null;
    measured: FocusMap | null;
  }> {
    const res = await this.run({ kind: 'levels' }, source, signal);
    if (!('levels' in res)) throw new Error('Unexpected zoom response');
    return { levels: res.levels, focus: res.focus, measured: res.measured };
  }

  async tile(source: RenderSource, level: number, col: number, row: number, signal?: AbortSignal): Promise<Uint8Array> {
    const res = await this.run({ kind: 'tile', level, col, row, quality: 90 }, source, signal);
    if (!('jpeg' in res)) throw new Error('Unexpected zoom response');
    return res.jpeg;
  }

  /** The current recipe's frame at full size, and how it maps onto the sensor (roadmap 8.17). */
  async frame(source: RenderSource, signal?: AbortSignal) {
    const res = await this.run({ kind: 'frame' }, source, signal);
    if (!('frame' in res)) throw new Error('Unexpected zoom response');
    return res.frame;
  }

  /** A render within `size` (of `region` only, in fractions of the frame), with a mask overlay, as RGBA8. */
  async view(
    source: RenderSource,
    size: number,
    region: [number, number, number, number] | null,
    overlay: InspectOverlay | null,
    signal?: AbortSignal,
  ) {
    const res = await this.run({ kind: 'view', size, region, overlay }, source, signal);
    if (!('rgba' in res)) throw new Error('Unexpected zoom response');
    return { rgba: res.rgba, width: res.width, height: res.height };
  }

  /** What instance `instance`'s mask ranges measure in each area, on a render within `size`. */
  async measure(
    source: RenderSource,
    size: number,
    instance: string,
    areas: MaskMeasureArea[],
    signal?: AbortSignal,
  ): Promise<MaskAreaMeasures[]> {
    const res = await this.run({ kind: 'measure', size, instance, areas }, source, signal);
    if (!('areas' in res)) throw new Error('Unexpected zoom response');
    return res.areas;
  }

  /**
   * The fast copy (roadmap 10.4) of the original at `sourceKey`, or null when it has
   * none. Made from the RAW decoded here, which a photo looked at in the loupe already is.
   */
  async fast(sourceKey: string, signal?: AbortSignal): Promise<Uint8Array | null> {
    const source = fileSource(sourceKey);
    const res = await this.queued({ kind: 'fast' }, source, signal);
    if (!('fast' in res)) throw new Error('Unexpected zoom response');
    return res.fast;
  }

  /** What the net of map `map` reads of the original at `sourceKey` (`photos/maps.ts`). */
  async mapInput(map: MapKind, sourceKey: string, signal?: AbortSignal) {
    const res = await this.queued({ kind: 'mapInput', map }, fileSource(sourceKey), signal);
    if (!('mapInput' in res)) throw new Error('Unexpected zoom response');
    return res.mapInput;
  }

  /** The map of the original at `sourceKey`, encoded, from its net's answer to `mapInput`. */
  async encodeMap(
    map: MapKind,
    sourceKey: string,
    values: Float32Array,
    width: number,
    height: number,
    signal?: AbortSignal,
  ) {
    const job = { kind: 'encodeMap', map, values, width, height } as const;
    const res = await this.queued(job, fileSource(sourceKey), signal);
    if (!('encodedMap' in res)) throw new Error('Unexpected zoom response');
    return res.encodedMap;
  }

  async stop() {
    clearTimeout(this.idle);
    const worker = this.worker;
    this.worker = null;
    await worker?.terminate();
  }

  private async run(body: ZoomJob, src: RenderSource, signal?: AbortSignal) {
    const source: ZoomSource = {
      sourceKey: src.sourceKey,
      params: src.params,
      autoDefaults: src.autoDefaults,
      importedEdits: src.importedEdits,
      userLuts: src.userLuts,
      luts: src.luts,
      exposures: src.exposures,
      kept: src.kept,
      maps: src.maps,
      // Only the levels show it; read from the object store for them alone.
      focus: body.kind === 'levels' && src.focusStored ? await readFocus(src.storageKey) : null,
    };
    return this.queued(body, source, signal);
  }

  private async queued(body: ZoomJob, source: ZoomSource, signal?: AbortSignal) {
    const res = await new Promise<ZoomResponse>((resolve) => {
      this.queue.push({ body, source, signal, resolve });
      this.pump();
    });
    if (!res.ok) {
      throw new ZoomError(res.error, res.notFound ? 'notFound' : res.error === CANCELLED ? 'cancelled' : 'failed');
    }
    return res;
  }

  private pump() {
    if (this.running) return;
    let job: Job | undefined;
    while ((job = this.queue.shift())) {
      if (!job.signal?.aborted) break;
      job.resolve({ jobId: 0, ok: false, error: CANCELLED });
    }
    clearTimeout(this.idle);
    if (!job) {
      this.idle = setTimeout(() => void this.stop(), IDLE_MS);
      return;
    }
    const jobId = this.nextJobId++;
    const done = job.resolve;
    this.running = {
      jobId,
      resolve: (r) => {
        this.running = null;
        done(r);
        this.pump();
      },
    };
    this.spawn().postMessage({ ...job.body, jobId, source: job.source } satisfies ZoomRequest);
  }

  private spawn(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(new URL('./zoomWorker.ts', import.meta.url));
    worker.on('message', (res: ZoomResponse) => {
      if (this.running?.jobId === res.jobId) this.running.resolve(res);
    });
    worker.on('error', (err) => {
      this.log.error({ err }, 'zoom worker crashed');
      if (this.worker === worker) this.worker = null;
      this.running?.resolve({ jobId: this.running.jobId, ok: false, error: 'Zoom worker crashed' });
    });
    worker.unref();
    this.worker = worker;
    return worker;
  }
}
