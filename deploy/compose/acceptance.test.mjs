/**
 * Live HTTP acceptance tests for the deployment acceptance runner.
 * Starts an in-process createCommonsApp server on port 0 and runs all five
 * acceptance checks against it.
 * @license AGPL-3.0-or-later
 * Copyright SL Revoy / Commons contributors
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { createCommonsApp } from '../../apps/api/src/app.mjs';
import { runAcceptance } from './acceptance.mjs';

function makeConfig() {
  return {
    org: {
      name: 'Example Civic Network',
      shortName: 'Example',
      slug: 'example',
      domain: 'example.org',
      portalUrl: 'https://portal.example.org',
      cloudUrl: 'https://cloud.example.org',
      contactEmail: 'private-contact@example.org',
    },
    policy: {
      roleGroups: { admins: 'org-admins', members: 'org-members' },
      siloPrefix: 'proj-',
      capabilityPrefix: 'cap-',
      superAdmins: ['admin@example.org'],
    },
    databasePassword: 'not-for-public-config',
    plugins: {
      mail: { domain: 'example.org' },
    },
  };
}

function pluginWithHealth(report) {
  return {
    id: 'mail',
    contractVersion: 1,
    capabilities: ['mail.reply'],
    async onUserProvisioned() {},
    async reconcile() {
      return { status: report.status, inSync: false, items: [] };
    },
    async repair() {
      return { pluginId: 'mail', repaired: [], failed: [] };
    },
    async health() {
      return report;
    },
    versionPins: {},
  };
}

async function startApp(plugin) {
  const app = createCommonsApp({
    config: makeConfig(),
    enabledPlugins: ['mail'],
    plugins: [plugin],
  });
  const server = await app.start(0, '127.0.0.1');
  const address = server.address();
  return { app, baseUrl: `http://127.0.0.1:${address.port}` };
}

function healthCheck(report) {
  return report.checks.find((item) => item.name === 'health-not-green-on-unknown-or-down');
}

test('runAcceptance passes all five checks against a live app with unknown provider health', async () => {
  const { app, baseUrl } = await startApp(
    pluginWithHealth({
      status: 'unknown',
      probes: [{ name: 'smtp', status: 'unknown' }],
    }),
  );
  try {
    const report = await runAcceptance({ baseUrl });
    assert.equal(report.ok, true, JSON.stringify(report.checks, null, 2));
    assert.equal(report.passed, 5);
    assert.equal(report.failed, 0);
    const health = healthCheck(report);
    assert.equal(health.detail.httpStatus, 503);
    assert.equal(health.detail.status, 'unknown');
    assert.ok(report.checks.some((item) => item.name === 'disabled-plugin-404' && item.ok));
  } finally {
    await app.close();
  }
});

test('runAcceptance passes all five checks against a live app with down provider health', async () => {
  const { app, baseUrl } = await startApp(
    pluginWithHealth({
      status: 'down',
      probes: [{ name: 'smtp', status: 'down' }],
    }),
  );
  try {
    const report = await runAcceptance({ baseUrl });
    assert.equal(report.ok, true, JSON.stringify(report.checks, null, 2));
    assert.equal(report.passed, 5);
    const health = healthCheck(report);
    assert.equal(health.detail.httpStatus, 503);
    assert.equal(health.detail.status, 'down');
  } finally {
    await app.close();
  }
});
