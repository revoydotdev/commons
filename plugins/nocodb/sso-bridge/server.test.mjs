import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseConfig,
  validateConfig,
  canonicalizeEmail,
  safeNocodbNext,
} from './server.js';

test('parseConfig applies neutral defaults', () => {
  const cfg = parseConfig({});
  assert.equal(cfg.port, 5050);
  assert.equal(cfg.host, '127.0.0.1');
  assert.equal(cfg.nocodbBase, 'http://127.0.0.1:8080');
  assert.equal(cfg.nocodbHome, '/workspace/base');
  assert.equal(cfg.orgDomain, 'example.org');
  assert.equal(cfg.cookieDomain, '.example.org');
  assert.equal(cfg.portalUrl, 'https://portal.example.org');
  assert.equal(cfg.authzOriginalUrl, 'https://portal.example.org/api/nocodb-sso');
  assert.equal(cfg.autheliaAuthzUrl, 'http://127.0.0.1:9091/api/authz/auth-request');
  assert.equal(cfg.defaultNext, '/nocodb/');
  assert.equal(cfg.cookieSecure, true);
  assert.equal(cfg.adminGroup, 'admins');
  assert.equal(cfg.capabilityPrefix, 'cap-');
  assert.equal(cfg.ssoSecret, '');
  assert.equal(cfg.ncDbUrl, '');
});

test('parseConfig reads and normalises custom environment', () => {
  const cfg = parseConfig({
    PORT: '6060',
    HOST: '0.0.0.0',
    NOCODB_URL: 'https://db.example.org/',
    NOCODB_HOME_PATH: '/ws123/base456',
    NOCODB_WORKSPACE_ID: 'ws123',
    NOCODB_BASE_ID: 'base456',
    NOCODB_API_TOKEN: 'token',
    NOCODB_DATABASE_URL: 'postgres://user:pass@db.example.org/nocodb',
    NOCODB_SSO_SHARED_SECRET: 'secret',
    ORG_DOMAIN: '.Example.ORG',
    PORTAL_URL: 'https://portal.example.org/',
    COOKIE_DOMAIN: '.example.org',
    COOKIE_SECURE: 'false',
    DEFAULT_NEXT: '/nocodb/dashboard',
    AUTHELIA_AUTHZ_URL: 'http://auth.example.org/authz',
    NOCODB_AUTHZ_ORIGINAL_URL: 'https://portal.example.org/sso',
    ADMIN_GROUP: 'operators',
    CAPABILITY_PREFIX: 'CAP-COMMONS-',
  });
  assert.equal(cfg.port, 6060);
  assert.equal(cfg.host, '0.0.0.0');
  assert.equal(cfg.nocodbBase, 'https://db.example.org');
  assert.equal(cfg.nocodbHome, '/ws123/base456');
  assert.equal(cfg.nocodbWorkspaceId, 'ws123');
  assert.equal(cfg.nocodbBaseId, 'base456');
  assert.equal(cfg.nocodbAdminTok, 'token');
  assert.equal(cfg.ncDbUrl, 'postgres://user:pass@db.example.org/nocodb');
  assert.equal(cfg.ssoSecret, 'secret');
  assert.equal(cfg.orgDomain, 'example.org');
  assert.equal(cfg.portalUrl, 'https://portal.example.org');
  assert.equal(cfg.cookieDomain, '.example.org');
  assert.equal(cfg.cookieSecure, false);
  assert.equal(cfg.defaultNext, '/nocodb/dashboard');
  assert.equal(cfg.autheliaAuthzUrl, 'http://auth.example.org/authz');
  assert.equal(cfg.authzOriginalUrl, 'https://portal.example.org/sso');
  assert.equal(cfg.adminGroup, 'operators');
  assert.equal(cfg.capabilityPrefix, 'cap-commons-');
});

test('parseConfig derives home path from workspace and base ids', () => {
  const cfg = parseConfig({ NOCODB_WORKSPACE_ID: 'ws1', NOCODB_BASE_ID: 'b2' });
  assert.equal(cfg.nocodbHome, '/ws1/b2');
});

test('parseConfig falls back on invalid port values', () => {
  assert.equal(parseConfig({ PORT: 'not-a-number' }).port, 5050);
  assert.equal(parseConfig({ PORT: '0' }).port, 5050);
  assert.equal(parseConfig({ PORT: '70000' }).port, 5050);
});

test('validateConfig reports required secrets only when missing', () => {
  assert.deepEqual(validateConfig(parseConfig({})), [
    'NOCODB_SSO_SHARED_SECRET is required',
    'NOCODB_DATABASE_URL is required',
  ]);
  const errors = validateConfig(
    parseConfig({ NOCODB_SSO_SHARED_SECRET: 's', NOCODB_DATABASE_URL: 'postgres://db/x' })
  );
  assert.deepEqual(errors, []);
});

test('canonicalizeEmail collapses Gmail dots and normalises case', () => {
  assert.equal(canonicalizeEmail('  A.B.C@GoogleMail.com '), 'abc@gmail.com');
  assert.equal(canonicalizeEmail('Alice.Smith@Example.org'), 'alice.smith@example.org');
  assert.equal(canonicalizeEmail('not-an-email'), 'not-an-email');
});

test('safeNocodbNext only allows expected in-app destinations', () => {
  const home = '/ws/base';
  assert.equal(safeNocodbNext(null, home), home);
  assert.equal(safeNocodbNext('//evil.example.org', home), home);
  assert.equal(safeNocodbNext('https://evil.example.org', home), home);
  assert.equal(safeNocodbNext('/nocodb', home), home);
  assert.equal(safeNocodbNext('/nocodb/dashboard/', home), home);
  assert.equal(safeNocodbNext('/nocodb/dashboard/table', home), '/nocodb/dashboard/table');
  assert.equal(safeNocodbNext('/ws/base', home), '/ws/base');
  assert.equal(safeNocodbNext('/ws/base/table/1', home), '/ws/base/table/1');
  assert.equal(safeNocodbNext('/ws/base/x"onmouseover=alert(1)', home), '/ws/base/xonmouseover=alert(1)');
  assert.equal(safeNocodbNext('/elsewhere', home), home);
});
