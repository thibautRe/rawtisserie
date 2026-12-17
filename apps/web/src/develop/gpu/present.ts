/**
 * The last draws of a GPU frame (roadmap 2.8): the finished frame into the context's own
 * canvas, with the clipping overlays, for `transferToImageBitmap` (no read back to the
 * CPU), and the scope's samples, small enough to read back.
 */

/** `clipping::gpu_json`: what `paint_region` paints, from the same thresholds. */
export interface ClippingParts {
  display: {
    /** 0 any channel, 1 luminance, 2 saturation. */
    mode: number;
    /** 8-bit levels from which a channel is over (256: none), up to which it's under (-1: none). */
    over: number;
    under: number;
    upper: number;
    lower: number;
    luma: [number, number, number];
    /** 8-bit level → display-linear. */
    linear: number[];
  } | null;
  /** Whether sensor clipping is painted (its mask: `Developer.sensorClipPlane`). */
  sensor: boolean;
  /** Stripes' width in output pixels; 0: solid. */
  stripes: number;
  /** Where the image is in the whole render, and how high that is. */
  x0: number;
  y0: number;
  frameWidth: number;
  frameHeight: number;
  over: [number, number, number];
  under: [number, number, number];
  sensorColor: [number, number, number];
}

/** Diagonals to a row of `stripeTable`'s texture. */
export const STRIPE_ROW = 1024;

// clipping.rs: paint_region (paint_display, paint_sensor, on_stripe), on the frame's
// 8-bit levels, flipped into the canvas (its first row is the image's last).
export const PRESENT = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D p_source;
uniform sampler2D p_sensor;
// On a stripe or not, by diagonal (stripeTable), STRIPE_ROW to a row.
uniform sampler2D p_stripeTable;
uniform int p_height;
uniform bool p_display;
uniform int p_mode;
uniform int p_over;
uniform int p_under;
uniform float p_upper;
uniform float p_lower;
uniform vec3 p_luma;
uniform float p_linear[256];
uniform bool p_sensorOn;
uniform float p_stripes;
uniform int p_x0;
uniform int p_y0;
uniform int p_frameHeight;
uniform vec3 p_overColor;
uniform vec3 p_underColor;
uniform vec3 p_sensorColor;
out vec4 outColor;

bool onStripe(int x, int y, bool rising) {
  if (p_stripes <= 0.0) return true;
  int fx = p_x0 + x;
  int fy = p_y0 + y;
  int d = rising ? fx + (p_frameHeight - fy) : fx + fy;
  return texelFetch(p_stripeTable, ivec2(d % ${STRIPE_ROW}, d / ${STRIPE_ROW}), 0).r > 0.0;
}

void main() {
  int x = int(gl_FragCoord.x);
  int y = p_height - 1 - int(gl_FragCoord.y);
  vec3 px = round(texelFetch(p_source, ivec2(x, y), 0).rgb * 255.0);
  if (p_display) {
    ivec3 v = ivec3(px);
    bool over = v.r >= p_over || v.g >= p_over || v.b >= p_over;
    bool under = v.r <= p_under || v.g <= p_under || v.b <= p_under;
    if (over || under) {
      vec3 clipped = over ? p_overColor : p_underColor;
      bool paint = p_mode == 0;
      vec3 color = clipped;
      if (p_mode != 0) {
        float l = (p_linear[v.r] * p_luma.x + p_linear[v.g] * p_luma.y) + p_linear[v.b] * p_luma.z;
        if (p_mode == 1) {
          paint = l >= p_upper || l < p_lower;
          color = l >= p_upper ? p_overColor : p_underColor;
        } else {
          paint = l < p_upper && l >= p_lower;
        }
      }
      if (paint && onStripe(x, y, false)) px = color;
    }
  }
  if (p_sensorOn && texelFetch(p_sensor, ivec2(x, y), 0).r > 0.0 && onStripe(x, y, true)) px = p_sensorColor;
  outColor = vec4(px / 255.0, 1.0);
}
`;

// Every `step`-th pixel of the frame both ways: what the scopes read (scopes.ts sampleStep).
export const SAMPLES = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D s_source;
uniform int s_step;
out vec4 outColor;

void main() {
  outColor = texelFetch(s_source, ivec2(gl_FragCoord.xy) * s_step, 0);
}
`;

/**
 * Whether each diagonal of the whole render is on a stripe (clipping.rs `on_stripe`):
 * looked up rather than divided, as GPUs divide less exactly than Rust (Metal moved
 * fractional stripes' edges). In doubles rounded to f32, as exactly as Rust's f32.
 */
export function stripeTable(c: ClippingParts): Uint8Array {
  const length = c.frameWidth + c.frameHeight + 1;
  const table = new Uint8Array(Math.ceil(length / STRIPE_ROW) * STRIPE_ROW);
  const stripes = Math.fround(c.stripes);
  for (let d = 0; d < length; d++) {
    if (Math.trunc(Math.fround(Math.fround(d + 0.5) / stripes)) % 2 === 0) table[d] = 255;
  }
  return table;
}

export function bindPresent(
  gl: WebGL2RenderingContext,
  uniform: (name: string) => WebGLUniformLocation | null,
  c: ClippingParts | null,
  height: number,
) {
  gl.uniform1i(uniform('p_height'), height);
  gl.uniform1i(uniform('p_display'), Number(!!c?.display));
  gl.uniform1i(uniform('p_sensorOn'), Number(!!c?.sensor));
  if (!c) return;
  gl.uniform1f(uniform('p_stripes'), c.stripes);
  gl.uniform1i(uniform('p_x0'), c.x0);
  gl.uniform1i(uniform('p_y0'), c.y0);
  gl.uniform1i(uniform('p_frameHeight'), c.frameHeight);
  gl.uniform3fv(uniform('p_overColor'), c.over);
  gl.uniform3fv(uniform('p_underColor'), c.under);
  gl.uniform3fv(uniform('p_sensorColor'), c.sensorColor);
  const d = c.display;
  if (!d) return;
  gl.uniform1i(uniform('p_mode'), d.mode);
  gl.uniform1i(uniform('p_over'), d.over);
  gl.uniform1i(uniform('p_under'), d.under);
  gl.uniform1f(uniform('p_upper'), d.upper);
  gl.uniform1f(uniform('p_lower'), d.lower);
  gl.uniform3fv(uniform('p_luma'), d.luma);
  gl.uniform1fv(uniform('p_linear'), d.linear);
}
