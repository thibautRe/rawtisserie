import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type Collection,
  collectionIndex,
  collectionPath,
  collectionTree,
  filterCollectionTree,
  isWithin,
  normalizeCollectionName,
  shownCollections,
} from './collections.ts';

const c = (id: string, parentId: string | null, name: string, photos: number, latest: string | null): Collection => ({
  id,
  parentId,
  name,
  createdAt: '2026-01-01T00:00:00Z',
  photos,
  latest,
});
const LIST = [
  c('y', null, '2026', 0, '2026-01-01'),
  c('a', 'y', '2026-11-09', 4, '2026-11-09'),
  c('b', 'y', '2026-11-10', 2, '2026-11-10'),
  c('j', null, 'Japan', 3, '2025-04-10'),
  c('k', 'j', 'Kyoto', 1, '2025-04-12'),
];

test('a tree, newest first at each level, with totals of what is under', () => {
  const tree = collectionTree(LIST);
  assert.deepEqual(
    tree.map((n) => [n.name, n.total]),
    [
      ['2026', 6],
      ['Japan', 4],
    ],
  );
  assert.deepEqual(
    tree[0]!.children.map((n) => n.name),
    ['2026-11-10', '2026-11-09'],
  );
  // The facets' counts (under the other filters) replace the photos.
  const counted = collectionTree(LIST, new Map([['a', 1]]));
  assert.equal(counted[0]!.total, 1);
  assert.equal(counted[1]!.total, 0);
});

test('collections sort by their photos’ capture times, not by when they were made', () => {
  const made = (
    id: string,
    parentId: string | null,
    name: string,
    photos: number,
    latest: string | null,
    at: string,
  ) => ({
    ...c(id, parentId, name, photos, latest ?? ''),
    latest,
    createdAt: at,
  });
  const tree = collectionTree([
    // Year folders, made by imports: 2022's last, but its photos are the oldest.
    made('y22', null, '2022', 0, null, '2026-11-30'),
    made('d22', 'y22', '2022-05-01', 10, '2022-05-01', '2026-11-30'),
    made('y26', null, '2026', 0, null, '2026-11-01'),
    made('d26', 'y26', '2026-10-12', 10, '2026-10-12', '2026-11-01'),
    made('y24', null, '2024', 0, null, '2026-11-02'),
    made('d24', 'y24', '2024-07-01', 10, '2024-07-01', '2026-11-02'),
    // Photos without capture times (an iPhone dump): after the dated ones.
    made('dump', null, 'Phone dump', 30, null, '2026-11-29'),
    // Just made, nothing in it yet: by when it was made.
    made('new', null, 'Trip', 0, null, '2026-12-01'),
  ]);
  assert.deepEqual(
    tree.map((n) => n.name),
    ['Trip', '2026', '2024', '2022', 'Phone dump'],
  );
});

test('paths, ancestry and search', () => {
  const byId = collectionIndex(collectionTree(LIST));
  assert.deepEqual(collectionPath(byId, 'k'), ['Japan', 'Kyoto']);
  assert.ok(isWithin(byId, 'k', 'j'));
  assert.ok(isWithin(byId, 'j', 'j'));
  assert.ok(!isWithin(byId, 'j', 'k'));
  const found = filterCollectionTree(collectionTree(LIST), 'kyo');
  assert.deepEqual(
    found.map((n) => [n.name, n.children.map((k) => k.name)]),
    [['Japan', ['Kyoto']]],
  );
  // Every word, anywhere in the name.
  assert.deepEqual(
    filterCollectionTree(collectionTree(LIST), '11 10')[0]!.children.map((n) => n.name),
    ['2026-11-10'],
  );
  assert.equal(normalizeCollectionName('  Wedding \n day '), 'Wedding day');
});

test('a level shows its first collections, or those around a picked one past them', () => {
  assert.deepEqual(shownCollections(20, [], 6), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(shownCollections(4, [], 6), [0, 1, 2, 3]);
  assert.deepEqual(shownCollections(20, [2], 6), [0, 1, 2, 3, 4, 5]);
  // Past the first ones: centred on it.
  assert.deepEqual(shownCollections(20, [10], 6), [7, 8, 9, 10, 11, 12]);
  // Near the end: the last ones.
  assert.deepEqual(shownCollections(20, [18], 6), [14, 15, 16, 17, 18, 19]);
  // Another picked among the first ones keeps them, with the far one too.
  assert.deepEqual(shownCollections(20, [1, 15], 6), [0, 1, 2, 3, 4, 5, 15]);
  // Several past them: around the first, the others too.
  assert.deepEqual(shownCollections(20, [10, 17], 6), [7, 8, 9, 10, 11, 12, 17]);
});
