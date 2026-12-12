/**
 * The image–text model behind search by description (roadmap 8.16): Google's SigLIP 2
 * (base, patch 16, 224 px), as ONNX (`scripts/fetch-embedding-models.sh`), run by
 * onnxruntime on the main thread's process (its runs happen on its own threads, so the
 * event loop stays free). A photo and a query each become a normalised vector of
 * `EMBEDDING_DIMS`; their inner product says how well the query describes the photo.
 *
 * Each encoder is loaded when first needed and released once idle, as the render workers
 * are: the image encoder takes ~0.9 GB, the text encoder ~0.6 GB. Without the files
 * (development without them, tests), nothing is embedded and searches match text only.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Tokenizer } from '@huggingface/tokenizers';
import { InferenceSession, Tensor } from 'onnxruntime-node';
import sharp from 'sharp';
import { config } from '../config.ts';

/** Which model made an embedding (`version_embeddings.model`): another one's are made again. */
export const EMBEDDING_MODEL = 'siglip2-base-patch16-224';
export const EMBEDDING_DIMS = 768;

/**
 * SigLIP 2's logit scale (exp'd) and bias, from Google's weights (the ONNX export drops
 * them): `sigmoid(cosine × scale + bias)` is the probability that a text describes an image.
 */
export const LOGIT = { scale: 112.669, bias: -16.772 } as const;

/** The image side, squashed to it (SigLIP doesn't crop), and the text's length in tokens. */
const SIZE = 224;
const TEXT_LENGTH = 64;
/** Released after this long unused. */
const IDLE_MS = 5 * 60_000;

const dir = path.join(config.embeddingModelsDir, EMBEDDING_MODEL);
const FILES = {
  vision: 'vision_model.onnx',
  text: 'text_model_fp16.onnx',
  tokenizer: 'tokenizer.json',
  tokenizerConfig: 'tokenizer_config.json',
} as const;

/** The model's files, as `check-image.ts` expects them. */
export const embeddingModelFiles = () => Object.values(FILES).map((f) => path.join(dir, f));

let available: boolean | undefined;
/** Whether the model's files are there (read once). */
export function embeddingsAvailable(): boolean {
  available ??= embeddingModelFiles().every((f) => existsSync(f));
  return available;
}

/** Something loaded on first use and released after `IDLE_MS` without one. */
class Loaded<T> {
  private value: Promise<T> | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private users = 0;
  private readonly load: () => Promise<T>;
  private readonly release: (value: T) => Promise<void>;

  constructor(load: () => Promise<T>, release: (value: T) => Promise<void>) {
    this.load = load;
    this.release = release;
  }

  async use<R>(run: (value: T) => Promise<R>): Promise<R> {
    clearTimeout(this.timer);
    this.users++;
    try {
      this.value ??= this.load().catch((err: unknown) => {
        this.value = null;
        throw err;
      });
      return await run(await this.value);
    } finally {
      if (--this.users === 0) this.timer = setTimeout(() => void this.unload(), IDLE_MS).unref();
    }
  }

  async unload(): Promise<void> {
    clearTimeout(this.timer);
    const value = this.value;
    this.value = null;
    if (value) await this.release(await value);
  }
}

const session = (file: string, threads: number) =>
  InferenceSession.create(path.join(dir, file), {
    intraOpNumThreads: threads,
    interOpNumThreads: 1,
    graphOptimizationLevel: 'all',
  });

// One thread for photos: embedding runs in the background, beside renders. Queries are
// waited for: two.
const vision = new Loaded(
  () => session(FILES.vision, 1),
  (s) => s.release(),
);
const text = new Loaded(
  async () => {
    const read = (f: string) => JSON.parse(readFileSync(path.join(dir, f), 'utf8')) as object;
    const tokenizer = new Tokenizer(read(FILES.tokenizer), read(FILES.tokenizerConfig));
    return { tokenizer, session: await session(FILES.text, 2) };
  },
  ({ session }) => session.release(),
);

function normalised(data: Float32Array): Float32Array {
  let sum = 0;
  for (const x of data) sum += x * x;
  const norm = Math.sqrt(sum) || 1;
  return data.map((x) => x / norm);
}

/** The embedding of an image (any format sharp reads): what it shows, as a unit vector. */
export async function embedImage(image: Buffer): Promise<Float32Array> {
  // As SigLIP's processor: squashed to 224 × 224 (bilinear), then scaled to [-1, 1].
  const pixels = await sharp(image)
    .removeAlpha()
    .toColourspace('srgb')
    .resize(SIZE, SIZE, { fit: 'fill', kernel: 'linear' })
    .raw()
    .toBuffer();
  const plane = SIZE * SIZE;
  const input = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) {
    for (let c = 0; c < 3; c++) input[c * plane + i] = (pixels[i * 3 + c]! / 255) * 2 - 1;
  }
  return vision.use(async (s) => {
    const out = await s.run({ pixel_values: new Tensor('float32', input, [1, 3, SIZE, SIZE]) });
    return normalised(out.pooler_output!.data as Float32Array);
  });
}

/** The embedding of a description, comparable with images'. */
export async function embedText(description: string): Promise<Float32Array> {
  return text.use(async ({ tokenizer, session }) => {
    // As SigLIP was trained: lower case, the end-of-text token, padded to 64 tokens.
    let ids = tokenizer.encode(description.toLowerCase()).ids;
    const eos = tokenizer.token_to_id('<eos>')!;
    if (ids.length > TEXT_LENGTH) ids = [...ids.slice(0, TEXT_LENGTH - 1), eos];
    const pad = tokenizer.token_to_id('<pad>')!;
    const input = BigInt64Array.from({ length: TEXT_LENGTH }, (_, i) => BigInt(ids[i] ?? pad));
    const out = await session.run({ input_ids: new Tensor('int64', input, [1, TEXT_LENGTH]) });
    return normalised(out.pooler_output!.data as Float32Array);
  });
}

/** A vector as pgvector reads it. */
export const vectorLiteral = (v: ArrayLike<number>) => `[${Array.from(v).join(',')}]`;

/** Release both encoders now (the server's stop). */
export async function releaseModels(): Promise<void> {
  await Promise.all([vision.unload(), text.unload()]);
}
