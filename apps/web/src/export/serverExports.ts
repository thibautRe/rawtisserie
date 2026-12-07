/**
 * Exports rendered on the server (roadmap M6, server exports; admins only): started from
 * the export dialog, run by the server whatever the page does, and followed here while it
 * renders. Each file is fetched as soon as it's made, so that Save or Share hands it over
 * at once, while the others still render: a phone's share sheet (Save to Photos, a social
 * network) only opens right on a tap.
 * The server keeps them a day; on another visit, the exports started in this browser and
 * not dismissed are shown again (not those of other browsers, nor agents').
 */
import {
  type ServerExport,
  type ServerExportCreated,
  type ServerExportFile,
  type ServerExportRequest,
  type Target,
} from '@rawtisserie/api';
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

/** A file of an export, fetched. */
export interface ReadyFile {
  file: File;
  /** An object URL of it, for its thumbnail (revoked once the export is dismissed). */
  url: string;
}

export interface ShownExport {
  export: ServerExport;
  /** Its files fetched so far, by position (one that couldn't be is downloaded by its address). */
  files: Record<number, ReadyFile>;
  /** Positions of files made that couldn't be fetched: downloaded from their address instead. */
  unfetched: number[];
}

let shown: ShownExport[] = [];
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | undefined;
let loaded = false;
/** Files being fetched, or that couldn't be, as `<export id>/<position>`: not fetched again. */
const asked = new Set<string>();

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

/** Fetch a file made, for Save or Share. */
async function fetchFile(e: ServerExport, f: ServerExportFile): Promise<ReadyFile> {
  const res = await fetch(fileUrl(e.id, f.position));
  if (!res.ok) throw new Error(`${f.name}: ${res.status}`);
  const blob = await res.blob();
  const file = new File([blob], f.name, { type: blob.type });
  return { file, url: URL.createObjectURL(file) };
}

/** Take in what the server says of an export, fetching the files made since. */
function take(e: ServerExport) {
  const known = shown.find((s) => s.export.id === e.id);
  const next: ShownExport = { export: e, files: known?.files ?? {}, unfetched: known?.unfetched ?? [] };
  update(known ? shown.map((s) => (s === known ? next : s)) : [next, ...shown]);
  for (const f of e.files) {
    const key = `${e.id}/${f.position}`;
    if (f.status !== 'done' || next.files[f.position] || asked.has(key)) continue;
    asked.add(key);
    fetchFile(e, f).then(
      (ready) => {
        const current = shown.find((s) => s.export.id === e.id);
        if (!current) return URL.revokeObjectURL(ready.url);
        update(shown.map((s) => (s === current ? { ...s, files: { ...s.files, [f.position]: ready } } : s)));
      },
      // Left to its address: Save downloads it from there (no share sheet for it).
      () => {
        const current = shown.find((s) => s.export.id === e.id);
        if (current) update(shown.map((s) => (s === current ? { ...s, unfetched: [...s.unfetched, f.position] } : s)));
      },
    );
  }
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
      title: 'Could not start the export',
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
  for (const r of Object.values(shown.find((s) => s.export.id === id)?.files ?? {})) URL.revokeObjectURL(r.url);
  update(shown.filter((s) => s.export.id !== id));
}

/** Whether this browser can hand files to the share sheet (phones, mostly). */
export const canShareFiles = (files: File[]) =>
  typeof navigator.canShare === 'function' && navigator.share !== undefined && navigator.canShare({ files });

/** Whether a file made is still being fetched (Save or Share waits for it). */
export const fetching = (s: ShownExport, f: ServerExportFile) =>
  f.status === 'done' && !s.files[f.position] && !s.unfetched.includes(f.position);

/** Hand files over: the share sheet where there is one, downloads otherwise. */
function handOver(files: File[]) {
  if (canShareFiles(files)) {
    navigator.share({ files }).catch((err: unknown) => {
      // Closed without sharing: nothing to say.
      if (err instanceof DOMException && err.name === 'AbortError') return;
      toaster.create({ type: 'error', title: 'Could not share', description: String(err) });
    });
    return;
  }
  for (const f of files) saveBlob(f, f.name);
}

/**
 * Hand a file of an export over, right on the tap (it's fetched already), or the share
 * sheet won't open. One that couldn't be fetched is downloaded from its address.
 */
export function deliverFile(s: ShownExport, position: number) {
  const ready = s.files[position];
  if (ready) return handOver([ready.file]);
  const f = s.export.files.find((x) => x.position === position);
  if (!f || f.status !== 'done') return;
  Object.assign(document.createElement('a'), { href: fileUrl(s.export.id, position), download: f.name }).click();
}

/** Hand all the files fetched over at once. */
export function deliverAll(s: ShownExport) {
  const files = Object.values(s.files).map((r) => r.file);
  if (files.length) handOver(files);
}
