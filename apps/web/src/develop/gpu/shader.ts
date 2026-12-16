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
  FilmicTableOutput,
  Step,
  TableRef,
} from './description.ts';

/**
 * What binding a step needs from the renderer. Every sampler a program declares must be
 * set on every bind, those unused too (to `UNUSED_UNIT`): a unit kept from an earlier
 * frame may hold a table of another type by now, and the draw then fails.
 */
export interface BindContext {
  gl: WebGL2RenderingContext;
  /** A uniform of the program, by full name. */
  uniform: (name: string) => WebGLUniformLocation | null;
  /** The texture unit holding a table, uploaded first if its key changed. */
  table: (ref: TableRef, kind: TableKind, size?: number) => number;
}

/** How a table's bytes become a texture. */
export type TableKind = 'rgb16ui3d' | 'rgb32f3d' | 'rgb32fRows' | 'r32f';
// r32f tables are in rows of ROW_WIDTH too, a short one in a single row.

/** A sampler2D that reads nothing: the spatial image's unit, a 2D float texture too. */
const UNUSED_UNIT = 0;

/** Width of the 2D textures holding 1D tables of RGB f32 (`rgb32fRows`). */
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

uniform sampler2D u_spatial;
out vec4 outColor;

const float TINY = 1e-30;
const float MIN_POSITIVE = 1.17549435e-38;

vec3 mulv(vec3 m[3], vec3 v) {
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

// A table of rows (rgb32fRows, r32f) at index i.
ivec2 rowAt(int i) { return ivec2(i % ${ROW_WIDTH}, i / ${ROW_WIDTH}); }

// log_mix.rs: mix.
vec3 logMix(vec3 m[3], vec3 c, float amount, vec3 y) {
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
function bindBits(gl: WebGL2RenderingContext, uniform: BindContext['uniform'], p: string, b: BitsTable) {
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
uniform vec3 $toXyz[3];
uniform vec3 $before[3];
uniform vec3 $mix[3];
uniform vec3 $after[3];
uniform float $amount;
uniform vec3 $y;
uniform vec3 $toSpace[3];
uniform vec3 $fromSpace[3];
uniform vec3 $rgbFromXyz[3];
uniform vec2 $whiteUv;
uniform vec3 $saturation;
uniform vec3 $lightness;
uniform vec3 $greyWeights;
// 1 and 3, as uniforms: compilers turn a division by the constant 3 into a
// multiplication by its inverse, and x * (1.0 / y) into x / y, which round
// differently from Rust's.
uniform float $one;
uniform float $three;
uniform sampler2D $gamut;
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
  return texelFetch($gamut, rowAt(bitsIndex(delta, $gMin, $gShift, $gMinKey, $gLen)), 0).r;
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
  bind({ gl, uniform, table }, p, s) {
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
    gl.uniform3fv(uniform(`${p}toXyz`), f32(s.toXyz));
    gl.uniform3fv(uniform(`${p}before`), f32(s.logMix?.before ?? identity));
    gl.uniform3fv(uniform(`${p}mix`), f32(s.logMix?.mix ?? identity));
    gl.uniform3fv(uniform(`${p}after`), f32(s.logMix?.after ?? identity));
    gl.uniform1f(uniform(`${p}amount`), s.logMix?.amount ?? 0);
    gl.uniform3fv(uniform(`${p}y`), f32(s.logMix?.y ?? [0, 0, 0]));
    gl.uniform3fv(uniform(`${p}toSpace`), f32(s.toSpace));
    gl.uniform3fv(uniform(`${p}fromSpace`), f32(s.fromSpace));
    gl.uniform3fv(uniform(`${p}rgbFromXyz`), f32(s.rgbFromXyz));
    gl.uniform2fv(uniform(`${p}whiteUv`), f32(s.whiteUv));
    gl.uniform3fv(uniform(`${p}saturation`), f32(s.lumaChroma?.[0] ?? [0, 0, 0]));
    gl.uniform3fv(uniform(`${p}lightness`), f32(s.lumaChroma?.[1] ?? [0, 0, 0]));
    gl.uniform3fv(uniform(`${p}greyWeights`), f32(s.grey ?? [0, 0, 0]));
    gl.uniform1f(uniform(`${p}one`), 1);
    gl.uniform1f(uniform(`${p}three`), 3);
    const g = s.gamutTable;
    gl.uniform1i(uniform(`${p}gamut`), g ? table(g.table, 'r32f') : UNUSED_UNIT);
    if (g) bindBits(gl, uniform, `${p}g`, g);
  },
};

// color_balance.rs: ColorBalanceStage::apply_all: the mixers (LogParts::apply, or
// linear), the grading (Grading::apply_all, chroma_step when linear), the strength
// (scaled).
const colorBalance: StepKind<ColorBalanceStep> = {
  glsl: `
uniform sampler2D $weights;
uniform sampler2D $gamut;
uniform uint $wShift;
uniform uint $wMinKey;
uniform float $wMin;
uniform int $wLen;
uniform vec3 $luma;
uniform bool $hasMixers;
uniform vec3 $mixers[9];
uniform bool $hasLog;
uniform vec3 $mixes[9];
uniform vec3 $adapts[9];
uniform vec3 $amounts;
uniform vec3 $logLuma;
uniform bool $hasGrading;
uniform bool $linear;
uniform vec2 $hue;
uniform vec3 $chroma;
uniform float $vibrance;
uniform vec3 $lmsFromRgb[3];
uniform vec2 $white;
uniform vec3 $gradingFromLms[3];
uniform vec3 $lmsFromGrading[3];
uniform vec2 $yFromLms;
uniform vec3 $xyzFromLms[3];
uniform bool $hasStrength;
uniform float $strength;
uniform vec3 $saturation;
uniform vec3 $brilliance;
uniform vec3 $xyzFromRgb[3];
uniform vec3 $rgbFromXyz[3];
uniform float $lWhite;
uniform float $invLWhite;
uniform float $logK;

const float $C_L = 0.65239975;
const float $C_M = 0.6007557;
const float $B_EXP = 1.3365422;

vec3 $rangeWeights(float y) {
  return texelFetch($weights, rowAt(bitsIndex(y, $wMin, $wShift, $wMinKey, $wLen)), 0).rgb;
}

// blend: w0·m0 + w1·m1 + w2·m2, of three matrices one after the other.
void $blend(vec3 m[9], vec3 w, out vec3 o[3]) {
  for (int i = 0; i < 3; i++) o[i] = w.x * m[i] + w.y * m[3 + i] + w.z * m[6 + i];
}

// LogParts::apply, or the blended mixer alone.
vec3 $mixed(vec3 c, vec3 w) {
  vec3 lin[3];
  $blend($mixers, w, lin);
  if (!$hasLog) return mulv(lin, c);
  vec3 adapt[3];
  vec3 mix[3];
  $blend($adapts, w, adapt);
  $blend($mixes, w, mix);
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
  float x = clamp(h * 57.29578 + 180.0, 0.0, 359.999);
  int i = min(int(x), 359);
  float f = x - float(i);
  float a = texelFetch($gamut, ivec2(i, 0), 0).r;
  float b = texelFetch($gamut, ivec2(i + 1, 0), 0).r;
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
  bind({ gl, uniform, table }, p, s) {
    const zero: Mat3 = [
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
    ];
    gl.uniform1i(uniform(`${p}weights`), table(s.weights.table, 'rgb32fRows'));
    bindBits(gl, uniform, `${p}w`, s.weights);
    gl.uniform3fv(uniform(`${p}luma`), f32(s.luma));
    gl.uniform1i(uniform(`${p}hasMixers`), s.mixers ? 1 : 0);
    gl.uniform3fv(uniform(`${p}mixers`), f32(s.mixers ?? [zero, zero, zero]));
    const log = s.logMix;
    gl.uniform1i(uniform(`${p}hasLog`), log ? 1 : 0);
    gl.uniform3fv(uniform(`${p}mixes`), f32(log?.mixes ?? [zero, zero, zero]));
    gl.uniform3fv(uniform(`${p}adapts`), f32(log?.adapts ?? [zero, zero, zero]));
    gl.uniform3fv(uniform(`${p}amounts`), f32(log?.amounts ?? [0, 0, 0]));
    gl.uniform3fv(uniform(`${p}logLuma`), f32(log?.luma ?? [0, 0, 0]));
    gl.uniform1i(uniform(`${p}hasStrength`), s.strength === null ? 0 : 1);
    gl.uniform1f(uniform(`${p}strength`), s.strength ?? 1);
    gl.uniform1i(uniform(`${p}gamut`), s.gamut ? table(s.gamut, 'r32f') : UNUSED_UNIT);
    const g = s.grading;
    gl.uniform1i(uniform(`${p}hasGrading`), g ? 1 : 0);
    if (!g) return;
    gl.uniform1i(uniform(`${p}linear`), g.linear ? 1 : 0);
    gl.uniform2fv(uniform(`${p}hue`), f32(g.hue));
    gl.uniform3fv(uniform(`${p}chroma`), f32(g.chroma));
    gl.uniform1f(uniform(`${p}vibrance`), g.vibrance);
    gl.uniform3fv(uniform(`${p}lmsFromRgb`), f32(g.lmsFromRgb));
    gl.uniform2fv(uniform(`${p}white`), f32(g.white));
    gl.uniform3fv(uniform(`${p}gradingFromLms`), f32(g.gradingFromLms));
    gl.uniform3fv(uniform(`${p}lmsFromGrading`), f32(g.lmsFromGrading));
    gl.uniform2fv(uniform(`${p}yFromLms`), f32(g.yFromLms));
    gl.uniform3fv(uniform(`${p}xyzFromLms`), f32(g.xyzFromLms));
    gl.uniform3fv(uniform(`${p}saturation`), f32(g.saturation));
    gl.uniform3fv(uniform(`${p}brilliance`), f32(g.brilliance));
    gl.uniform3fv(uniform(`${p}xyzFromRgb`), f32(g.xyzFromRgb));
    gl.uniform3fv(uniform(`${p}rgbFromXyz`), f32(g.rgbFromXyz));
    gl.uniform1f(uniform(`${p}lWhite`), g.lWhite);
    // Rust's `1.0 / self.l_white`, in f32.
    gl.uniform1f(uniform(`${p}invLWhite`), Math.fround(1 / Math.fround(g.lWhite)));
    gl.uniform1f(uniform(`${p}logK`), g.logK);
  },
};

// primaries.rs: ColorPrimariesStage::apply (lookup, hlg_encode, hlg_decode).
const colorPrimaries: StepKind<ColorPrimariesStep> = {
  glsl: `
uniform sampler3D $clut;
uniform sampler3D $delta;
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

vec3 $node(sampler3D t, ivec3 base, int dr, int dg, int db) {
  return texelFetch(t, ivec3(base.z + db, base.y + dg, base.x + dr), 0).rgb;
}

// Tetrahedral interpolation, inside the unit cube.
vec3 $lookup(sampler3D t, vec3 rgb) {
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
    return px + $lookup($delta, e) * $white;
  }
  vec3 unit = clamp(e, 0.0, 1.0);
  vec3 o = $lookup($clut, unit);
  return vec3($decode(o.x + e.x - unit.x), $decode(o.y + e.y - unit.y), $decode(o.z + e.z - unit.z)) * $white;
}
`,
  bind({ gl, uniform, table }, p, s) {
    gl.uniform1i(uniform(`${p}clut`), table(s.clut, 'rgb32f3d', s.level));
    gl.uniform1i(uniform(`${p}delta`), table(s.delta, 'rgb32f3d', s.level));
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

// tone_curve.rs: ToneCurveStage::apply (rgb_norm, BitsLut::eval).
const toneCurve: StepKind<ToneCurveStep> = {
  glsl: `
uniform sampler2D $gains;
uniform uint $gShift;
uniform uint $gMinKey;
uniform float $gMin;
uniform int $gLen;
uniform int $mode;
uniform int $norm;
uniform vec3 $luma;
// Rust's 1.0 / 3.0, as a uniform: a compiler might divide by 3 instead.
uniform float $third;

vec3 $gainAt(float v) {
  return texelFetch($gains, rowAt(bitsIndex(v, $gMin, $gShift, $gMinKey, $gLen)), 0).rgb;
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
  float gain = n > 0.0 ? $gainAt(n).r : 1.0;
  return c * gain;
}
`,
  bind({ gl, uniform, table }, p, s) {
    gl.uniform1i(uniform(`${p}gains`), table(s.gains.table, 'rgb32fRows'));
    bindBits(gl, uniform, `${p}g`, s.gains);
    gl.uniform1i(uniform(`${p}mode`), s.mode);
    gl.uniform1i(uniform(`${p}norm`), s.norm);
    gl.uniform3fv(uniform(`${p}luma`), f32(s.luma));
    gl.uniform1f(uniform(`${p}third`), Math.fround(1 / 3));
  },
};

const STEPS: { [K in Step['kind']]: StepKind<Extract<Step, { kind: K }>> } = {
  affine,
  calibration,
  colorBalance,
  colorPrimaries,
  toneCurve,
};

// --- Output ---

// point.rs: FilmicStage::apply_u8 through the table (Lut3d::eval), with filmic.rs's
// prepare (compress_negatives). Pixels past the table come out with alpha 0: the CPU
// fills them in (`Developer.patchGpu`).
const FILMIC_TABLE = `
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

vec4 o_output(vec3 c) {
  vec3 f = o_prepare(c);
  if (max3(f) > o_max) return vec4(0.0);
  return vec4(floor(o_lut(f) * 255.0 + 0.5) / 255.0, 1.0);
}
`;

function bindOutput({ gl, uniform, table }: BindContext, o: FilmicTableOutput) {
  gl.uniform1i(uniform('o_table'), table(o.table, 'rgb16ui3d', o.size));
  gl.uniform3fv(uniform('o_luma'), f32(o.luma));
  gl.uniform1i(uniform('o_size'), o.size);
  gl.uniform1f(uniform('o_lo'), o.lo);
  gl.uniform1f(uniform('o_scale'), o.scale);
  gl.uniform1f(uniform('o_max'), o.lutMax);
}

// --- Programs ---

const prefix = (i: number) => `s${i}_`;

/** What decides a description's program: its steps' kinds and its output's. */
export function programKey(d: Description): string {
  return [...d.steps.map((s) => s.kind), d.output.kind].join(' ');
}

/** The fragment shader for a description's shape. */
export function fragmentSource(d: Description): string {
  const steps = d.steps.map((s, i) => STEPS[s.kind].glsl.replaceAll('$', prefix(i))).join('');
  const calls = d.steps.map((_, i) => `  c = ${prefix(i)}apply(c);\n`).join('');
  return `${HEADER}${steps}${FILMIC_TABLE}
void main() {
  vec3 c = texelFetch(u_spatial, ivec2(gl_FragCoord.xy), 0).rgb;
${calls}  outColor = o_output(c);
}
`;
}

/** Set the uniforms and tables of a description, on its program (in use). */
export function bind(ctx: BindContext, d: Description) {
  d.steps.forEach((s, i) => (STEPS[s.kind] as StepKind<Step>).bind(ctx, prefix(i), s));
  bindOutput(ctx, d.output);
}
