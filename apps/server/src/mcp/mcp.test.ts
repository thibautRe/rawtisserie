import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MODULE_KINDS, defaultModuleParams } from '@rawtisserie/pipeline';
import { Scopes } from '../transfer/tokens.ts';
import { queryString } from './api.ts';
import { describeModule } from './modules.ts';

test('every module kind is described, each of its parameters with it', () => {
  for (const kind of MODULE_KINDS) {
    const text = describeModule(kind);
    assert.ok(text.startsWith(`${kind}:`) || text.includes(`\n${kind}: {`), kind);
    for (const key of Object.keys(defaultModuleParams[kind]))
      assert.match(text, new RegExp(`\\b${key}\\??:`), `${kind}.${key}`);
  }
});

test('a token is for an instance or for an agent, which reads', () => {
  assert.deepEqual(Scopes.parse(['transfer']), ['transfer']);
  assert.deepEqual(Scopes.parse(['edit', 'read', 'edit']), ['read', 'edit']);
  assert.equal(Scopes.safeParse(['transfer', 'read']).success, false);
  assert.equal(Scopes.safeParse(['curate']).success, false);
  assert.equal(Scopes.safeParse([]).success, false);
  assert.equal(Scopes.safeParse(['admin']).success, false);
});

test('filters become the library query string, lists as repeated keys', () => {
  assert.equal(
    queryString({ tag: ['People|Alice', 'Cats'], ratingMin: 3, q: undefined, edited: 'true', none: [] }),
    'tag=People%7CAlice&tag=Cats&ratingMin=3&edited=true',
  );
});

test('a filter under another name is refused, not dropped', async () => {
  const { Filters } = await import('./tools.ts');
  assert.deepEqual(Filters.parse({ tag: ['Cats'], collection: ['2024'] }), { tag: ['Cats'], collection: ['2024'] });
  const wrong = Filters.safeParse({ tags: ['Cats'] });
  assert.equal(wrong.success, false);
  assert.match(wrong.error?.issues[0]?.message ?? '', /No filter “tags”: the filters are .*\btag\b/);
});

test('links open the library on the filters, a photo selected among them, or the developer', async () => {
  const { appLinks } = await import('./tools.ts');
  const links = appLinks('https://photos.test');
  assert.equal(links.library(''), 'https://photos.test/');
  assert.equal(
    links.library('collection=c1&tag=Cats&sort=capturedAsc&limit=50&offset=0&', 'v1'),
    'https://photos.test/?collection=c1&tag=Cats&sort=capturedAsc&selected=v1',
  );
  assert.equal(links.develop('v1'), 'https://photos.test/versions/v1/develop');
});
