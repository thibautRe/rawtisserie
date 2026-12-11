/**
 * Creative LUTs (the `lut` module): the built-in ones, and the shape of a user's.
 *
 * A LUT is identified by the SHA-256 of its canonical form (`Clut::id` in Rust), which
 * recipes refer to. Built-in and uploaded LUTs share those ids: a user who uploaded a
 * LUT that later becomes built-in keeps theirs, under the same id.
 */

export interface BuiltinLut {
  id: string;
  name: string;
  /** What it does, in a few words. */
  description: string;
  /** Who made it, for the credits. */
  credit: string;
  /** No longer offered; kept for the recipes that use it. */
  retired?: boolean;
}

const RAWTHERAPEE_FILM =
  'RawTherapee Film Simulation Collection by Pat David, Pavlov Dmitry and Michael Ezra (CC BY-SA 4.0)';

/** The LUTs that ship with the app, in `packages/pipeline/luts/` (see its README). */
export const BUILTIN_LUTS: readonly BuiltinLut[] = [
  // Colour only: their tone curves taken out (`examples/lut_tone_free.rs`), so that
  // contrast stays filmic's and the tones'.
  {
    id: '4d39476280268f3fad4722247aa9b1852d37f28a14f3d1ca173ba4968f26843a',
    name: 'Vivid',
    description: 'Saturated, every colour boosted',
    credit: RAWTHERAPEE_FILM,
  },
  {
    id: '65c56c6e51434122030378fdf34f6c2f702f41d284a06513dcefc2dd556eda1b',
    name: 'Sunlit',
    description: 'Warm yellows and greens',
    credit: RAWTHERAPEE_FILM,
  },
  {
    id: 'b4d6d578144c0276943f1422ca3043c1859994bae4143342515a1e9fc729c259',
    name: 'Deep Sky',
    description: 'Strong cyan-leaning blues and reds',
    credit: RAWTHERAPEE_FILM,
  },
  {
    id: '7847d9b5e3688f936369ec5dee46798648d618433a2999a5ee42c2818babb07f',
    name: 'Cool Slide',
    description: 'Clean and slightly cool, muted greens',
    credit: RAWTHERAPEE_FILM,
  },
  {
    id: '071200991407e92c06e8a82caadfe766db64f65d68cc9127bc35d37a36b5ecf2',
    name: 'Rich Slide',
    description: 'Rich reds and magentas',
    credit: RAWTHERAPEE_FILM,
  },
  // The first versions, with their stocks' contrast: kept for the recipes that use them.
  {
    id: 'c9807b260eb689d8b34bb770b0c91988d745f48e10f70700ba13aaa0336486d4',
    name: 'Vivid (with contrast)',
    description: 'Saturated and contrasty, every colour boosted',
    credit: RAWTHERAPEE_FILM,
    retired: true,
  },
  {
    id: '93adbf9487440b88cffb01d9be8fa7076e0fcef4ac48a7238acbc01cb7a1945b',
    name: 'Sunlit (with contrast)',
    description: 'Contrasty, with warm yellows and greens',
    credit: RAWTHERAPEE_FILM,
    retired: true,
  },
  {
    id: '615fe9507a39a58dbd6a7b44680d38b25f8ce4965f9c8d5713d3eabcf61abacd',
    name: 'Deep Sky (with contrast)',
    description: 'Strong cyan-leaning blues and reds',
    credit: RAWTHERAPEE_FILM,
    retired: true,
  },
  {
    id: '25ebaf427c7fbc693954d910a7e28e1a7c70976f5521d26cfd7c6f325d86307d',
    name: 'Cool Slide (with contrast)',
    description: 'Clean and slightly cool, muted greens',
    credit: RAWTHERAPEE_FILM,
    retired: true,
  },
  {
    id: '3b610da3a348a0d3d1b94427cfd6b04ec809e2baff6d793bdc3f5d2f10a57d3f',
    name: 'Rich Slide (with contrast)',
    description: 'Deep shadows, rich reds and magentas',
    credit: RAWTHERAPEE_FILM,
    retired: true,
  },
];

export const isBuiltinLut = (id: string): boolean => BUILTIN_LUTS.some((l) => l.id === id);

/** A LUT id: lowercase hex SHA-256. */
export const LUT_ID = /^[0-9a-f]{64}$/;

/** One of the user's LUTs, as the API returns it. */
export interface UserLut {
  /** Of the user's copy (rename, delete). */
  id: string;
  /** Of the table: what recipes refer to. */
  lutId: string;
  name: string;
  /** Nodes along each axis. */
  size: number;
  bitDepth: number;
  createdAt: string;
}

/** Longest name of a user's LUT. */
export const LUT_NAME_MAX = 200;
/** Largest packed LUT the server accepts (a 144³ 16-bit table packs to well under this). */
export const LUT_MAX_BYTES = 64 * 1024 * 1024;

/** `name`, or `name (2)`, `name (3)`…: the first not in `taken`, ignoring case (names that differ only by case are confusing). */
export function freeLutName(name: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map((n) => n.toLowerCase()));
  if (!used.has(name.toLowerCase())) return name;
  for (let n = 2; ; n++) if (!used.has(`${name} (${n})`.toLowerCase())) return `${name} (${n})`;
}
