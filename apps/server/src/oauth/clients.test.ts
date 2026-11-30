import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isDocumentId, redirectHost, redirectMatches, validRedirect } from './clients.ts';

test('redirects: HTTPS, this computer over HTTP, or an application’s own scheme', () => {
  assert.ok(validRedirect('https://claude.ai/api/mcp/auth_callback'));
  assert.ok(validRedirect('http://localhost:3118/callback'));
  assert.ok(validRedirect('http://127.0.0.1/callback'));
  assert.ok(validRedirect('cursor://anysphere.cursor-retrieval/oauth/callback'));
  assert.ok(!validRedirect('http://example.org/callback'));
  assert.ok(!validRedirect('javascript:alert(1)'));
  assert.ok(!validRedirect('data:text/html,hi'));
  assert.ok(!validRedirect('https://claude.ai/cb#fragment'));
  assert.ok(!validRedirect('not a url'));
});

test('a loopback redirect matches whatever its port; others exactly', () => {
  const claudeCode = ['http://localhost/callback', 'http://127.0.0.1/callback'];
  assert.ok(redirectMatches(claudeCode, 'http://localhost:51234/callback'));
  assert.ok(redirectMatches(claudeCode, 'http://127.0.0.1:8080/callback'));
  assert.ok(!redirectMatches(claudeCode, 'http://localhost:51234/other'));
  assert.ok(!redirectMatches(claudeCode, 'http://evil.example:51234/callback'));
  const claude = ['https://claude.ai/api/mcp/auth_callback'];
  assert.ok(redirectMatches(claude, 'https://claude.ai/api/mcp/auth_callback'));
  assert.ok(!redirectMatches(claude, 'https://claude.ai/api/mcp/auth_callback/x'));
  assert.ok(!redirectMatches(claude, 'https://claude.ai:8443/api/mcp/auth_callback'));
});

test('what the consent page says of a redirect, and which ids are documents', () => {
  assert.deepEqual(redirectHost('https://claude.ai/api/mcp/auth_callback'), { host: 'claude.ai', loopback: false });
  assert.deepEqual(redirectHost('http://localhost:3118/callback'), { host: 'localhost', loopback: true });
  assert.ok(isDocumentId('https://claude.ai/oauth/claude-code-client-metadata'));
  assert.ok(!isDocumentId('https://claude.ai'));
  assert.ok(!isDocumentId('6f1c5a1e-0000-4000-8000-000000000000'));
});
