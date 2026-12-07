/**
 * Parity between the app and agents (roadmap 8.17, `mcp/exposure.ts`): the app starts
 * only if every `/api/` route says whether agents get it; here, the tools routes name
 * exist, every tool is named by a route (or needs none), and agents filter and sort the
 * library with the library's own vocabulary.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AGENT_SCOPES, LIBRARY_SORTS } from '@rawtisserie/api';
import type { McpServer } from '@modelcontextprotocol/server';
import { buildApp } from '../app.ts';
import { PhotoFilters, SORT_VALUES } from '../photos/query.ts';
import type { Api } from './api.ts';
import { declared } from './exposure.ts';
import { registerTools } from './tools.ts';
import { inputJsonSchema } from './values.ts';

/** Tools that read no route: what they serve is in the server itself. */
const ROUTELESS = ['describe_module'];

/** Every tool, with its input schema (all scopes). */
function tools() {
  const found = new Map<string, { inputSchema?: { shape?: Record<string, unknown> } }>();
  const server = { registerTool: (name: string, config: never) => void found.set(name, config) };
  // An admin's: some tools are theirs only (exports).
  const api = { user: { isAdmin: true } } as Api;
  registerTools(server as unknown as McpServer, api, AGENT_SCOPES, 'test', 'https://example.test');
  return found;
}

test('every /api/ route says whether agents get it, through tools that exist', async () => {
  process.env.LOG_LEVEL ??= 'error'; // Closing, the render queue's stats have no database to go to.
  const { app } = await buildApp();
  await app.ready();
  try {
    assert.ok(declared.size > 50, `${declared.size} routes declared`);
    const names = tools();
    for (const [route, mcp] of declared)
      if ('tools' in mcp) for (const tool of mcp.tools) assert.ok(names.has(tool), `${route} names no tool ${tool}`);
    const named = new Set([...declared.values()].flatMap((m) => ('tools' in m ? m.tools : [])));
    for (const tool of names.keys())
      assert.ok(named.has(tool) || ROUTELESS.includes(tool), `No route names ${tool}: config.mcp on its routes`);
  } finally {
    await app.close();
  }
});

test('every tool describes its input in JSON Schema, as clients get it (one failing empties the list)', () => {
  for (const [name, config] of tools())
    assert.doesNotThrow(() => config.inputSchema && inputJsonSchema(config.inputSchema as never), name);
});

test("agents filter and sort with the library's vocabulary", () => {
  const search = tools().get('search_photos')!.inputSchema!.shape!;
  const filters = (search.filters as { unwrap: () => { shape: Record<string, unknown> } }).unwrap().shape;
  for (const key of Object.keys(PhotoFilters.shape)) assert.ok(key in filters, `agents can't filter by ${key}`);
  assert.deepEqual([...SORT_VALUES].sort(), LIBRARY_SORTS.map((s) => s.value).sort());
});
