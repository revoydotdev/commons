#!/usr/bin/env node
/**
 * Commons deployment acceptance runner.
 *
 * Executes the five Phase-1/Phase-7 acceptance checks against a live Commons
 * API base URL:
 *   1. public config is exposed without private settings
 *   2. membership application signup -> approval provisions a directory member
 *   3. CMS draft update -> publish makes the content live
 *   4. a disabled plugin status endpoint returns 404 plugin_not_enabled
 *   5. /api/healthz is never green when any probe is unknown/down/degraded
 *
 * @license AGPL-3.0-or-later
 * Copyright SL Revoy / Commons contributors
 */

import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const ADMIN_ACTOR = Object.freeze({
  username: 'acceptance-admin',
  email: 'acceptance-admin@example.org',
  role: 'admin',
});

function describeError(error) {
  return error instanceof Error ? error.message : String(error);
}

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function asArray(value) {
  if (Array.isArray(value)) return value;
  if (!value || typeof value !== 'object') return [];
  for (const key of ['members', 'results', 'items', 'blocks', 'data']) {
    if (Array.isArray(value[key])) return value[key];
  }
  return [];
}

function findPrivateKeys(value, path = '$', found = []) {
  if (Array.isArray(value)) {
    value.forEach((item, index) => findPrivateKeys(item, `${path}[${index}]`, found));
    return found;
  }
  if (!value || typeof value !== 'object') return found;
  for (const [key, child] of Object.entries(value)) {
    if (/(password|secret|token|credential|private.?key)/i.test(key)) {
      found.push(`${path}.${key}`);
    }
    findPrivateKeys(child, `${path}.${key}`, found);
  }
  return found;
}

/**
 * Run all acceptance checks against a live Commons API.
 * @param {{ baseUrl: string, fetchImpl?: typeof fetch }} options
 * @returns {Promise<{
 *   ok: boolean,
 *   baseUrl: string,
 *   passed: number,
 *   failed: number,
 *   checks: Array<{ name: string, ok: boolean, detail?: object, error?: string }>
 * }>}
 */
export async function runAcceptance({ baseUrl, fetchImpl = globalThis.fetch } = {}) {
  if (typeof baseUrl !== 'string' || baseUrl.trim() === '') {
    throw new TypeError('runAcceptance requires a non-empty baseUrl');
  }
  if (typeof fetchImpl !== 'function') {
    throw new TypeError('runAcceptance requires a fetch implementation');
  }

  const normalizedBase = baseUrl.trim().replace(/\/+$/, '');
  const base = new URL(normalizedBase);
  if (!base.pathname.endsWith('/')) base.pathname = `${base.pathname}/`;

  async function request(pathname, { method = 'GET', body } = {}) {
    const init = { method, headers: { accept: 'application/json' } };
    if (body !== undefined) {
      init.headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const url = new URL(pathname, base);
    const response = await fetchImpl(url, init);
    let data = null;
    let text = '';
    if (typeof response.text === 'function') {
      text = await response.text();
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = text;
      }
    } else if (typeof response.json === 'function') {
      try {
        data = await response.json();
      } catch {
        data = null;
      }
      text = data === null ? '' : JSON.stringify(data);
    }
    return { status: response.status, data, text };
  }

  const runId = randomUUID().replace(/-/g, '').slice(0, 12);
  const checks = [];

  async function runCheck(name, fn) {
    try {
      const detail = await fn();
      checks.push({ name, ok: true, ...(detail ? { detail } : {}) });
    } catch (error) {
      checks.push({ name, ok: false, error: describeError(error) });
    }
  }

  await runCheck('public-config', async () => {
    const res = await request('/api/config/public');
    check(res.status === 200, `expected 200 from /api/config/public, got ${res.status}`);
    check(res.data && typeof res.data === 'object', 'public config response must be an object');
    check(res.data.org && typeof res.data.org === 'object', 'public config must include org');
    for (const key of ['name', 'shortName', 'slug', 'domain', 'portalUrl', 'cloudUrl']) {
      check(
        typeof res.data.org[key] === 'string' && res.data.org[key].trim() !== '',
        `public config org.${key} must be a non-empty string`,
      );
    }
    check(Array.isArray(res.data.plugins), 'public config plugins must be an array');
    const privateKeys = findPrivateKeys(res.data);
    check(privateKeys.length === 0, `public config exposed private keys: ${privateKeys.join(', ')}`);
    return { domain: res.data.org.domain, plugins: res.data.plugins };
  });

  await runCheck('membership-signup-provision', async () => {
    const username = `acceptance-${runId}`;
    const email = `${username}@example.org`;
    const applyRes = await request('/api/membership/apply', {
      method: 'POST',
      body: {
        email,
        displayName: 'Acceptance Member',
        bio: 'Automated acceptance check.',
      },
    });
    check(
      applyRes.status === 200 || applyRes.status === 201,
      `membership apply returned ${applyRes.status}: ${applyRes.text}`,
    );
    const application = applyRes.data?.application ?? applyRes.data;
    const applicationId = application?.id ?? applyRes.data?.id;
    check(typeof applicationId === 'string' && applicationId.length > 0, 'apply response missing application id');

    const approveRes = await request('/api/membership/approve', {
      method: 'POST',
      body: { id: applicationId, actor: ADMIN_ACTOR },
    });
    check(
      approveRes.status === 200 || approveRes.status === 201,
      `membership approve returned ${approveRes.status}: ${approveRes.text}`,
    );
    const approvedUsername = approveRes.data?.member?.username ?? approveRes.data?.username;
    check(
      typeof approvedUsername === 'string' && approvedUsername.length > 0,
      'approve response missing provisioned username',
    );

    const membersRes = await request('/api/members');
    check(membersRes.status === 200, `members list returned ${membersRes.status}: ${membersRes.text}`);
    const members = asArray(membersRes.data);
    const provisioned = members.some(
      (member) =>
        member &&
        (member.username === approvedUsername ||
          member.email === email ||
          JSON.stringify(member).includes(email)),
    );
    check(provisioned, `provisioned member ${approvedUsername} not present in /api/members`);
    return { applicationId, username: approvedUsername, email };
  });

  await runCheck('cms-draft-publish', async () => {
    const marker = `Commons acceptance ${runId}`;
    const html = `<h1>${marker}</h1>`;
    const draftRes = await request('/api/cms/blocks/home/draft', {
      method: 'PUT',
      body: { html, actor: ADMIN_ACTOR },
    });
    check(draftRes.status === 200, `CMS draft returned ${draftRes.status}: ${draftRes.text}`);
    const publishRes = await request('/api/cms/blocks/home/publish', {
      method: 'POST',
      body: { actor: ADMIN_ACTOR },
    });
    check(
      publishRes.status === 200 || publishRes.status === 201,
      `CMS publish returned ${publishRes.status}: ${publishRes.text}`,
    );
    const blocksRes = await request('/api/cms/blocks');
    check(blocksRes.status === 200, `CMS blocks returned ${blocksRes.status}: ${blocksRes.text}`);
    const blocks = asArray(blocksRes.data);
    const block = blocks.find((item) => item && item.key === 'home');
    check(block, 'published CMS block "home" not found');
    check(
      typeof block.liveHtml === 'string' && block.liveHtml.includes(marker),
      'published block liveHtml does not contain the draft marker',
    );
    return { key: 'home', marker };
  });

  await runCheck('disabled-plugin-404', async () => {
    const configRes = await request('/api/config/public');
    check(configRes.status === 200, `public config returned ${configRes.status}`);
    const enabled = Array.isArray(configRes.data?.plugins) ? configRes.data.plugins : [];
    const candidates = ['nextcloud', 'nocodb', 'mail'];
    const disabled = candidates.find((id) => !enabled.includes(id)) ?? 'acceptance-disabled';
    const res = await request(`/api/plugins/${encodeURIComponent(disabled)}/status`);
    check(res.status === 404, `expected 404 for disabled plugin "${disabled}", got ${res.status}: ${res.text}`);
    check(
      res.data && res.data.error === 'plugin_not_enabled',
      `expected plugin_not_enabled error, got ${res.text}`,
    );
    return { plugin: disabled, status: 404 };
  });

  await runCheck('health-not-green-on-unknown-or-down', async () => {
    const res = await request('/api/healthz');
    check(res.data && typeof res.data === 'object', `healthz response is not JSON: ${res.text}`);
    const probes = Array.isArray(res.data.probes) ? res.data.probes : [];
    const badProbes = probes.filter((probe) => probe?.status !== 'ok');
    const counts = res.data.counts && typeof res.data.counts === 'object' ? res.data.counts : null;
    const badCounts = counts
      ? ['unknown', 'down', 'degraded'].filter((key) => Number(counts[key] ?? 0) > 0)
      : [];

    if (badProbes.length > 0 || badCounts.length > 0 || res.data.status !== 'ok') {
      check(
        res.status !== 200,
        `healthz returned HTTP 200 while status=${String(res.data.status)} badProbes=${badProbes.length} badCounts=${badCounts.join(',')}`,
      );
      check(
        res.data.status !== 'ok',
        'healthz aggregate status must never be ok when probes are unknown/down/degraded',
      );
      check(
        res.status === 503,
        `expected 503 for non-ok health, got ${res.status}: ${res.text}`,
      );
    }
    if (res.status === 200) {
      check(res.data.status === 'ok', 'HTTP 200 healthz must report status ok');
      check(probes.length > 0, 'HTTP 200 healthz must include a probe (empty probes are unknown)');
      check(badProbes.length === 0, `HTTP 200 healthz contained non-ok probes: ${badProbes.map((p) => p?.name).join(', ')}`);
    }
    return {
      httpStatus: res.status,
      status: res.data.status,
      probes: probes.map((probe) => `${probe?.name ?? 'probe'}=${probe?.status ?? 'unknown'}`),
    };
  });

  const failed = checks.filter((item) => !item.ok).length;
  return {
    ok: failed === 0,
    baseUrl: normalizedBase,
    passed: checks.length - failed,
    failed,
    checks,
  };
}

const isMain =
  typeof process.argv[1] === 'string' && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const baseUrl =
    process.argv[2] ?? process.env.COMMONS_ACCEPTANCE_BASE_URL ?? 'http://127.0.0.1:5000';
  const report = await runAcceptance({ baseUrl });
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = report.ok ? 0 : 1;
}
