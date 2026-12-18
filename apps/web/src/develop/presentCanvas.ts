/**
 * How the developer's frames get onto their canvases. Usually by handing the bitmap
 * over (`bitmaprenderer`): no copy, and the bitmap's colour space (Display P3 for a P3
 * render) goes with it.
 *
 * Firefox drops that colour space: a P3 bitmap, whether made by WebGL tagged
 * `display-p3` or from P3 `ImageData`, is shown as sRGB on a `bitmaprenderer` canvas
 * (Firefox 162, checked by eye on a P3 screen, 2026-12-18). A WebGL canvas of the page
 * tagged `display-p3` does show P3 there. So in Firefox each frame is uploaded to a
 * WebGL 2 canvas tagged with the frame's space and drawn into its drawing buffer: bytes
 * as they are, one upload and one draw per frame. No API says whether a browser keeps
 * a bitmap's space, hence a test of the browser here (`presentsWithWebgl`).
 */
import type { DisplaySpace } from './displaySpace.ts';

/** Forces the WebGL presenter in any browser (browser checks). */
const FORCE_KEY = 'developer.presentWithWebgl';

let presents: boolean | undefined;

/** Whether this browser can show a frame tagged P3 only through WebGL (Firefox, when it can). */
export function presentsWithWebgl(): boolean {
  if (presents === undefined) presents = (dropsBitmapSpace() || forced()) && canTagWebgl();
  return presents;
}

const dropsBitmapSpace = () => typeof navigator !== 'undefined' && /\bFirefox\//.test(navigator.userAgent);

function forced(): boolean {
  try {
    return localStorage.getItem(FORCE_KEY) === '1';
  } catch {
    return false;
  }
}

/** Whether WebGL 2 canvases can be tagged with a colour space (Firefox 132 on). */
function canTagWebgl(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl || !('drawingBufferColorSpace' in gl)) return false;
    gl.drawingBufferColorSpace = 'display-p3';
    const tagged = gl.drawingBufferColorSpace === 'display-p3';
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return tagged;
  } catch {
    return false;
  }
}

interface Presenter {
  gl: WebGL2RenderingContext;
  texture: WebGLTexture;
  width: number;
  height: number;
}

/** One triangle over the whole buffer, no vertex buffer needed. */
const VERTEX = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID & 1) << 2), float((gl_VertexID & 2) << 1)) - 1.0;
  gl_Position = vec4(p, 0.0, 1.0);
}`;

/** Each texel as it is; the texture's first row is the image's top, the buffer's its bottom. */
const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D u_image;
out vec4 color;
void main() {
  ivec2 size = textureSize(u_image, 0);
  ivec2 at = ivec2(gl_FragCoord.xy);
  color = texelFetch(u_image, ivec2(at.x, size.y - 1 - at.y), 0);
}`;

const presenters = new WeakMap<HTMLCanvasElement, Presenter>();

function compile(gl: WebGL2RenderingContext): WebGLProgram {
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, VERTEX],
    [gl.FRAGMENT_SHADER, FRAGMENT],
  ] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost())
    throw new Error(`Frame presenter: ${gl.getProgramInfoLog(program)}`);
  return program;
}

function presenter(c: HTMLCanvasElement): Presenter | null {
  const known = presenters.get(c);
  if (known) return known;
  // Kept after it's shown: the export dialog's preview draws the canvas.
  const gl = c.getContext('webgl2', {
    alpha: false,
    antialias: false,
    depth: false,
    premultipliedAlpha: false,
    preserveDrawingBuffer: true,
  });
  if (!gl || gl.isContextLost()) return null;
  // Made again on a restored context: what was made before is gone.
  if (!c.dataset.presenter) {
    c.dataset.presenter = 'webgl';
    c.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      presenters.delete(c);
    });
  }
  // The only program and texture of the context: bound once.
  gl.useProgram(compile(gl));
  // The bytes as they are: they're already encoded for the space the buffer is tagged with.
  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
  const p: Presenter = { gl, texture: gl.createTexture(), width: 0, height: 0 };
  presenters.set(c, p);
  return p;
}

/** `image` into `c` through WebGL, its drawing buffer tagged `space`; the bitmap is closed. */
function presentWithWebgl(c: HTMLCanvasElement, image: ImageBitmap, space: DisplaySpace) {
  const { width, height } = image;
  const p = presenter(c);
  if (!p) return image.close();
  const gl = p.gl;
  if (c.width !== width) c.width = width;
  if (c.height !== height) c.height = height;
  // Only when it changes: setting it makes a new drawing buffer.
  const tag = space === 'displayP3' ? 'display-p3' : 'srgb';
  if (gl.drawingBufferColorSpace !== tag) gl.drawingBufferColorSpace = tag;
  if (p.width !== width || p.height !== height) {
    // Storage is immutable: a texture per size.
    gl.deleteTexture(p.texture);
    p.texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, p.texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height);
    p.width = width;
    p.height = height;
  }
  gl.bindTexture(gl.TEXTURE_2D, p.texture);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, image);
  image.close();
  gl.viewport(0, 0, width, height);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}

/**
 * Shows a frame rendered for `space` in its canvas. The canvas takes its size, and the
 * main thread never touches the pixels (through WebGL, they stay on the GPU). One already
 * shown has no size left (effects can run twice in development).
 */
export function drawBitmap(c: HTMLCanvasElement | null, image: ImageBitmap, space: DisplaySpace) {
  if (!c || image.width === 0) return;
  if (presentsWithWebgl()) presentWithWebgl(c, image, space);
  else c.getContext('bitmaprenderer')!.transferFromImageBitmap(image);
}
