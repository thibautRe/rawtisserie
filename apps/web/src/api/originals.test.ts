import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evictions, serverDenoisedUrl } from './originals.ts';

const MB = 1024 ** 2;

test('keeps everything within the budget', () => {
  assert.deepEqual(evictions([{ url: 'a', size: 40 * MB, usedAt: 1 }], 100 * MB), []);
});

test('drops the least recently used first, until the rest fits', () => {
  const entries = [
    { url: 'new', size: 40 * MB, usedAt: 30 },
    { url: 'old', size: 40 * MB, usedAt: 10 },
    { url: 'mid', size: 40 * MB, usedAt: 20 },
  ];
  assert.deepEqual(evictions(entries, 90 * MB), ['old']);
  assert.deepEqual(evictions(entries, 50 * MB), ['old', 'mid']);
});

test('those never recorded as used go before any that were, oldest stored first', () => {
  const entries = [
    { url: 'used', size: 40 * MB, usedAt: 5 },
    { url: 'unknown1', size: 40 * MB, usedAt: 0 },
    { url: 'unknown2', size: 40 * MB, usedAt: 0 },
  ];
  assert.deepEqual(evictions(entries, 50 * MB), ['unknown1', 'unknown2']);
});

test("a photo's kept raw denoise is on the server, kept by its owner only", () => {
  const id = '0b7c8a52-3c1e-4a8e-9f4e-0d2c1b6a7e91';
  assert.equal(
    serverDenoisedUrl(`/api/photos/${id}/original`, 'denoise-quarter-multi-v1/n1/r1g1b1'),
    `/api/photos/${id}/denoised?key=denoise-quarter-multi-v1%2Fn1%2Fr1g1b1`,
  );
  // Through a share: read, never written.
  assert.equal(
    serverDenoisedUrl(`/api/shared/abc/photos/${id}/original`, 'k'),
    `/api/shared/abc/photos/${id}/denoised?key=k`,
  );
  assert.equal(serverDenoisedUrl(`/api/shared/abc/photos/${id}/original`, 'k', true), null);
  assert.ok(serverDenoisedUrl(`/api/photos/${id}/original`, 'k', true));
  assert.equal(serverDenoisedUrl('blob:local-file', 'k'), null);
});
