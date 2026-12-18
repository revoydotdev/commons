/**
 * Full end-to-end integration suite for the Commons API wiring.
 *
 * Spins up one HTTP server on an ephemeral port that composes `createCommonsApp`
 * with the extended router and the auth/webmail/listserv/forum modules, then
 * drives the complete member journey over real HTTP:
 *   login -> 3-cookie SSO -> refresh rotation -> forward-auth session ->
 *   webmail inbound -> reply-relay thread -> drafts -> listserv fanout job ->
 *   forum plugin health/reconcile.
 *
 * @license AGPL-3.0-or-later
 * Copyright SL Revoy / Commons contributors
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

import { createCommonsApp } from '../src/app.mjs';
import { createExtendedRouter } from '../src/routes-extended.mjs';
import { createAuthModule } from '../../../modules/auth/server.mjs';
import { createWebmailModule } from '../../../modules/webmail/server.mjs';
import { createListservModule } from '../../../modules/webmail/listserv.mjs';
import { createForumPlugin } from '../../../plugins/forum/plugin.mjs';
import { createInMemoryIdentityAdapter } from '../../../packages/core/src/identity.mjs';

const MEMBER_EMAIL = 'alice@example.org';
const MEMBER_USERNAME = 'alice';
const MEMBER_PASSWORD = 'CHANGE_ME';
const TEST_SECRET = 'CHANGE_ME-CHANGE_ME';
const ACTOR = {
  id: 'usr_alice',
  username: MEMBER_USERNAME,
  email: MEMBER_EMAIL,
  displayName: 'Example Member',
  role: 'admin',
  groups: ['org-members', 'proj-alpha'],
};

function makeConfig() {
  return {
    org: {
      name: 'Example Organization',
      shortName: 'Example',
      slug: 'example',
      domain: 'example.org',
    },
    policy: {
      siloPrefix: 'proj-',
      hiddenSilos: ['proj-superadmin'],
    },
  };
}

function collectCookies(response) {
  if (typeof response.headers.getSetCookie === 'function') {
    return response.headers.getSetCookie();
  }
  const raw = response.headers.get('set-cookie');
  return raw ? [raw] : [];
}

function cookieNames(headers) {
  return headers
    .map((header) => {
      const eq = header.indexOf('=');
      return eq > 0 ? header.slice(0, eq).trim() : '';
    })
    .filter(Boolean);
}

function refreshTokenFromBody(body) {
  let found = null;
  const visit = (value, key) => {
    if (found !== null) return;
    if (typeof value === 'string') {
      if (/^refresh_?token$/i.test(key || '') && value.trim()) found = value.trim();
      return;
    }
    if (!value || typeof value !== 'object') return;
    for (const [childKey, childValue] of Object.entries(value)) visit(childValue, childKey);
  };
  visit(body, '');
  return found;
}

function refreshTokenFromCookies(headers) {
  for (const header of headers) {
    const first = header.split(';')[0];
    const eq = first.indexOf('=');
    if (eq <= 0) continue;
    const name = first.slice(0, eq).trim();
    const value = first.slice(eq + 1).trim();
    if (/refresh/i.test(name) && value) {
      try {
        return decodeURIComponent(value);
      } catch {
        return value;
      }
    }
  }
  return null;
}

async function readJson(response) {
  const text = await response.text();
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return { raw: text };
  }
}

function candidateTokens(value) {
  const priority = [];
  const fallback = [];
  const visit = (node, key) => {
    if (typeof node === 'string') {
      if (!node.trim()) return;
      if (/threadToken|thread_token|replyToken|reply_token/i.test(key || '')) priority.push(node);
      else if (/(token|thread.*id|thread.*key)/i.test(key || '')) fallback.push(node);
      return;
    }
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item, key);
      return;
    }
    for (const [childKey, childValue] of Object.entries(node)) visit(childValue, childKey);
  };
  visit(value, '');
  return [...new Set([...priority, ...fallback])];
}

async function resolveThreadToken(baseUrl, inboundPayload) {
  const candidates = candidateTokens(inboundPayload);
  const inboxResponse = await fetch(`${baseUrl}/api/webmail/inbox`);
  assert.equal(inboxResponse.status, 200, 'inbox should be readable');
  const inbox = await readJson(inboxResponse);
  for (const token of candidateTokens(inbox)) candidates.push(token);
  for (const token of new Set(candidates)) {
    const response = await fetch(`${baseUrl}/api/webmail/threads/${encodeURIComponent(token)}`);
    if (response.status === 200) return { token, thread: await readJson(response) };
  }
  return null;
}

test('Commons API end-to-end: auth, webmail, listserv, and forum plugin', async () => {
  const config = makeConfig();
  const identity = createInMemoryIdentityAdapter();
  identity.provisionUser({
    username: MEMBER_USERNAME,
    email: MEMBER_EMAIL,
    displayName: 'Example Member',
    groups: ['org-members', 'proj-alpha'],
    password: MEMBER_PASSWORD,
  });

  const app = createCommonsApp({
    config,
    enabledPlugins: ['mail'],
    identity,
  });
  const { jobs, commands, directory, pluginMap } = app.ctx;
  const mailPlugin = pluginMap.get('mail') ?? null;

  const auth = createAuthModule({
    config: app.ctx.config,
    identity,
    secret: TEST_SECRET,
  });
  const webmail = createWebmailModule({ mailPlugin, commands, jobs });
  const listserv = createListservModule({ jobs, directory });

  const desiredSite = {
    registration_mode: 'Closed',
    private_instance: true,
    federation_enabled: false,
    enable_downvotes: false,
    require_email_verification: false,
    captcha_enabled: false,
  };
  const forumPlugin = createForumPlugin({
    healthProbe: async () => ({ status: 'ok' }),
    desired: desiredSite,
    observed: { ...desiredSite },
  });

  const extended = createExtendedRouter({ auth, webmail, listserv, forumPlugin });

  const server = createServer((req, res) => {
    extended(req, res)
      .then(async (handled) => {
        if (!handled) await app.handler(req, res);
      })
      .catch(() => {
        if (!res.headersSent) {
          res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: 'internal_error' }));
        } else {
          res.end();
        }
      });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Core app still answers through the same composed server.
    const configResponse = await fetch(`${baseUrl}/api/config/public`);
    assert.equal(configResponse.status, 200, 'core app route should remain reachable');

    // 1. Login -> three SSO cookies.
    const loginResponse = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: MEMBER_EMAIL, password: MEMBER_PASSWORD }),
    });
    assert.equal(loginResponse.status, 200, 'valid credentials should log in');
    const loginBody = await readJson(loginResponse);
    const loginCookies = collectCookies(loginResponse);
    assert.equal(loginCookies.length, 3, 'login should emit exactly three SSO cookies');
    assert.equal(new Set(cookieNames(loginCookies)).size, 3, 'the three cookies should have distinct names');
    const initialRefreshToken = refreshTokenFromBody(loginBody) ?? refreshTokenFromCookies(loginCookies);
    assert.ok(initialRefreshToken, 'login should expose a refresh token');

    // Invalid credentials are rejected.
    const badLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: MEMBER_EMAIL, password: 'wrong-password' }),
    });
    assert.equal(badLogin.status, 401, 'wrong password should be rejected');

    // 2. Refresh rotation: first use succeeds with new cookies, replay fails.
    const refreshResponse = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ refreshToken: initialRefreshToken }),
    });
    assert.equal(refreshResponse.status, 200, 'refresh should succeed');
    const refreshBody = await readJson(refreshResponse);
    const refreshCookies = collectCookies(refreshResponse);
    assert.equal(refreshCookies.length, 3, 'refresh should reissue three SSO cookies');
    const rotatedRefreshToken = refreshTokenFromBody(refreshBody) ?? refreshTokenFromCookies(refreshCookies);
    assert.ok(rotatedRefreshToken, 'refresh should return a rotated refresh token');
    assert.notEqual(rotatedRefreshToken, initialRefreshToken, 'refresh token should rotate');
    assert.notDeepEqual(
      refreshCookies,
      loginCookies,
      'SSO cookies should be reissued with rotated values',
    );

    const replayRefresh = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ refreshToken: initialRefreshToken }),
    });
    assert.equal(replayRefresh.status, 401, 'replayed refresh token must be rejected');

    // 3. Forward-auth session check.
    const sessionResponse = await fetch(`${baseUrl}/api/auth/session`, {
      headers: {
        'Remote-Email': MEMBER_EMAIL,
        'Remote-User': MEMBER_USERNAME,
        'Remote-Name': 'Example Member',
        'Remote-Groups': 'org-members,proj-alpha',
      },
    });
    assert.equal(sessionResponse.status, 200, 'forward-auth session should be accepted');
    const sessionBody = await readJson(sessionResponse);
    assert.equal(sessionBody.authenticated, true);
    assert.ok(JSON.stringify(sessionBody).includes(MEMBER_EMAIL), 'session should identify the member');

    const anonymousSession = await fetch(`${baseUrl}/api/auth/session`);
    assert.equal(anonymousSession.status, 401, 'missing forward-auth headers should be unauthenticated');

    // 4. Webmail inbound creates a thread.
    const inboundResponse = await fetch(`${baseUrl}/api/webmail/inbound`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        from: 'external@example.org',
        sender: 'external@example.org',
        to: 'support@example.org',
        recipient: 'support@example.org',
        subject: 'Help with membership',
        text: 'Hello support, I need a hand.',
        body: 'Hello support, I need a hand.',
        html: '<p>Hello support, I need a hand.</p>',
        messageId: '<inbound-1@example.org>',
        headers: { 'message-id': '<inbound-1@example.org>' },
      }),
    });
    assert.equal(inboundResponse.status, 201, 'inbound message should be accepted');
    const inboundBody = await readJson(inboundResponse);

    const resolvedThread = await resolveThreadToken(baseUrl, inboundBody);
    assert.ok(resolvedThread, 'inbound message should yield a readable thread');
    assert.ok(
      JSON.stringify(resolvedThread.thread).includes('Help with membership'),
      'thread should contain the inbound message',
    );

    // 5. Reply-relay through the thread.
    const replyResponse = await fetch(
      `${baseUrl}/api/webmail/threads/${encodeURIComponent(resolvedThread.token)}/reply`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ body: 'Reply from the support desk', actor: ACTOR }),
      },
    );
    assert.equal(replyResponse.status, 201, 'thread reply should be accepted');
    const replyBody = await readJson(replyResponse);
    assert.ok(replyBody, 'reply should return a payload');

    const updatedThreadResponse = await fetch(
      `${baseUrl}/api/webmail/threads/${encodeURIComponent(resolvedThread.token)}`,
    );
    assert.equal(updatedThreadResponse.status, 200, 'thread should remain readable after reply');
    const updatedThread = await readJson(updatedThreadResponse);
    assert.ok(
      JSON.stringify(updatedThread).includes('Reply from the support desk'),
      'thread should include the relayed reply',
    );

    const missingThread = await fetch(`${baseUrl}/api/webmail/threads/does-not-exist`);
    assert.equal(missingThread.status, 404, 'unknown thread should return 404');

    // 6. Drafts persist.
    const draftResponse = await fetch(`${baseUrl}/api/webmail/drafts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        mailbox: 'support@example.org',
        from: 'support@example.org',
        to: 'external@example.org',
        subject: 'Draft subject',
        body: 'Draft body',
        text: 'Draft body',
        actor: ACTOR,
      }),
    });
    assert.equal(draftResponse.status, 201, 'draft should be saved');
    const draftListResponse = await fetch(`${baseUrl}/api/webmail/drafts`);
    assert.equal(draftListResponse.status, 200, 'drafts should list');
    const draftList = await readJson(draftListResponse);
    assert.ok(JSON.stringify(draftList).includes('Draft subject'), 'saved draft should appear in draft list');

    // 7. Listserv fanout plans and enqueues a job.
    const jobIdsBefore = new Set(jobs.listJobs().map((job) => job.id));
    const fanoutResponse = await fetch(`${baseUrl}/api/listserv/fanout`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        listName: 'announce',
        silo: 'alpha',
        subject: 'Monthly notice',
        body: 'Hello list members',
        actor: ACTOR,
      }),
    });
    assert.equal(fanoutResponse.status, 202, 'fanout plan should be accepted');
    const fanoutBody = await readJson(fanoutResponse);
    const addedJobs = jobs.listJobs().filter((job) => !jobIdsBefore.has(job.id));
    const fanoutJob =
      addedJobs.find((job) => /fanout|list/i.test(job.type) || JSON.stringify(job).includes('announce')) ??
      addedJobs[0];
    assert.ok(
      fanoutJob || JSON.stringify(fanoutBody).includes('announce'),
      'fanout should enqueue a job or return a plan referencing the list',
    );
    if (fanoutJob) {
      assert.ok(
        /fanout|list/i.test(fanoutJob.type) || JSON.stringify(fanoutJob).includes('announce'),
        'fanout job should reference listserv fanout semantics',
      );
    }

    // 8. Forum plugin health and reconcile through status endpoint.
    const forumResponse = await fetch(`${baseUrl}/api/plugins/forum/status`);
    assert.equal(forumResponse.status, 200, 'forum plugin status should be readable');
    const forumBody = await readJson(forumResponse);
    assert.equal(forumBody.status, 'ok', 'forum health should be ok');
    assert.equal(forumBody.health?.status, 'ok', 'forum health report should be included');
    assert.ok(forumBody.reconcile, 'forum reconcile report should be included');
    assert.equal(forumBody.reconcile.driftCount, 0, 'forum desired and observed state should match');
    assert.equal(forumBody.reconcile.inSync, true, 'forum reconcile should report in-sync');
  } finally {
    await new Promise((resolve) => {
      server.close(() => resolve());
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    });
  }
});
