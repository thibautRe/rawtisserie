/**
 * Connecting an application with OAuth 2.1 (`routes.ts`), as a client would: registering,
 * the user's consent, the code for tokens (PKCE), the MCP server taking the access
 * token, refreshing (rotated) and revoking. Needs a database (`TEST_DATABASE_URL`, see
 * `shares/scope.test.ts`); its rows are its own user's and clients', deleted at the end.
 */
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { after, test } from 'node:test';

const { TEST_DATABASE_URL } = process.env;
// Read by `config` on first use (the imports below come after).
if (TEST_DATABASE_URL) process.env.DATABASE_URL = TEST_DATABASE_URL;

test('connecting an application with OAuth', { skip: !TEST_DATABASE_URL && 'no TEST_DATABASE_URL' }, async (t) => {
  process.env.LOG_LEVEL ??= 'error';
  const { buildApp } = await import('../app.ts');
  const { db, sql } = await import('../db.ts');
  const { migrate } = await import('../migrate.ts');
  await migrate(db);
  const { createSession, SESSION_COOKIE } = await import('../auth/sessions.ts');
  const { app } = await buildApp();

  const mark = randomBytes(4).toString('hex');
  const [user] = await db.query(sql`
    INSERT INTO users (email, display_name, password_hash)
    VALUES (${`oauth-${mark}@oauth.test`}, 'User', 'x') RETURNING id`);
  const cookies = { [SESSION_COOKIE]: (await createSession(user!.id as string)).token };
  const clients: string[] = [];
  after(async () => {
    await db.query(sql`DELETE FROM users WHERE id = ${user!.id}`);
    await db.query(sql`DELETE FROM oauth_clients WHERE id = ANY(${clients})`);
    await app.close();
  });

  const redirect = 'http://127.0.0.1:43110/callback';
  const register = async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/oauth/register',
      payload: { redirect_uris: [redirect], client_name: `Test client ${mark}` },
    });
    assert.equal(res.statusCode, 201, res.body);
    clients.push(res.json().client_id);
    return res.json().client_id as string;
  };
  const pkce = () => {
    const verifier = randomBytes(32).toString('base64url');
    return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
  };
  /** The consent page's answer: where it sends the user back to. */
  const consent = async (clientId: string, challenge: string, extra: { approve?: boolean; scope?: string } = {}) => {
    const params = {
      response_type: 'code',
      client_id: clientId,
      redirect_uri: redirect,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: 'xyz',
      ...(extra.scope && { scope: extra.scope }),
    };
    const ask = await app.inject({
      method: 'GET',
      url: `/api/oauth/authorize?${new URLSearchParams(params)}`,
      cookies,
    });
    assert.equal(ask.statusCode, 200, ask.body);
    const res = await app.inject({
      method: 'POST',
      url: '/api/oauth/authorize',
      cookies,
      payload: { params, approve: extra.approve ?? true, scopes: ['curate'], name: 'Test agent' },
    });
    assert.equal(res.statusCode, 200, res.body);
    return { asked: ask.json(), to: new URL(res.json().to as string) };
  };
  const token = (form: Record<string, string>) =>
    app.inject({
      method: 'POST',
      url: '/oauth/token',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams(form).toString(),
    });
  const mcp = (accessToken: string) =>
    app.inject({
      method: 'POST',
      url: '/mcp',
      headers: {
        authorization: `Bearer ${accessToken}`,
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
      },
      payload: {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
      },
    });

  await t.test('the server describes itself where clients look', async () => {
    const meta = (await app.inject({ method: 'GET', url: '/.well-known/oauth-authorization-server' })).json();
    assert.deepEqual(meta.code_challenge_methods_supported, ['S256']);
    const unauthorised = await mcp('rtt_nothing');
    assert.equal(unauthorised.statusCode, 401);
    assert.match(unauthorised.headers['www-authenticate'] as string, /resource_metadata=.*error="invalid_token"/);
  });

  const clientId = await register();
  let tokens: { access_token: string; refresh_token: string; scope: string };

  await t.test('the consent page asks, the code comes back with the state and issuer', async () => {
    const { challenge, verifier } = pkce();
    const { asked, to } = await consent(clientId, challenge);
    assert.equal(asked.kind, 'ask');
    assert.equal(asked.client, `Test client ${mark}`);
    assert.equal(`${to.origin}${to.pathname}`, redirect);
    assert.equal(to.searchParams.get('state'), 'xyz');
    assert.ok(to.searchParams.get('iss'));
    const code = to.searchParams.get('code')!;

    const res = await token({
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
      client_id: clientId,
      redirect_uri: redirect,
    });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.headers['cache-control'], 'no-store');
    tokens = res.json();
    // `read` always; `curate` as the user chose.
    assert.deepEqual(tokens.scope.split(' ').sort(), ['curate', 'read']);
    assert.equal((await mcp(tokens.access_token)).statusCode, 200);

    // A code works once.
    const again = await token({
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
      client_id: clientId,
      redirect_uri: redirect,
    });
    assert.equal(again.statusCode, 400);
    assert.equal(again.json().error, 'invalid_grant');
  });

  await t.test('a code needs its verifier, its client and its redirect, and is spent by a wrong one', async () => {
    const other = await register();
    for (const wrong of [
      { code_verifier: pkce().verifier },
      { client_id: other },
      { redirect_uri: 'http://127.0.0.1:43110/elsewhere' },
    ]) {
      const { challenge, verifier } = pkce();
      const code = (await consent(clientId, challenge)).to.searchParams.get('code')!;
      const right = {
        grant_type: 'authorization_code',
        code,
        code_verifier: verifier,
        client_id: clientId,
        redirect_uri: redirect,
      };
      const res = await token({ ...right, ...wrong });
      assert.equal(res.json().error, 'invalid_grant', JSON.stringify(wrong));
      assert.equal((await token(right)).json().error, 'invalid_grant', 'the code is gone');
    }
  });

  await t.test('without PKCE, or refused by the user, the client hears why', async () => {
    const { to } = await consent(clientId, pkce().challenge, { approve: false });
    assert.equal(to.searchParams.get('error'), 'access_denied');
    assert.equal(to.searchParams.get('state'), 'xyz');
    const ask = await app.inject({
      method: 'GET',
      url: `/api/oauth/authorize?${new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirect })}`,
      cookies,
    });
    assert.equal(ask.json().kind, 'redirect');
    assert.match(ask.json().to, /error=invalid_request/);
    const elsewhere = await app.inject({
      method: 'GET',
      url: `/api/oauth/authorize?${new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: 'https://evil.test/cb', code_challenge: 'x', code_challenge_method: 'S256' })}`,
      cookies,
    });
    assert.equal(elsewhere.json().kind, 'error', 'never redirected to an address the client didn’t register');
  });

  await t.test('refreshing rotates both tokens', async () => {
    const res = await token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: clientId });
    assert.equal(res.statusCode, 200, res.body);
    const fresh = res.json();
    assert.notEqual(fresh.access_token, tokens.access_token);
    assert.equal((await mcp(tokens.access_token)).statusCode, 401, 'the old access token stops');
    assert.equal((await mcp(fresh.access_token)).statusCode, 200);
    const reused = await token({
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: clientId,
    });
    assert.equal(reused.json().error, 'invalid_grant', 'the old refresh token stops');
    tokens = fresh;
  });

  await t.test('an access token past its hour is refused; refreshing gives a new one', async () => {
    await db.query(sql`UPDATE access_tokens SET expires_at = now() - interval '1 second' WHERE owner_id = ${user!.id}`);
    assert.equal((await mcp(tokens.access_token)).statusCode, 401);
    const res = await token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: clientId });
    tokens = res.json();
    assert.equal((await mcp(tokens.access_token)).statusCode, 200);
  });

  await t.test('revoking ends the connection', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/oauth/revoke',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({ token: tokens.refresh_token }).toString(),
    });
    assert.equal(res.statusCode, 200);
    assert.equal((await mcp(tokens.access_token)).statusCode, 401);
    const refreshed = await token({
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: clientId,
    });
    assert.equal(refreshed.json().error, 'invalid_grant');
  });
});
