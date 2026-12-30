/**
 * The nets behind photo maps (roadmap 4.23), as ONNX, run by onnxruntime on the main
 * thread's process (its runs happen on its own threads): depth, Distill-Any-Depth Small
 * (MIT, `scripts/fetch-depth-models.sh`, made by `scripts/export-depth-model.py`; about
 * 2.5 s a photo on the server's CPU, ~0.5 GB while loaded), and the sky, xiongzhu666's
 * U²-Net `skyseg` (MIT, `scripts/fetch-sky-models.sh`; ~0.4 s). Each reads the photo as
 * the zoom worker prepares it (`Developer.mapInput`) and answers what the worker turns
 * into the map (`Developer.encodeMap`). fp32: on the server's CPU, int8 was slower.
 * Released once idle.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { InferenceSession, Tensor } from 'onnxruntime-node';
import { MAP_KINDS, MAP_MODELS, MAP_NETS, type MapKind } from '@rawtisserie/pipeline';
import { config } from '../config.ts';
import { Loaded } from '../loaded.ts';

const dirs: Record<MapKind, () => string> = { depth: () => config.depthModelsDir, sky: () => config.skyModelsDir };

/** The file of `kind`'s model, as `check-image.ts` expects it. */
export const mapModelFile = (kind: MapKind) => path.join(dirs[kind](), `${MAP_MODELS[kind]}.onnx`);

const available = new Map<MapKind, boolean>();
/** Whether `kind`'s model file is there (read once). */
export function mapAvailable(kind: MapKind): boolean {
  let a = available.get(kind);
  if (a === undefined) available.set(kind, (a = existsSync(mapModelFile(kind))));
  return a;
}

// A user waits for it: the threads renders leave (the server has six cores).
const models = Object.fromEntries(
  MAP_KINDS.map((kind) => [
    kind,
    new Loaded(
      () =>
        InferenceSession.create(mapModelFile(kind), {
          intraOpNumThreads: 4,
          interOpNumThreads: 1,
          graphOptimizationLevel: 'all',
        }),
      (s) => s.release(),
    ),
  ]),
) as Record<MapKind, Loaded<InferenceSession>>;

/** Release the models now (else once idle). */
export const releaseMapModels = () => Promise.all(MAP_KINDS.map((k) => models[k].unload()));

/** One run at a time: each takes the threads it's given. */
let queue: Promise<unknown> = Promise.resolve();

/** A net's input, as `Developer.mapInput` gives it. */
export interface MapInput {
  width: number;
  height: number;
  /** `(1, 3, height, width)`. */
  pixels: Float32Array;
}

/** `kind`'s net's answer for `input`, over its width and height. */
export function runMapNet(kind: MapKind, input: MapInput): Promise<Float32Array> {
  const run = queue.then(() =>
    models[kind].use(async (s) => {
      const { input: name, output } = MAP_NETS[kind];
      const tensor = new Tensor('float32', input.pixels, [1, 3, input.height, input.width]);
      const out = await s.run({ [name]: tensor }, [output]);
      return out[output]!.data as Float32Array;
    }),
  );
  queue = run.catch(() => undefined);
  return run;
}
