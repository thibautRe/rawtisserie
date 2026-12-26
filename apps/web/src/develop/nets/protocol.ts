/** Messages between the page and the net worker (`net.worker.ts`). */

/** One run of `model` on one float32 input, answering one output. */
export interface NetRequest {
  id: number;
  model: string;
  /** The model's file, sent with the worker's first run of it. */
  bytes?: ArrayBuffer;
  input: string;
  data: Float32Array;
  dims: number[];
  output: string;
}

export type NetResponse =
  { id: number; ok: true; data: Float32Array; dims: number[] } | { id: number; ok: false; message: string };
