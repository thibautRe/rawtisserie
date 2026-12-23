/** `Reference` as text the page carries: JSON whose arrays are base64, gzipped, in base64. */
import type { Reference } from './run.ts';

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(s);
}

const fromBase64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

const through = async (bytes: Uint8Array, stream: CompressionStream | DecompressionStream) =>
  new Uint8Array(await new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(stream)).arrayBuffer());

export async function encode(r: Reference): Promise<string> {
  const json = JSON.stringify(r, (_, v: unknown) =>
    v instanceof Float32Array
      ? { f32: toBase64(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)) }
      : v instanceof Uint8Array
        ? { u8: toBase64(v) }
        : v,
  );
  return toBase64(await through(new TextEncoder().encode(json), new CompressionStream('gzip')));
}

export async function decode(text: string): Promise<Reference> {
  const json = new TextDecoder().decode(await through(fromBase64(text), new DecompressionStream('gzip')));
  return JSON.parse(json, (_, v: unknown) => {
    if (!v || typeof v !== 'object') return v;
    if ('f32' in v) return new Float32Array(fromBase64(v.f32 as string).buffer);
    if ('u8' in v) return fromBase64(v.u8 as string);
    return v;
  }) as Reference;
}
