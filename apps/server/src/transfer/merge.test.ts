import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeShared, mergeTags, shareable } from './merge.ts';

test('tags merge as sets: what either side added or removed', () => {
  assert.deepEqual(mergeTags(['A', 'B', 'C'], ['A', 'B', 'Here'], ['A', 'C', 'There']), ['A', 'Here', 'There']);
  assert.deepEqual(mergeTags([], ['X'], ['Y']), ['X', 'Y']);
});

test('a field changed here keeps its value; one changed there takes the sent one', () => {
  const base = shareable({
    rating: 2,
    title: 'Old',
    flag: null,
    capturedAt: new Date('2026-01-01T10:00:00Z'),
    tags: ['A'],
  });
  const here = shareable({
    rating: 4,
    title: 'Old',
    flag: null,
    capturedAt: new Date('2026-01-01T10:00:00Z'),
    tags: ['A', 'Mine'],
  });
  const sent = { rating: 3, title: 'New', flag: 'picked', capturedAt: new Date('2026-01-01T10:00:00Z'), tags: ['B'] };
  assert.deepEqual(shareable(mergeShared(base, here, sent)), {
    rating: 4,
    title: 'New',
    flag: 'picked',
    capturedAt: '2026-01-01T10:00:00.000Z',
    tags: ['B', 'Mine'],
  });
});

test('nothing agreed yet: what is sent wins; fields not sent stay; floats compare as stored', () => {
  assert.deepEqual(mergeShared(null, { rating: 4 }, { rating: 1 }), { rating: 1 });
  assert.deepEqual(mergeShared({ rating: 1 }, { rating: 4 }, { title: 'T', rating: undefined }), { title: 'T' });
  assert.deepEqual(mergeShared({ exposureTime: 1 / 3 }, { exposureTime: 0.3333333333333333 }, { exposureTime: 0.5 }), {
    exposureTime: 0.5,
  });
});
