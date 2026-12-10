import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { isLandingVisit, isPageRequest, landingHtml } from './landingPage.ts';

test('the landing page starts in the system’s colour mode, marked for the app', () => {
  const index = readFileSync(new URL('../../web/index.html', import.meta.url), 'utf8');
  const html = landingHtml(index);
  assert.match(html, /<html lang="en" data-landing>/);
  assert.doesNotMatch(html, /class="dark"/);
  assert.match(html, /<head>\s*<script>.*prefers-color-scheme: light/);
});

test('only a signed-out visit to / without a search gets it, where the instance shows it', () => {
  assert.equal(isLandingVisit('/', false, true), true);
  assert.equal(isLandingVisit('/', false, false), false);
  assert.equal(isLandingVisit('/', true, true), false);
  assert.equal(isLandingVisit('/?tag=Socials', false, true), false);
  assert.equal(isLandingVisit('/develop', false, true), false);
});

test('GET and HEAD get the app’s page, outside the API and the assets', () => {
  assert.equal(isPageRequest('GET', '/develop'), true);
  assert.equal(isPageRequest('HEAD', '/'), true);
  assert.equal(isPageRequest('POST', '/login'), false);
  assert.equal(isPageRequest('GET', '/api/nothing'), false);
  assert.equal(isPageRequest('HEAD', '/assets/gone.js'), false);
});
