/**
 * Exports rendered on the server (roadmap M6, server exports; admins only): started from
 * the export dialog, run by the server whatever the page does, and followed here until
 * their files are ready. Those are then fetched, so that Save or Share hands them over at
 * once: a phone's share sheet (Save to Photos, a social network) only opens right on a tap.
 * The server keeps them a day; on another visit, the exports started in this browser and
 * not dismissed are shown again (not those of other browsers, nor agents').
 */
import { type ServerExport, type ServerExportCreated, type ServerExportRequest, type Target } from '@rawtisserie/api';
import type { ExportSettings } from '@rawtisserie/pipeline';
import { useSyncExternalStore } from 'react';
import { api } from '../api/client.ts';
import { toaster } from '../components/toaster.tsx';
import { saveBlob } from '../lib/download.ts';

/**
 * Exports started in this browser and not dismissed, by id. Dismissed ones stay on the
 * server until they expire.
 */
const MINE_KEY = 'serverExports.mine';
const POLL_MS = 2000;

export interface ShownExport {
  export: ServerExport;
  /** Its files, fetched once it's done (null until then, or if fetching failed). */
  files: File[] | null;
}

let shown: ShownExport[] = [];
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | undefined;
let loaded = false;

function update(next: ShownExport[]) {
  shown = next;
  for (const l of listeners) l();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** The server exports to show: running, or done and not dismissed. */
export function useServerExports(): ShownExport[] {
  return useSyncExternalStore(subscribe, () => shown);
}

function mine(): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(MINE_KEY) ?? '[]');
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

const keepMine = (ids: string[]) => localStorage.setItem(MINE_KEY, JSON.stringify(ids.slice(-100)));

const fileUrl = (id: string, position: number) => `/api/exports/${id}/files/${position}`;

/** Fetch an export's files made, for Save or Share. */
async function fetchFiles(e: ServerExport): Promise<File[] | null> {
  try {
    return await Promise.all(
      e.files
        .filter((f) => f.status === 'done')
        .map(async (f) => {
          const res = await fetch(fileUrl(e.id, f.position));
          if (!res.ok) throw new Error(`${f.name}: ${res.status}`);
          const blob = await res.blob();
          return new File([blob], f.name, { type: blob.type });
        }),
    );
  } catch {
    return null;
  }
}

/** Take in what the server says of an export: its files fetched once it's done. */
function take(e: ServerExport) {
  const known = shown.find((s) => s.export.id === e.id);
  const next: ShownExport = { export: e, files: known?.files ?? null };
  update(known ? shown.map((s) => (s === known ? next : s)) : [next, ...shown]);
  if (e.status !== 'running' && !next.files && e.files.some((f) => f.status === 'done'))
    void fetchFiles(e).then((files) => {
      const current = shown.find((s) => s.export.id === e.id);
      if (current && files) update(shown.map((s) => (s === current ? { ...s, files } : s)));
    });
}

/** Ask the server about the exports running until none is. */
function poll() {
  clearTimeout(timer);
  if (!shown.some((s) => s.export.status === 'running')) return;
  timer = setTimeout(async () => {
    for (const s of shown.filter((x) => x.export.status === 'running')) {
      try {
        take(await api.get<ServerExport>(`/api/exports/${s.export.id}`));
      } catch {
        // Gone (deleted elsewhere, expired), or the server is unreachable for now: tried again.
      }
    }
    poll();
  }, POLL_MS);
}

/** The exports started here, not dismissed and still on the server: once, for an admin. */
export async function loadServerExports() {
  if (loaded) return;
  loaded = true;
  const ids = mine();
  if (!ids.length) return;
  const all = await api.get<ServerExport[]>('/api/exports').catch(() => null);
  if (!all) return;
  const kept = all.filter((e) => ids.includes(e.id));
  // Those expired (or deleted) are forgotten.
  keepMine(ids.filter((id) => kept.some((e) => e.id === id)));
  for (const e of kept.toReversed()) take(e);
  poll();
}

/** Export `target` on the server with `settings`. */
export async function startServerExport(target: Target, settings: ExportSettings) {
  try {
    const made = await api.post<ServerExportCreated>('/api/exports', {
      target,
      settings,
    } satisfies ServerExportRequest);
    keepMine([...mine(), made.export.id]);
    take(made.export);
    poll();
  } catch (err) {
    toaster.create({
      type: 'error',
      title: 'Could not export on the server',
      description: err instanceof Error ? err.message : undefined,
    });
  }
}

export async function cancelServerExport(id: string) {
  take(await api.post<ServerExport>(`/api/exports/${id}/cancel`));
}

/** Hide an export here (its files stay on the server until it expires). */
export function dismissServerExport(id: string) {
  keepMine(mine().filter((x) => x !== id));
  update(shown.filter((s) => s.export.id !== id));
}

/** Whether this browser can hand files to the share sheet (phones, mostly). */
export const canShareFiles = (files: File[]) =>
  typeof navigator.canShare === 'function' && navigator.share !== undefined && navigator.canShare({ files });

/**
 * Hand an export's files over: the share sheet where there is one, downloads otherwise.
 * Called right on the tap (the files are fetched already), or the share sheet won't open.
 */
export function deliver(s: ShownExport) {
  const { files } = s;
  if (!files?.length) return;
  if (canShareFiles(files)) {
    navigator.share({ files }).catch((err: unknown) => {
      // Closed without sharing: nothing to say.
      if (err instanceof DOMException && err.name === 'AbortError') return;
      toaster.create({ type: 'error', title: 'Could not share the files', description: String(err) });
    });
    return;
  }
  for (const f of files) saveBlob(f, f.name);
}
