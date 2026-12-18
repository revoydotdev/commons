/**
 * Unit tests for the Commons auth module, JWT helpers and 3-cookie sessions.
 * @license AGPL-3.0-or-later
 * @copyright SL Revoy / Commons contributors
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { createInMemoryIdentityAdapter } from '../../../packages/core/src/index.mjs';
import { signJwt, verifyJwt } from '../jwt.mjs';
import { buildSessionCookies, logoutCookies } from '../cookies.mjs';
import { createAuthModule } from '../server.mjs';

const SECRET = 'CHANGE_ME';
const CONFIG = {
  slug: 'portal',
  domain: 'example.org',
  secure: true,
  policy: {
    roleGroups: { admins: 'org-admins', members: 'org-members' },
    siloPrefix: 'proj-',
    capabilityPrefix: 'cap-',
    hiddenSilos: ['proj-superadmin'],
    superAdmins: [],
  },
};

test('JWT sign/verify round-trips claims with exp and rejects tampering/expiry', () => {
  const token = signJwt(
    { sub: 'usr_ada', email: 'ada@example.org', groups: ['org-members', 'proj-alpha'] },
    SECRET,
    { expiresInSec: 60 },
  );
  const claims = verifyJwt(token, SECRET);
  assert.ok(claims);
  assert.equal(claims.sub, 'usr_ada');
  assert.equal(claims.email, 'ada@example.org');
  assert.ok(claims.exp > Math.floor(Date.now() / 1000));
  assert.ok(typeof claims.iat === 'number');

  const [header, payload, signature] = token.split('.');
  const tamperedPayload = Buffer.from(
    JSON.stringify({ ...JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')), sub: 'usr_mallory' }),
  ).toString('base64url');
  assert.equal(verifyJwt(`${header}.${tamperedPayload}.${signature}`, SECRET), null);

  const flip = (ch) => (ch === 'A' ? 'B' : 'A');
  const tamperedSignature = `${signature.slice(0, 10)}${flip(signature[10])}${signature.slice(11)}`;
  assert.equal(verifyJwt(`${header}.${payload}.${tamperedSignature}`, SECRET), null);
  assert.equal(verifyJwt(token, 'another-secret'), null);
  assert.equal(verifyJwt('not.a.jwt', SECRET), null);
  assert.equal(verifyJwt(`${header}.${payload}`, SECRET), null);

  const expired = signJwt({ sub: 'usr_ada' }, SECRET, { expiresInSec: -10 });
  assert.equal(verifyJwt(expired, SECRET), null);

  const noneHeader = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  assert.equal(verifyJwt(`${noneHeader}.${payload}.${signature}`, SECRET), null);
});

test('buildSessionCookies emits sid/refresh HttpOnly and readable csrf, logout clears all three', () => {
  const cookies = buildSessionCookies({
    slug: 'portal',
    domain: 'example.org',
    secure: true,
    accessToken: 'access-token',
    refreshToken: 'refresh-token',
    csrfToken: 'csrf-token',
  });

  assert.equal(cookies.length, 3);
  const sid = cookies.find((c) => c.startsWith('portal.sid='));
  const refresh = cookies.find((c) => c.startsWith('portal.refresh='));
  const csrf = cookies.find((c) => c.startsWith('portal.csrf='));
  assert.ok(sid && refresh && csrf);

  assert.match(sid, /^portal\.sid=access-token;/);
  assert.match(sid, /HttpOnly/);
  assert.match(sid, /Secure/);
  assert.match(sid, /Domain=example\.org/);
  assert.match(sid, /SameSite=Lax/);

  assert.match(refresh, /^portal\.refresh=refresh-token;/);
  assert.match(refresh, /HttpOnly/);

  assert.match(csrf, /^portal\.csrf=csrf-token;/);
  assert.doesNotMatch(csrf, /HttpOnly/);
  assert.match(csrf, /SameSite=Lax/);

  const cleared = logoutCookies({ slug: 'portal', domain: 'example.org', secure: true });
  assert.equal(cleared.length, 3);
  for (const name of ['portal.sid', 'portal.refresh', 'portal.csrf']) {
    const cookie = cleared.find((c) => c.startsWith(`${name}=;`));
    assert.ok(cookie, `expected clearing cookie for ${name}`);
    assert.match(cookie, /Max-Age=0/);
    assert.match(cookie, /Expires=Thu, 01 Jan 1970 00:00:00 GMT/);
  }
  assert.doesNotMatch(cleared.find((c) => c.startsWith('portal.csrf=')), /HttpOnly/);

  const insecure = buildSessionCookies({
    slug: 'portal',
    secure: false,
    accessToken: 'a',
    refreshToken: 'r',
    csrfToken: 'c',
  });
  for (const cookie of insecure) {
    assert.doesNotMatch(cookie, /Secure/);
    assert.doesNotMatch(cookie, /Domain=/);
  }
});

test('login issues access + refresh + csrf cookies and verifies signed access token', async () => {
  const identity = createInMemoryIdentityAdapter();
  identity.provisionUser({
    username: 'ada',
    email: 'ada@example.org',
    displayName: 'Ada Researcher',
    groups: ['org-members', 'proj-alpha'],
    password: 'correct-horse',
  });
  const auth = createAuthModule({ config: CONFIG, identity, secret: SECRET });

  const bad = await auth.login('ada@example.org', 'wrong-password');
  assert.equal(bad, null);

  const session = await auth.login('ada@example.org', 'correct-horse');
  assert.ok(session);
  assert.equal(session.profile.username, 'ada');
  assert.equal(session.profile.email, 'ada@example.org');
  assert.ok(session.accessToken);
  assert.ok(session.refreshToken);
  assert.ok(session.csrfToken);
  assert.equal(session.cookies.length, 3);
  assert.ok(session.cookies.some((c) => c.startsWith('portal.sid=')));

  const claims = verifyJwt(session.accessToken, SECRET);
  assert.equal(claims.sub, session.profile.id);
  assert.equal(claims.email, 'ada@example.org');
  assert.ok(claims.exp > Math.floor(Date.now() / 1000));

  const built = auth.buildSessionCookies(session.tokens);
  assert.equal(built.length, 3);
  assert.ok(built.some((c) => c.startsWith('portal.csrf=')));
  const cleared = auth.logoutCookies();
  assert.equal(cleared.length, 3);
  assert.ok(cleared.every((c) => c.includes('Max-Age=0')));
});

test('refresh rotates tokens and rejects replay of the revoked refresh token', async () => {
  const identity = createInMemoryIdentityAdapter();
  identity.provisionUser({
    username: 'ada',
    email: 'ada@example.org',
    groups: ['org-members', 'proj-alpha'],
    password: 'correct-horse',
  });
  const auth = createAuthModule({ config: CONFIG, identity, secret: SECRET });

  const first = await auth.login('ada@example.org', 'correct-horse');
  const second = await auth.refresh(first.refreshToken);
  assert.ok(second);
  assert.notEqual(second.refreshToken, first.refreshToken);
  assert.notEqual(second.accessToken, first.accessToken);
  assert.equal(second.profile.email, 'ada@example.org');
  assert.equal(second.cookies.length, 3);

  const replay = await auth.refresh(first.refreshToken);
  assert.equal(replay, null);

  const third = await auth.refresh(second.refreshToken);
  assert.ok(third);
  assert.notEqual(third.refreshToken, second.refreshToken);

  assert.equal(await auth.refresh('never-issued'), null);
  assert.equal(await auth.refresh(''), null);
  assert.equal(await auth.refresh(null), null);
});

test('legacyUpgradeHook lazily upgrades a legacy credential after identity miss', async () => {
  let upgraded = false;
  const calls = [];
  const identity = {
    async authenticate(email, pw) {
      calls.push({ email, pw, upgraded });
      if (!upgraded) return null;
      if (email !== 'legacy@example.org' || pw !== 'old-password') return null;
      return {
        id: 'usr_legacy',
        username: 'legacy',
        email: 'legacy@example.org',
        displayName: 'Legacy Member',
        groups: ['org-members'],
      };
    },
  };
  const auth = createAuthModule({
    config: CONFIG,
    identity,
    secret: SECRET,
    async legacyUpgradeHook(email, pw) {
      if (email !== 'legacy@example.org' || pw !== 'old-password') return false;
      upgraded = true;
      return true;
    },
  });

  assert.equal(await auth.login('legacy@example.org', 'bad-password'), null);
  assert.equal(upgraded, false);

  const session = await auth.login('legacy@example.org', 'old-password');
  assert.ok(session);
  assert.equal(upgraded, true);
  assert.equal(session.profile.id, 'usr_legacy');
  assert.equal(session.profile.username, 'legacy');
  assert.ok(calls.length >= 3);
});

test('legacyUpgradeHook may return the upgraded profile directly', async () => {
  const identity = { authenticate: async () => null };
  const auth = createAuthModule({
    config: CONFIG,
    identity,
    secret: SECRET,
    legacyUpgradeHook: async () => ({
      id: 'usr_migrated',
      username: 'migrated',
      email: 'migrated@example.org',
      displayName: 'Migrated Member',
      groups: ['org-members', 'proj-alpha'],
    }),
  });

  const session = await auth.login('migrated@example.org', 'legacy-password');
  assert.ok(session);
  assert.equal(session.profile.id, 'usr_migrated');
  assert.deepEqual(session.profile.silos, ['alpha']);
});

test('verifyForwardAuth parses Remote-User/Remote-Email/Remote-Groups into a principal', () => {
  const identity = { authenticate: async () => null };
  const auth = createAuthModule({ config: CONFIG, identity, secret: SECRET });

  const lower = auth.verifyForwardAuth({
    'remote-user': 'ada',
    'remote-email': 'Ada@Example.org',
    'remote-groups': 'org-admins, proj-alpha, cap-cms, proj-superadmin',
  });
  assert.ok(lower);
  assert.equal(lower.username, 'ada');
  assert.equal(lower.email, 'ada@example.org');
  assert.equal(lower.role, 'admin');
  assert.equal(lower.principal.isAdmin, true);
  assert.equal(lower.principal.isMember, false);
  assert.deepEqual(lower.silos, ['alpha']);
  assert.deepEqual(lower.capabilities, ['cms']);
  assert.deepEqual(lower.principal.groups, ['org-admins', 'proj-alpha', 'cap-cms', 'proj-superadmin']);

  const capitalized = auth.verifyForwardAuth({
    'Remote-User': 'bob',
    'Remote-Email': 'bob@example.org',
    'Remote-Groups': 'org-members',
  });
  assert.equal(capitalized.role, 'member');
  assert.equal(capitalized.principal.isMember, true);
  assert.deepEqual(capitalized.silos, []);

  assert.equal(auth.verifyForwardAuth({ 'remote-email': 'bob@example.org' }), null);
  assert.equal(auth.verifyForwardAuth({ 'remote-user': 'bob' }), null);
  assert.equal(auth.verifyForwardAuth({}), null);
  assert.equal(auth.verifyForwardAuth(null), null);
});
