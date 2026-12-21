/**
 * What's loaded on first use and released once idle: the server's ONNX models
 * (`embeddings/model.ts`, `depth/model.ts`), as the render workers stop when idle.
 */

/** Released after this long unused. */
const IDLE_MS = 5 * 60_000;

/** Something loaded on first use and released after `IDLE_MS` without one. */
export class Loaded<T> {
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
