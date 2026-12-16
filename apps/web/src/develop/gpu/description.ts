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

/** A `BitsLut`'s indexing, and its table. */
export interface BitsTable {
  shift: number;
  min: number;
  minKey: number;
  len: number;
  table: TableRef;
}

export interface CalibrationStep {
  kind: 'calibration';
  clip: boolean;
  toXyz: Mat3;
  /** The mix read in log (`ops::log_mix`): `toXyz` split around the mix. */
  logMix: { before: Mat3; mix: Mat3; after: Mat3; amount: number; y: Vec3 } | null;
  /** 0: off, 1: linear (gamut 1), 2: through `gamutTable`. */
  compression: 0 | 1 | 2;
  /** The compression's table (f32), with compression 2. */
  gamutTable?: BitsTable;
  whiteUv: [number, number];
  toSpace: Mat3;
  fromSpace: Mat3;
  rgbFromXyz: Mat3;
  /** Colourfulness and brightness coefficients, if any is non-zero. */
  lumaChroma: [Vec3, Vec3] | null;
  /** Grey's weights, when the output is grey. */
  grey: Vec3 | null;
}

/** Colour balance's grading (`Grading`). */
export interface Grading {
  /** Whether hue, chroma or vibrance do anything (the `LINEAR` part). */
  linear: boolean;
  /** cos, sin of the hue shift. */
  hue: [number, number];
  chroma: Vec3;
  vibrance: number;
  saturation: Vec3;
  brilliance: Vec3;
  lmsFromRgb: Mat3;
  xyzFromRgb: Mat3;
  rgbFromXyz: Mat3;
  white: [number, number];
  lWhite: number;
  logK: number;
  gradingFromLms: Mat3;
  lmsFromGrading: Mat3;
  yFromLms: [number, number];
  xyzFromLms: Mat3;
}

export interface ColorBalanceStep {
  kind: 'colorBalance';
  /** The range weights: a `BitsLut` of RGB f32. */
  weights: BitsTable;
  luma: Vec3;
  /** Each range's matrix, if any range mixes. */
  mixers: [Mat3, Mat3, Mat3] | null;
  /** The mixes read in log, if any is. */
  logMix: { mixes: [Mat3, Mat3, Mat3]; adapts: [Mat3, Mat3, Mat3]; amounts: Vec3; luma: Vec3 } | null;
  grading: Grading | null;
  /** The strength, unless 1. */
  strength: number | null;
  /** 361 f32, with a grading. */
  gamut?: TableRef;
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
