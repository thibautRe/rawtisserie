#!/usr/bin/env node
// The OVHcloud API from the command line: find operations in its published OpenAPI
// specs, read their parameters, and call them. See SKILL.md next to this file.
//
//   node ovh.mjs sections v2 [text]            sections whose path has `text`
//   node ovh.mjs ops v2 <section> [text]       a section's operations
//   node ovh.mjs find v2 <text>                operations in every section (path or summary)
//   node ovh.mjs describe v2 <section> <METHOD> <path>   parameters, body and response
//   node ovh.mjs call <METHOD> </v1|/v2 path> [--data JSON|@file] [--yes]
//
// A section is a developer hub path (`public-cloud/storage/object-storage/replication`)
// or, starting with `/`, one of the APIs the version's root lists (`/cloud`): the hub
// leaves much of v1 out (S3 users, their credentials and policies are only in `/cloud`).
//
// Calls authenticate as a service account (OAuth2 client credentials): its id and
// secret are in ~/.config/ovh/service-account.json (`{ "clientId", "clientSecret" }`),
// or OVH_CLIENT_ID and OVH_CLIENT_SECRET. Its access tokens last an hour; the script
// fetches one when needed and keeps it in ~/.cache/ovh-api/token.json until it
// expires. OVH_TOKEN, when set, is used as it is instead. Specs are cached for a day
// in ~/.cache/ovh-api.
import { chmod, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

const API = 'https://api.eu.ovhcloud.com';
const SCHEMAS_VERSION = '2026-06';
const CACHE = path.join(process.env.XDG_CACHE_HOME ?? path.join(homedir(), '.cache'), 'ovh-api');
const CACHE_MS = 24 * 3600 * 1000;
const METHODS = ['get', 'put', 'post', 'delete', 'patch'];

/** Output, on stdout (console.error is for problems). */
function print(text) {
  process.stdout.write(`${text}\n`);
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

function version(v) {
  if (v !== 'v1' && v !== 'v2') fail(`version must be v1 or v2, not ${v}`);
  return v;
}

/** A JSON document, from the cache when it's less than a day old. */
async function cached(name, url) {
  const file = path.join(CACHE, name);
  try {
    if (Date.now() - (await stat(file)).mtimeMs < CACHE_MS) return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    // Not cached yet.
  }
  const response = await fetch(url);
  if (!response.ok) fail(`${url}: ${response.status} ${await response.text()}`);
  const text = await response.text();
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
  return JSON.parse(text);
}

/** Sections with operations, as paths of slugs. */
async function sections(v) {
  const nav = await cached(`${v}/navigation.json`, `${API}/${v}/__schemas/developer-hub-navigation.json`);
  const out = [];
  const walk = (items, parents) => {
    for (const item of items) {
      const slugs = [...parents, item.slug];
      if (item.operationCount) out.push({ path: slugs.join('/'), count: item.operationCount, state: item.state });
      walk(item.children ?? [], slugs);
    }
  };
  walk(nav.navigation, []);
  const root = await cached(`${v}/root.json`, `${API}/${v}/`);
  for (const api of root.apis) out.push({ path: api.path, count: 0, state: 'prod' });
  return out;
}

function spec(v, section) {
  return section.startsWith('/')
    ? cached(`${v}/api${section}.json`, `${API}/${v}${section}.json?format=openapi3`)
    : cached(`${v}/${section}.json`, `${API}/${v}/__schemas/developer-hub-navigation/${section}.json?format=openapi3`);
}

function operations(doc) {
  const out = [];
  for (const [p, item] of Object.entries(doc.paths ?? {}))
    for (const method of METHODS)
      if (item[method]) out.push({ method: method.toUpperCase(), path: p, op: item[method], shared: item.parameters });
  return out;
}

function line(o, prefix = '') {
  const flags = [o.op.deprecated && 'deprecated', o.op['x-badges']?.map((b) => b.name).join(',')].filter(Boolean);
  return `${prefix}${o.method.padEnd(6)} ${o.path}  ${o.op.summary ?? ''}${flags.length ? ` [${flags.join(' ')}]` : ''}`;
}

/** `$ref`s replaced by what they name, each once per branch (schemas refer to themselves). */
function resolve(doc, node, seen = new Set()) {
  if (Array.isArray(node)) return node.map((n) => resolve(doc, n, seen));
  if (!node || typeof node !== 'object') return node;
  if (typeof node.$ref === 'string') {
    if (seen.has(node.$ref)) return { $ref: node.$ref };
    const target = node.$ref
      .replace(/^#\//, '')
      .split('/')
      .reduce((o, k) => o?.[k], doc);
    return resolve(doc, target, new Set([...seen, node.$ref]));
  }
  return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, resolve(doc, v, seen)]));
}

const TOKEN_URL = 'https://www.ovh.com/auth/oauth2/token';
const ACCOUNT_FILE = path.join(homedir(), '.config', 'ovh', 'service-account.json');
const TOKEN_FILE = path.join(CACHE, 'token.json');
/** A token this close to its expiry is replaced rather than sent. */
const TOKEN_MARGIN_MS = 60 * 1000;

async function serviceAccount() {
  if (process.env.OVH_CLIENT_ID && process.env.OVH_CLIENT_SECRET)
    return { clientId: process.env.OVH_CLIENT_ID, clientSecret: process.env.OVH_CLIENT_SECRET };
  let account;
  try {
    account = JSON.parse(await readFile(ACCOUNT_FILE, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') fail(`${ACCOUNT_FILE} can't be read: ${err.message}`);
    fail(
      `No credentials: put the service account's id and secret in ${ACCOUNT_FILE} ` +
        '({ "clientId": "…", "clientSecret": "…" }, chmod 600), or set OVH_CLIENT_ID and OVH_CLIENT_SECRET.',
    );
  }
  if (!account.clientId || !account.clientSecret) fail(`${ACCOUNT_FILE} needs clientId and clientSecret.`);
  return account;
}

/**
 * A bearer token: OVH_TOKEN as it is, or the service account's, from the cache while it
 * lasts (`fresh` skips the cache: the API refused it).
 */
async function token({ fresh = false } = {}) {
  if (process.env.OVH_TOKEN) return process.env.OVH_TOKEN.trim();
  const { clientId, clientSecret } = await serviceAccount();
  if (!fresh) {
    try {
      const saved = JSON.parse(await readFile(TOKEN_FILE, 'utf8'));
      if (saved.clientId === clientId && saved.expiresAt - TOKEN_MARGIN_MS > Date.now()) return saved.accessToken;
    } catch {
      // None saved yet.
    }
  }
  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: clientId,
      client_secret: clientSecret,
      scope: 'all',
    }),
  });
  const text = await response.text();
  let answer = {};
  try {
    answer = JSON.parse(text);
  } catch {
    // Not JSON: reported below.
  }
  if (!response.ok || !answer.access_token) {
    // Only OVH's error, never the request: it holds the secret.
    const reason = answer.error
      ? `${answer.error}${answer.error_description ? `: ${answer.error_description}` : ''}`
      : text;
    fail(`No token from ${TOKEN_URL} (${response.status}): ${reason.slice(0, 500)}`);
  }
  const saved = {
    clientId,
    accessToken: answer.access_token,
    expiresAt: Date.now() + (answer.expires_in ?? 3600) * 1000,
  };
  await mkdir(CACHE, { recursive: true });
  // Created readable by the user only, before the token goes in.
  await rm(TOKEN_FILE, { force: true });
  await writeFile(TOKEN_FILE, JSON.stringify(saved), { mode: 0o600 });
  await chmod(TOKEN_FILE, 0o600);
  return saved.accessToken;
}

async function call(args) {
  const [method = '', target = ''] = args;
  const upper = method.toUpperCase();
  if (!METHODS.includes(method.toLowerCase())) fail(`method must be one of ${METHODS.join(', ')}`);
  const match = /^\/(v1|v2)(\/.*)$/.exec(target);
  if (!match) fail('the path starts with /v1/ or /v2/, e.g. /v2/publicCloud/project');
  const dataAt = args.indexOf('--data');
  let body;
  if (dataAt >= 0) {
    const raw = args[dataAt + 1] ?? fail('--data needs a value');
    body = raw.startsWith('@') ? await readFile(raw.slice(1), 'utf8') : raw;
    JSON.parse(body); // Refuse malformed JSON before sending it.
  }
  if (upper !== 'GET' && !args.includes('--yes'))
    fail(`${upper} changes things on the account: add --yes once the user has agreed to it.`);
  const send = async (bearer) => {
    const headers = { authorization: `Bearer ${bearer}`, accept: 'application/json' };
    if (match[1] === 'v2') headers['X-Schemas-Version'] = SCHEMAS_VERSION;
    if (body !== undefined) headers['content-type'] = 'application/json';
    return fetch(`${API}${target}`, { method: upper, headers, body });
  };
  let response = await send(await token());
  // A saved token revoked or expired early: once more with a new one.
  if (response.status === 401 && !process.env.OVH_TOKEN) response = await send(await token({ fresh: true }));
  const text = await response.text();
  let out = text;
  try {
    out = JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    // Not JSON: printed as it came.
  }
  const requestId = response.headers.get('x-ovh-queryid');
  if (!response.ok) {
    console.error(`${response.status} ${response.statusText}${requestId ? ` (query id ${requestId})` : ''}`);
    console.error(out);
    process.exit(1);
  }
  print(out);
}

// Piped into `head`: stop quietly once the reader has had enough.
process.stdout.on('error', (err) => {
  if (err.code === 'EPIPE') process.exit(0);
  throw err;
});

const [command, ...args] = process.argv.slice(2);
switch (command) {
  case 'sections': {
    const [v, text = ''] = args;
    for (const s of await sections(version(v)))
      if (s.path.includes(text))
        print(`${s.path}${s.count ? `  ${s.count}` : ''}${s.state === 'prod' ? '' : ` [${s.state}]`}`);
    break;
  }
  case 'ops': {
    const [v, section, text = ''] = args;
    if (!section) fail('ops <v1|v2> <section> [text]');
    for (const o of operations(await spec(version(v), section)))
      if (`${o.path} ${o.op.summary ?? ''}`.toLowerCase().includes(text.toLowerCase())) print(line(o));
    break;
  }
  case 'find': {
    const [v, text] = args;
    if (!text) fail('find <v1|v2> <text>');
    const all = await sections(version(v));
    const needle = text.toLowerCase();
    // The same operation is often in a hub section and in its root API: list it once.
    const seen = new Set();
    // A few at a time: a first run fetches every section's spec.
    for (let i = 0; i < all.length; i += 8) {
      const docs = await Promise.all(all.slice(i, i + 8).map((s) => spec(v, s.path)));
      docs.forEach((doc, j) => {
        for (const o of operations(doc)) {
          const id = `${o.method} ${o.path}`;
          if (seen.has(id) || !`${o.path} ${o.op.summary ?? ''}`.toLowerCase().includes(needle)) continue;
          seen.add(id);
          print(line(o, `${all[i + j].path}: `));
        }
      });
    }
    break;
  }
  case 'describe': {
    const [v, section, method, p] = args;
    if (!p) fail('describe <v1|v2> <section> <METHOD> <path>');
    const doc = await spec(version(v), section);
    const o = operations(doc).find((x) => x.method === method.toUpperCase() && x.path === p);
    if (!o) fail(`no ${method.toUpperCase()} ${p} in ${section}: see \`ops ${v} ${section}\``);
    const r = (n) => resolve(doc, n);
    print(
      JSON.stringify(
        {
          operation: `${o.method} /${v}${o.path}`,
          summary: o.op.summary,
          description: o.op.description,
          deprecated: o.op.deprecated,
          parameters: r([...(o.shared ?? []), ...(o.op.parameters ?? [])]),
          requestBody: r(o.op.requestBody?.content?.['application/json']?.schema),
          responses: Object.fromEntries(
            Object.entries(o.op.responses ?? {}).map(([code, res]) => [
              code,
              r(res.content?.['application/json']?.schema ?? res.description),
            ]),
          ),
        },
        null,
        2,
      ),
    );
    break;
  }
  case 'call':
    await call(args);
    break;
  default:
    fail('usage: ovh.mjs sections|ops|find|describe|call … (see the top of this file)');
}
