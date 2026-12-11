import type { BulkPatch } from '@rawtisserie/api';
import { displayTag } from '../lib/tags.ts';

/** Selections larger than this ask before an action (roadmap 8.13). */
export const LARGE_SELECTION = 200;

/** Exports run in the browser, a photo at a time: above this many they ask first, saying it's long. */
export const LONG_EXPORT = 100;
/** The most photos one export takes: more would run for hours in a tab. */
export const MAX_EXPORT = 1000;

/** Up to this many photos, a share is named after them and lists a link to each one's developer. */
export const FEW_SHARED = 5;

/** A photo as a share made of a few is named after it. */
export interface NamedPhoto {
  title: string | null;
  filename: string;
  versionName: string | null;
  versionIndex: number;
  versionCount: number;
}

/** A photo's name for people: its title, else its file's name without the extension; its version when it has several. */
export function photoName(p: NamedPhoto): string {
  const name = p.title?.trim() || p.filename.replace(/\.[^.]+$/, '');
  return p.versionCount > 1 ? `${name} (${p.versionName ?? `version ${p.versionIndex}`})` : name;
}

/** The name of a share made of these photos: theirs, cut to the 200 characters a name takes. */
export function sharedPhotosName(photos: NamedPhoto[]): string {
  const name = photos.map(photoName).join(', ');
  return name.length > 200 ? `${name.slice(0, 199)}…` : name;
}

/** Who a share is for, in a few words: `2 accounts, 1 link`, `nobody yet`. */
export function audienceText(accounts: number, links: number): string {
  const parts = [
    accounts && `${accounts} account${accounts > 1 ? 's' : ''}`,
    links && `${links} link${links > 1 ? 's' : ''}`,
  ].filter(Boolean);
  return parts.length ? parts.join(', ') : 'nobody yet';
}

/** `1 photo`, `1,240 photos`. */
export const photoCount = (n: number) => `${n.toLocaleString('en-US')} photo${n === 1 ? '' : 's'}`;

/** The question before a change to a large selection, and its button. */
export function patchQuestion(patch: BulkPatch, n: number): { title: string; confirm: string } {
  const photos = photoCount(n);
  const ask = (title: string, confirm: string) => ({ title: `${title}?`, confirm });
  if (patch.rating !== undefined)
    return patch.rating
      ? ask(`Rate ${photos} ${patch.rating} star${patch.rating === 1 ? '' : 's'}`, 'Rate')
      : ask(`Clear the rating of ${photos}`, 'Clear');
  if (patch.flag !== undefined)
    return patch.flag === 'picked'
      ? ask(`Pick ${photos}`, 'Pick')
      : patch.flag === 'rejected'
        ? ask(`Reject ${photos}`, 'Reject')
        : ask(`Unflag ${photos}`, 'Unflag');
  if (patch.colorLabel !== undefined)
    return patch.colorLabel
      ? ask(`Label ${photos} ${patch.colorLabel}`, 'Label')
      : ask(`Remove the label from ${photos}`, 'Remove');
  if (patch.addTags?.length) return ask(`Tag ${photos} ${patch.addTags.map(displayTag).join(', ')}`, 'Tag');
  if (patch.removeTags?.length)
    return ask(`Remove ${patch.removeTags.map(displayTag).join(', ')} from ${photos}`, 'Remove');
  return ask(`Change ${photos}`, 'Change');
}
