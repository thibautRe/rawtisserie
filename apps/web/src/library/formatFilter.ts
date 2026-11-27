/**
 * The file format filter (`format`): a checklist of the library's formats under their
 * group, RAW or Image. A group picked takes every format in it, those to come too;
 * `@rawtisserie/api`'s `fileFormat` names formats, and the server reads the filter in
 * `photos/query.ts` (`formatCondition`).
 */
import { FORMAT_GROUPS, type FacetValue, type FormatGroup, formatGroup } from '@rawtisserie/api';

export const GROUP_ORDER: readonly FormatGroup[] = ['raw', 'image'];

const isGroup = (value: string): value is FormatGroup => value in FORMAT_GROUPS;

export interface FormatTree {
  group: FormatGroup;
  /** Its formats with how many photos have each, under the other filters. */
  formats: FacetValue[];
  count: number;
}

/**
 * The groups with their formats: those the library has, and those picked (with no
 * photos under the other filters). Groups without any are left out, unless picked.
 */
export function formatTree(values: readonly FacetValue[], picked: readonly string[]): FormatTree[] {
  const all = [
    ...values.filter((v) => v.value),
    ...picked.filter((p) => !isGroup(p) && !values.some((v) => v.value === p)).map((value) => ({ value, count: 0 })),
  ];
  return GROUP_ORDER.map((group) => {
    const formats = all.filter((f) => formatGroup(f.value) === group).sort((a, b) => a.value.localeCompare(b.value));
    return { group, formats, count: formats.reduce((n, f) => n + f.count, 0) };
  }).filter((t) => t.formats.length || picked.includes(t.group));
}

/** A group's checkbox: picked, some of its formats picked, or none. */
export function groupState(tree: FormatTree, picked: readonly string[]): boolean | 'indeterminate' {
  if (picked.includes(tree.group)) return true;
  return tree.formats.some((f) => picked.includes(f.value)) ? 'indeterminate' : false;
}

/** `picked` after a click on a group: none of it if it was picked, else all of it (partly picked too). */
export function toggleGroup(tree: FormatTree, picked: readonly string[]): string[] {
  const rest = picked.filter((p) => p !== tree.group && !tree.formats.some((f) => f.value === p));
  return picked.includes(tree.group) ? rest : [...rest, tree.group];
}

/** `picked` after a click on a format: in a picked group, its other formats stay. */
export function toggleFormat(tree: FormatTree, format: string, picked: readonly string[]): string[] {
  if (picked.includes(tree.group))
    return [...picked.filter((p) => p !== tree.group), ...tree.formats.map((f) => f.value).filter((f) => f !== format)];
  return picked.includes(format) ? picked.filter((p) => p !== format) : [...picked, format];
}
