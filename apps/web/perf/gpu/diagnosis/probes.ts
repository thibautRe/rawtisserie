/**
 * What the diagnosis runs of a point pass's shader (`src/develop/gpu/shader.ts`), made from
 * its source: probes, each showing one intermediate value, and variants, each writing one
 * construct drivers get wrong another way.
 */

export interface Probe {
  /** The function and the statement whose value it shows. */
  label: string;
  source: string;
}

const TYPES = 'float|int|uint|bool|ivec2|ivec3|vec2|vec3|vec4';
const FUNCTION = new RegExp(`^(void|${TYPES}) (\\w+)\\((.*)\\)\\s*\\{(.*)$`);
const ASSIGNMENT = new RegExp(`^\\s*(?:(?:${TYPES})\\s+)?([A-Za-z_]\\w*)(?:\\.\\w+|\\[\\w+\\])?\\s*[-+*/]?=(?!=)`);

/** `value` of `type`, as three floats that a float target holds exactly. */
function shown(type: string, value: string): string {
  switch (type) {
    case 'vec3':
      return value;
    case 'vec2':
      return `vec3(${value}, 0.0)`;
    case 'vec4':
      // Hue as (cos, sin) in the last two.
      return `vec3(${value}.xy, ${value}.z + 2.0 * ${value}.w)`;
    case 'ivec2':
      return `vec3(vec2(${value}), 0.0)`;
    case 'ivec3':
      return `vec3(${value})`;
    case 'uint':
      return `vec3(float(${value} & 0xffffu), float(${value} >> 16), 0.0)`;
    default:
      return `vec3(float(${value}), 0.0, 0.0)`;
  }
}

/** A probe never reached holds this. */
export const UNREACHED = -12345;

/**
 * One program per statement of `source` that gives a value: `rgb` of the target is that
 * value (as of its last run for the pixel), `a` the frame's colour (`finalLevels`), which
 * keeps the rest of the shader from being optimised away, and tells whether the program
 * is still wrong with the probe in.
 */
export function probes(source: string): Probe[] {
  const lines = source.split('\n');
  const found: Probe[] = [];
  const add = (label: string, from: number, to: number, replaced: string) => {
    const text = [...lines.slice(0, from), replaced, ...lines.slice(to + 1)].join('\n');
    found.push({ label: label.replace(/\s+/g, ' ').trim(), source: withProbe(text) });
  };
  let i = 0;
  while (i < lines.length) {
    const fn = FUNCTION.exec(lines[i]!);
    if (!fn) {
      i++;
      continue;
    }
    const [, returns, name, params, rest] = fn as unknown as [string, string, string, string, string];
    let end = i;
    if (!rest.trimEnd().endsWith('}')) while (lines[end] !== '}') end++;
    const types = new Map<string, string>();
    const text = `${params}, ${lines.slice(i + 1, end).join('\n')}`;
    for (const m of text.matchAll(new RegExp(`\\b(${TYPES}) (\\w+)(?=\\s*[;=,]|$)`, 'g'))) types.set(m[2]!, m[1]!);
    for (let at = i; at <= end; at++) {
      let last = at;
      const starts = ASSIGNMENT.exec(lines[at]!);
      const isReturn = /\breturn\b/.test(lines[at]!) && returns !== 'void';
      if (!(starts && at > i) && !isReturn) continue;
      while (!/;[\s}]*$/.test(lines[last]!) && last < end) last++;
      const statement = lines.slice(at, last + 1).join('\n');
      if (isReturn) {
        const shows = `{ ${returns} r_ = $1; probe_ = ${shown(returns, 'r_')}; return r_; }`;
        add(`${name}: ${statement}`, at, last, statement.replace(/\breturn\s+([^;]+);/g, shows));
      } else {
        const type = types.get(starts![1]!);
        if (type) add(`${name}: ${statement}`, at, last, `${statement}\n probe_ = ${shown(type, starts![1]!)};`);
      }
      at = last;
    }
    i = end + 1;
  }
  return found;
}

const withProbe = (source: string) =>
  source.replace('out vec4 outColor;', `out vec4 outColor;\nvec3 probe_ = vec3(${UNREACHED}.0);`).replace(
    'outColor = o_output(c);',
    `vec4 final_ = o_output(c);
  vec3 levels_ = floor(final_.rgb * 255.0 + 0.5);
  outColor = vec4(probe_, levels_.r + 256.0 * levels_.g + 65536.0 * levels_.b);`,
  );

/** The frame's levels, from a probe's `a`. */
export const finalLevels = (a: number) => [a % 256, Math.floor(a / 256) % 256, Math.floor(a / 65536)] as const;

export interface Variant {
  name: string;
  change?: (source: string) => string;
  /** Float textures as RGBA rather than RGB. */
  rgba?: boolean;
}

/** `from` by `to` in `source`; it must be there, or the variant tests nothing. */
function swap(source: string, from: string, to: string): string {
  if (!source.includes(from)) throw new Error(`not in the shader any more: ${from}`);
  return source.replaceAll(from, to);
}

const exp2 = (s: string) => swap(s, 'poly * uintBitsToFloat(uint(int(i) + 127) << 23)', 'poly * exp2(i)');
const log2 = (s: string) =>
  swap(
    swap(s, 'float e = float(int((bits >> 23) & 0xffu) - 127);', 'float e = floor(log2(x));'),
    'float m = uintBitsToFloat((bits & 0x007fffffu) | 0x3f800000u) - 1.0;',
    'float m = x / exp2(e) - 1.0;',
  );
/** Matrices as three vectors, not as an array handed to a function. */
const matrices = (s: string) =>
  swap(
    s,
    'float dot3(vec3 a, vec3 b)',
    `vec3 mulv3(vec3 a, vec3 b, vec3 c, vec3 v) {
  return vec3(a.x * v.x + a.y * v.y + a.z * v.z, b.x * v.x + b.y * v.y + b.z * v.z, c.x * v.x + c.y * v.y + c.z * v.z);
}
#define mulv(m, v) mulv3(m[0], m[1], m[2], v)
float dot3(vec3 a, vec3 b)`,
  );
const indexing = (s: string) =>
  swap(
    swap(
      swap(s, ' - w[i];', ' - pick(w, i);'),
      'lg[i] = ok ? r * c[i] * exp2_fast(e) : lin[i];',
      `float q = ok ? r * pick(c, i) * exp2_fast(e) : pick(lin, i);
    if (i == 0) lg.x = q; else if (i == 1) lg.y = q; else lg.z = q;`,
    ),
    '// log_mix.rs: mix.',
    'float pick(vec3 v, int i) { return i == 0 ? v.x : i == 1 ? v.y : v.z; }',
  );
const rows = (s: string) =>
  swap(s, 'return ivec2(i % 1024, i / 1024);', 'return ivec2(int(uint(i) & 1023u), int(uint(i) >> 10));');
const index = (s: string) =>
  swap(s, 'return min(int(key), len - 1);', 'return int(key < uint(len) ? key : uint(len - 1));');
const nan = (s: string) => s.replace(/isnan\(pix\.\w\) \? 0\.0 : /g, '');

/** Each gives the same picture on a GPU that's right: one that cures it names the fault. */
export const VARIANTS: Variant[] = [
  { name: 'as it is' },
  { name: 'exp2_fast without bits', change: exp2 },
  { name: 'log2_fast without bits', change: log2 },
  { name: 'matrices as vectors, not arrays', change: matrices },
  { name: 'no vector indexed by a loop', change: indexing },
  { name: 'table rows by bits, not % and /', change: rows },
  { name: 'table index compared unsigned', change: index },
  { name: 'no isnan', change: nan },
  { name: 'RGBA float textures', rgba: true },
  {
    name: 'all of them',
    rgba: true,
    change: (s) => [exp2, log2, matrices, indexing, rows, index, nan].reduce((t, f) => f(t), s),
  },
];

/** Small things on their own: an expression of `x` (the pixel), three floats. */
export const BASICS: [string, string][] = [
  ['the image, RGB32F', 'x'],
  ['a uniform array', 'vec3(b_m[0].x, b_m[1].y, b_m[2].z)'],
  ['a uniform array indexed by the pixel', 'b_m[int(gl_FragCoord.x) % 3]'],
  ['mulv', 'mulv(b_m, x)'],
  ['floatBitsToUint', 'vec3(float(floatBitsToUint(x.x) & 0xffffu), float(floatBitsToUint(x.x) >> 16), 0.0)'],
  ['the exponent', 'vec3(float(int((floatBitsToUint(x.x) >> 23) & 0xffu) - 127), 0.0, 0.0)'],
  ['the mantissa', 'vec3(uintBitsToFloat((floatBitsToUint(x.x) & 0x007fffffu) | 0x3f800000u), 0.0, 0.0)'],
  ['uintBitsToFloat of a power of two', 'vec3(uintBitsToFloat(uint(int(gl_FragCoord.x) - 32 + 127) << 23))'],
  ['log2_fast', 'vec3(log2_fast(x.x), log2_fast(x.y), log2_fast(x.z))'],
  ['exp2_fast', 'vec3(exp2_fast(x.x), exp2_fast(-x.y), exp2_fast(8.0 * x.z - 9.0))'],
  ['bitsIndex', 'vec3(float(bitsIndex(x.x, 0.001, 15u, 29000u, 5000)), 0.0, 0.0)'],
  ['rowAt', 'vec3(vec2(rowAt(int(gl_FragCoord.x) * 977 + int(gl_FragCoord.y))), 0.0)'],
  ['a 1D table, R32F', 'vec3(texelFetch(u_f32, rowAt(int(gl_FragCoord.x) * 31), 0).r)'],
  ['a 1D table, RGB32F', 'texelFetch(u_rgb, rowAt(int(gl_FragCoord.x) * 31), 0).rgb'],
  ['a 3D table, RGB16UI', 'vec3(texelFetch(b_t, ivec3(gl_FragCoord.xy, 5) % 9, 0).rgb)'],
  ['a 3D table, RGB32F', 'texelFetch(b_f, ivec3(gl_FragCoord.xy, 5) % 9, 0).rgb'],
  ['logMix', 'logMix(b_m, x, 1.0, vec3(0.26, 0.68, 0.06))'],
  ['isnan', 'vec3(isnan(b_zero / b_zero) ? 1.0 : 0.0, isnan(x.x) ? 1.0 : 0.0, 0.0)'],
];

/** `expression`'s program, on the point pass's own helpers (the `header` of its source). */
export function basicSource(header: string, expression: string): string {
  return `${header}
uniform vec3 b_m[3];
uniform float b_zero;
uniform usampler3D b_t;
uniform sampler3D b_f;
void main() {
  vec3 x = texelFetch(u_spatial, ivec2(gl_FragCoord.xy), 0).rgb;
  // Read by every one, so that none is left without its samplers.
  float all = float(texelFetch(b_t, ivec3(0), 0).r) + texelFetch(b_f, ivec3(0), 0).r + b_m[0].x + b_zero
    + texelFetch(u_f32, ivec2(0), 0).r + texelFetch(u_rgb, ivec2(0), 0).r;
  outColor = vec4(${expression}, all);
}
`;
}
