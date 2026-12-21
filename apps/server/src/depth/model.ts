/**
 * The depth model behind masks' depth ranges (roadmap 4.23): Distill-Any-Depth Small
 * (MIT), as ONNX (`scripts/fetch-depth-models.sh`, made by `scripts/export-depth-model.py`),
 * run by onnxruntime on the main thread's process (its runs happen on its own threads).
 * It reads the photo as the zoom worker prepares it (`Developer.depthInput`, 770 px on
 * the short side) and answers its nearness, which the worker turns into the map
 * (`Developer.depthMap`). fp32: on the server's CPU, int8 was slower. About 2.5 s a
 * photo there, and ~0.5 GB while loaded; released once idle.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { InferenceSession, Tensor } from 'onnxruntime-node';
import { DEPTH_MODEL } from '@rawtisserie/pipeline';
import { config } from '../config.ts';
import { Loaded } from '../loaded.ts';

const file = () => path.join(config.depthModelsDir, `${DEPTH_MODEL}.onnx`);

/** The model's file, as `check-image.ts` expects it. */
export const depthModelFiles = () => [file()];

let available: boolean | undefined;
/** Whether the model's file is there (read once). */
export function depthAvailable(): boolean {
  available ??= existsSync(file());
  return available;
}

// A user waits for it: the threads renders leave (the server has six cores).
const model = new Loaded(
  () => InferenceSession.create(file(), { intraOpNumThreads: 4, interOpNumThreads: 1, graphOptimizationLevel: 'all' }),
  (s) => s.release(),
);

/** Release the model now (else once idle). */
export const releaseDepthModel = () => model.unload();

/** One run at a time: each takes the threads it's given. */
let queue: Promise<unknown> = Promise.resolve();

/** The net's input, as `Developer.depthInput` gives it. */
export interface DepthInput {
  width: number;
  height: number;
  /** `(1, 3, height, width)`. */
  pixels: Float32Array;
}

/** How near each pixel of `input` is (relative, larger nearer), over its width and height. */
export function nearness(input: DepthInput): Promise<Float32Array> {
  const run = queue.then(() =>
    model.use(async (s) => {
      const tensor = new Tensor('float32', input.pixels, [1, 3, input.height, input.width]);
      const out = await s.run({ pixel_values: tensor });
      return out.nearness!.data as Float32Array;
    }),
  );
  queue = run.catch(() => undefined);
  return run;
}
