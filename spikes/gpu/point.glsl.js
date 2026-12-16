// Spike (roadmap 2.8): the default recipe's point pass as a WebGL 2 fragment shader,
// ported from `crates/pipeline/src/ops/` (point.rs, calibration.rs, color_balance.rs,
// filmic.rs, lut.rs) with the same evaluation order, the same fast log/exp and the same
// tables. Supports what `ops::point::gpu::describe` accepts. Pixels past filmic's 3D
// table (which the CPU evaluates exactly) come out with alpha 0.

export const VERTEX = `#version 300 es
in vec2 a_pos;
void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }
`;

export const FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp usampler3D;

uniform sampler2D u_spatial;
uniform sampler2D u_weights;
uniform sampler2D u_gamut;
uniform usampler3D u_filmic;

uniform vec3 u_offset;
uniform vec3 u_gain;

uniform bool u_cal;
uniform bool u_calClip;
uniform bool u_calLinear;
uniform bool u_calLC;
uniform vec3 u_calToXyz[3];
uniform vec3 u_calToSpace[3];
uniform vec3 u_calFromSpace[3];
uniform vec3 u_calRgbFromXyz[3];
uniform vec2 u_calWhiteUv;
uniform vec3 u_calSat;
uniform vec3 u_calLight;

uniform bool u_cb;
uniform uint u_cbShift;
uniform uint u_cbMinKey;
uniform float u_cbMin;
uniform int u_cbLen;
uniform vec3 u_cbLuma;
uniform vec3 u_cbSat;
uniform vec3 u_cbBri;
uniform vec3 u_cbXyzFromRgb[3];
uniform vec3 u_cbRgbFromXyz[3];
uniform float u_cbLWhite;
uniform float u_cbInvLWhite;
uniform float u_cbLogK;

uniform vec3 u_fLuma;
uniform int u_lutSize;
uniform float u_lutLo;
uniform float u_lutScale;
uniform float u_lutMax;

out vec4 outColor;

const float TINY = 1e-30;
const float MIN_POSITIVE = 1.17549435e-38;
const float CAL_NORM_MIN = 1.5258789e-5;
const float C_L = 0.65239975;
const float C_M = 0.6007557;
const float B_EXP = 1.3365422;

vec3 mulv(vec3 m[3], vec3 v) {
  return vec3(
    m[0].x * v.x + m[0].y * v.y + m[0].z * v.z,
    m[1].x * v.x + m[1].y * v.y + m[1].z * v.z,
    m[2].x * v.x + m[2].y * v.y + m[2].z * v.z);
}

float dot3(vec3 a, vec3 b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
float max3(vec3 v) { return max(max(v.x, v.y), v.z); }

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

// --- Colour calibration (CalibrationStage) ---

vec3 calClip(vec3 v) { return u_calClip ? max(v, 0.0) : v; }
float calFloor(float v) { return u_calClip ? max(v, 0.0) : v; }

vec3 gamutMapping(vec3 xyz) {
  float bigY = xyz.y;
  float inv = 1.0 / (xyz.x + 15.0 * xyz.y + 3.0 * xyz.z);
  float u = 4.0 * xyz.x * inv;
  float v = 9.0 * xyz.y * inv;
  vec2 delta = vec2(u_calWhiteUv.x - u, u_calWhiteUv.y - v);
  float bigDelta = bigY * (delta.x * delta.x + delta.y * delta.y);
  float t = min(u_calLinear ? bigDelta : 0.0, 1.0);
  u = u + t * delta.x;
  v = v + t * delta.y;
  float inv2 = 1.0 / (6.0 * u - 16.0 * v + 12.0);
  float x = calFloor(9.0 * u * inv2);
  float y = max(calFloor(4.0 * v * inv2), CAL_NORM_MIN);
  float s = max(x + y, 1.0);
  x = x / s;
  y = y / s;
  float yOverY = bigY / y;
  vec3 o = vec3(x * yOverY, bigY, (1.0 - x - y) * yOverY);
  return (xyz.x + xyz.y + xyz.z > 0.0 && bigY > 0.0) ? o : vec3(0.0);
}

float euclid(vec3 v) { return max(sqrt(v.x * v.x + v.y * v.y + v.z * v.z), CAL_NORM_MIN); }

vec3 lumaChroma(vec3 i) {
  float norm = euclid(i);
  float avg = max((i.x + i.y + i.z) / 3.0, CAL_NORM_MIN);
  float mixed = i.x * u_calLight.x + i.y * u_calLight.y + i.z * u_calLight.z;
  norm *= 0.57735026;
  float inv = 1.0 / norm;
  vec3 o = i * inv;
  float coeff = (o.x * u_calSat.x + o.y * u_calSat.y + o.z * u_calSat.z) / 3.0;
  vec3 minRatio = min(o, 0.0);
  o = max((1.0 - o) * coeff + o, minRatio);
  norm /= euclid(o) * 0.57735026;
  norm *= max(1.0 + mixed / avg, 0.0);
  return o * norm;
}

vec3 calibration(vec3 px) {
  vec3 xyz = gamutMapping(mulv(u_calToXyz, calClip(px)));
  vec3 v = calClip(mulv(u_calToSpace, xyz));
  if (u_calLC) v = calClip(lumaChroma(v));
  return calClip(mulv(u_calRgbFromXyz, calClip(mulv(u_calFromSpace, v))));
}

// --- Colour balance (ColorBalanceStage, Grading::apply_all without the linear part) ---

vec3 cbWeights(float y) {
  uint key = (floatBitsToUint(max(y, u_cbMin)) >> u_cbShift) - u_cbMinKey;
  int i = min(int(key), u_cbLen - 1);
  return texelFetch(u_weights, ivec2(i % 1024, i / 1024), 0).rgb;
}

float softClip(float x, float soft, float hard) {
  float norm = hard - soft;
  float clipped = soft + (1.0 - exp2_fast(-(x - soft) / max(norm, TINY) * 1.442695)) * norm;
  float above = norm > 0.0 ? clipped : soft;
  return x > soft ? above : x;
}

float atan2_fast(float y, float x) {
  float ax = abs(x);
  float ay = abs(y);
  float a = min(ax, ay) / max(max(ax, ay), MIN_POSITIVE);
  float s = a * a;
  float r = a * (0.99997726 + s * (-0.33262347 + s * (0.19354346 + s * (-0.11643287 + s * (0.05265332 - s * 0.0117212)))));
  if (ay > ax) r = 1.5707964 - r;
  if (x < 0.0) r = 3.1415927 - r;
  return y < 0.0 ? -r : r;
}

float gamutAt(float h) {
  float x = clamp(h * 57.29578 + 180.0, 0.0, 359.999);
  int i = min(int(x), 359);
  float f = x - float(i);
  float a = texelFetch(u_gamut, ivec2(i, 0), 0).r;
  float b = texelFetch(u_gamut, ivec2(i + 1, 0), 0).r;
  return a + f * (b - a);
}

vec2 uvStarPrime(float x, float y) {
  float d = 0.31870728 * x + 2.1674369 * y + 0.29132055;
  float u = (-0.783941 * x + 0.27751298 * y + 0.15383658) / d;
  float v = (0.74527354 * x - 0.20537587 * y - 0.16547838) / d;
  float us = 1.3965623 * u / (abs(u) + 1.4921735);
  float vs = 1.4513954 * v / (abs(v) + 1.5248864);
  return vec2(-1.1249839 * us - 0.9804837 * vs, 1.8632331 * us + 1.9718531 * vs);
}

vec3 xydOfUvStarPrime(float u0, float v0) {
  float us = -5.0375224 * u0 - 2.5048563 * v0;
  float vs = 4.7600294 * u0 + 2.874013 * v0;
  float u = -1.4921735 * us / (abs(us) - 1.3965623);
  float v = -1.5248864 * vs / (abs(vs) - 1.4513954);
  float d = 0.94025474 * u + 1.0 * v - 0.025632597;
  return vec3(0.16717147 * u + 0.1412998 * v - 0.008015313, -0.15095909 * u - 0.15518506 * v - 0.008433124, d);
}

float expIf(bool ok, float e, float l) { return ok ? exp2_fast(e * l) : 0.0; }

vec3 colorBalance(vec3 px) {
  vec3 w = cbWeights(dot3(px, u_cbLuma));
  vec3 rgb = max(px, 0.0);
  vec3 xyz = mulv(u_cbXyzFromRgb, rgb);
  float sum = xyz.x + xyz.y + xyz.z;
  float inv = 1.0 / max(sum, TINY);
  float xs = xyz.x * inv;
  float ys = xyz.y * inv;
  float lum = (sum > 0.0 && xyz.y > 0.0) ? xyz.y : 0.0;

  vec2 uv = uvStarPrime(xs, ys);
  float m2 = uv.x * uv.x + uv.y * uv.y;
  float invM = 1.0 / max(sqrt(m2), TINY);
  float cosH = m2 > 0.0 ? uv.x * invM : 1.0;
  float sinH = m2 > 0.0 ? uv.y * invM : 0.0;
  float yHat = exp2_fast(0.63165135 * log2_fast(max(lum, TINY)));
  float l = 2.0988838 * yHat / (yHat + 1.1242677);
  float logC = u_cbLogK + C_L * log2_fast(max(l, TINY)) + C_M * log2_fast(max(m2, TINY));
  bool colourful = m2 > TINY;
  float c = expIf(colourful, 1.0, logC);
  float b = l * u_cbInvLWhite * (expIf(colourful, B_EXP, logC) + 1.0);

  float radius = sqrt(c * c + b * b);
  float invRadius = 1.0 / max(radius, TINY);
  float sinT = c * invRadius;
  float cosT = b * invRadius;
  float p = max(c, MIN_POSITIVE);
  float wv = sinT * c + cosT * b;
  float a = max(1.0 + dot3(u_cbSat, w), 0.0);
  float bri = max(1.0 + dot3(u_cbBri, w), 0.0);
  float maxA = sqrt(p * p + wv * wv) / p;
  a = softClip(a, 0.5 * maxA, maxA);
  float p2 = (a - 1.0) * p;
  float w2 = sqrt(max(p * p * (1.0 - a * a) + wv * wv, 0.0)) * bri;
  float cs = max(cosT * p2 + sinT * w2, 0.0);
  float bs = max(-sinT * p2 + cosT * w2, 0.0);

  float edge = gamutAt(atan2_fast(sinH, cosH));
  float logc = log2_fast(max(cs, TINY));
  float j = bs / (expIf(cs > TINY, B_EXP, logc) + 1.0);
  float logMax = u_cbLogK + C_L * log2_fast(max(j * u_cbLWhite, TINY)) + edge;
  float maxChroma = exp2_fast(logMax);
  float edgeB = j * (exp2_fast(B_EXP * logMax) + 1.0);
  float edgeS = edgeB > 0.0 ? maxChroma / max(edgeB, TINY) : 0.0;
  float s = bs > 0.0 ? cs / max(bs, TINY) : 0.0;
  if (s > 0.8 * edgeS) {
    cs = softClip(s, 0.8 * edgeS, edgeS) * bs;
    logc = log2_fast(max(cs, TINY));
    j = bs / (expIf(cs > TINY, B_EXP, logc) + 1.0);
  }

  float L = j * u_cbLWhite;
  float m = expIf(cs > TINY, 0.8322851, logc - u_cbLogK - C_L * log2_fast(max(L, TINY)));
  vec3 xyd = xydOfUvStarPrime(m * cosH, m * sinH);
  float t = 1.1242677 * L / (2.0988838 - L);
  float bigY = expIf(t > TINY, 1.5831519, log2_fast(max(t, TINY)));
  float k = bigY / xyd.y;
  bool ok = lum > 0.0 && L > 0.0 && xyd.y * xyd.z > 0.0;
  vec3 back = ok ? vec3(k * xyd.x, bigY, k * (xyd.z - xyd.x - xyd.y)) : vec3(0.0);
  return max(mulv(u_cbRgbFromXyz, back), 0.0);
}

// --- Filmic through its 3D table (FilmicStage::apply_u8, Lut3d::eval) ---

float fLum(vec3 p) { return p.x * u_fLuma.x + p.y * u_fLuma.y + p.z * u_fLuma.z; }

vec3 prepare(vec3 pix) {
  pix = vec3(
    isnan(pix.x) ? 0.0 : clamp(pix.x, -1e6, 1e6),
    isnan(pix.y) ? 0.0 : clamp(pix.y, -1e6, 1e6),
    isnan(pix.z) ? 0.0 : clamp(pix.z, -1e6, 1e6));
  float minRgb = min(min(pix.x, pix.y), pix.z);
  if (minRgb >= 0.0) return pix;
  float inputY = fLum(pix);
  float maxRgb = max3(pix);
  vec3 opponent = maxRgb - pix;
  float yCompensated = max3(opponent) - fLum(opponent) + inputY;
  vec3 shifted = pix + max(-minRgb, 0.0);
  float maxShifted = max3(shifted);
  vec3 opponentShifted = maxShifted - shifted;
  float yNew = fLum(shifted) + max3(opponentShifted) - fLum(opponentShifted);
  float ratio = (yNew > yCompensated && yNew > 1e-6) ? yCompensated / yNew : 1.0;
  return shifted * ratio;
}

vec3 node(ivec3 base, int dr, int dg, int db) {
  uvec3 v = texelFetch(u_filmic, ivec3(base.z + db, base.y + dg, base.x + dr), 0).rgb;
  return vec3(v) * (1.0 / 65535.0);
}

vec3 lut3d(vec3 rgb) {
  float last = float(u_lutSize - 1);
  vec3 coord = vec3(
    clamp((log2_fast(max(rgb.x, 1e-30)) - u_lutLo) * u_lutScale, 0.0, last),
    clamp((log2_fast(max(rgb.y, 1e-30)) - u_lutLo) * u_lutScale, 0.0, last),
    clamp((log2_fast(max(rgb.z, 1e-30)) - u_lutLo) * u_lutScale, 0.0, last));
  ivec3 base = min(ivec3(coord), ivec3(u_lutSize - 2));
  float fx = coord.x - float(base.x);
  float fy = coord.y - float(base.y);
  float fz = coord.z - float(base.z);
  vec3 c000 = node(base, 0, 0, 0);
  vec3 c111 = node(base, 1, 1, 1);
  vec3 p1; vec3 p2; float t1; float t2; float t3;
  if (fx >= fy) {
    if (fy >= fz) { p1 = node(base, 1, 0, 0); p2 = node(base, 1, 1, 0); t1 = fx; t2 = fy; t3 = fz; }
    else if (fx >= fz) { p1 = node(base, 1, 0, 0); p2 = node(base, 1, 0, 1); t1 = fx; t2 = fz; t3 = fy; }
    else { p1 = node(base, 0, 0, 1); p2 = node(base, 1, 0, 1); t1 = fz; t2 = fx; t3 = fy; }
  } else if (fz >= fy) { p1 = node(base, 0, 0, 1); p2 = node(base, 0, 1, 1); t1 = fz; t2 = fy; t3 = fx; }
  else if (fz >= fx) { p1 = node(base, 0, 1, 0); p2 = node(base, 0, 1, 1); t1 = fy; t2 = fz; t3 = fx; }
  else { p1 = node(base, 0, 1, 0); p2 = node(base, 1, 1, 0); t1 = fy; t2 = fx; t3 = fz; }
  return ((c000 + (p1 - c000) * t1) + (p2 - p1) * t2) + (c111 - p2) * t3;
}

void main() {
  vec3 c = texelFetch(u_spatial, ivec2(gl_FragCoord.xy), 0).rgb;
  c = (c - u_offset) * u_gain;
  if (u_cal) c = calibration(c);
  if (u_cb) c = colorBalance(c);
  vec3 f = prepare(c);
  if (max3(f) > u_lutMax) {
    // The CPU evaluates filmic exactly here: not in the spike.
    outColor = vec4(0.0);
    return;
  }
  vec3 e = lut3d(f);
  outColor = vec4(floor(e * 255.0 + 0.5) / 255.0, 1.0);
}
`;
