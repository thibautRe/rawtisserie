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
  /** 180 / π, as Rust folds it. */
  degrees: number;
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

/** Colour primaries' table (`ColorPrimariesStage`), in HLG over the unit cube. */
export interface ColorPrimariesStep {
  kind: 'colorPrimaries';
  white: number;
  invWhite: number;
  /** Nodes per channel. */
  level: number;
  /**
   * RGB f32, red slowest: the edited colours (HLG), `level³`, then the same as linear
   * changes, `level³` too (a 3D texture `2·level` deep).
   */
  tables: TableRef;
  /** HLG's constants, and those the shader must not fold itself. */
  hlg: { a: number; b: number; c: number; aLn2: number; log2e: number; twelfth: number };
}

/** The tone curve without its planes (`ToneCurveStage`). */
export interface ToneCurveStep {
  kind: 'toneCurve';
  /** 0: linked, each channel at its value; 1: a curve per channel; 2: at a norm. */
  mode: 0 | 1 | 2;
  /** 0 luminance, 1 max, 2 average, 3 Euclidean, 4 power. */
  norm: 0 | 1 | 2 | 3 | 4;
  luma: Vec3;
  /** The gains, RGB f32: each channel's curve (the same one three times when linked). */
  gains: BitsTable;
  /** Preserving detail: the ids of its mask's statistics planes (mean, variance). */
  planes: [string, string] | null;
  feathering: number;
  maskFloor: number;
}

/** mask.rs: `MaskStage::gpu_json`, a masked step's mask. */
export interface MaskParts {
  /** The instance whose plane it reads (its drawn part, or the whole mask), if it reads one. */
  plane: string | null;
  /** The plane is the whole mask (feathered whole): only invert and opacity apply. */
  complete: boolean;
  invert: boolean;
  opacity: number;
  /** Offsets in the description's `masks` of each range's table, -1 without it. */
  luminance: number;
  channels: [number, number, number];
  hue: number;
  /** The range tables' indexing (they share it); null without any. */
  bits: Omit<BitsTable, 'table'> | null;
  /** A feathered range `[a, b, c, d]` of the saturation. */
  saturation: [number, number, number, number] | null;
  /** Rows giving 13·(u′ − u′white)·D, 13·(v′ − v′white)·D and D from linear Rec.2020. */
  uv: Mat3;
  luma: Vec3;
  /** `NEUTRAL_SATURATION`. */
  neutral: number;
  /** `HUE_LUT / 4`, and the hue table's last index. */
  hueScale: number;
  hueLast: number;
}

/** blend.rs: `Blend::gpu_json`. */
export interface BlendParts {
  /** The mode's index in Rust's `BlendMode`. */
  mode: number;
  fulcrum: number;
  scene: boolean;
  maxLight: number;
}

/** A step applied through a mask, when it has one. */
interface Masking {
  mask?: MaskParts;
  blend?: BlendParts;
}

export type Step = (AffineStep | CalibrationStep | ColorBalanceStep | ColorPrimariesStep | ToneCurveStep) & Masking;

/** Mat3 of the output, as Rust has them. */
export interface FilmicParts {
  luma: Vec3;
  inset: Mat3;
  outset: Mat3;
  toLms: Mat3;
  lmsToDisplay: Mat3;
  displayToLms: Mat3;
  betaHue: number;
  displayBlack: number;
  displayWhite: number;
  gradingFromLms: Mat3;
  lmsFromGrading: Mat3;
  /** D65's r, g in Yrg. */
  white: [number, number];
  /** CIE Y 1931 → 2006. */
  y2006: number;
  /** 1 − white r − white g, as Rust folds it. */
  rgLimit: number;
  /** 1 − 1e-3, as Rust folds it. */
  oneMinusEps: number;
}

/**
 * Filmic (`FilmicStage::apply_u8`): through its 3D table (RGB u16, `size³`, red slowest,
 * encoded for the display) where it has one that covers the pixel, else exactly, its
 * curve a `BitsLut` of f32 and the result encoded by `encode`.
 */
export interface FilmicOutput {
  kind: 'filmic';
  filmic: FilmicParts;
  curve: BitsTable;
  /** Display-linear → 8-bit level (as f32). */
  encode: BitsTable;
  lut: { size: number; lo: number; scale: number; lutMax: number; table: TableRef } | null;
}

/** Without filmic: to the output space, clipped and encoded. */
export interface LinearOutput {
  kind: 'linear';
  toOutput: Mat3;
  encode: BitsTable;
}

/** A creative LUT (clut.rs `Clut::eval`, point.rs `CompiledLook`). */
export interface LookParts {
  size: number;
  /** Inputs at the first node, and grid coordinates per unit of input. */
  lo: Vec3;
  scale: Vec3;
  /** The nodes' scale to [0, 1] (1/255 or 1/65535). */
  valueScale: number;
  /** 0 tetrahedral, 1 trilinear, 2 pyramid. */
  interpolation: number;
  strength: number;
  /** RGB u16 nodes, `size³`, red fastest. */
  table: TableRef;
  /** Measured on filmic's input, blended on encoded sRGB. */
  mask?: MaskParts;
  blend?: BlendParts;
}

/** point.rs `Looks`: the creative LUTs after filmic, on encoded sRGB. */
export interface LooksParts {
  luts: LookParts[];
  /** How many of the first ones filmic's table has baked in. */
  baked: number;
  /** The output is sRGB: filmic's table, without LUTs baked, gives their input. */
  srgbOutput: boolean;
  /** Display-linear output → linear sRGB, and back, unless the output is sRGB. */
  toSrgb: Mat3 | null;
  fromSrgb: Mat3 | null;
  /** Linear → encoded sRGB, approximately. */
  oetf: BitsTable;
}

export type Output = (FilmicOutput | LinearOutput) & { looks?: LooksParts };

export interface Description {
  steps: Step[];
  /** Every mask's tables, one after the other (f32), if there's a mask with any. */
  masks: TableRef | null;
  output: Output;
}

/** An overlay's paint: the frame tinted (clipping.rs `MASK_TINT`), or replaced. */
interface Tint {
  tint: Vec3;
  opacity: number;
}

/** What `Developer::gpu_overlay` paints over the frame, from the instance's input. */
export type OverlayParts = Tint &
  (
    | { kind: 'none' }
    | { kind: 'all' }
    | { kind: 'mask'; mask: MaskParts; tables?: TableRef }
    | {
        kind: 'values';
        /** 0 luminance, 1 saturation, 2 hue, 3 red, 4 green, 5 blue. */
        part: number;
        uv: Mat3;
        luma: Vec3;
        middleGrey: number;
        neutral: number;
        degrees: number;
        stops: Vec3;
        stopColors: Mat3;
        hues: TableRef;
      }
    | {
        kind: 'toneCurve';
        /** 0 the mask, 1 a channel, 2 each channel, 3 a norm. */
        reads: number;
        norm: number;
        luma: Vec3;
        channel: number;
        node: number;
        lo: number;
        span: number;
        grey: number;
        last: number;
        planes: [string, string] | null;
        feathering: number;
        maskFloor: number;
      }
    | {
        kind: 'toneRange';
        range: number;
        fulcrum: number;
        half: number;
        kShadows: number;
        kHighlights: number;
        floor: number;
        middleGrey: number;
        luma: Vec3;
      }
  );

/** `GpuOverlay::description`: the input's steps (their output unused) and the overlay. */
export interface OverlayDescription extends Description {
  overlay: OverlayParts;
}

/**
 * A mask feathered whole for the GPU to measure (`MaskJob::description`): the input's
 * steps, the mask's selection (times its drawn part), and the guide feathering follows
 * (mask.rs `guide_values`: log₂ of the luminance from `floor`, less `grey`).
 */
export interface MaskInputDescription extends Description {
  overlay: Extract<OverlayParts, { kind: 'mask' }>;
  guide: { read: boolean; floor: number; grey: number; luma: Vec3 };
}
