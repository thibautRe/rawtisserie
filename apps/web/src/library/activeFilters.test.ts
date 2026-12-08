import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activeFilters } from './activeFilters.ts';

const names = (id: string) => `Collection ${id}`;

test('each filter is listed, with what turns it off', () => {
  const params = new URLSearchParams(
    'q=sea&collection=c1&rating=4&rating=5&flag=picked&colorLabel=red&tag=People%7CAlice&tag=People%7CBob' +
      '&tagAny=People&notTag=Secret&camera=ILCE-7RM5&isoMin=100&isoMax=800&from=2024-01-01&sort=filename&editShare=s1',
  );
  const list = activeFilters(params, names);
  assert.deepEqual(
    list.map((f) => f.label),
    [
      '“sea”',
      'Collection c1',
      '★ 4+',
      'Red label',
      'Picked',
      'Taken since 2024-01-01',
      'People › Alice',
      'People › Bob',
      'Not Secret',
      'ILCE-7RM5',
      'ISO 100–800',
    ],
  );
  const off = (label: string) => {
    const next = new URLSearchParams(params);
    list.find((f) => f.label === label)!.remove(next);
    return next;
  };
  // A tag off keeps the other, and its group's "any" while one is left.
  assert.deepEqual(off('People › Alice').getAll('tag'), ['People|Bob']);
  assert.deepEqual(off('People › Alice').getAll('tagAny'), ['People']);
  const both = new URLSearchParams(params);
  for (const label of ['People › Alice', 'People › Bob']) list.find((f) => f.label === label)!.remove(both);
  assert.equal(both.has('tagAny'), false);
  // A range or the rating goes whole; the sort and the share being edited stay.
  assert.equal(off('ISO 100–800').has('isoMin') || off('ISO 100–800').has('isoMax'), false);
  assert.equal(off('★ 4+').has('rating'), false);
  assert.equal(off('“sea”').get('sort'), 'filename');
  assert.equal(off('“sea”').get('editShare'), 's1');
});

test('a filter it doesn’t know is still listed, by its key', () => {
  assert.deepEqual(
    activeFilters(new URLSearchParams('newFilter=1'), names).map((f) => f.label),
    ['newFilter'],
  );
});
