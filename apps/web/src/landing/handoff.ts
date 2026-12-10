/**
 * From the landing page to the app: its showcase photos are versions in a share of
 * rawtisserie.com's library (`SHOWCASE`), opened in the developer, and the demo hands
 * its settings over to the same version (`?demo=`), and a file picked there to the public
 * developer (`takePickedFile`).
 *
 * The demo's settings travel in the address rather than in memory, so they survive a
 * reload and reach rawtisserie.com from another origin (a development server). They are
 * the modules the demo changes (`DEMO_KINDS`, geometry included: the demo frames each
 * photo as its version is), each as what differs from its defaults. The developer applies
 * them to the version's first history entry, the recipe it was imported with: the demo
 * started from the same one, made from a binned DNG of it (`samples.ts`), so whatever
 * depends on the file itself (lens, the size of spatial parameters) comes from the RAW.
 */
import {
  type EditParams,
  type ModuleInstance,
  type ModuleKind,
  type ModuleParams,
  defaultModuleParams,
  normalizeEditParams,
  updateInstance,
} from '@rawtisserie/pipeline';

/** Where the showcase photos are: a link to a share of rawtisserie.com's library, which gives the originals. */
export const SHOWCASE = {
  origin: 'https://rawtisserie.com',
  share: '3XOygjfmlyi00zHCYwYWHnnlaA-jiEgOLidUPcLaN60',
} as const;

/** The modules the demo's controls (and its framing) change: the ones it hands over. */
export const DEMO_KINDS = ['geometry', 'exposure', 'colorCalibration', 'colorBalance', 'filmic'] as const;
type DemoKind = (typeof DEMO_KINDS)[number];

/** The history entry the demo's settings make in the developer. */
export const DEMO_LABEL = 'From the landing page’s demo';

/** The demo's settings for a version: each module's parameters that differ from their defaults. */
export interface DemoHandoff {
  version: string;
  modules: Partial<Record<DemoKind, Record<string, unknown>>>;
}

const PARAM = 'demo';

/** The address of `version` in the developer, through the showcase's share, with `search` (`demoSearch`). */
export function showcasePath(version: string, search = ''): string {
  return `/shared/${SHOWCASE.share}/versions/${version}/develop${search}`;
}

/**
 * How to reach the showcase from this page: inside the app when it is rawtisserie.com,
 * else by its full address (the share is there only).
 */
export function showcaseHref(path: string): { to: string } | { href: string } {
  return typeof window !== 'undefined' && window.location.origin === SHOWCASE.origin
    ? { to: path }
    : { href: SHOWCASE.origin + path };
}

/** The search (`?demo=…`) that hands `recipe`'s demo modules to `version`'s developer. */
export function demoSearch(version: string, recipe: EditParams): string {
  const modules: DemoHandoff['modules'] = {};
  for (const kind of DEMO_KINDS) {
    const params = recipe.modules.find((m) => m.kind === kind && m.enabled)?.params as
      Record<string, unknown> | undefined;
    if (!params) continue;
    const defaults = defaultModuleParams[kind] as unknown as Record<string, unknown>;
    modules[kind] = Object.fromEntries(
      Object.entries(params).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(defaults[key])),
    );
  }
  const handoff: DemoHandoff = { version, modules };
  return `?${PARAM}=${toBase64Url(JSON.stringify(handoff))}`;
}

/** The demo's settings in `search`, if they are for `version` (anything else: none). */
export function readDemo(search: string, version: string): DemoHandoff | null {
  const text = new URLSearchParams(search).get(PARAM);
  if (!text) return null;
  try {
    const parsed = JSON.parse(fromBase64Url(text)) as unknown;
    if (!isObject(parsed) || parsed.version !== version || !isObject(parsed.modules)) return null;
    const modules: DemoHandoff['modules'] = {};
    for (const kind of DEMO_KINDS) {
      const params = parsed.modules[kind];
      if (isObject(params)) modules[kind] = params;
    }
    return { version, modules };
  } catch {
    return null;
  }
}

/**
 * `base` with the demo's modules: each replaced by the demo's (its defaults and what the
 * demo changed), switched on, its mask and label kept. Normalised, as any recipe read.
 */
export function withDemo(base: EditParams, demo: DemoHandoff): EditParams {
  let recipe = base;
  for (const kind of DEMO_KINDS) {
    const changed = demo.modules[kind];
    if (!changed) continue;
    const params = { ...defaultModuleParams[kind], ...changed } as ModuleParams[typeof kind];
    // Its first instance (the one the demo changed), all its parameters the demo's.
    const existing = recipe.modules.find((m) => m.kind === kind) as ModuleInstance | undefined;
    recipe = existing
      ? {
          ...recipe,
          modules: recipe.modules.map((m) =>
            m === existing ? ({ ...m, enabled: true, params } as ModuleInstance) : m,
          ),
        }
      : updateInstance(recipe, kind as ModuleKind, kind, { enabled: true, params });
  }
  return normalizeEditParams(recipe);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toBase64Url(text: string): string {
  let binary = '';
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text: string): string {
  const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  return new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
}

/** A file picked on the landing page, for the public developer to open (`/develop`). */
let pickedFile: File | null = null;

/** Hand `file` to the public developer, which `takePickedFile`s it as it opens. */
export function pickFile(file: File) {
  pickedFile = file;
}

/** The file picked on the landing page, once: null if none. */
export function takePickedFile(): File | null {
  const file = pickedFile;
  pickedFile = null;
  return file;
}

/** Where the public developer opens a demo sample: a link, so it can open in another tab. */
export function samplePath(id: string): string {
  return `/develop?sample=${encodeURIComponent(id)}`;
}
