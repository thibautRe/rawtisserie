// Spike (roadmap 2.8): times the point pass as a WebGL 2 shader against the wasm
// `PointRenderer` (what the pool runs) on the same spatial image, and compares their
// pixels. Data from `cargo run --release --example gpu_spike`. Driven by `run.mjs`.
import { FRAGMENT, VERTEX } from './point.glsl.js';

const f32 = (v) => new Float32Array(v.flat(Infinity));
const now = () => performance.now();

async function load(dir) {
  const get = async (name) => (await fetch(`${dir}/${name}`)).arrayBuffer();
  const [ops, spatial, cpu, exact, filmic] = await Promise.all([
    fetch(`${dir}/ops.json`).then((r) => r.json()),
    get('spatial.f32'),
    get('cpu.rgba'),
    get('exact.rgba'),
    get('filmic.u16'),
  ]);
  return {
    ops,
    spatial: new Float32Array(spatial),
    cpu: new Uint8Array(cpu),
    exact: new Uint8Array(exact),
    filmic: new Uint16Array(filmic),
  };
}

function program(gl) {
  const shader = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  };
  const p = gl.createProgram();
  gl.attachShader(p, shader(gl.VERTEX_SHADER, VERTEX));
  gl.attachShader(p, shader(gl.FRAGMENT_SHADER, FRAGMENT));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  return p;
}

function texture(gl, unit, target, upload) {
  const t = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(target, t);
  gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  upload();
  return t;
}

/** Uploads the tables and sets the uniforms of `ops` (see `ops::point::gpu`). */
function setUp(gl, p, ops, filmic) {
  const u = (name) => gl.getUniformLocation(p, name);
  gl.useProgram(p);
  gl.uniform1i(u('u_spatial'), 0);
  gl.uniform1i(u('u_weights'), 1);
  gl.uniform1i(u('u_gamut'), 2);
  gl.uniform1i(u('u_filmic'), 3);
  gl.uniform3fv(u('u_offset'), f32(ops.affine.offset));
  gl.uniform3fv(u('u_gain'), f32(ops.affine.gain));

  const cal = ops.calibration;
  gl.uniform1i(u('u_cal'), cal ? 1 : 0);
  if (cal) {
    gl.uniform1i(u('u_calClip'), cal.clip ? 1 : 0);
    gl.uniform1i(u('u_calLinear'), cal.compression === 1 ? 1 : 0);
    gl.uniform1i(u('u_calLC'), cal.lumaChroma ? 1 : 0);
    gl.uniform3fv(u('u_calToXyz'), f32(cal.toXyz));
    gl.uniform3fv(u('u_calToSpace'), f32(cal.toSpace));
    gl.uniform3fv(u('u_calFromSpace'), f32(cal.fromSpace));
    gl.uniform3fv(u('u_calRgbFromXyz'), f32(cal.rgbFromXyz));
    gl.uniform2fv(u('u_calWhiteUv'), f32(cal.whiteUv));
    if (cal.lumaChroma) {
      gl.uniform3fv(u('u_calSat'), f32(cal.lumaChroma[0]));
      gl.uniform3fv(u('u_calLight'), f32(cal.lumaChroma[1]));
    }
  }

  const cb = ops.colorBalance;
  gl.uniform1i(u('u_cb'), cb ? 1 : 0);
  if (cb) {
    const { shift, min, minKey, table } = cb.weights;
    gl.uniform1ui(u('u_cbShift'), shift);
    gl.uniform1ui(u('u_cbMinKey'), minKey);
    gl.uniform1f(u('u_cbMin'), min);
    gl.uniform1i(u('u_cbLen'), table.length);
    gl.uniform3fv(u('u_cbLuma'), f32(cb.luma));
    gl.uniform3fv(u('u_cbSat'), f32(cb.saturation));
    gl.uniform3fv(u('u_cbBri'), f32(cb.brilliance));
    gl.uniform3fv(u('u_cbXyzFromRgb'), f32(cb.xyzFromRgb));
    gl.uniform3fv(u('u_cbRgbFromXyz'), f32(cb.rgbFromXyz));
    gl.uniform1f(u('u_cbLWhite'), cb.lWhite);
    gl.uniform1f(u('u_cbInvLWhite'), Math.fround(1 / Math.fround(cb.lWhite)));
    gl.uniform1f(u('u_cbLogK'), cb.logK);
    const rows = Math.ceil(table.length / 1024);
    const weights = new Float32Array(1024 * rows * 3);
    weights.set(f32(table));
    texture(gl, 1, gl.TEXTURE_2D, () =>
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB32F, 1024, rows, 0, gl.RGB, gl.FLOAT, weights),
    );
    texture(gl, 2, gl.TEXTURE_2D, () =>
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, cb.gamut.length, 1, 0, gl.RED, gl.FLOAT, f32(cb.gamut)),
    );
  }

  const { luma, lut, lutMax } = ops.filmic;
  gl.uniform3fv(u('u_fLuma'), f32(luma));
  gl.uniform1i(u('u_lutSize'), lut.size);
  gl.uniform1f(u('u_lutLo'), lut.lo);
  gl.uniform1f(u('u_lutScale'), lut.scale);
  gl.uniform1f(u('u_lutMax'), lutMax);
  const n = lut.size;
  const t = now();
  texture(gl, 3, gl.TEXTURE_3D, () =>
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB16UI, n, n, n, 0, gl.RGB_INTEGER, gl.UNSIGNED_SHORT, filmic),
  );
  gl.finish();
  return { filmicUploadMs: now() - t, gain: u('u_gain') };
}

/** Per pixel, the largest channel difference: a histogram, and pixels the shader skipped. */
function compare(gpu, cpu) {
  const hist = new Array(256).fill(0);
  let skipped = 0;
  for (let i = 0; i < gpu.length; i += 4) {
    if (gpu[i + 3] === 0) {
      skipped++;
      continue;
    }
    const d = Math.max(Math.abs(gpu[i] - cpu[i]), Math.abs(gpu[i + 1] - cpu[i + 1]), Math.abs(gpu[i + 2] - cpu[i + 2]));
    hist[d]++;
  }
  const max = hist.findLastIndex((c) => c > 0);
  const total = gpu.length / 4 - skipped;
  return {
    pixels: total,
    skipped,
    max,
    identical: hist[0] / total,
    within1: (hist[0] + hist[1]) / total,
    hist: hist.slice(0, max + 1),
  };
}

export async function run(dir, wasmUrl, { frames = 30, wasmFrames = 3 } = {}) {
  const data = await load(dir);
  const { width, height } = data.ops;
  const out = { width, height, nativeCpuMs: data.ops.cpuMs };

  const canvas = new OffscreenCanvas(1, 1);
  const gl = canvas.getContext('webgl2', { antialias: false });
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.pixelStorei(gl.PACK_ALIGNMENT, 1);
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  out.renderer = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);

  let t = now();
  const p = program(gl);
  out.compileMs = now() - t;
  const { filmicUploadMs, gain } = setUp(gl, p, data.ops, data.filmic);
  out.filmicUploadMs = filmicUploadMs;

  // The spatial image, as the pool's strips are (re-sent when the spatial cache changes).
  t = now();
  texture(gl, 0, gl.TEXTURE_2D, () =>
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB32F, width, height, 0, gl.RGB, gl.FLOAT, data.spatial),
  );
  gl.finish();
  out.spatialUploadMs = now() - t;

  const target = gl.createTexture();
  gl.activeTexture(gl.TEXTURE4);
  gl.bindTexture(gl.TEXTURE_2D, target);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height);
  const fb = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0);
  const quad = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const pos = gl.getAttribLocation(p, 'a_pos');
  gl.enableVertexAttribArray(pos);
  gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 0, 0);
  gl.viewport(0, 0, width, height);

  const one = new Uint8Array(4);
  const draw = () => {
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, one); // waits for the frame
  };
  draw();
  // A slider drag: a new exposure each frame, each frame waited for.
  const g0 = data.ops.affine.gain[0];
  const times = [];
  for (let i = 0; i < frames; i++) {
    gl.uniform3fv(gain, f32([g0 * (1 + i / 100), g0 * (1 + i / 100), g0 * (1 + i / 100)]));
    t = now();
    draw();
    times.push(now() - t);
  }
  times.sort((a, b) => a - b);
  out.gpuFrameMs = { median: times[times.length >> 1], min: times[0], max: times.at(-1) };

  gl.uniform3fv(gain, f32(data.ops.affine.gain));
  draw();
  const pixels = new Uint8Array(width * height * 4);
  t = now();
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  out.readbackMs = now() - t;
  out.vsCpu = compare(pixels, data.cpu);
  out.vsExact = compare(pixels, data.exact);
  // What the CPU's own table path is off exactly by, for scale.
  out.cpuTableVsExact = compare(
    Uint8Array.from(data.cpu, (v, i) => ((i & 3) === 3 ? 255 : v)),
    data.exact,
  );

  // The wasm point pass on one thread, as one worker of the pool runs it.
  if (wasmFrames > 0) {
    const wasm = await import(wasmUrl);
    await wasm.default();
    const asShot = data.ops.asShot ? new Float32Array(data.ops.asShot) : new Float32Array();
    const renderer = new wasm.PointRenderer(width, height, data.spatial, asShot, '[]', new Float32Array());
    const recipe = JSON.stringify(data.ops.recipe);
    // Filmic's table is built on the third render of the same settings (`filmic_stage`).
    for (let i = 0; i < 3; i++) renderer.render(recipe).free();
    const wasmTimes = [];
    let last;
    for (let i = 0; i < wasmFrames; i++) {
      t = now();
      const img = renderer.render(recipe);
      wasmTimes.push(now() - t);
      last?.free();
      last = img;
    }
    const wasmPixels = last.takeData();
    last.free();
    renderer.free();
    out.wasmFrameMs = Math.min(...wasmTimes);
    out.wasmVsCpu = compare(
      Uint8Array.from(wasmPixels, (v, i) => ((i & 3) === 3 ? 255 : v)),
      data.cpu,
    );
  }
  return out;
}
