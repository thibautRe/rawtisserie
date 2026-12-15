import assert from 'node:assert/strict';
import { test } from 'node:test';

// The speed of the last downloads lives in localStorage.
const store = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) },
});
const { chooseOpening } = await import('./fastMode.ts');

const photo = {
  fastUrl: '/api/photos/p/fast?format=1',
  cached: false,
  fileSize: 40_000_000,
  phone: false,
  local: false,
};
const fast = { fast: true, highResBehind: false };
const behind = { fast: true, highResBehind: true };
const original = { fast: false, highResBehind: false };

test('phones open the fast copy, and get the original only when asked', () => {
  store.clear();
  assert.deepEqual(chooseOpening({ ...photo, preference: 'auto', phone: true }), fast);
});

test('desktops open the copy with the original behind, unless downloads are known to be quick', () => {
  store.clear();
  assert.deepEqual(chooseOpening({ ...photo, preference: 'auto' }), behind);
  store.set('downloads.speed', String(2_000_000));
  assert.deepEqual(chooseOpening({ ...photo, preference: 'auto' }), behind);
  store.set('downloads.speed', String(50_000_000));
  assert.deepEqual(chooseOpening({ ...photo, preference: 'auto' }), original);
});

test('an instance on this machine opens originals, unless Always', () => {
  store.clear();
  assert.deepEqual(chooseOpening({ ...photo, preference: 'auto', local: true }), original);
  assert.deepEqual(chooseOpening({ ...photo, preference: 'auto', local: true, phone: true }), original);
  assert.deepEqual(chooseOpening({ ...photo, preference: 'always', local: true }), fast);
});

test('Always opens the copy everywhere; Never, an original in the browser or no copy open the original', () => {
  store.clear();
  assert.deepEqual(chooseOpening({ ...photo, preference: 'always' }), fast);
  assert.deepEqual(chooseOpening({ ...photo, preference: 'never', phone: true }), original);
  assert.deepEqual(chooseOpening({ ...photo, preference: 'always', cached: true }), original);
  assert.deepEqual(chooseOpening({ ...photo, preference: 'always', fastUrl: null }), original);
});
