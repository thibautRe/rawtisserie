import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { type Api, ApiError } from './api.ts';
import { registerTools } from './tools.ts';

type Handler = (args: unknown) => Promise<CallToolResult>;

/** The tools as registered for an agent with every scope, on `api`. */
function tools(api: Pick<Api, 'post'>): Map<string, Handler> {
  const handlers = new Map<string, Handler>();
  const server = {
    registerTool: (name: string, _def: unknown, handler: Handler) => handlers.set(name, handler),
  } as unknown as McpServer;
  registerTools(server, api as Api, ['read', 'curate', 'edit', 'delete'], 'Agent', 'https://example.test');
  return handlers;
}

const file = (n: number) => ({ name: `SWE0${n}.ARW`, size: 10, sha256: String(n).padStart(64, '0') });

test('start_import refused midway keeps the addresses of the files it started, and names the rest', async () => {
  let started = 0;
  const api = {
    post: async (url: string) => {
      if (url === '/api/photos/check') return { files: [] };
      // The server keeps 2 uploads in progress at most.
      if (started === 2) throw new ApiError(429, 'You can keep at most 2 uploads in progress');
      started++;
      return { id: `u${started}`, link: `token${started}`, linkExpiresAt: '2026-12-07T00:00:00Z' };
    },
  } as unknown as Pick<Api, 'post'>;
  const result = await tools(api).get('start_import')!({ files: [file(1), file(2), file(3), file(4)] });
  assert.ok(!result.isError);
  const answer = JSON.parse((result.content[0] as { text: string }).text);
  assert.deepEqual(
    answer.send.map((s: { name: string; url: string }) => [s.name, s.url]),
    [
      ['SWE01.ARW', 'https://example.test/api/upload-links/token1'],
      ['SWE02.ARW', 'https://example.test/api/upload-links/token2'],
    ],
  );
  assert.deepEqual(answer.notStarted, ['SWE03.ARW', 'SWE04.ARW']);
  assert.match(answer.notStartedNote, /at most 2 uploads in progress.*start_import again with import /);
});

test('start_import refused on its first file fails as a whole', async () => {
  const api = {
    post: async (url: string) => {
      if (url === '/api/photos/check') return { files: [] };
      throw new ApiError(429, 'You can keep at most 0 uploads in progress');
    },
  } as unknown as Pick<Api, 'post'>;
  const result = await tools(api).get('start_import')!({ files: [file(1)] });
  assert.ok(result.isError);
  assert.match((result.content[0] as { text: string }).text, /at most 0 uploads/);
});
