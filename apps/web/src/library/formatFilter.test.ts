import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileFormat } from '@rawtisserie/api';
import { formatTree, groupState, toggleFormat, toggleGroup } from './formatFilter.ts';

const values = [
  { value: 'ARW', count: 10 },
  { value: 'JPEG', count: 3 },
  { value: 'NEF', count: 2 },
];

test('formats are named by their extension, one name per image format', () => {
  assert.deepEqual(['a.arw', 'b.JPG', 'c.jpeg', 'd.tif', 'e.webp', 'f.raw'].map(fileFormat), [
    'ARW',
    'JPEG',
    'JPEG',
    'TIFF',
    'WebP',
    'RAW',
  ]);
});

test('formats go under RAW or Image, with their counts; a format picked stays listed', () => {
  const tree = formatTree(values, ['PNG']);
  assert.deepEqual(
    tree.map((t) => [t.group, t.formats.map((f) => f.value), t.count]),
    [
      ['raw', ['ARW', 'NEF'], 12],
      ['image', ['JPEG', 'PNG'], 3],
    ],
  );
  assert.deepEqual(
    formatTree([values[0]!], []).map((t) => t.group),
    ['raw'],
  );
});

test('a group takes all its formats; a format clicked in it leaves the others', () => {
  const [raw] = formatTree(values, []);
  assert.deepEqual(toggleGroup(raw!, ['ARW', 'JPEG']), ['JPEG', 'raw']);
  assert.deepEqual(toggleGroup(raw!, ['JPEG', 'raw']), ['JPEG']);
  assert.equal(groupState(raw!, ['raw']), true);
  assert.equal(groupState(raw!, ['NEF']), 'indeterminate');
  assert.deepEqual(toggleFormat(raw!, 'ARW', ['raw', 'JPEG']), ['JPEG', 'NEF']);
  assert.deepEqual(toggleFormat(raw!, 'ARW', ['NEF']), ['NEF', 'ARW']);
  assert.deepEqual(toggleFormat(raw!, 'ARW', ['NEF', 'ARW']), ['NEF']);
});
