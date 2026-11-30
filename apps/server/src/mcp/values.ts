import { z } from 'zod';

/**
 * Comparing what an agent sent with what the recipe kept (`normalize`), and history
 * labels that fit: small helpers of the edit tools.
 */

/** The history route takes labels this long at most. */
export const MAX_LABEL = 200;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Where `kept` differs from `sent` (normalised objects come back with their keys in
 * their own order, which doesn't count): the first path and both values, or null if
 * they're the same.
 */
export function difference(
  sent: unknown,
  kept: unknown,
  path = '',
): { path: string; sent: unknown; kept: unknown } | null {
  if (Array.isArray(sent) && Array.isArray(kept)) {
    if (sent.length !== kept.length) return { path, sent, kept };
    for (let i = 0; i < sent.length; i++) {
      const d = difference(sent[i], kept[i], `${path}[${i}]`);
      if (d) return d;
    }
    return null;
  }
  if (isObject(sent) && isObject(kept)) {
    for (const key of new Set([...Object.keys(sent), ...Object.keys(kept)])) {
      const d = difference(sent[key], kept[key], path ? `${path}.${key}` : key);
      if (d) return d;
    }
    return null;
  }
  return Object.is(sent, kept) || sent === kept ? null : { path, sent, kept };
}

/** `label` with the agent's name after it, shortened (not the name) to fit `MAX_LABEL`. */
export function agentLabel(label: string, agent: string): string {
  const suffix = ` (${agent})`;
  const room = MAX_LABEL - suffix.length;
  return (label.length > room ? `${label.slice(0, room - 1).trimEnd()}…` : label) + suffix;
}

export interface Crop {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * A new crop (fractions of the uncropped frame, as the recipe stores it) from the
 * current one `c`, whose frame is `width × height` pixels: `rect` of that frame as the
 * agent sees it (or all of the photo with `reset`), then grown around its centre to
 * `aspect` (width / height) and fitted inside the photo, so what was framed stays in.
 */
export function cropTo(
  c: Crop,
  frame: { width: number; height: number },
  { rect, aspect, reset }: { rect?: [number, number, number, number]; aspect?: number; reset?: boolean },
): Crop {
  const [fw, fh] = [frame.width / c.width, frame.height / c.height];
  let r: Crop = reset ? { x: 0, y: 0, width: 1, height: 1 } : { ...c };
  if (rect && !reset)
    r = {
      x: c.x + rect[0] * c.width,
      y: c.y + rect[1] * c.height,
      width: (rect[2] - rect[0]) * c.width,
      height: (rect[3] - rect[1]) * c.height,
    };
  if (aspect) {
    let [w, h] = [r.width * fw, r.height * fh];
    const [cx, cy] = [(r.x + r.width / 2) * fw, (r.y + r.height / 2) * fh];
    if (w / h < aspect) w = h * aspect;
    else h = w / aspect;
    const k = Math.min(1, fw / w, fh / h);
    [w, h] = [w * k, h * k];
    r = {
      x: Math.min(Math.max(cx - w / 2, 0), fw - w) / fw,
      y: Math.min(Math.max(cy - h / 2, 0), fh - h) / fh,
      width: w / fw,
      height: h / fh,
    };
  }
  const round = (v: number) => Math.round(v * 1e4) / 1e4;
  const x = Math.max(0, r.x);
  const y = Math.max(0, r.y);
  return { x: round(x), y: round(y), width: round(Math.min(1 - x, r.width)), height: round(Math.min(1 - y, r.height)) };
}

/**
 * A JSON Schema of `schema`'s input, as the MCP SDK sends clients a tool's (it throws for
 * what JSON can't describe: dates, transforms of some kinds).
 */
export const inputJsonSchema = (schema: z.ZodType) =>
  (schema as unknown as { '~standard': { jsonSchema: { input: (o: object) => unknown } } })[
    '~standard'
  ].jsonSchema.input({
    target: 'draft-2020-12',
  });

/** A field's description, looking inside the wrappers (`.optional()`, `.partial()`) that don't keep it. */
function descriptionOf(field: z.ZodType): string | undefined {
  let at: unknown = field;
  for (let i = 0; i < 4 && at; i++) {
    const s = at as { description?: string; unwrap?: () => unknown };
    if (s.description) return s.description;
    at = typeof s.unwrap === 'function' ? s.unwrap() : undefined;
  }
  return undefined;
}

/**
 * A route schema's fields as a tool's input (agents give what the app's routes take): each
 * as it is when JSON Schema can describe it, else as text (null too if it takes null),
 * with its description. The route checks them again, so nothing is lost.
 */
export function agentFields(shape: Record<string, z.ZodType>): Record<string, z.ZodType> {
  return Object.fromEntries(
    Object.entries(shape).map(([key, field]) => {
      try {
        inputJsonSchema(field);
        return [key, field];
      } catch {
        const text = field.safeParse(null).success ? z.string().nullable() : z.string();
        return [key, (field.isOptional() ? text.optional() : text).describe(descriptionOf(field) ?? key)];
      }
    }),
  );
}
