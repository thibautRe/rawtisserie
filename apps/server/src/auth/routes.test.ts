/**
 * Signing up, in and out, and changing one's password (`routes.ts`), through the app.
 * Needs a database (`TEST_DATABASE_URL`, see `shares/scope.test.ts`); its rows are its
 * own users' and invitation's, deleted at the end.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, test } from 'node:test';

const { TEST_DATABASE_URL } = process.env;
// Read by `config` on first use (the imports below come after).
if (TEST_DATABASE_URL) process.env.DATABASE_URL = TEST_DATABASE_URL;

test('signing up, in and out', { skip: !TEST_DATABASE_URL && 'no TEST_DATABASE_URL' }, async (t) => {
  process.env.LOG_LEVEL ??= 'error';
  delete process.env.ALLOW_SIGNUP;
  const { buildApp } = await import('../app.ts');
  const { db, sql } = await import('../db.ts');
  const { migrate } = await import('../migrate.ts');
  await migrate(db);
  const { SESSION_COOKIE } = await import('./sessions.ts');
  const { app } = await buildApp();

  const mark = randomBytes(4).toString('hex');
  const email = `signup-${mark}@auth.test`;
  const code = `invite-${mark}-${randomBytes(8).toString('hex')}`;
  const [invitation] = await db.query(sql`
    INSERT INTO invitations (code, max_uses, storage_quota) VALUES (${code}, 1, 1000000) RETURNING id`);
  after(async () => {
    await db.query(sql`DELETE FROM users WHERE email LIKE ${`%-${mark}@auth.test`}`);
    await db.query(sql`DELETE FROM invitations WHERE id = ${invitation!.id}`);
    await app.close();
  });

  /** The session cookie a response sets ('' when it clears it), if any. */
  const sessionOf = (res: Awaited<ReturnType<typeof app.inject>>) =>
    res.cookies.find((c) => c.name === SESSION_COOKIE)?.value;
  const me = (session: string | undefined) =>
    app.inject({ method: 'GET', url: '/api/auth/me', cookies: session ? { [SESSION_COOKIE]: session } : {} });
  const post = (url: string, payload: object, session?: string) =>
    app.inject({ method: 'POST', url, payload, cookies: session ? { [SESSION_COOKIE]: session } : {} });
  const password = 'a long enough password';

  let session: string | undefined;
  await t.test('without an invitation, signing up is refused', async () => {
    const res = await post('/api/auth/signup', { email, password, displayName: 'New' });
    assert.equal(res.statusCode, 403, res.body);
  });

  await t.test('with one, the account is made with its quota, signed in', async () => {
    assert.equal((await app.inject({ method: 'GET', url: `/api/auth/invitations/${code}` })).statusCode, 200);
    const res = await post('/api/auth/signup', { email, password, displayName: 'New', invitation: code });
    assert.equal(res.statusCode, 200, res.body);
    session = sessionOf(res);
    assert.ok(session);
    const cookie = res.cookies.find((c) => c.name === SESSION_COOKIE)!;
    assert.equal(cookie.httpOnly, true);
    assert.equal((await me(session)).json().user.email, email);
    const [row] = await db.query(sql`SELECT storage_quota, invitation_id FROM users WHERE email = ${email}`);
    assert.equal(Number(row!.storage_quota), 1000000);
    assert.equal(row!.invitation_id, invitation!.id);
  });

  await t.test('an invitation used up, or an email taken, makes no other account', async () => {
    const other = `other-${mark}@auth.test`;
    let res = await post('/api/auth/signup', { email: other, password, displayName: 'Other', invitation: code });
    assert.equal(res.statusCode, 403, res.body);
    assert.equal((await app.inject({ method: 'GET', url: `/api/auth/invitations/${code}` })).statusCode, 404);
    res = await post('/api/auth/signup', { email, password, displayName: 'Again', invitation: code });
    assert.equal(res.statusCode, 409, res.body);
    const [{ n }] = (await db.query(sql`SELECT count(*)::int AS n FROM users WHERE email = ${other}`)) as [
      { n: number },
    ];
    assert.equal(n, 0);
  });

  await t.test('a wrong password, or an unknown email, is refused alike', async () => {
    const wrong = await post('/api/auth/login', { email, password: 'not the password' });
    const unknown = await post('/api/auth/login', { email: `nobody-${mark}@auth.test`, password });
    assert.equal(wrong.statusCode, 401);
    assert.equal(unknown.statusCode, 401);
    assert.equal(wrong.json().error, unknown.json().error);
    assert.equal(sessionOf(wrong), undefined);
  });

  await t.test('changing the password needs the current one, and signs other sessions out', async () => {
    const res = await post('/api/auth/login', { email, password });
    assert.equal(res.statusCode, 200, res.body);
    const second = sessionOf(res)!;
    assert.equal((await me(second)).statusCode, 200);

    const newPassword = 'another long password';
    let change = await post('/api/auth/password', { currentPassword: 'wrong', newPassword }, session);
    assert.equal(change.statusCode, 400, change.body);
    change = await post('/api/auth/password', { currentPassword: password, newPassword }, session);
    assert.equal(change.statusCode, 200, change.body);
    assert.equal((await me(session)).statusCode, 200, 'this session stays');
    assert.equal((await me(second)).statusCode, 401, 'the other is signed out');
    assert.equal((await post('/api/auth/login', { email, password })).statusCode, 401);
    assert.equal((await post('/api/auth/login', { email, password: newPassword })).statusCode, 200);
  });

  await t.test('signing out ends the session', async () => {
    const res = await post('/api/auth/logout', {}, session);
    assert.equal(res.statusCode, 200);
    assert.equal(sessionOf(res), '');
    assert.equal((await me(session)).statusCode, 401);
    assert.equal(
      (await app.inject({ method: 'GET', url: '/api/versions', cookies: { [SESSION_COOKIE]: session! } })).statusCode,
      401,
    );
  });
});
