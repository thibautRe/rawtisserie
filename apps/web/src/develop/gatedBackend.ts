import type { RenderBackend } from './renderBackend.ts';

/**
 * A backend for a developer opened before its photo is in the worker (the library's,
 * while the original downloads and decodes): what reads the photo waits until `open()`,
 * so that nothing renders or measures the photo the worker had before. Until then the
 * pointer is dropped and the pins kept for later; what doesn't read the photo (sources,
 * listeners, LUT parsing) goes through at once.
 */
export class GatedBackend implements RenderBackend {
  readonly #backend: RenderBackend;
  #opened = false;
  #open!: () => void;
  readonly #ready = new Promise<void>((resolve) => (this.#open = resolve));
  #pins: [number, number][] | null = null;

  constructor(backend: RenderBackend) {
    this.#backend = backend;
  }

  get isOpen() {
    return this.#opened;
  }

  /** The photo is in: what waited goes on, in the order it was asked. */
  open() {
    if (this.#opened) return;
    this.#opened = true;
    this.#open();
    if (this.#pins) this.#backend.pins(this.#pins);
    this.#pins = null;
  }

  /** `f` once the photo is in. */
  #after<T>(f: () => Promise<T>): Promise<T> {
    return this.#opened ? f() : this.#ready.then(f);
  }

  render: RenderBackend['render'] = (...args) => this.#after(() => this.#backend.render(...args));
  thumbnail: RenderBackend['thumbnail'] = (...args) => this.#after(() => this.#backend.thumbnail(...args));
  export: RenderBackend['export'] = (...args) => this.#after(() => this.#backend.export(...args));
  autoTuneFilmic: RenderBackend['autoTuneFilmic'] = (...args) =>
    this.#after(() => this.#backend.autoTuneFilmic(...args));
  detectIlluminant: RenderBackend['detectIlluminant'] = (...args) =>
    this.#after(() => this.#backend.detectIlluminant(...args));
  pickMaskValues: RenderBackend['pickMaskValues'] = (...args) =>
    this.#after(() => this.#backend.pickMaskValues(...args));
  pickNeutral: RenderBackend['pickNeutral'] = (...args) => this.#after(() => this.#backend.pickNeutral(...args));
  toneCurveInput: RenderBackend['toneCurveInput'] = (...args) =>
    this.#after(() => this.#backend.toneCurveInput(...args));
  colorPositions: RenderBackend['colorPositions'] = (...args) =>
    this.#after(() => this.#backend.colorPositions(...args));
  detectLines: RenderBackend['detectLines'] = (...args) => this.#after(() => this.#backend.detectLines(...args));
  focusMap: RenderBackend['focusMap'] = () => this.#after(() => this.#backend.focusMap());
  estimateMap: RenderBackend['estimateMap'] = (kind, net) => this.#after(() => this.#backend.estimateMap(kind, net));
  fitPerspective: RenderBackend['fitPerspective'] = (...args) =>
    this.#after(() => this.#backend.fitPerspective(...args));

  setLutSource: RenderBackend['setLutSource'] = (source) => this.#backend.setLutSource(source);
  setExposureSource: RenderBackend['setExposureSource'] = (source) => this.#backend.setExposureSource(source);
  setMapSource: RenderBackend['setMapSource'] = (source) => this.#backend.setMapSource(source);
  hasExposure: RenderBackend['hasExposure'] = (sha256) => this.#backend.hasExposure(sha256);
  setDenoiseSource: RenderBackend['setDenoiseSource'] = (source) => this.#backend.setDenoiseSource(source);
  onDenoiseStatus: RenderBackend['onDenoiseStatus'] = (listener) => this.#backend.onDenoiseStatus(listener);
  pointer: RenderBackend['pointer'] = (at, zoomed) => {
    if (this.#opened) this.#backend.pointer(at, zoomed);
  };
  pins: RenderBackend['pins'] = (pins) => {
    if (this.#opened) this.#backend.pins(pins);
    else this.#pins = pins;
  };
  onSample: RenderBackend['onSample'] = (listener) => this.#backend.onSample(listener);
  parseLut: RenderBackend['parseLut'] = (bytes) => this.#backend.parseLut(bytes);
  /** The page owns the backend: it outlives each photo's developer. */
  dispose() {}
}
