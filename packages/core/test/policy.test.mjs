import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_POLICY_CONFIG,
  validateOrgConfig,
  parsePrincipalFromGroups,
  canAccessCapability,
  canAccessSilo,
  aggregateHealth,
} from '../src/index.mjs';

test('default group vocabulary parses roles, silos, and capabilities', () => {
  const principal = parsePrincipalFromGroups(
    ['org-admins', 'proj-alpha', 'cap-cms', 'proj-superadmin', 'unrelated-group'],
    DEFAULT_POLICY_CONFIG,
  );

  assert.equal(principal.isAdmin, true);
  assert.equal(principal.isMember, false);
  assert.equal(principal.isSuperAdmin, false);
  assert.equal(principal.role, 'admin');
  assert.deepEqual(principal.silos, ['alpha']);
  assert.deepEqual(principal.capabilities, ['cms']);
  assert.equal(canAccessSilo(principal, 'alpha'), true);
  assert.equal(canAccessSilo(principal, 'proj-alpha'), true);
  assert.equal(canAccessSilo(principal, 'beta'), false);
  assert.equal(canAccessCapability(principal, 'cms'), true);
  assert.equal(canAccessCapability(principal, 'cap-cms'), true);
  assert.equal(canAccessCapability(principal, 'billing'), false);
});

test('hidden silos are never visible or accessible through policy helpers', () => {
  const principal = parsePrincipalFromGroups(['proj-superadmin', 'proj-alpha'], DEFAULT_POLICY_CONFIG);
  assert.deepEqual(principal.silos, ['alpha']);
  assert.equal(canAccessSilo(principal, 'superadmin'), false);
  assert.equal(canAccessSilo(principal, 'proj-superadmin'), false);
});

test('custom group vocabulary ignores default prefixes and role groups', () => {
  const customPolicy = {
    roleGroups: { admins: 'team-leads', members: 'team-members' },
    siloPrefix: 'space-',
    capabilityPrefix: 'feat-',
    hiddenSilos: ['space-internal'],
    superAdmins: ['team-owner'],
  };

  const member = parsePrincipalFromGroups(
    ['team-members', 'space-research', 'feat-deploy', 'proj-alpha', 'cap-cms', 'org-admins'],
    customPolicy,
  );
  assert.equal(member.isMember, true);
  assert.equal(member.isAdmin, false);
  assert.equal(member.isSuperAdmin, false);
  assert.deepEqual(member.silos, ['research']);
  assert.deepEqual(member.capabilities, ['deploy']);
  assert.equal(canAccessSilo(member, 'alpha'), false);
  assert.equal(canAccessCapability(member, 'cms'), false);
  assert.equal(canAccessSilo(member, 'research'), true);
  assert.equal(canAccessCapability(member, 'deploy'), true);

  const hiddenMember = parsePrincipalFromGroups(['team-leads', 'space-internal'], customPolicy);
  assert.equal(hiddenMember.isAdmin, true);
  assert.deepEqual(hiddenMember.silos, []);
  assert.equal(canAccessSilo(hiddenMember, 'internal'), false);

  const owner = parsePrincipalFromGroups(['team-owner'], customPolicy);
  assert.equal(owner.isSuperAdmin, true);
  assert.equal(canAccessSilo(owner, 'any-silo'), true);
  assert.equal(canAccessCapability(owner, 'any-cap'), true);
  assert.equal(canAccessSilo(owner, 'internal'), false);
});

test('missing or malformed principals are denied', () => {
  assert.equal(canAccessCapability(null, 'cms'), false);
  assert.equal(canAccessSilo(undefined, 'alpha'), false);
  const principal = parsePrincipalFromGroups(['org-members']);
  assert.equal(canAccessCapability(principal, ''), false);
  assert.equal(canAccessSilo(principal, ''), false);
});

test('validateOrgConfig accepts a complete valid configuration', () => {
  const config = {
    org: {
      name: 'Example Organisation',
      shortName: 'Example',
      slug: 'example-org',
      domain: 'example.org',
      portalUrl: 'https://portal.example.org',
      cloudUrl: 'https://cloud.example.org',
    },
    policy: {
      roleGroups: { admins: 'org-admins', members: 'org-members' },
      siloPrefix: 'proj-',
      capabilityPrefix: 'cap-',
      hiddenSilos: ['proj-superadmin'],
      superAdmins: ['org-owners'],
    },
  };

  assert.deepEqual(validateOrgConfig(config), { ok: true, errors: [] });
});

test('validateOrgConfig reports invalid org fields and policy', () => {
  const result = validateOrgConfig({
    org: {
      name: '',
      shortName: '   ',
      slug: 'Bad Slug!',
      domain: 'not a domain',
      portalUrl: 'ftp://portal.example.org',
      cloudUrl: 'relative/path',
    },
    policy: {
      roleGroups: { admins: '', members: 'same-group' },
      siloPrefix: 'proj-',
      capabilityPrefix: 'proj-',
      hiddenSilos: 'proj-superadmin',
      superAdmins: [42],
    },
  });

  assert.equal(result.ok, false);
  const joined = result.errors.join('\n');
  for (const field of [
    'org.name',
    'org.shortName',
    'org.slug',
    'org.domain',
    'org.portalUrl',
    'org.cloudUrl',
    'policy.roleGroups.admins',
    'policy.capabilityPrefix',
    'policy.hiddenSilos',
    'policy.superAdmins',
  ]) {
    assert.match(joined, new RegExp(field.replace('.', '\\.')));
  }

  assert.equal(validateOrgConfig(null).ok, false);
  assert.equal(validateOrgConfig({ org: {}, policy: 'nope' }).ok, false);
});

test('aggregateHealth maps an empty probe set to unknown, never ok', () => {
  const result = aggregateHealth([]);
  assert.equal(result.status, 'unknown');
  assert.equal(result.total, 0);
  assert.deepEqual(result.counts, { ok: 0, degraded: 0, down: 0, unknown: 0 });
});

test('aggregateHealth never marks unknown probes as ok', () => {
  assert.equal(
    aggregateHealth([{ name: 'a', status: 'ok' }, { name: 'b', status: 'unknown' }]).status,
    'unknown',
  );
  assert.equal(aggregateHealth([{ name: 'a', status: 'unknown' }]).status, 'unknown');
  assert.equal(aggregateHealth([{ name: 'a', status: 'made-up' }]).status, 'unknown');
  assert.equal(aggregateHealth([{ name: 'a' }]).status, 'unknown');
});

test('aggregateHealth precedence is down > degraded > unknown > ok', () => {
  assert.equal(
    aggregateHealth([
      { name: 'a', status: 'ok' },
      { name: 'b', status: 'ok' },
    ]).status,
    'ok',
  );
  assert.equal(
    aggregateHealth([
      { name: 'a', status: 'ok' },
      { name: 'b', status: 'degraded' },
      { name: 'c', status: 'unknown' },
    ]).status,
    'degraded',
  );
  assert.equal(
    aggregateHealth([
      { name: 'a', status: 'degraded' },
      { name: 'b', status: 'down' },
      { name: 'c', status: 'unknown' },
    ]).status,
    'down',
  );

  const report = aggregateHealth({
    database: 'ok',
    cache: { status: 'degraded', message: 'slow' },
    queue: 'unknown',
  });
  assert.equal(report.status, 'degraded');
  assert.equal(report.total, 3);
  assert.deepEqual(report.counts, { ok: 1, degraded: 1, down: 0, unknown: 1 });
  assert.equal(report.probes.find((p) => p.name === 'cache').status, 'degraded');
});

test('validateOrgConfig validates capabilityProviders when present', () => {
  const base = {
    org: { name: 'Example', shortName: 'Ex', slug: 'example', domain: 'example.org', portalUrl: 'https://portal.example.org', cloudUrl: 'https://cloud.example.org' },
    policy: { roleGroups: { admins: 'org-admins', members: 'org-members' }, siloPrefix: 'proj-', capabilityPrefix: 'cap-' },
  };
  assert.equal(validateOrgConfig({ ...base, capabilityProviders: { 'tables/v1': 'tables-native' } }).ok, true);
  assert.equal(validateOrgConfig({ ...base, capabilityProviders: { tables: 'tables-native' } }).ok, false);
  assert.equal(validateOrgConfig({ ...base, capabilityProviders: { 'tables/v1': 'Not An Id' } }).ok, false);
  assert.equal(validateOrgConfig({ ...base, capabilityProviders: [] }).ok, false);
});
