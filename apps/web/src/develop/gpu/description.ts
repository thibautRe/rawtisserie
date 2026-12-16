/**
 * The point pass as the GPU runs it (roadmap 2.8): what `Developer.gpuPass` describes,
 * mirroring `crates/pipeline/src/ops/point/gpu.rs`. Matrices are row-major, as in Rust.
 */

type Vec3 = [number, number, number];
type Mat3 = [Vec3, Vec3, Vec3];

/** A table the pass reads, fetched by name (`GpuPass.table`) when its key changes. */
export interface TableRef {
  name: string;
  key: string;
}

export interface AffineStep {
  kind: 'affine';
  offset: Vec3;
  gain: Vec3;
}

export interface CalibrationStep {
  kind: 'calibration';
  clip: boolean;
  toXyz: Mat3;
  /** 0: off, 1: linear (gamut 1). */
  compression: 0 | 1;
  whiteUv: [number, number];
  toSpace: Mat3;
  fromSpace: Mat3;
  rgbFromXyz: Mat3;
  /** Colourfulness and brightness coefficients, if any is non-zero. */
  lumaChroma: [Vec3, Vec3] | null;
}

export interface ColorBalanceStep {
  kind: 'colorBalance';
  /** The range weights: a `BitsLut` of RGB f32. */
  weights: { shift: number; min: number; minKey: number; len: number; table: TableRef };
  luma: Vec3;
  saturation: Vec3;
  brilliance: Vec3;
  xyzFromRgb: Mat3;
  rgbFromXyz: Mat3;
  lWhite: number;
  logK: number;
  /** 361 f32. */
  gamut: TableRef;
}

export type Step = AffineStep | CalibrationStep | ColorBalanceStep;

/** Filmic through its 3D table (RGB u16, `size³`, red slowest), encoded for the display. */
export interface FilmicTableOutput {
  kind: 'filmicTable';
  luma: Vec3;
  size: number;
  lo: number;
  scale: number;
  lutMax: number;
  table: TableRef;
}

export interface Description {
  steps: Step[];
  output: FilmicTableOutput;
}
