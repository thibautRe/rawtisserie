/**
 * The point pass as a WebGL 2 fragment shader (roadmap 2.8), generated per chain shape
 * (the kinds of its steps): each step's GLSL mirrors its Rust stage line by line, in the
 * same order and with the same fast maths (`crates/pipeline/src/ops/`: point.rs,
 * calibration.rs, color_balance.rs, filmic.rs, lut.rs), so that it gives the CPU's
 * bytes (`perf/gpu.check.ts`). Change both together.
 *
 * A step's template names its uniforms and functions with `$`, replaced by a prefix of
 * its own (`s0_`, `s1_`…), so a kind can appear more than once. Values are uniforms and
 * tables textures: a drag changes them, never the program.
 */
import type {
  BitsTable,
  CalibrationStep,
  ColorBalanceStep,
  ColorPrimariesStep,
  ToneCurveStep,
  Description,
  MaskInputDescription,
  MaskParts,
  BlendParts,
  OverlayDescription,
  OverlayParts,
  LookParts,
  LooksParts,
  Output,
  Step,
  TableRef,
} from './description.ts';

/**
 * What binding a step needs from the renderer. Every sampler a program declares must be
 * set on every bind, those unused too (`UNUSED_UINT3D_UNIT`): a unit kept from an earlier
 * frame may hold a table of another type by now, and the draw then fails.
 */
export interface BindContext {
  gl: WebGL2RenderingContext;
  /** A uniform of the program, by full name. */
  uniform: (name: string) => WebGLUniformLocation | null;
  /** The texture unit holding a 3D table, uploaded first if its key changed. */
  table: (ref: TableRef, kind: TableKind, size?: number) => number;
  /**
   * Where a 1D table starts in the shared texture of its kind (`u_f32`, f32; `u_rgb`, RGB
   * f32): every table of a frame goes into one, so that a program declares few samplers
   * (Metal allows 16), whatever its steps.
   */
  rows: (ref: TableRef, kind: RowsKind) => number;
  /** The layer of `PLANES_UNIT` holding instance `id`'s plane, -1 if it isn't there. */
  plane: (id: string) => number;
}

/** How a table's bytes become a texture. */
export type TableKind = 'rgb16ui3d' | 'rgb32f3d';
/** How a 1D table's bytes are read: f32, or RGB f32. */
export type RowsKind = 'r32f' | 'rgb32fRows';

/** A usampler3D that reads nothing: a unit holding an empty integer 3D texture. */
export const UNUSED_UINT3D_UNIT = 14;

/** The masks' planes (`u_planes`), a 2D array texture, empty without any. */
export const PLANES_UNIT = 13;

/** Width of the 2D textures holding the 1D tables (`u_f32`, `u_rgb`), in texels. */
export const ROW_WIDTH = 1024;

export const VERTEX = `#version 300 es
in vec2 a_pos;
void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }
`;

const HEADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp usampler3D;
precision highp sampler3D;
precision highp sampler2DArray;

uniform sampler2D u_spatial;
// Every 1D table, f32 and RGB f32 (BindContext.rows), at its offset.
uniform sampler2D u_f32;
uniform sampler2D u_rgb;
out vec4 outColor;

const float TINY = 1e-30;
const float MIN_POSITIVE = 1.17549435e-38;

// Matrices are mat3 holding Rust's rows as columns (m[0] is a row, never m * v), and no
// function takes an array: Direct3D's compiler (fxc) mixes up the arrays of calls nested in
// one another, mulv(a, mulv(b, v)), and photos came out pink (docs/PERFORMANCE.md).
vec3 mulv(mat3 m, vec3 v) {
  return vec3(
    m[0].x * v.x + m[0].y * v.y + m[0].z * v.z,
    m[1].x * v.x + m[1].y * v.y + m[1].z * v.z,
    m[2].x * v.x + m[2].y * v.y + m[2].z * v.z);
}

float dot3(vec3 a, vec3 b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
float max3(vec3 v) { return max(max(v.x, v.y), v.z); }

// lut.rs: log2_fast, exp2_fast.
float log2_fast(float x) {
  uint bits = floatBitsToUint(x);
  float e = float(int((bits >> 23) & 0xffu) - 127);
  float m = uintBitsToFloat((bits & 0x007fffffu) | 0x3f800000u) - 1.0;
  float poly = m * (1.4418255 + m * (-0.7086789 + m * (0.4154112 + m * (-0.1944083 + m * 0.04587895))));
  return e + poly;
}

float exp2_fast(float x) {
  x = clamp(x, -126.0, 127.0);
  float t = float(int(x));
  float i = t > x ? t - 1.0 : t;
  float f = x - i;
  float poly = 1.0 + f * (0.6931513 + f * (0.2401644 + f * (0.0557999 + f * (0.00901703 + f * 0.00186713))));
  return poly * uintBitsToFloat(uint(int(i) + 127) << 23);
}

// lut.rs: BitsLut::eval's index.
int bitsIndex(float x, float minValue, uint shift, uint minKey, int len) {
  uint key = (floatBitsToUint(max(x, minValue)) >> shift) - minKey;
  return min(int(key), len - 1);
}

// A 1D table's entry i, from its offset in u_f32 or u_rgb.
ivec2 rowAt(int i) { return ivec2(i % ${ROW_WIDTH}, i / ${ROW_WIDTH}); }

// log_mix.rs: mix.
vec3 logMix(mat3 m, vec3 c, float amount, vec3 y) {
  vec3 lin = mulv(m, c);
  float fl = max(max3(c) * (1.0 / 1024.0), 1e-20);
  vec3 w = vec3(log2_fast(max(c.x, fl)), log2_fast(max(c.y, fl)), log2_fast(max(c.z, fl)));
  vec3 lg;
  for (int i = 0; i < 3; i++) {
    float r = m[i].x + m[i].y + m[i].z;
    bool ok = r > 1e-3;
    float inv = 1.0 / (ok ? r : 1.0);
    float e = (m[i].x * w.x + m[i].y * w.y + m[i].z * w.z) * inv - w[i];
    lg[i] = ok ? r * c[i] * exp2_fast(e) : lin[i];
  }
  float yLin = y.x * lin.x + y.y * lin.y + y.z * lin.z;
  float yLog = y.x * lg.x + y.y * lg.y + y.z * lg.z;
  float scale = yLog > 1e-20 ? max(yLin / yLog, 0.0) : 1.0;
  return lin + amount * (lg * scale - lin);
}
`;

// --- Steps ---

interface StepKind<S extends Step> {
  glsl: string;
  bind(ctx: BindContext, prefix: string, step: S): void;
}

const f32 = (v: unknown) => new Float32Array((v as number[]).flat(Infinity) as number[]);

type Mat3 = CalibrationStep['toXyz'];

/** A `BitsLut`'s indexing, as uniforms `<p>Shift`, `<p>MinKey`, `<p>Min`, `<p>Len`. */
function bindBits(gl: WebGL2RenderingContext, uniform: BindContext['uniform'], p: string, b: Omit<BitsTable, 'table'>) {
  gl.uniform1ui(uniform(`${p}Shift`), b.shift);
  gl.uniform1ui(uniform(`${p}MinKey`), b.minKey);
  gl.uniform1f(uniform(`${p}Min`), b.min);
  gl.uniform1i(uniform(`${p}Len`), b.len);
}

const affine: StepKind<Extract<Step, { kind: 'affine' }>> = {
  glsl: `
uniform vec3 $offset;
uniform vec3 $gain;
vec3 $apply(vec3 c) { return (c - $offset) * $gain; }
`,
  bind({ gl, uniform }, p, s) {
    gl.uniform3fv(uniform(`${p}offset`), f32(s.offset));
    gl.uniform3fv(uniform(`${p}gain`), f32(s.gain));
  },
};

// calibration.rs: CalibrationStage::apply_all.
const calibration: StepKind<CalibrationStep> = {
  glsl: `
uniform bool $clip;
uniform int $compression;
uniform bool $lc;
uniform bool $log;
uniform bool $grey;
uniform mat3 $toXyz;
uniform mat3 $before;
uniform mat3 $mix;
uniform mat3 $after;
uniform float $amount;
uniform vec3 $y;
uniform mat3 $toSpace;
uniform mat3 $fromSpace;
uniform mat3 $rgbFromXyz;
uniform vec2 $whiteUv;
uniform vec3 $saturation;
uniform vec3 $lightness;
uniform vec3 $greyWeights;
// 1 and 3, as uniforms: compilers turn a division by the constant 3 into a
// multiplication by its inverse, and x * (1.0 / y) into x / y, which round
// differently from Rust's.
uniform float $one;
uniform float $three;
uniform int $gamut;
uniform uint $gShift;
uniform uint $gMinKey;
uniform float $gMin;
uniform int $gLen;

const float $NORM_MIN = 1.5258789e-5;

vec3 $clip3(vec3 v) { return $clip ? max(v, 0.0) : v; }
float $floor(float v) { return $clip ? max(v, 0.0) : v; }

vec3 $toXyzOf(vec3 c) {
  return $log ? mulv($after, logMix($mix, mulv($before, c), $amount, $y)) : mulv($toXyz, c);
}

float $correction(float delta) {
  if ($compression == 0) return 0.0;
  if ($compression == 1) return delta;
  return texelFetch(u_f32, rowAt($gamut + bitsIndex(delta, $gMin, $gShift, $gMinKey, $gLen)), 0).r;
}

vec3 $gamutMapping(vec3 xyz) {
  float bigY = xyz.y;
  float inv = 1.0 / (xyz.x + 15.0 * xyz.y + 3.0 * xyz.z);
  float u = 4.0 * xyz.x * inv;
  float v = 9.0 * xyz.y * inv;
  vec2 delta = vec2($whiteUv.x - u, $whiteUv.y - v);
  float bigDelta = bigY * (delta.x * delta.x + delta.y * delta.y);
  float t = min($correction(bigDelta), 1.0);
  u = u + t * delta.x;
  v = v + t * delta.y;
  float inv2 = 1.0 / (6.0 * u - 16.0 * v + 12.0);
  float x = $floor(9.0 * u * inv2);
  float y = max($floor(4.0 * v * inv2), $NORM_MIN);
  float s = max(x + y, 1.0);
  x = x / s;
  y = y / s;
  float yOverY = bigY / y;
  vec3 o = vec3(x * yOverY, bigY, (1.0 - x - y) * yOverY);
  return (xyz.x + xyz.y + xyz.z > 0.0 && bigY > 0.0) ? o : vec3(0.0);
}

float $norm(vec3 v) { return max(sqrt(v.x * v.x + v.y * v.y + v.z * v.z), $NORM_MIN); }

vec3 $lumaChroma(vec3 i) {
  float norm = $norm(i);
  float avg = max((i.x + i.y + i.z) / $three, $NORM_MIN);
  float mixed = i.x * $lightness.x + i.y * $lightness.y + i.z * $lightness.z;
  norm *= 0.57735026;
  float inv = $one / norm;
  vec3 o = i * inv;
  float coeff = (o.x * $saturation.x + o.y * $saturation.y + o.z * $saturation.z) / $three;
  vec3 minRatio = min(o, 0.0);
  o = max((1.0 - o) * coeff + o, minRatio);
  norm /= $norm(o) * 0.57735026;
  norm *= max(1.0 + mixed / avg, 0.0);
  return o * norm;
}

vec3 $apply(vec3 px) {
  vec3 xyz = $gamutMapping($toXyzOf($clip3(px)));
  vec3 v = $clip3(mulv($toSpace, xyz));
  if ($lc) v = $clip3($lumaChroma(v));
  if ($grey) return vec3(max(v.x * $greyWeights.x + v.y * $greyWeights.y + v.z * $greyWeights.z, 0.0));
  return $clip3(mulv($rgbFromXyz, $clip3(mulv($fromSpace, v))));
}
`,
  bind({ gl, uniform, rows }, p, s) {
    const identity: Mat3 = [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ];
    gl.uniform1i(uniform(`${p}clip`), s.clip ? 1 : 0);
    gl.uniform1i(uniform(`${p}compression`), s.compression);
    gl.uniform1i(uniform(`${p}lc`), s.lumaChroma ? 1 : 0);
    gl.uniform1i(uniform(`${p}log`), s.logMix ? 1 : 0);
    gl.uniform1i(uniform(`${p}grey`), s.grey ? 1 : 0);
    gl.uniformMatrix3fv(uniform(`${p}toXyz`), false, f32(s.toXyz));
    gl.uniformMatrix3fv(uniform(`${p}before`), false, f32(s.logMix?.before ?? identity));
    gl.uniformMatrix3fv(uniform(`${p}mix`), false, f32(s.logMix?.mix ?? identity));
    gl.uniformMatrix3fv(uniform(`${p}after`), false, f32(s.logMix?.after ?? identity));
    gl.uniform1f(uniform(`${p}amount`), s.logMix?.amount ?? 0);
    gl.uniform3fv(uniform(`${p}y`), f32(s.logMix?.y ?? [0, 0, 0]));
    gl.uniformMatrix3fv(uniform(`${p}toSpace`), false, f32(s.toSpace));
    gl.uniformMatrix3fv(uniform(`${p}fromSpace`), false, f32(s.fromSpace));
    gl.uniformMatrix3fv(uniform(`${p}rgbFromXyz`), false, f32(s.rgbFromXyz));
    gl.uniform2fv(uniform(`${p}whiteUv`), f32(s.whiteUv));
    gl.uniform3fv(uniform(`${p}saturation`), f32(s.lumaChroma?.[0] ?? [0, 0, 0]));
    gl.uniform3fv(uniform(`${p}lightness`), f32(s.lumaChroma?.[1] ?? [0, 0, 0]));
    gl.uniform3fv(uniform(`${p}greyWeights`), f32(s.grey ?? [0, 0, 0]));
    gl.uniform1f(uniform(`${p}one`), 1);
    gl.uniform1f(uniform(`${p}three`), 3);
    const g = s.gamutTable;
    gl.uniform1i(uniform(`${p}gamut`), g ? rows(g.table, 'r32f') : 0);
    if (g) bindBits(gl, uniform, `${p}g`, g);
  },
};

// color_balance.rs: ColorBalanceStage::apply_all: the mixers (LogParts::apply, or
// linear), the grading (Grading::apply_all, chroma_step when linear), the strength
// (scaled).
const colorBalance: StepKind<ColorBalanceStep> = {
  glsl: `
uniform int $weights;
uniform int $gamut;
uniform uint $wShift;
uniform uint $wMinKey;
uniform float $wMin;
uniform int $wLen;
uniform vec3 $luma;
uniform bool $hasMixers;
uniform mat3 $mixers[3];
uniform bool $hasLog;
uniform mat3 $mixes[3];
uniform mat3 $adapts[3];
uniform vec3 $amounts;
uniform vec3 $logLuma;
uniform bool $hasGrading;
uniform bool $linear;
uniform vec2 $hue;
uniform vec3 $chroma;
uniform float $vibrance;
uniform mat3 $lmsFromRgb;
uniform vec2 $white;
uniform mat3 $gradingFromLms;
uniform mat3 $lmsFromGrading;
uniform vec2 $yFromLms;
uniform mat3 $xyzFromLms;
uniform bool $hasStrength;
uniform float $strength;
uniform vec3 $saturation;
uniform vec3 $brilliance;
uniform mat3 $xyzFromRgb;
uniform mat3 $rgbFromXyz;
uniform float $lWhite;
uniform float $invLWhite;
uniform float $logK;
// 180 / π as Rust folds it: the literal would round to another float.
uniform float $degrees;

const float $C_L = 0.65239975;
const float $C_M = 0.6007557;
const float $B_EXP = 1.3365422;

vec3 $rangeWeights(float y) {
  return texelFetch(u_rgb, rowAt($weights + bitsIndex(y, $wMin, $wShift, $wMinKey, $wLen)), 0).rgb;
}

// blend: w0·m0 + w1·m1 + w2·m2, of the ranges' matrices.
mat3 $blend(mat3 a, mat3 b, mat3 c, vec3 w) {
  return mat3(
    w.x * a[0] + w.y * b[0] + w.z * c[0],
    w.x * a[1] + w.y * b[1] + w.z * c[1],
    w.x * a[2] + w.y * b[2] + w.z * c[2]);
}

// LogParts::apply, or the blended mixer alone.
vec3 $mixed(vec3 c, vec3 w) {
  mat3 lin = $blend($mixers[0], $mixers[1], $mixers[2], w);
  if (!$hasLog) return mulv(lin, c);
  mat3 adapt = $blend($adapts[0], $adapts[1], $adapts[2], w);
  mat3 mix = $blend($mixes[0], $mixes[1], $mixes[2], w);
  vec3 l = mulv(lin, c);
  vec3 lg = logMix(mix, mulv(adapt, c), 1.0, $logLuma);
  float a = dot3($amounts, w);
  return l + a * (lg - l);
}

float $pow(float x, float e) {
  float v = exp2_fast(e * log2_fast(max(x, TINY)));
  return x > TINY ? v : 0.0;
}

// Grading::chroma_step: hue shift, chroma and vibrance in Yrg; returns XYZ.
vec3 $chromaStep(vec3 rgb, vec3 w) {
  vec3 lms = mulv($lmsFromRgb, rgb);
  float y = $yFromLms.x * lms.x + $yFromLms.y * lms.y;
  float sum = lms.x + lms.y + lms.z;
  float invSum = sum == 0.0 ? 0.0 : 1.0 / sum;
  vec3 n = lms * invSum;
  float r = dot3($gradingFromLms[0], n);
  float g = dot3($gradingFromLms[1], n);
  float wr = $white.x;
  float wg = $white.y;
  float r0 = r - wr;
  float g0 = g - wg;
  float rc = $hue.x * r0 - $hue.y * g0;
  float gc = $hue.y * r0 + $hue.x * g0;
  float chromaIn = sqrt(rc * rc + gc * gc);
  float inv = 1.0 / max(chromaIn, TINY);
  float cosH = rc * inv;
  float sinH = gc * inv;
  float vib = $vibrance * (1.0 - $pow(chromaIn, abs($vibrance)));
  float factor = max(1.0 + dot3($chroma, w) + vib, 0.0);
  float chroma = chromaIn * factor;
  if (chroma * cosH + wr < 0.0) chroma = min(chroma, -wr / cosH);
  if (chroma * sinH + wg < 0.0) chroma = min(chroma, -wg / sinH);
  if (chroma * (cosH + sinH) + wr + wg > 1.0) chroma = min(chroma, (1.0 - wr - wg) / (cosH + sinH));
  r = chroma * cosH + wr;
  g = chroma * sinH + wg;
  lms = mulv($lmsFromGrading, vec3(r, g, 1.0 - r - g));
  float denom = $yFromLms.x * lms.x + $yFromLms.y * lms.y;
  float k = denom == 0.0 ? 0.0 : y / denom;
  return mulv($xyzFromLms, lms * k);
}

// scaled: the change in ratios, by the strength.
vec3 $scaled(vec3 i, vec3 o) {
  float fi = max(max3(i) * (1.0 / 1024.0), 1e-20);
  float fo = max(max3(o) * (1.0 / 1024.0), 1e-20);
  vec3 r;
  for (int k = 0; k < 3; k++) {
    float a = max(i[k], fi);
    float b = max(o[k], fo);
    r[k] = a * exp2_fast($strength * (log2_fast(b) - log2_fast(a)));
  }
  return r;
}

float $softClip(float x, float soft, float hard) {
  float norm = hard - soft;
  float clipped = soft + (1.0 - exp2_fast(-(x - soft) / max(norm, TINY) * 1.442695)) * norm;
  float above = norm > 0.0 ? clipped : soft;
  return x > soft ? above : x;
}

float $atan2(float y, float x) {
  float ax = abs(x);
  float ay = abs(y);
  float a = min(ax, ay) / max(max(ax, ay), MIN_POSITIVE);
  float s = a * a;
  float r = a * (0.99997726 + s * (-0.33262347 + s * (0.19354346 + s * (-0.11643287 + s * (0.05265332 - s * 0.0117212)))));
  if (ay > ax) r = 1.5707964 - r;
  if (x < 0.0) r = 3.1415927 - r;
  return y < 0.0 ? -r : r;
}

float $gamutAt(float h) {
  float x = clamp(h * $degrees + 180.0, 0.0, 359.999);
  int i = min(int(x), 359);
  float f = x - float(i);
  float a = texelFetch(u_f32, rowAt($gamut + i), 0).r;
  float b = texelFetch(u_f32, rowAt($gamut + i + 1), 0).r;
  return a + f * (b - a);
}

vec2 $uvStarPrime(float x, float y) {
  float d = 0.31870728 * x + 2.1674369 * y + 0.29132055;
  float u = (-0.783941 * x + 0.27751298 * y + 0.15383658) / d;
  float v = (0.74527354 * x - 0.20537587 * y - 0.16547838) / d;
  float us = 1.3965623 * u / (abs(u) + 1.4921735);
  float vs = 1.4513954 * v / (abs(v) + 1.5248864);
  return vec2(-1.1249839 * us - 0.9804837 * vs, 1.8632331 * us + 1.9718531 * vs);
}

vec3 $xydOfUvStarPrime(float u0, float v0) {
  float us = -5.0375224 * u0 - 2.5048563 * v0;
  float vs = 4.7600294 * u0 + 2.874013 * v0;
  float u = -1.4921735 * us / (abs(us) - 1.3965623);
  float v = -1.5248864 * vs / (abs(vs) - 1.4513954);
  float d = 0.94025474 * u + 1.0 * v - 0.025632597;
  return vec3(0.16717147 * u + 0.1412998 * v - 0.008015313, -0.15095909 * u - 0.15518506 * v - 0.008433124, d);
}

float $expIf(bool ok, float e, float l) { return ok ? exp2_fast(e * l) : 0.0; }

vec3 $grade(vec3 px, vec3 w) {
  vec3 rgb = max(px, 0.0);
  vec3 xyz = $linear ? $chromaStep(rgb, w) : mulv($xyzFromRgb, rgb);
  float sum = xyz.x + xyz.y + xyz.z;
  float inv = 1.0 / max(sum, TINY);
  float xs = xyz.x * inv;
  float ys = xyz.y * inv;
  float lum = (sum > 0.0 && xyz.y > 0.0) ? xyz.y : 0.0;

  vec2 uv = $uvStarPrime(xs, ys);
  float m2 = uv.x * uv.x + uv.y * uv.y;
  float invM = 1.0 / max(sqrt(m2), TINY);
  float cosH = m2 > 0.0 ? uv.x * invM : 1.0;
  float sinH = m2 > 0.0 ? uv.y * invM : 0.0;
  float yHat = exp2_fast(0.63165135 * log2_fast(max(lum, TINY)));
  float l = 2.0988838 * yHat / (yHat + 1.1242677);
  float logC = $logK + $C_L * log2_fast(max(l, TINY)) + $C_M * log2_fast(max(m2, TINY));
  bool colourful = m2 > TINY;
  float c = $expIf(colourful, 1.0, logC);
  float b = l * $invLWhite * ($expIf(colourful, $B_EXP, logC) + 1.0);

  float radius = sqrt(c * c + b * b);
  float invRadius = 1.0 / max(radius, TINY);
  float sinT = c * invRadius;
  float cosT = b * invRadius;
  float p = max(c, MIN_POSITIVE);
  float wv = sinT * c + cosT * b;
  float a = max(1.0 + dot3($saturation, w), 0.0);
  float bri = max(1.0 + dot3($brilliance, w), 0.0);
  float maxA = sqrt(p * p + wv * wv) / p;
  a = $softClip(a, 0.5 * maxA, maxA);
  float p2 = (a - 1.0) * p;
  float w2 = sqrt(max(p * p * (1.0 - a * a) + wv * wv, 0.0)) * bri;
  float cs = max(cosT * p2 + sinT * w2, 0.0);
  float bs = max(-sinT * p2 + cosT * w2, 0.0);

  float edge = $gamutAt($atan2(sinH, cosH));
  float logc = log2_fast(max(cs, TINY));
  float j = bs / ($expIf(cs > TINY, $B_EXP, logc) + 1.0);
  float logMax = $logK + $C_L * log2_fast(max(j * $lWhite, TINY)) + edge;
  float maxChroma = exp2_fast(logMax);
  float edgeB = j * (exp2_fast($B_EXP * logMax) + 1.0);
  float edgeS = edgeB > 0.0 ? maxChroma / max(edgeB, TINY) : 0.0;
  float s = bs > 0.0 ? cs / max(bs, TINY) : 0.0;
  if (s > 0.8 * edgeS) {
    cs = $softClip(s, 0.8 * edgeS, edgeS) * bs;
    logc = log2_fast(max(cs, TINY));
    j = bs / ($expIf(cs > TINY, $B_EXP, logc) + 1.0);
  }

  float L = j * $lWhite;
  float m = $expIf(cs > TINY, 0.8322851, logc - $logK - $C_L * log2_fast(max(L, TINY)));
  vec3 xyd = $xydOfUvStarPrime(m * cosH, m * sinH);
  float t = 1.1242677 * L / (2.0988838 - L);
  float bigY = $expIf(t > TINY, 1.5831519, log2_fast(max(t, TINY)));
  float k = bigY / xyd.y;
  bool ok = lum > 0.0 && L > 0.0 && xyd.y * xyd.z > 0.0;
  vec3 back = ok ? vec3(k * xyd.x, bigY, k * (xyd.z - xyd.x - xyd.y)) : vec3(0.0);
  return max(mulv($rgbFromXyz, back), 0.0);
}

vec3 $apply(vec3 px) {
  vec3 w = $rangeWeights(dot3(px, $luma));
  vec3 c = $hasMixers ? $mixed(px, w) : px;
  if ($hasGrading) c = $grade(c, w);
  return $hasStrength ? $scaled(px, c) : c;
}
`,
  bind({ gl, uniform, rows }, p, s) {
    const zero: Mat3 = [
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
    ];
    gl.uniform1i(uniform(`${p}weights`), rows(s.weights.table, 'rgb32fRows'));
    bindBits(gl, uniform, `${p}w`, s.weights);
    gl.uniform3fv(uniform(`${p}luma`), f32(s.luma));
    gl.uniform1i(uniform(`${p}hasMixers`), s.mixers ? 1 : 0);
    gl.uniformMatrix3fv(uniform(`${p}mixers`), false, f32(s.mixers ?? [zero, zero, zero]));
    const log = s.logMix;
    gl.uniform1i(uniform(`${p}hasLog`), log ? 1 : 0);
    gl.uniformMatrix3fv(uniform(`${p}mixes`), false, f32(log?.mixes ?? [zero, zero, zero]));
    gl.uniformMatrix3fv(uniform(`${p}adapts`), false, f32(log?.adapts ?? [zero, zero, zero]));
    gl.uniform3fv(uniform(`${p}amounts`), f32(log?.amounts ?? [0, 0, 0]));
    gl.uniform3fv(uniform(`${p}logLuma`), f32(log?.luma ?? [0, 0, 0]));
    gl.uniform1i(uniform(`${p}hasStrength`), s.strength === null ? 0 : 1);
    gl.uniform1f(uniform(`${p}strength`), s.strength ?? 1);
    gl.uniform1i(uniform(`${p}gamut`), s.gamut ? rows(s.gamut, 'r32f') : 0);
    const g = s.grading;
    gl.uniform1i(uniform(`${p}hasGrading`), g ? 1 : 0);
    if (!g) return;
    gl.uniform1i(uniform(`${p}linear`), g.linear ? 1 : 0);
    gl.uniform2fv(uniform(`${p}hue`), f32(g.hue));
    gl.uniform3fv(uniform(`${p}chroma`), f32(g.chroma));
    gl.uniform1f(uniform(`${p}vibrance`), g.vibrance);
    gl.uniformMatrix3fv(uniform(`${p}lmsFromRgb`), false, f32(g.lmsFromRgb));
    gl.uniform2fv(uniform(`${p}white`), f32(g.white));
    gl.uniformMatrix3fv(uniform(`${p}gradingFromLms`), false, f32(g.gradingFromLms));
    gl.uniformMatrix3fv(uniform(`${p}lmsFromGrading`), false, f32(g.lmsFromGrading));
    gl.uniform2fv(uniform(`${p}yFromLms`), f32(g.yFromLms));
    gl.uniformMatrix3fv(uniform(`${p}xyzFromLms`), false, f32(g.xyzFromLms));
    gl.uniform3fv(uniform(`${p}saturation`), f32(g.saturation));
    gl.uniform3fv(uniform(`${p}brilliance`), f32(g.brilliance));
    gl.uniformMatrix3fv(uniform(`${p}xyzFromRgb`), false, f32(g.xyzFromRgb));
    gl.uniformMatrix3fv(uniform(`${p}rgbFromXyz`), false, f32(g.rgbFromXyz));
    gl.uniform1f(uniform(`${p}lWhite`), g.lWhite);
    // Rust's `1.0 / self.l_white`, in f32.
    gl.uniform1f(uniform(`${p}invLWhite`), Math.fround(1 / Math.fround(g.lWhite)));
    gl.uniform1f(uniform(`${p}logK`), g.logK);
    gl.uniform1f(uniform(`${p}degrees`), g.degrees);
  },
};

// primaries.rs: ColorPrimariesStage::apply (lookup, hlg_encode, hlg_decode).
const colorPrimaries: StepKind<ColorPrimariesStep> = {
  glsl: `
// The full table, then the delta table, along red.
uniform sampler3D $tables;
uniform int $level;
uniform float $last;
uniform float $white;
uniform float $invWhite;
uniform float $hB;
uniform float $hC;
uniform float $hA;
uniform float $aLn2;
uniform float $log2e;
uniform float $twelfth;
// Divisors as uniforms: compilers would multiply by their inverse instead.
uniform float $three;
uniform float $twelve;

// f32::copysign, -0.0 included.
float $copysign(float m, float s) {
  return uintBitsToFloat((floatBitsToUint(m) & 0x7fffffffu) | (floatBitsToUint(s) & 0x80000000u));
}

float $encode(float v) {
  float a = abs(v);
  float e = a <= $twelfth ? sqrt(3.0 * a) : $aLn2 * log2_fast(12.0 * a - $hB) + $hC;
  return $copysign(e, v);
}

float $decode(float e) {
  float a = abs(e);
  float v = a <= 0.5 ? a * a / $three : (exp2_fast((a - $hC) / $hA * $log2e) + $hB) / $twelve;
  return $copysign(v, e);
}

vec3 $node(int t, ivec3 base, int dr, int dg, int db) {
  return texelFetch($tables, ivec3(base.z + db, base.y + dg, t + base.x + dr), 0).rgb;
}

// Tetrahedral interpolation, inside the unit cube.
vec3 $lookup(int t, vec3 rgb) {
  vec3 coord = rgb * $last;
  ivec3 base = min(ivec3(coord), ivec3($level - 2));
  float fr = coord.x - float(base.x);
  float fg = coord.y - float(base.y);
  float fb = coord.z - float(base.z);
  vec3 c000 = $node(t, base, 0, 0, 0);
  vec3 c111 = $node(t, base, 1, 1, 1);
  vec3 p1; vec3 p2; float t1; float t2; float t3;
  if (fr >= fg) {
    if (fg >= fb) { p1 = $node(t, base, 1, 0, 0); p2 = $node(t, base, 1, 1, 0); t1 = fr; t2 = fg; t3 = fb; }
    else if (fr >= fb) { p1 = $node(t, base, 1, 0, 0); p2 = $node(t, base, 1, 0, 1); t1 = fr; t2 = fb; t3 = fg; }
    else { p1 = $node(t, base, 0, 0, 1); p2 = $node(t, base, 1, 0, 1); t1 = fb; t2 = fr; t3 = fg; }
  } else if (fb >= fg) { p1 = $node(t, base, 0, 0, 1); p2 = $node(t, base, 0, 1, 1); t1 = fb; t2 = fg; t3 = fr; }
  else if (fb >= fr) { p1 = $node(t, base, 0, 1, 0); p2 = $node(t, base, 0, 1, 1); t1 = fg; t2 = fb; t3 = fr; }
  else { p1 = $node(t, base, 0, 1, 0); p2 = $node(t, base, 1, 1, 0); t1 = fg; t2 = fr; t3 = fb; }
  return ((c000 + (p1 - c000) * t1) + (p2 - p1) * t2) + (c111 - p2) * t3;
}

vec3 $apply(vec3 px) {
  vec3 e = vec3($encode(px.x * $invWhite), $encode(px.y * $invWhite), $encode(px.z * $invWhite));
  if (e.x >= 0.0 && e.x <= 1.0 && e.y >= 0.0 && e.y <= 1.0 && e.z >= 0.0 && e.z <= 1.0) {
    return px + $lookup($level, e) * $white;
  }
  vec3 unit = clamp(e, 0.0, 1.0);
  vec3 o = $lookup(0, unit);
  return vec3($decode(o.x + e.x - unit.x), $decode(o.y + e.y - unit.y), $decode(o.z + e.z - unit.z)) * $white;
}
`,
  bind({ gl, uniform, table }, p, s) {
    gl.uniform1i(uniform(`${p}tables`), table(s.tables, 'rgb32f3d', s.level));
    gl.uniform1i(uniform(`${p}level`), s.level);
    gl.uniform1f(uniform(`${p}last`), s.level - 1);
    gl.uniform1f(uniform(`${p}white`), s.white);
    gl.uniform1f(uniform(`${p}invWhite`), s.invWhite);
    gl.uniform1f(uniform(`${p}hA`), s.hlg.a);
    gl.uniform1f(uniform(`${p}hB`), s.hlg.b);
    gl.uniform1f(uniform(`${p}hC`), s.hlg.c);
    gl.uniform1f(uniform(`${p}aLn2`), s.hlg.aLn2);
    gl.uniform1f(uniform(`${p}log2e`), s.hlg.log2e);
    gl.uniform1f(uniform(`${p}twelfth`), s.hlg.twelfth);
    gl.uniform1f(uniform(`${p}three`), 3);
    gl.uniform1f(uniform(`${p}twelve`), 12);
  },
};

// tone_curve.rs: ToneCurveStage::apply_all (rgb_norm, BitsLut::eval), and with its
// mask's statistics when it preserves detail (Local::blend; compiled in with $PLANES).
const toneCurve: StepKind<ToneCurveStep> = {
  glsl: `
uniform int $gains;
uniform uint $gShift;
uniform uint $gMinKey;
uniform float $gMin;
uniform int $gLen;
uniform int $mode;
uniform int $norm;
uniform vec3 $luma;
// Rust's 1.0 / 3.0, as a uniform: a compiler might divide by 3 instead.
uniform float $third;
// The statistics' layers in u_planes, -1 when they didn't come (the norm alone then).
uniform int $pMean;
uniform int $pVar;
uniform float $feathering;
uniform float $maskFloor;

#ifdef $PLANES
float $blend(float n, float mean, float v) {
  n = max(n, $maskFloor);
  float relative = v / max(mean * n, 1e-6);
  float a = relative / (relative + $feathering);
  return max(n * a + mean * (1.0 - a), $maskFloor);
}
#endif

vec3 $gainAt(float v) {
  return texelFetch(u_rgb, rowAt($gains + bitsIndex(v, $gMin, $gShift, $gMinKey, $gLen)), 0).rgb;
}

float $rgbNorm(vec3 c) {
  float r = c.x;
  float g = c.y;
  float b = c.z;
  if ($norm == 0) return r * $luma.x + g * $luma.y + b * $luma.z;
  if ($norm == 1) return max(max(r, g), b);
  if ($norm == 2) return (r + g + b) * $third;
  if ($norm == 3) return sqrt(r * r + g * g + b * b) * 0.57735027;
  float sq = r * r + g * g + b * b;
  return sq > 0.0 ? (r * r * r + g * g * g + b * b * b) / sq : 0.0;
}

vec3 $apply(vec3 c) {
  if ($mode != 2) return vec3(c.x * $gainAt(c.x).r, c.y * $gainAt(c.y).g, c.z * $gainAt(c.z).b);
  float n = $rgbNorm(c);
#ifdef $PLANES
  if ($pMean >= 0 && $pVar >= 0) {
    ivec2 at = ivec2(gl_FragCoord.xy);
    float mean = texelFetch(u_planes, ivec3(at, $pMean), 0).r;
    float v = texelFetch(u_planes, ivec3(at, $pVar), 0).r;
    return c * $gainAt($blend(n, mean, v)).r;
  }
#endif
  float gain = n > 0.0 ? $gainAt(n).r : 1.0;
  return c * gain;
}
`,
  bind({ gl, uniform, rows, plane }, p, s) {
    gl.uniform1i(uniform(`${p}gains`), rows(s.gains.table, 'rgb32fRows'));
    bindBits(gl, uniform, `${p}g`, s.gains);
    gl.uniform1i(uniform(`${p}mode`), s.mode);
    gl.uniform1i(uniform(`${p}norm`), s.norm);
    gl.uniform3fv(uniform(`${p}luma`), f32(s.luma));
    gl.uniform1f(uniform(`${p}third`), Math.fround(1 / 3));
    gl.uniform1i(uniform(`${p}pMean`), s.planes ? plane(s.planes[0]) : -1);
    gl.uniform1i(uniform(`${p}pVar`), s.planes ? plane(s.planes[1]) : -1);
    gl.uniform1f(uniform(`${p}feathering`), s.feathering);
    gl.uniform1f(uniform(`${p}maskFloor`), s.maskFloor);
  },
};

// --- Masks ---

// mask.rs: MaskStage::eval (Range::eval, diamond_angle), and blend.rs: Blend::mix (the
// mode's result, then a + (r − a)·m), for a step applied through its mask
// (point.rs: PointOps::adjust_all's masked steps). $apply is the step's own.
// Every mask's tables (\`Description.masks\`), and the planes, once per program that
// reads them.
const PLANES = `
uniform sampler2DArray u_planes;
`;

/** Whether a step reads planes: a mask, or a tone curve's statistics. */
const readsPlanes = (s: Step) => !!s.mask || (s.kind === 'toneCurve' && !!s.planes);
const anyPlanes = (d: Description) => d.steps.some(readsPlanes) || !!d.output.looks?.luts.some((l) => l.mask);

const MASK_EVAL = `
// Where its tables start in u_f32.
uniform int $mBase;
// The plane's layer in u_planes; -1: it reads one that isn't there (the step does
// nothing, as on the CPU), -2: it reads none.
uniform int $mPlane;
uniform bool $mComplete;
uniform bool $mInvert;
uniform float $mOpacity;
uniform int $mLum;
uniform ivec3 $mCh;
uniform int $mHue;
uniform uint $mShift;
uniform uint $mMinKey;
uniform float $mMin;
uniform int $mLen;
uniform bool $mHasSat;
uniform vec4 $mSat;
uniform vec3 $mUv[3];
uniform vec3 $mLuma;
uniform float $mNeutral;
uniform float $mHueScale;
uniform int $mHueLast;

float $mRange(float x, vec4 r) {
  float t;
  if (x < r.x || x > r.w) return 0.0;
  else if (x < r.y) t = (x - r.x) / (r.y - r.x);
  else if (x <= r.z) return 1.0;
  else t = (r.w - x) / (r.w - r.z);
  return t * t * (3.0 - 2.0 * t);
}

float $mAt(int offset, float x) {
  return texelFetch(u_f32, rowAt($mBase + offset + bitsIndex(x, $mMin, $mShift, $mMinKey, $mLen)), 0).r;
}

float $mDiamond(float y, float x) {
  float t = y / (abs(x) + abs(y));
  if (x >= 0.0 && y >= 0.0) return t;
  if (!(x >= 0.0)) return 2.0 - t;
  return 4.0 + t;
}

float $mEval(vec3 c, float drawn) {
  if ($mComplete) return ($mInvert ? 1.0 - drawn : drawn) * $mOpacity;
  float m = drawn;
  if ($mLum >= 0) m *= $mAt($mLum, dot3($mLuma, c));
  if ($mCh.x >= 0) m *= $mAt($mCh.x, c.x);
  if ($mCh.y >= 0) m *= $mAt($mCh.y, c.y);
  if ($mCh.z >= 0) m *= $mAt($mCh.z, c.z);
  if (m > 0.0 && ($mHasSat || $mHue >= 0)) {
    float d = dot3($mUv[2], c);
    float du = 0.0;
    float dv = 0.0;
    if (d > 1e-12) {
      du = dot3($mUv[0], c) / d;
      dv = dot3($mUv[1], c) / d;
    }
    float s = sqrt(du * du + dv * dv);
    if ($mHasSat) m *= $mRange(s, $mSat);
    if ($mHue >= 0) {
      float at = s > 0.0 ? $mDiamond(dv, du) * $mHueScale : 0.0;
      int k = clamp(int(at + 0.5), 0, $mHueLast);
      m *= texelFetch(u_f32, rowAt($mBase + $mHue + k), 0).r * min(s / $mNeutral, 1.0);
    }
  }
  if ($mInvert) m = 1.0 - m;
  return m * $mOpacity;
}
`;

const MASK =
  MASK_EVAL +
  `
uniform int $bMode;
uniform float $bFulcrum;
uniform bool $bScene;
uniform float $bMaxLight;

float $bEncode(float x) {
  if ($bScene) {
    x = max(x, 0.0);
    return x / (x + $bFulcrum);
  }
  return clamp(x, 0.0, 1.0);
}

float $bDecode(float t) {
  if ($bScene) {
    t = min(t, $bMaxLight);
    return $bFulcrum * t / (1.0 - t);
  }
  return t;
}

float $bScreen(float a, float b) { return a + b - a * b; }
float $bHard(float a, float b) { return b <= 0.5 ? 2.0 * a * b : $bScreen(a, 2.0 * b - 1.0); }
float $bSoft(float a, float b) {
  if (b <= 0.5) return a - (1.0 - 2.0 * b) * a * (1.0 - a);
  float d = a <= 0.25 ? ((16.0 * a - 12.0) * a + 4.0) * a : sqrt(a);
  return a + (2.0 * b - 1.0) * (d - a);
}

float $bOne(float a, float b) {
  float f = $bFulcrum;
  switch ($bMode) {
    case 1: return max(a, b);
    case 2: return min(a, b);
    case 3: return a * b / f;
    case 4: return a * f / max(b, 1e-6);
    case 5: return a + b;
    case 6: return max(a - b, 0.0);
    case 7: return abs(a - b);
    case 8: return (a + b) * 0.5;
    case 9: return sqrt(max(a * b, 0.0));
    case 10: return 2.0 * a * b / (max(a, 5e-7) + max(b, 5e-7));
    case 11: return $bDecode($bScreen($bEncode(a), $bEncode(b)));
    case 12: return $bDecode($bHard($bEncode(b), $bEncode(a)));
    case 13: return $bDecode($bSoft($bEncode(a), $bEncode(b)));
    case 14: return $bDecode($bHard($bEncode(a), $bEncode(b)));
  }
  return b;
}

float $bNorm(vec3 c) { return max(sqrt(c.x * c.x + c.y * c.y + c.z * c.z), 1e-6); }

vec3 $bResult(vec3 a, vec3 b) {
  switch ($bMode) {
    case 0: return b;
    case 15: return b * ($bNorm(a) / $bNorm(b));
    case 16: return a * ($bNorm(b) / $bNorm(a));
    case 17: return vec3(b.x, a.y, a.z);
    case 18: return vec3(a.x, b.y, a.z);
    case 19: return vec3(a.x, a.y, b.z);
  }
  return vec3($bOne(a.x, b.x), $bOne(a.y, b.y), $bOne(a.z, b.z));
}

vec3 $masked(vec3 c) {
  if ($mPlane == -1) return c;
  float drawn = $mPlane >= 0 ? texelFetch(u_planes, ivec3(ivec2(gl_FragCoord.xy), $mPlane), 0).r : 1.0;
  float m = $mEval(c, drawn);
  if (!(m > 0.0)) return c;
  vec3 r = $bResult(c, $apply(c));
  return c + (r - c) * m;
}
`;

/** A mask's uniforms (`MASK_EVAL`), its tables at `base` in `u_f32`. */
function bindMaskEval(ctx: BindContext, p: string, m: MaskParts, base: number) {
  const { gl, uniform } = ctx;
  gl.uniform1i(uniform(`${p}mBase`), base);
  gl.uniform1i(uniform(`${p}mPlane`), m.plane === null ? -2 : ctx.plane(m.plane));
  gl.uniform1i(uniform(`${p}mComplete`), Number(m.complete));
  gl.uniform1i(uniform(`${p}mInvert`), Number(m.invert));
  gl.uniform1f(uniform(`${p}mOpacity`), m.opacity);
  gl.uniform1i(uniform(`${p}mLum`), m.luminance);
  gl.uniform3i(uniform(`${p}mCh`), ...m.channels);
  gl.uniform1i(uniform(`${p}mHue`), m.hue);
  if (m.bits) bindBits(gl, uniform, `${p}m`, m.bits);
  gl.uniform1i(uniform(`${p}mHasSat`), Number(m.saturation !== null));
  gl.uniform4fv(uniform(`${p}mSat`), f32(m.saturation ?? [0, 0, 0, 0]));
  gl.uniform3fv(uniform(`${p}mUv`), f32(m.uv));
  gl.uniform3fv(uniform(`${p}mLuma`), f32(m.luma));
  gl.uniform1f(uniform(`${p}mNeutral`), m.neutral);
  gl.uniform1f(uniform(`${p}mHueScale`), m.hueScale);
  gl.uniform1i(uniform(`${p}mHueLast`), m.hueLast);
}

function bindMask(ctx: BindContext, p: string, m: MaskParts, b: BlendParts, base: number) {
  const { gl, uniform } = ctx;
  bindMaskEval(ctx, p, m, base);
  gl.uniform1i(uniform(`${p}bMode`), b.mode);
  gl.uniform1f(uniform(`${p}bFulcrum`), b.fulcrum);
  gl.uniform1i(uniform(`${p}bScene`), Number(b.scene));
  gl.uniform1f(uniform(`${p}bMaxLight`), b.maxLight);
}

const STEPS: { [K in Step['kind']]: StepKind<Extract<Step, { kind: K }>> } = {
  affine,
  calibration,
  colorBalance,
  colorPrimaries,
  toneCurve,
};

// --- Output ---

// point.rs: FilmicStage::apply_u8, with filmic.rs's prepare (compress_negatives):
// through the table (Lut3d::eval) when there is one and it covers the pixel, else
// filmic exactly (Filmic::apply_compressed, the curve a BitsLut) and the output's
// encoding (PointOps::encode).
const FILMIC = `
uniform bool o_hasTable;
uniform usampler3D o_table;
uniform vec3 o_luma;
uniform int o_size;
uniform float o_lo;
uniform float o_scale;
uniform float o_max;

float o_lum(vec3 p) { return p.x * o_luma.x + p.y * o_luma.y + p.z * o_luma.z; }

vec3 o_prepare(vec3 pix) {
  pix = vec3(
    isnan(pix.x) ? 0.0 : clamp(pix.x, -1e6, 1e6),
    isnan(pix.y) ? 0.0 : clamp(pix.y, -1e6, 1e6),
    isnan(pix.z) ? 0.0 : clamp(pix.z, -1e6, 1e6));
  float minRgb = min(min(pix.x, pix.y), pix.z);
  if (minRgb >= 0.0) return pix;
  float inputY = o_lum(pix);
  float maxRgb = max3(pix);
  vec3 opponent = maxRgb - pix;
  float yCompensated = max3(opponent) - o_lum(opponent) + inputY;
  vec3 shifted = pix + max(-minRgb, 0.0);
  float maxShifted = max3(shifted);
  vec3 opponentShifted = maxShifted - shifted;
  float yNew = o_lum(shifted) + max3(opponentShifted) - o_lum(opponentShifted);
  float ratio = (yNew > yCompensated && yNew > 1e-6) ? yCompensated / yNew : 1.0;
  return shifted * ratio;
}

vec3 o_node(ivec3 base, int dr, int dg, int db) {
  uvec3 v = texelFetch(o_table, ivec3(base.z + db, base.y + dg, base.x + dr), 0).rgb;
  return vec3(v) * (1.0 / 65535.0);
}

vec3 o_lut(vec3 rgb) {
  float last = float(o_size - 1);
  vec3 coord = vec3(
    clamp((log2_fast(max(rgb.x, 1e-30)) - o_lo) * o_scale, 0.0, last),
    clamp((log2_fast(max(rgb.y, 1e-30)) - o_lo) * o_scale, 0.0, last),
    clamp((log2_fast(max(rgb.z, 1e-30)) - o_lo) * o_scale, 0.0, last));
  ivec3 base = min(ivec3(coord), ivec3(o_size - 2));
  float fx = coord.x - float(base.x);
  float fy = coord.y - float(base.y);
  float fz = coord.z - float(base.z);
  vec3 c000 = o_node(base, 0, 0, 0);
  vec3 c111 = o_node(base, 1, 1, 1);
  vec3 p1; vec3 p2; float t1; float t2; float t3;
  if (fx >= fy) {
    if (fy >= fz) { p1 = o_node(base, 1, 0, 0); p2 = o_node(base, 1, 1, 0); t1 = fx; t2 = fy; t3 = fz; }
    else if (fx >= fz) { p1 = o_node(base, 1, 0, 0); p2 = o_node(base, 1, 0, 1); t1 = fx; t2 = fz; t3 = fy; }
    else { p1 = o_node(base, 0, 0, 1); p2 = o_node(base, 1, 0, 1); t1 = fz; t2 = fx; t3 = fy; }
  } else if (fz >= fy) { p1 = o_node(base, 0, 0, 1); p2 = o_node(base, 0, 1, 1); t1 = fz; t2 = fy; t3 = fx; }
  else if (fz >= fx) { p1 = o_node(base, 0, 1, 0); p2 = o_node(base, 0, 1, 1); t1 = fy; t2 = fz; t3 = fx; }
  else { p1 = o_node(base, 0, 1, 0); p2 = o_node(base, 1, 1, 0); t1 = fy; t2 = fx; t3 = fz; }
  return ((c000 + (p1 - c000) * t1) + (p2 - p1) * t2) + (c111 - p2) * t3;
}

uniform mat3 f_inset;
uniform mat3 f_outset;
uniform mat3 f_toLms;
uniform mat3 f_lmsToDisplay;
uniform mat3 f_displayToLms;
uniform mat3 f_gradingFromLms;
uniform mat3 f_lmsFromGrading;
uniform float f_betaHue;
uniform float f_displayBlack;
uniform float f_displayWhite;
uniform vec2 f_white;
uniform float f_y2006;
uniform float f_rgLimit;
uniform float f_oneMinusEps;
// 1, as a uniform: compilers turn x * (1.0 / y) into x / y.
uniform float f_one;
uniform int f_curve;
uniform uint f_cShift;
uniform uint f_cMinKey;
uniform float f_cMin;
uniform int f_cLen;
uniform int e_table;
uniform uint e_shift;
uniform uint e_minKey;
uniform float e_min;
uniform int e_len;

const float F_MAX = 3.40282347e38;

float f_curveAt(float v) {
  return texelFetch(u_f32, rowAt(f_curve + bitsIndex(v, f_cMin, f_cShift, f_cMinKey, f_cLen)), 0).r;
}

// filmic.rs: lms_to_yrg, yrg_to_lms.
vec3 f_lmsToYrg(vec3 lms) {
  float y = 0.68990272 * lms.x + 0.34832189 * lms.y;
  float a = lms.x + lms.y + lms.z;
  float inv = a == 0.0 ? 0.0 : f_one / a;
  vec3 rgb = mulv(f_gradingFromLms, lms * inv);
  return vec3(y, rgb.x, rgb.y);
}

vec3 f_yrgToLms(vec3 yrg) {
  vec3 lms = mulv(f_lmsFromGrading, vec3(yrg.y, yrg.z, 1.0 - yrg.y - yrg.z));
  float denom = 0.68990272 * lms.x + 0.34832189 * lms.y;
  float a = denom == 0.0 ? 0.0 : yrg.x / denom;
  return lms * a;
}

// Ych as (y, c, cos h, sin h): rgb_to_ych, ych_to_rgb.
vec4 f_toYch(vec3 rgb, mat3 toLms) {
  vec3 yrg = f_lmsToYrg(mulv(toLms, rgb));
  float r = yrg.y - f_white.x;
  float g = yrg.z - f_white.y;
  float c = sqrt(r * r + g * g);
  return c != 0.0 ? vec4(yrg.x, c, r / c, g / c) : vec4(yrg.x, c, 1.0, 0.0);
}

vec3 f_fromYch(vec4 ych, mat3 fromLms) {
  vec3 yrg = vec3(ych.x, ych.y * ych.z + f_white.x, ych.y * ych.w + f_white.y);
  return mulv(fromLms, f_yrgToLms(yrg));
}

float f_rowDenom(vec3 k, float cosH, float sinH) {
  return k.x * (0.97938144 * cosH + 0.39175258 * sinH) + k.y * (0.020618557 * cosH + 0.6082474 * sinH) -
    k.z * (cosH + sinH);
}

float f_clipWhiteRaw(vec3 k, float target, float y, float cosH, float sinH) {
  float denomY = f_rowDenom(k, cosH, sinH);
  float denomTarget = target * (0.6828598 * cosH + 0.48213706 * sinH);
  if (denomY == 0.0) return F_MAX;
  if (y <= denomTarget / denomY) return F_MAX;
  float denominator = y * denomY - denomTarget;
  float numerator = -0.42750688 * (y * (k.x + 0.85649235 * k.y + 0.55499596 * k.z) - 0.98823775 * target);
  return numerator / denominator;
}

float f_clipWhite(vec3 k, float target, float y, float cosH, float sinH) {
  float maxY = f_y2006 * target;
  float deltaY = max(maxY - y, 0.0);
  float maxChroma = deltaY < 1e-3
    ? deltaY / (1e-3 * maxY) * f_clipWhiteRaw(k, target, f_oneMinusEps * maxY, cosH, sinH)
    : f_clipWhiteRaw(k, target, y, cosH, sinH);
  return maxChroma >= 0.0 ? maxChroma : F_MAX;
}

float f_clipBlack(vec3 k, float cosH, float sinH) {
  float denominator = f_rowDenom(k, cosH, sinH);
  if (denominator == 0.0) return F_MAX;
  float numerator = -0.42750688 * (k.x + 0.85649235 * k.y + 0.55499596 * k.z);
  float maxChroma = numerator / denominator;
  return maxChroma >= 0.0 ? maxChroma : F_MAX;
}

vec4 f_desaturate(vec4 original, vec4 fin) {
  float chromaOriginal = original.y * original.x;
  float chromaFinal = fin.y * fin.x;
  if (fin.x > original.x && chromaOriginal < chromaFinal) chromaFinal = (chromaOriginal + chromaFinal) / 2.0;
  fin.y = fin.x > 0.0 ? max(chromaFinal / fin.x, 0.0) : 0.0;
  return fin;
}

vec4 f_gamutCheckYrg(vec4 ych) {
  float r = ych.y * ych.z + f_white.x;
  float g = ych.y * ych.w + f_white.y;
  float maxC = ych.y;
  if (r < 0.0) maxC = min(maxC, -f_white.x / ych.z);
  if (g < 0.0) maxC = min(maxC, -f_white.y / ych.w);
  if (r + g > 1.0) maxC = min(maxC, f_rgLimit / (ych.z + ych.w));
  ych.y = maxC;
  return ych;
}

vec3 f_gamutCheckRgb(vec4 ych) {
  vec3 rgb = f_fromYch(ych, f_lmsToDisplay);
  float w = f_displayWhite;
  if (rgb.x >= 0.0 && rgb.x <= w && rgb.y >= 0.0 && rgb.y <= w && rgb.z >= 0.0 && rgb.z <= w) return rgb;
  float offset = max(-min(min(rgb.x, rgb.y), rgb.z), 0.0);
  vec3 brightened = rgb + offset;
  float yBrightened = f_toYch(brightened, f_displayToLms).x;
  float y = clamp((ych.x + yBrightened) / 2.0, f_y2006 * f_displayBlack, f_y2006 * w);
  float chroma = ych.y;
  for (int i = 0; i < 3; i++) {
    chroma = min(min(chroma, f_clipWhite(f_lmsToDisplay[i], w, y, ych.z, ych.w)), f_clipBlack(f_lmsToDisplay[i], ych.z, ych.w));
  }
  return clamp(f_fromYch(vec4(y, chroma, ych.z, ych.w), f_lmsToDisplay), 0.0, w);
}

// Filmic::apply_compressed.
vec3 f_apply(vec3 compressed) {
  vec4 original = f_toYch(compressed, f_toLms);
  vec3 rendering = mulv(f_inset, compressed);
  rendering = vec3(f_curveAt(rendering.x), f_curveAt(rendering.y), f_curveAt(rendering.z));
  vec3 o = mulv(f_outset, rendering);
  vec4 fin = f_toYch(o, f_toLms);
  float chromaFinal = min(original.y, fin.y);
  float b = f_betaHue;
  float rMix = b * original.y * original.z + (1.0 - b) * chromaFinal * fin.z;
  float gMix = b * original.y * original.w + (1.0 - b) * chromaFinal * fin.w;
  float norm = sqrt(rMix * rMix + gMix * gMix);
  float cosH = norm > 1e-9 ? rMix / norm : original.z;
  float sinH = norm > 1e-9 ? gMix / norm : original.w;
  fin.y = chromaFinal;
  vec4 reference = vec4(original.x, original.y, cosH, sinH);
  fin.z = cosH;
  fin.w = sinH;
  fin.x = clamp(fin.x, f_y2006 * f_displayBlack, f_y2006 * f_displayWhite);
  return f_gamutCheckRgb(f_gamutCheckYrg(f_desaturate(reference, fin)));
}

float e_encode(float v) {
  return texelFetch(u_f32, rowAt(e_table + bitsIndex(v, e_min, e_shift, e_minKey, e_len)), 0).r;
}

#ifndef LOOKS
vec4 o_output(vec3 c) {
  vec3 f = o_prepare(c);
  if (o_hasTable && max3(f) <= o_max) return vec4(floor(o_lut(f) * 255.0 + 0.5) / 255.0, 1.0);
  vec3 lin = f_apply(f);
  return vec4(vec3(e_encode(lin.x), e_encode(lin.y), e_encode(lin.z)) / 255.0, 1.0);
}
#endif
`;

// point.rs: PointOps::encode without filmic.
const LINEAR = `
uniform mat3 l_toOutput;
uniform int e_table;
uniform uint e_shift;
uniform uint e_minKey;
uniform float e_min;
uniform int e_len;

float e_encode(float v) {
  return texelFetch(u_f32, rowAt(e_table + bitsIndex(v, e_min, e_shift, e_minKey, e_len)), 0).r;
}

#ifndef LOOKS
vec4 o_output(vec3 c) {
  vec3 o = clamp(mulv(l_toOutput, c), 0.0, 1.0);
  return vec4(vec3(e_encode(o.x), e_encode(o.y), e_encode(o.z)) / 255.0, 1.0);
}
#endif
`;

function bindEncode(ctx: BindContext, e: BitsTable) {
  ctx.gl.uniform1i(ctx.uniform('e_table'), ctx.rows(e.table, 'r32f'));
  ctx.gl.uniform1ui(ctx.uniform('e_shift'), e.shift);
  ctx.gl.uniform1ui(ctx.uniform('e_minKey'), e.minKey);
  ctx.gl.uniform1f(ctx.uniform('e_min'), e.min);
  ctx.gl.uniform1i(ctx.uniform('e_len'), e.len);
}

function bindOutput(ctx: BindContext, o: Output) {
  const { gl, uniform, table } = ctx;
  bindEncode(ctx, o.encode);
  if (o.kind === 'linear') {
    gl.uniformMatrix3fv(uniform('l_toOutput'), false, f32(o.toOutput));
    return;
  }
  const lut = o.lut;
  gl.uniform1i(uniform('o_hasTable'), lut ? 1 : 0);
  // A usampler3D must point at an integer 3D texture: without a table, the unit stays
  // one of its own, never read.
  gl.uniform1i(uniform('o_table'), lut ? table(lut.table, 'rgb16ui3d', lut.size) : UNUSED_UINT3D_UNIT);
  gl.uniform3fv(uniform('o_luma'), f32(o.filmic.luma));
  gl.uniform1i(uniform('o_size'), lut?.size ?? 2);
  gl.uniform1f(uniform('o_lo'), lut?.lo ?? 0);
  gl.uniform1f(uniform('o_scale'), lut?.scale ?? 1);
  gl.uniform1f(uniform('o_max'), lut?.lutMax ?? 0);
  const f = o.filmic;
  gl.uniformMatrix3fv(uniform('f_inset'), false, f32(f.inset));
  gl.uniformMatrix3fv(uniform('f_outset'), false, f32(f.outset));
  gl.uniformMatrix3fv(uniform('f_toLms'), false, f32(f.toLms));
  gl.uniformMatrix3fv(uniform('f_lmsToDisplay'), false, f32(f.lmsToDisplay));
  gl.uniformMatrix3fv(uniform('f_displayToLms'), false, f32(f.displayToLms));
  gl.uniformMatrix3fv(uniform('f_gradingFromLms'), false, f32(f.gradingFromLms));
  gl.uniformMatrix3fv(uniform('f_lmsFromGrading'), false, f32(f.lmsFromGrading));
  gl.uniform1f(uniform('f_betaHue'), f.betaHue);
  gl.uniform1f(uniform('f_displayBlack'), f.displayBlack);
  gl.uniform1f(uniform('f_displayWhite'), f.displayWhite);
  gl.uniform2fv(uniform('f_white'), f32(f.white));
  gl.uniform1f(uniform('f_y2006'), f.y2006);
  gl.uniform1f(uniform('f_rgLimit'), f.rgLimit);
  gl.uniform1f(uniform('f_oneMinusEps'), f.oneMinusEps);
  gl.uniform1f(uniform('f_one'), 1);
  gl.uniform1i(uniform('f_curve'), ctx.rows(o.curve.table, 'r32f'));
  gl.uniform1ui(uniform('f_cShift'), o.curve.shift);
  gl.uniform1ui(uniform('f_cMinKey'), o.curve.minKey);
  gl.uniform1f(uniform('f_cMin'), o.curve.min);
  gl.uniform1i(uniform('f_cLen'), o.curve.len);
}

// --- Creative LUTs ---

// clut.rs: Clut::eval_in, at point.rs CompiledLook::eval's strength; masked, as
// Looks::apply_from does (the mask measured on filmic's input, `scene`).
const LOOK = `
uniform highp usampler3D $table;
uniform int $size;
uniform vec3 $lo;
uniform vec3 $scale;
uniform float $valueScale;
uniform int $interp;
uniform float $strength;

vec3 $node(ivec3 b, int dr, int dg, int db) {
  return vec3(texelFetch($table, ivec3(b.x + dr, b.y + dg, b.z + db), 0).rgb);
}

vec3 $lerp(vec3 a, vec3 b, float t) { return a + (b - a) * t; }

vec3 $eval(vec3 e) {
  float last = float($size - 1);
  vec3 coord = min(max((e - $lo) * $scale, 0.0), last);
  ivec3 b = min(ivec3(coord), ivec3($size - 2));
  float r = coord.x - float(b.x);
  float g = coord.y - float(b.y);
  float bl = coord.z - float(b.z);
  vec3 c000 = $node(b, 0, 0, 0);
  vec3 c111 = $node(b, 1, 1, 1);
  vec3 out3;
  if ($interp == 0) {
    vec3 p1; vec3 p2; float t1; float t2; float t3;
    if (r >= g) {
      if (g >= bl) { p1 = $node(b, 1, 0, 0); p2 = $node(b, 1, 1, 0); t1 = r; t2 = g; t3 = bl; }
      else if (r >= bl) { p1 = $node(b, 1, 0, 0); p2 = $node(b, 1, 0, 1); t1 = r; t2 = bl; t3 = g; }
      else { p1 = $node(b, 0, 0, 1); p2 = $node(b, 1, 0, 1); t1 = bl; t2 = r; t3 = g; }
    } else if (bl >= g) { p1 = $node(b, 0, 0, 1); p2 = $node(b, 0, 1, 1); t1 = bl; t2 = g; t3 = r; }
    else if (bl >= r) { p1 = $node(b, 0, 1, 0); p2 = $node(b, 0, 1, 1); t1 = g; t2 = bl; t3 = r; }
    else { p1 = $node(b, 0, 1, 0); p2 = $node(b, 1, 1, 0); t1 = g; t2 = r; t3 = bl; }
    out3 = ((c000 + (p1 - c000) * t1) + (p2 - p1) * t2) + (c111 - p2) * t3;
  } else if ($interp == 1) {
    vec3 c00 = $lerp(c000, $node(b, 1, 0, 0), r);
    vec3 c10 = $lerp($node(b, 0, 1, 0), $node(b, 1, 1, 0), r);
    vec3 c01 = $lerp($node(b, 0, 0, 1), $node(b, 1, 0, 1), r);
    vec3 c11 = $lerp($node(b, 0, 1, 1), c111, r);
    out3 = $lerp($lerp(c00, c10, g), $lerp(c01, c11, g), bl);
  } else if (g > r && bl > r) {
    vec3 c010 = $node(b, 0, 1, 0);
    vec3 c001 = $node(b, 0, 0, 1);
    vec3 c011 = $node(b, 0, 1, 1);
    out3 = (((c000 + (c111 - c011) * r) + (c010 - c000) * g) + (c001 - c000) * bl)
      + (((c011 - c001) - c010) + c000) * g * bl;
  } else if (r > g && bl > g) {
    vec3 c100 = $node(b, 1, 0, 0);
    vec3 c001 = $node(b, 0, 0, 1);
    vec3 c101 = $node(b, 1, 0, 1);
    out3 = (((c000 + (c100 - c000) * r) + (c111 - c101) * g) + (c001 - c000) * bl)
      + (((c101 - c001) - c100) + c000) * r * bl;
  } else {
    vec3 c100 = $node(b, 1, 0, 0);
    vec3 c010 = $node(b, 0, 1, 0);
    vec3 c110 = $node(b, 1, 1, 0);
    out3 = (((c000 + (c100 - c000) * r) + (c010 - c000) * g) + (c111 - c110) * bl)
      + (((c110 - c100) - c010) + c000) * r * g;
  }
  out3 = out3 * $valueScale;
  return $strength >= 1.0 ? out3 : e + (out3 - e) * $strength;
}

vec3 $apply(vec3 e) { return $eval(e); }
`;

const LOOK_UNMASKED = `
vec3 $look(vec3 e, vec3 scene) { return $eval(e); }
`;

const LOOK_MASKED = `
vec3 $look(vec3 e, vec3 scene) {
  if ($mPlane == -1) return e;
  float drawn = $mPlane >= 0 ? texelFetch(u_planes, ivec3(ivec2(gl_FragCoord.xy), $mPlane), 0).r : 1.0;
  float m = $mEval(scene, drawn);
  if (!(m > 0.0)) return e;
  vec3 r = $bResult(e, $eval(e));
  return e + (r - e) * m;
}
`;

// point.rs: PointOps::encode_chunk with LUTs: encoded sRGB from filmic's table where it
// covers the pixel (the first LUTs baked in, or none and the output sRGB), else
// approximately (encode_srgb); the other LUTs; then the output space (Looks::to_output).
const LOOKS = `
uniform int k_baked;
uniform bool k_srgbOutput;
uniform bool k_hasToSrgb;
uniform mat3 k_toSrgb;
uniform bool k_hasFromSrgb;
uniform mat3 k_fromSrgb;
uniform int k_oTable;
uniform uint k_oShift;
uniform uint k_oMinKey;
uniform float k_oMin;
uniform int k_oLen;

float k_oetf(float v) {
  return texelFetch(u_f32, rowAt(k_oTable + bitsIndex(v, k_oMin, k_oShift, k_oMinKey, k_oLen)), 0).r;
}

// Looks::linear_srgb, then the approximate encoding.
vec3 k_encode(vec3 display) {
  vec3 l = clamp(k_hasToSrgb ? mulv(k_toSrgb, display) : display, 0.0, 1.0);
  return vec3(k_oetf(l.x), k_oetf(l.y), k_oetf(l.z));
}

float k_eotf(float v) {
  v = clamp(v, 0.0, 1.0);
  return v <= 0.04045 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4);
}

float k_srgbOetf(float v) {
  v = clamp(v, 0.0, 1.0);
  return v <= 0.0031308 ? v * 12.92 : 1.055 * pow(v, 1.0 / 2.4) - 0.055;
}

vec3 k_baked_(vec3 e, vec3 scene);
vec3 k_rest(vec3 e, vec3 scene);

vec4 o_output(vec3 c) {
  vec3 e;
#ifdef FILMIC_OUT
  vec3 f = o_prepare(c);
  bool covered = o_hasTable && max3(f) <= o_max;
  if (covered && (k_baked > 0 || k_srgbOutput)) e = o_lut(f);
  else {
    e = k_encode(f_apply(f));
    if (k_baked > 0) e = k_baked_(e, c);
  }
#else
  e = k_encode(clamp(mulv(l_toOutput, c), 0.0, 1.0));
#endif
  e = k_rest(e, c);
  // Looks::to_output: the output's primaries, encoded (Display P3 shares sRGB's curve).
  if (k_hasFromSrgb) {
    vec3 l = mulv(k_fromSrgb, vec3(k_eotf(e.x), k_eotf(e.y), k_eotf(e.z)));
    e = vec3(k_srgbOetf(l.x), k_srgbOetf(l.y), k_srgbOetf(l.z));
  }
  return vec4(floor(clamp(e, 0.0, 1.0) * 255.0 + 0.5) / 255.0, 1.0);
}
`;

const lookPrefix = (i: number) => `k${i}_`;

/** The LUTs' GLSL: each one's, then the two chains `o_output` runs. */
function looksSource(k: LooksParts): string {
  const each = k.luts
    .map((l, i) => (LOOK + (l.mask ? MASK + LOOK_MASKED : LOOK_UNMASKED)).replaceAll('$', lookPrefix(i)))
    .join('');
  const chain = (from: number, to: number) =>
    k.luts
      .slice(from, to)
      .map(
        (_, j) => `  e = ${lookPrefix(from + j)}look(e, scene);
`,
      )
      .join('');
  return `${LOOKS}${each}
vec3 k_baked_(vec3 e, vec3 scene) {
${chain(0, k.baked)}  return e;
}
vec3 k_rest(vec3 e, vec3 scene) {
${chain(k.baked, k.luts.length)}  return e;
}
`;
}

function bindLooks(ctx: BindContext, k: LooksParts, masks: number) {
  const { gl, uniform } = ctx;
  gl.uniform1i(uniform('k_baked'), k.baked);
  gl.uniform1i(uniform('k_srgbOutput'), Number(k.srgbOutput));
  gl.uniform1i(uniform('k_hasToSrgb'), Number(k.toSrgb !== null));
  if (k.toSrgb) gl.uniformMatrix3fv(uniform('k_toSrgb'), false, f32(k.toSrgb));
  gl.uniform1i(uniform('k_hasFromSrgb'), Number(k.fromSrgb !== null));
  if (k.fromSrgb) gl.uniformMatrix3fv(uniform('k_fromSrgb'), false, f32(k.fromSrgb));
  gl.uniform1i(uniform('k_oTable'), ctx.rows(k.oetf.table, 'r32f'));
  gl.uniform1ui(uniform('k_oShift'), k.oetf.shift);
  gl.uniform1ui(uniform('k_oMinKey'), k.oetf.minKey);
  gl.uniform1f(uniform('k_oMin'), k.oetf.min);
  gl.uniform1i(uniform('k_oLen'), k.oetf.len);
  k.luts.forEach((l: LookParts, i) => {
    const p = lookPrefix(i);
    gl.uniform1i(uniform(`${p}table`), ctx.table(l.table, 'rgb16ui3d', l.size));
    gl.uniform1i(uniform(`${p}size`), l.size);
    gl.uniform3fv(uniform(`${p}lo`), f32(l.lo));
    gl.uniform3fv(uniform(`${p}scale`), f32(l.scale));
    gl.uniform1f(uniform(`${p}valueScale`), l.valueScale);
    gl.uniform1i(uniform(`${p}interp`), l.interpolation);
    gl.uniform1f(uniform(`${p}strength`), l.strength);
    if (l.mask && l.blend) bindMask(ctx, p, l.mask, l.blend, masks);
  });
}

// --- Programs ---

const prefix = (i: number) => `s${i}_`;

/** What decides a description's program: its steps' kinds and its output's. */
export function programKey(d: Description): string {
  const shape = (s: Step) => `${s.kind}${s.kind === 'toneCurve' && s.planes ? '~' : ''}${s.mask ? '*' : ''}`;
  const looks = d.output.looks;
  const luts = looks ? looks.luts.map((l, i) => `${i < looks.baked ? 'baked ' : ''}lut${l.mask ? '*' : ''}`) : [];
  return [...d.steps.map(shape), d.output.kind, ...luts].join(' ');
}

/** The fragment shader for a description's shape. */
export function fragmentSource(d: Description): string {
  const masks = anyPlanes(d) ? PLANES : '';
  const looks = d.output.looks;
  const defines = looks ? `#define LOOKS\n${d.output.kind === 'filmic' ? '#define FILMIC_OUT\n' : ''}` : '';
  const define = (s: Step) => (s.kind === 'toneCurve' && s.planes ? '#define $PLANES\n' : '');
  const steps = d.steps
    .map((s, i) => (define(s) + STEPS[s.kind].glsl + (s.mask ? MASK : '')).replaceAll('$', prefix(i)))
    .join('');
  const calls = d.steps.map((s, i) => `  c = ${prefix(i)}${s.mask ? 'masked' : 'apply'}(c);\n`).join('');
  return `${HEADER}${masks}${steps}${defines}${d.output.kind === 'filmic' ? FILMIC : LINEAR}${looks ? looksSource(looks) : ''}
void main() {
  vec3 c = texelFetch(u_spatial, ivec2(gl_FragCoord.xy), 0).rgb;
${calls}  outColor = o_output(c);
}
`;
}

/** Set the uniforms and tables of a description, on its program (in use). */
export function bind(ctx: BindContext, d: Description) {
  const masks = d.masks ? ctx.rows(d.masks, 'r32f') : 0;
  d.steps.forEach((s, i) => {
    (STEPS[s.kind] as StepKind<Step>).bind(ctx, prefix(i), s);
    if (s.mask && s.blend) bindMask(ctx, prefix(i), s.mask, s.blend, masks);
  });
  ctx.gl.uniform1i(ctx.uniform('u_planes'), PLANES_UNIT);
  bindOutput(ctx, d.output);
  if (d.output.looks) bindLooks(ctx, d.output.looks, masks);
}

// --- Overlays ---

// pipeline.rs: Developer::paint_overlays' overlays that read an instance's input, over
// the frame drawn before (u_frame): clipping.rs paint_mask (the mask, one part alone, a
// colour balance range: color_balance.rs range_weights) and paint_colors (mask.rs
// ValueColors; tone_curve.rs view_colors). Display-only: std's log2 and exp become the
// GPU's, so a level may differ.
const OVERLAY = `
uniform sampler2D u_frame;
// 1 mask, 2 all, 3 values, 4 tone curve, 5 tone range.
uniform int v_kind;
uniform vec3 v_tint;
uniform float v_opacity;
uniform int v_part;
uniform vec3 v_uv[3];
uniform vec3 v_luma;
uniform float v_middleGrey;
uniform float v_neutral;
uniform float v_degrees;
uniform vec3 v_stops;
uniform vec3 v_stopColors[3];
uniform int v_hues;
uniform int v_reads;
uniform int v_norm;
uniform int v_channel;
uniform int v_node;
uniform float v_lo;
uniform float v_span;
uniform float v_grey;
uniform float v_last;
uniform float v_third;
uniform int v_pMean;
uniform int v_pVar;
uniform float v_feathering;
uniform float v_maskFloor;
uniform int v_range;
uniform float v_fulcrum;
uniform float v_half;
uniform float v_kShadows;
uniform float v_kHighlights;
uniform float v_floor;

// paint_mask: the frame's levels tinted by m.
vec3 v_paintMask(vec3 px, float m) {
  float a = clamp(m, 0.0, 1.0) * v_opacity;
  return a > 0.0 ? min(floor(px + (v_tint - px) * a + 0.5), 255.0) : px;
}

// mask.rs: ev_level.
float v_evLevel(float v) {
  float ev = log2(max(v, 1e-9) / v_middleGrey);
  return floor(clamp((ev + 8.0) / 11.0, 0.0, 1.0) * 255.0 + 0.5);
}

// mask.rs: atan2_degrees.
float v_atan2Degrees(float y, float x) {
  float ax = abs(x);
  float ay = abs(y);
  float lo = min(ax, ay);
  float hi = max(ax, ay);
  if (hi == 0.0) return 0.0;
  float t = lo / hi;
  float t2 = t * t;
  float a = t * (0.999866 + t2 * (-0.3302995 + t2 * (0.180141 + t2 * (-0.085133 + t2 * 0.0208351))));
  if (ay > ax) a = 1.5707964 - a;
  if (x < 0.0) a = 3.1415927 - a;
  if (y < 0.0) a = -a;
  float deg = a * v_degrees;
  return deg < 0.0 ? deg + 360.0 : deg;
}

vec3 v_values(vec3 c) {
  if (v_part == 0) return vec3(v_evLevel(dot3(c, v_luma)));
  if (v_part >= 3) {
    vec3 out3 = vec3(0.0);
    out3[v_part - 3] = v_evLevel(c[v_part - 3]);
    return out3;
  }
  float d = max(dot3(v_uv[2], c), 1e-12);
  float du = dot3(v_uv[0], c) / d;
  float dv = dot3(v_uv[1], c) / d;
  float s = sqrt(du * du + dv * dv);
  if (v_part == 1) {
    s = clamp(s, 0.0, 2.0);
    // Not indexed by a computed number: Direct3D's compiler reads the wrong stop.
    bool low = s < v_stops.y;
    float a = low ? v_stops.x : v_stops.y;
    float b = low ? v_stops.y : v_stops.z;
    vec3 ca = low ? v_stopColors[0] : v_stopColors[1];
    vec3 cb = low ? v_stopColors[1] : v_stopColors[2];
    float t = (s - a) / (b - a);
    return floor(ca + (cb - ca) * t + 0.5);
  }
  float h = v_atan2Degrees(dv, du);
  vec3 rgb = texelFetch(u_rgb, rowAt(v_hues + min(int(h), 359)), 0).rgb;
  float t = min(s / v_neutral, 1.0);
  return floor((128.0 + (rgb - 128.0) * t) + 0.5);
}

float v_rgbNorm(vec3 c, int norm) {
  float r = c.x;
  float g = c.y;
  float b = c.z;
  if (norm == 0) return r * v_luma.x + g * v_luma.y + b * v_luma.z;
  if (norm == 1) return max(max(r, g), b);
  if (norm == 2) return (r + g + b) * v_third;
  if (norm == 3) return sqrt(r * r + g * g + b * b) * 0.57735027;
  float sq = r * r + g * g + b * b;
  return sq > 0.0 ? (r * r * r + g * g * g + b * b * b) / sq : 0.0;
}

float v_position(float v) {
  return clamp((log2_fast(max(v, 1e-12)) - v_grey - v_lo) / v_span * v_last, 0.0, v_last);
}
float v_level(float t) { return floor(t / v_last * 255.0 + 0.5); }
float v_weight(float t) { return v_node < 0 ? 0.0 : max(1.0 - abs(t - float(v_node)), 0.0); }
vec3 v_tinted(vec3 rgb, float w) { return floor(rgb + (v_tint - rgb) * (w * v_opacity) + 0.5); }
vec3 v_greyOf(float v) {
  float t = v_position(v);
  return v_tinted(vec3(v_level(t)), v_weight(t));
}

vec3 v_toneCurve(vec3 c) {
  if (v_reads == 1) return v_greyOf(c[v_channel]);
  if (v_reads == 2) {
    vec3 t = vec3(v_position(c.x), v_position(c.y), v_position(c.z));
    float w = max(max(max(0.0, v_weight(t.x)), v_weight(t.y)), v_weight(t.z));
    return v_tinted(vec3(v_level(t.x), v_level(t.y), v_level(t.z)), w);
  }
  float n = v_rgbNorm(c, v_norm);
  if (v_reads == 3) return v_greyOf(n);
  // tone_curve.rs: Local::mask, the statistics' blend (Local::blend) when they came.
  n = max(n, v_maskFloor);
  if (v_pMean >= 0 && v_pVar >= 0) {
    ivec2 at = ivec2(gl_FragCoord.xy);
    float mean = texelFetch(u_planes, ivec3(at, v_pMean), 0).r;
    float v = texelFetch(u_planes, ivec3(at, v_pVar), 0).r;
    float relative = v / max(mean * n, 1e-6);
    float a = relative / (relative + v_feathering);
    n = max(n * a + mean * (1.0 - a), v_maskFloor);
  }
  return v_greyOf(n);
}

float v_toneRange(vec3 c) {
  float ev = log2(max(dot3(c, v_luma), v_floor) / v_middleGrey) - v_fulcrum;
  float s = 1.0 / (1.0 + exp(-(ev + v_half) / v_kShadows));
  float h = 1.0 / (1.0 + exp(-(ev - v_half) / v_kHighlights));
  return v_range == 0 ? 1.0 - s : v_range == 1 ? s * (1.0 - h) : s * h;
}

vec3 v_paint(vec3 px, vec3 c) {
  if (v_kind == 1) {
    float drawn = v_mPlane >= 0 ? texelFetch(u_planes, ivec3(ivec2(gl_FragCoord.xy), v_mPlane), 0).r
      : v_mPlane == -1 ? 0.0 : 1.0;
    return v_paintMask(px, v_mEval(c, drawn));
  }
  if (v_kind == 2) return v_paintMask(px, 1.0);
  if (v_kind == 3) return v_values(c);
  if (v_kind == 4) return v_toneCurve(c);
  return v_paintMask(px, v_toneRange(c));
}
`;

const OVERLAY_KINDS = { none: 0, mask: 1, all: 2, values: 3, toneCurve: 4, toneRange: 5 } as const;

/** What decides an overlay's program: its input's steps and the overlay's kind. */
export function overlayProgramKey(d: OverlayDescription): string {
  return `overlay ${d.overlay.kind}: ${programKey(d)}`;
}

/**
 * The overlay's fragment shader: the instance's input from the spatial image (the steps
 * before it), and the overlay painted over the frame drawn before (`u_frame`).
 */
export function overlayFragmentSource(d: OverlayDescription): string {
  const define = (s: Step) => (s.kind === 'toneCurve' && s.planes ? '#define $PLANES\n' : '');
  const steps = d.steps
    .map((s, i) => (define(s) + STEPS[s.kind].glsl + (s.mask ? MASK : '')).replaceAll('$', prefix(i)))
    .join('');
  const calls = d.steps.map((s, i) => `  c = ${prefix(i)}${s.mask ? 'masked' : 'apply'}(c);\n`).join('');
  // The mask's evaluation, as the steps', named v_m… (a stand-in when it paints none).
  const mask = MASK_EVAL.replaceAll('$', 'v_');
  return `${HEADER}${PLANES}${steps}${mask}${OVERLAY}
void main() {
  ivec2 at = ivec2(gl_FragCoord.xy);
  vec3 c = texelFetch(u_spatial, at, 0).rgb;
${calls}  vec4 frame = texelFetch(u_frame, at, 0);
  outColor = vec4(v_paint(round(frame.rgb * 255.0), c) / 255.0, frame.a);
}
`;
}

/** Set the uniforms and tables of an overlay's program (in use); `frame`: its unit. */
export function bindOverlay(ctx: BindContext, d: OverlayDescription, frame: number) {
  const { gl, uniform } = ctx;
  const masks = d.masks ? ctx.rows(d.masks, 'r32f') : 0;
  d.steps.forEach((s, i) => {
    (STEPS[s.kind] as StepKind<Step>).bind(ctx, prefix(i), s);
    if (s.mask && s.blend) bindMask(ctx, prefix(i), s.mask, s.blend, masks);
  });
  gl.uniform1i(uniform('u_planes'), PLANES_UNIT);
  gl.uniform1i(uniform('u_frame'), frame);
  const o: OverlayParts = d.overlay;
  gl.uniform1i(uniform('v_kind'), OVERLAY_KINDS[o.kind]);
  gl.uniform3fv(uniform('v_tint'), f32(o.tint));
  gl.uniform1f(uniform('v_opacity'), o.opacity);
  gl.uniform1f(uniform('v_third'), Math.fround(1 / 3));
  if (o.kind === 'mask') bindMaskEval(ctx, 'v_', o.mask, o.tables ? ctx.rows(o.tables, 'r32f') : 0);
  if (o.kind === 'values') {
    gl.uniform1i(uniform('v_part'), o.part);
    gl.uniform3fv(uniform('v_uv'), f32(o.uv));
    gl.uniform3fv(uniform('v_luma'), f32(o.luma));
    gl.uniform1f(uniform('v_middleGrey'), o.middleGrey);
    gl.uniform1f(uniform('v_neutral'), o.neutral);
    gl.uniform1f(uniform('v_degrees'), o.degrees);
    gl.uniform3fv(uniform('v_stops'), f32(o.stops));
    gl.uniform3fv(uniform('v_stopColors'), f32(o.stopColors));
    gl.uniform1i(uniform('v_hues'), ctx.rows(o.hues, 'rgb32fRows'));
  }
  if (o.kind === 'toneCurve') {
    gl.uniform1i(uniform('v_reads'), o.reads);
    gl.uniform1i(uniform('v_norm'), o.norm);
    gl.uniform3fv(uniform('v_luma'), f32(o.luma));
    gl.uniform1i(uniform('v_channel'), o.channel);
    gl.uniform1i(uniform('v_node'), o.node);
    gl.uniform1f(uniform('v_lo'), o.lo);
    gl.uniform1f(uniform('v_span'), o.span);
    gl.uniform1f(uniform('v_grey'), o.grey);
    gl.uniform1f(uniform('v_last'), o.last);
    gl.uniform1i(uniform('v_pMean'), o.planes ? ctx.plane(o.planes[0]) : -1);
    gl.uniform1i(uniform('v_pVar'), o.planes ? ctx.plane(o.planes[1]) : -1);
    gl.uniform1f(uniform('v_feathering'), o.feathering);
    gl.uniform1f(uniform('v_maskFloor'), o.maskFloor);
  }
  if (o.kind === 'toneRange') {
    gl.uniform1i(uniform('v_range'), o.range);
    gl.uniform1f(uniform('v_fulcrum'), o.fulcrum);
    gl.uniform1f(uniform('v_half'), o.half);
    gl.uniform1f(uniform('v_kShadows'), o.kShadows);
    gl.uniform1f(uniform('v_kHighlights'), o.kHighlights);
    gl.uniform1f(uniform('v_floor'), o.floor);
    gl.uniform1f(uniform('v_middleGrey'), o.middleGrey);
    gl.uniform3fv(uniform('v_luma'), f32(o.luma));
  }
}

// --- Masks feathered whole ---

// pipeline.rs: Developer::point_masks' masks feathered whole, measured on the instance's
// input (the steps before it, from the image of Developer::mask_job_image): the
// selection (mask.rs MaskStage::eval, parametric) times the drawn part, and the guide
// that feathering follows (mask.rs guide_values). The CPU feathers them.
const MASK_INPUT = `
uniform float g_floor;
uniform float g_grey;
uniform vec3 g_luma;
`;

/** What decides a mask measure's program: its input's steps. */
export function maskInputProgramKey(d: MaskInputDescription): string {
  return `mask input: ${programKey(d)}`;
}

/** The mask measure's fragment shader: the selection in red, the guide in green. */
export function maskInputFragmentSource(d: MaskInputDescription): string {
  const define = (s: Step) => (s.kind === 'toneCurve' && s.planes ? '#define $PLANES\n' : '');
  const steps = d.steps
    .map((s, i) => (define(s) + STEPS[s.kind].glsl + (s.mask ? MASK : '')).replaceAll('$', prefix(i)))
    .join('');
  const calls = d.steps.map((s, i) => `  c = ${prefix(i)}${s.mask ? 'masked' : 'apply'}(c);\n`).join('');
  const mask = MASK_EVAL.replaceAll('$', 'v_');
  return `${HEADER}${PLANES}${steps}${mask}${MASK_INPUT}
void main() {
  ivec2 at = ivec2(gl_FragCoord.xy);
  vec3 c = texelFetch(u_spatial, at, 0).rgb;
${calls}  float drawn = v_mPlane >= 0 ? texelFetch(u_planes, ivec3(at, v_mPlane), 0).r
    : v_mPlane == -1 ? 0.0 : 1.0;
  float m = v_mEval(c, drawn);
  float guide = log2_fast(max(dot3(c, g_luma), g_floor)) - g_grey;
  outColor = vec4(m, guide, 0.0, 1.0);
}
`;
}

/** Set the uniforms and tables of a mask measure's program (in use). */
export function bindMaskInput(ctx: BindContext, d: MaskInputDescription) {
  const { gl, uniform } = ctx;
  const masks = d.masks ? ctx.rows(d.masks, 'r32f') : 0;
  d.steps.forEach((s, i) => {
    (STEPS[s.kind] as StepKind<Step>).bind(ctx, prefix(i), s);
    if (s.mask && s.blend) bindMask(ctx, prefix(i), s.mask, s.blend, masks);
  });
  gl.uniform1i(uniform('u_planes'), PLANES_UNIT);
  bindMaskEval(ctx, 'v_', d.overlay.mask, d.overlay.tables ? ctx.rows(d.overlay.tables, 'r32f') : 0);
  gl.uniform1f(uniform('g_floor'), d.guide.floor);
  gl.uniform1f(uniform('g_grey'), d.guide.grey);
  gl.uniform3fv(uniform('g_luma'), f32(d.guide.luma));
}
