import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createJobQueue,
  createCommandBus,
  createInMemoryIdentityAdapter,
  createLldapAutheliaAdapter,
} from '../src/index.mjs';

test('job queue leases, acks, deduplicates, and records lastSuccessByType', () => {
  let clock = Date.parse('2026-01-01T00:00:00.000Z');
  const queue = createJobQueue({ now: () => clock });

  const enqueued = queue.enqueue(
    'mail.send',
    { to: 'member@example.org', subject: 'Hello' },
    { idempotencyKey: 'mail-1' },
  );
  assert.equal(enqueued.status, 'pending');
  assert.equal(enqueued.attempts, 0);
  assert.equal(enqueued.payload.to, 'member@example.org');

  const duplicate = queue.enqueue(
    'mail.send',
    { to: 'other@example.org' },
    { idempotencyKey: 'mail-1' },
  );
  assert.equal(duplicate.id, enqueued.id);
  assert.equal(queue.listJobs().length, 1);

  const pendingStats = queue.stats();
  assert.equal(pendingStats.total, 1);
  assert.equal(pendingStats.pendingCount, 1);
  assert.equal(pendingStats.completedCount, 0);
  assert.equal(pendingStats.deadLetterCount, 0);
  assert.deepEqual(pendingStats.lastSuccessByType, {});

  const leased = queue.leaseNext('worker-a');
  assert.ok(leased);
  assert.equal(leased.id, enqueued.id);
  assert.equal(leased.status, 'leased');
  assert.equal(leased.attempts, 1);
  assert.equal(leased.leasedBy, 'worker-a');
  assert.equal(leased.leaseUntil, new Date(clock + 30_000).toISOString());
  assert.equal(queue.leaseNext('worker-b'), null);
  assert.equal(queue.stats().leasedCount, 1);

  leased.payload.to = 'tampered@example.org';
  assert.equal(queue.listJobs()[0].payload.to, 'member@example.org');

  const acked = queue.ack(leased.id);
  assert.equal(acked.status, 'completed');
  assert.equal(acked.error, null);
  assert.equal(acked.completedAt, new Date(clock).toISOString());
  assert.deepEqual(queue.stats().lastSuccessByType, { 'mail.send': acked.completedAt });
  assert.equal(queue.stats().completedCount, 1);
  assert.equal(queue.stats().pendingCount, 0);
  assert.deepEqual(queue.deadLetters(), []);

  const repeatedAck = queue.ack(acked.id);
  assert.equal(repeatedAck.status, 'completed');
  assert.equal(queue.ack('job_missing'), null);
});

test('job queue retries failures and dead-letters once maxAttempts is reached', () => {
  const queue = createJobQueue({ maxAttempts: 3 });
  const job = queue.enqueue('report.build', { reportId: 7 });
  assert.throws(() => queue.enqueue('', {}), TypeError);

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const leased = queue.leaseNext('worker-a');
    assert.ok(leased);
    assert.equal(leased.id, job.id);
    assert.equal(leased.attempts, attempt);
    const failed = queue.fail(leased.id, new Error(`boom ${attempt}`));
    assert.equal(failed.attempts, attempt);
    assert.equal(failed.error, `boom ${attempt}`);
    if (attempt < 3) {
      assert.equal(failed.status, 'pending');
      assert.equal(queue.stats().pendingCount, 1);
      assert.equal(queue.stats().deadLetterCount, 0);
    } else {
      assert.equal(failed.status, 'dead');
      assert.ok(failed.deadAt);
    }
  }

  assert.equal(queue.leaseNext('worker-a'), null);
  const dead = queue.deadLetters();
  assert.equal(dead.length, 1);
  assert.equal(dead[0].id, job.id);
  assert.equal(dead[0].attempts, 3);
  assert.equal(dead[0].error, 'boom 3');
  assert.equal(queue.stats().deadLetterCount, 1);
  assert.equal(queue.stats().pendingCount, 0);
  assert.equal(queue.fail('job_missing', 'nope'), null);

  const oneShot = queue.enqueue('sync.now', {}, { maxAttempts: 1 });
  const leasedOneShot = queue.leaseNext();
  assert.equal(leasedOneShot.id, oneShot.id);
  const deadOneShot = queue.fail(leasedOneShot.id, 'fatal');
  assert.equal(deadOneShot.status, 'dead');
  assert.equal(queue.stats().deadLetterCount, 2);
});

test('job queue reclaims expired leases and honors delayed availability', () => {
  let clock = Date.parse('2026-02-01T00:00:00.000Z');
  const queue = createJobQueue({ maxAttempts: 2, leaseTtlMs: 1000, now: () => clock });

  const delayed = queue.enqueue('delayed.task', {}, { delayMs: 500 });
  assert.equal(queue.leaseNext('worker-a'), null);
  clock += 500;
  const leasedDelayed = queue.leaseNext('worker-a');
  assert.equal(leasedDelayed.id, delayed.id);

  queue.ack(leasedDelayed.id);
  assert.equal(delayed.id, leasedDelayed.id);

  const job = queue.enqueue('reclaim.me', {});
  const first = queue.leaseNext('worker-a');
  assert.equal(first.id, job.id);
  assert.equal(first.attempts, 1);

  clock += 2000;
  const second = queue.leaseNext('worker-b');
  assert.equal(second.id, job.id);
  assert.equal(second.attempts, 2);
  assert.equal(second.leasedBy, 'worker-b');

  clock += 2000;
  assert.equal(queue.leaseNext('worker-c'), null);
  const dead = queue.deadLetters();
  assert.equal(dead.length, 1);
  assert.equal(dead[0].id, job.id);
  assert.equal(dead[0].error, 'lease expired');
});

test('command bus deduplicates synchronous commands and appends audit entries', () => {
  const bus = createCommandBus({ now: () => Date.parse('2026-03-01T12:00:00.000Z') });
  let calls = 0;
  const handler = (payload) => {
    calls += 1;
    return { applied: payload.username, step: 'done' };
  };
  const command = {
    idempotencyKey: 'membership-apply-1',
    type: 'membership.apply',
    actor: 'admin@example.org',
    payload: { username: 'alice', email: 'alice@example.org' },
  };

  const first = bus.execute(command, handler);
  const second = bus.execute(command, handler);
  assert.equal(calls, 1);
  assert.deepEqual(first, { applied: 'alice', step: 'done' });
  assert.equal(second, first);

  const log = bus.auditLog();
  assert.equal(log.length, 2);
  assert.equal(log[0].status, 'succeeded');
  assert.equal(log[0].deduplicated, false);
  assert.equal(log[0].idempotencyKey, 'membership-apply-1');
  assert.equal(log[0].type, 'membership.apply');
  assert.equal(log[0].actor, 'admin@example.org');
  assert.equal(log[0].timestamp, '2026-03-01T12:00:00.000Z');
  assert.equal(log[1].status, 'succeeded');
  assert.equal(log[1].deduplicated, true);
  assert.ok(Object.isFrozen(log[0]));

  log.push({ forged: true });
  assert.equal(bus.auditLog().length, 2);
  assert.throws(() => bus.execute({ type: 'x' }, handler), TypeError);
  assert.throws(() => bus.execute({ idempotencyKey: 'k', type: 'x' }, null), TypeError);
});

test('command bus deduplicates in-flight async work and retries failed handlers', async () => {
  const bus = createCommandBus();

  let release;
  let concurrentCalls = 0;
  const blockingHandler = () => {
    concurrentCalls += 1;
    return new Promise((resolve) => {
      release = () => resolve({ ready: true });
    });
  };
  const command = { idempotencyKey: 'inflight-1', type: 'slow.op', actor: 'tester', payload: { n: 1 } };
  const p1 = bus.execute(command, blockingHandler);
  const p2 = bus.execute(command, blockingHandler);
  assert.equal(concurrentCalls, 1);
  release();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.deepEqual(r1, { ready: true });
  assert.deepEqual(r2, { ready: true });

  const inFlightLog = bus.auditLog();
  assert.equal(inFlightLog.length, 2);
  assert.equal(inFlightLog.some((entry) => entry.deduplicated === true), true);

  let attempts = 0;
  const flakyHandler = async (payload) => {
    attempts += 1;
    if (attempts === 1) throw new Error('transient failure');
    return { echoed: payload.value };
  };
  const flaky = {
    idempotencyKey: 'flaky-1',
    type: 'flaky.op',
    actor: 'tester',
    payload: { value: 42 },
  };
  await assert.rejects(bus.execute(flaky, flakyHandler), /transient failure/);
  const recovered = await bus.execute(flaky, flakyHandler);
  assert.deepEqual(recovered, { echoed: 42 });
  const cached = await bus.execute(flaky, flakyHandler);
  assert.deepEqual(cached, { echoed: 42 });
  assert.equal(attempts, 2);

  const log = bus.auditLog();
  assert.equal(log.filter((entry) => entry.type === 'flaky.op' && entry.status === 'failed').length, 1);
  assert.equal(log.filter((entry) => entry.type === 'flaky.op' && entry.status === 'succeeded').length, 2);
});

test('in-memory identity adapter supports provisioning, auth, groups, members, and health', () => {
  let clock = Date.parse('2026-04-01T00:00:00.000Z');
  const identity = createInMemoryIdentityAdapter({ now: () => clock });

  const alice = identity.provisionUser({
    username: 'alice',
    email: 'Alice@Example.org',
    displayName: 'Alice Example',
    groups: ['org-members', 'proj-alpha', 'org-members'],
    password: 'correct horse',
  });
  assert.equal(alice.email, 'alice@example.org');
  assert.deepEqual(alice.groups, ['org-members', 'proj-alpha']);
  assert.deepEqual(alice.silos, ['alpha']);
  assert.equal(alice.role, 'member');

  const bob = identity.provisionUser({
    username: 'bob',
    email: 'bob@example.org',
    displayName: 'Bob Example',
    groups: ['org-admins'],
  });
  assert.equal(bob.role, 'admin');

  assert.equal(identity.authenticate('alice@example.org', 'correct horse').username, 'alice');
  assert.equal(identity.authenticate('ALICE@example.org', 'correct horse').username, 'alice');
  assert.equal(identity.authenticate('alice@example.org', 'wrong'), null);
  assert.equal(identity.authenticate('nobody@example.org', 'whatever'), null);
  const bobAuth = identity.authenticate('bob@example.org', 'any-non-empty');
  assert.equal(bobAuth.username, 'bob');
  assert.equal(identity.authenticate('bob@example.org', ''), null);

  clock += 1000;
  const updated = identity.setGroups('alice', ['org-members', 'proj-beta', 'cap-cms']);
  assert.deepEqual(updated.groups, ['org-members', 'proj-beta', 'cap-cms']);
  assert.deepEqual(updated.silos, ['beta']);
  assert.deepEqual(updated.capabilities, ['cms']);
  assert.throws(() => identity.setGroups('missing', []), /unknown user/);

  const members = identity.listMembers();
  assert.deepEqual(members.map((member) => member.username), ['alice', 'bob']);
  members[0].groups.push('injected');
  assert.deepEqual(identity.listMembers()[0].groups, ['org-members', 'proj-beta', 'cap-cms']);

  assert.throws(
    () => identity.provisionUser({ username: 'evil', email: 'bob@example.org', groups: [] }),
    /already provisioned/,
  );

  const health = identity.health();
  assert.equal(health.status, 'ok');
  assert.equal(health.probes[0].name, 'identity');
  identity.setHealthy('down');
  assert.equal(identity.health().status, 'down');
  identity.setHealthy('degraded');
  assert.equal(identity.health().status, 'degraded');
  identity.setHealthy('not-a-status');
  assert.equal(identity.health().status, 'unknown');
  identity.setHealthy('ok');
  assert.equal(identity.health().status, 'ok');
});

test('lldap adapter fails closed to unknown when configuration is missing or probes time out', async () => {
  let fetched = 0;
  const unconfigured = createLldapAutheliaAdapter({
    fetchImpl: async () => {
      fetched += 1;
      return { ok: true, status: 200, json: async () => ({ status: 'OK' }) };
    },
  });
  const missingHealth = await unconfigured.health();
  assert.equal(missingHealth.status, 'unknown');
  assert.notEqual(missingHealth.status, 'ok');
  assert.equal(fetched, 0);
  assert.equal(await unconfigured.authenticate('alice@example.org', 'pw'), null);
  assert.deepEqual(await unconfigured.listMembers(), []);

  const partial = createLldapAutheliaAdapter({
    lldapUrl: 'https://directory.example.org',
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ status: 'OK' }) }),
  });
  assert.equal((await partial.health()).status, 'unknown');

  const hanging = createLldapAutheliaAdapter({
    lldapUrl: 'https://directory.example.org',
    autheliaUrl: 'https://auth.example.org',
    baseDn: 'ou=people,dc=example,dc=org',
    fetchImpl: (_url, init = {}) =>
      new Promise((_resolve, reject) => {
        if (init.signal?.aborted) {
          reject(new Error('aborted'));
          return;
        }
        init.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      }),
    timeoutMs: 20,
  });
  const timeoutHealth = await hanging.health();
  assert.equal(timeoutHealth.status, 'unknown');
  assert.notEqual(timeoutHealth.status, 'ok');

  const failing = createLldapAutheliaAdapter({
    lldapUrl: 'https://directory.example.org',
    autheliaUrl: 'https://auth.example.org',
    baseDn: 'ou=people,dc=example,dc=org',
    fetchImpl: async () => {
      throw new Error('connection refused');
    },
  });
  assert.equal((await failing.health()).status, 'unknown');

  const unhealthy = createLldapAutheliaAdapter({
    lldapUrl: 'https://directory.example.org',
    autheliaUrl: 'https://auth.example.org',
    baseDn: 'ou=people,dc=example,dc=org',
    fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({ status: 'DOWN' }) }),
  });
  const downHealth = await unhealthy.health();
  assert.equal(downHealth.status, 'down');
  assert.notEqual(downHealth.status, 'ok');
});

test('lldap adapter maps GraphQL directory users, auth, and provisioning over HTTP', async () => {
  const requests = [];
  const fetchImpl = async (url, init = {}) => {
    if (!init.body) {
      requests.push({ url, method: init.method, query: null, variables: null });
      return { ok: true, status: 200, json: async () => ({ status: 'OK' }) };
    }
    const parsed = JSON.parse(init.body);
    requests.push({ url, method: init.method, query: parsed.query, variables: parsed.variables });
    if (parsed.query.includes('ListUsers')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: {
            users: [
              {
                id: '7',
                username: 'zoe',
                email: 'Zoe@Example.org',
                displayName: 'Zoe Example',
                groups: [{ name: 'org-members' }, { name: 'proj-alpha' }],
              },
              {
                id: 3,
                username: 'adam',
                email: 'adam@example.org',
                groups: ['org-admins'],
              },
            ],
          },
        }),
      };
    }
    if (parsed.query.includes('Authenticate')) {
      if (parsed.variables.password === 'secret') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: {
              authenticate: {
                id: '9',
                username: 'alice',
                email: 'alice@example.org',
                displayName: 'Alice',
                groups: [{ name: 'org-members' }],
              },
            },
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ data: { authenticate: null } }) };
    }
    if (parsed.query.includes('ProvisionUser')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: {
            createUser: {
              id: '12',
              username: parsed.variables.username,
              email: parsed.variables.email,
              displayName: parsed.variables.displayName,
              groups: parsed.variables.groups.map((name) => ({ name })),
            },
          },
        }),
      };
    }
    if (parsed.query.includes('SetGroups')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: {
            setGroups: {
              id: '12',
              username: parsed.variables.username,
              email: 'new@example.org',
              displayName: 'New Member',
              groups: parsed.variables.groups.map((name) => ({ name })),
            },
          },
        }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ data: {} }) };
  };

  const adapter = createLldapAutheliaAdapter({
    lldapUrl: 'https://directory.example.org/',
    autheliaUrl: 'https://auth.example.org',
    baseDn: 'ou=people,dc=example,dc=org',
    fetchImpl,
    now: () => Date.parse('2026-05-01T00:00:00.000Z'),
  });

  const members = await adapter.listMembers();
  assert.equal(requests[0].url, 'https://directory.example.org/api/graphql');
  assert.equal(requests[0].method, 'POST');
  assert.deepEqual(members.map((m) => m.username), ['adam', 'zoe']);
  const zoe = members.find((m) => m.username === 'zoe');
  assert.equal(zoe.email, 'zoe@example.org');
  assert.deepEqual(zoe.groups, ['org-members', 'proj-alpha']);
  assert.deepEqual(zoe.silos, ['alpha']);
  assert.equal(members.find((m) => m.username === 'adam').role, 'admin');

  const authenticated = await adapter.authenticate('alice@example.org', 'secret');
  assert.equal(authenticated.username, 'alice');
  assert.equal(authenticated.role, 'member');
  assert.equal(await adapter.authenticate('alice@example.org', 'nope'), null);
  assert.equal(await adapter.authenticate('', 'secret'), null);

  const provisioned = await adapter.provisionUser({
    username: 'newmember',
    email: 'new@example.org',
    displayName: 'New Member',
    groups: ['org-members', 'proj-gamma'],
  });
  assert.equal(provisioned.username, 'newmember');
  assert.deepEqual(provisioned.silos, ['gamma']);
  const provisionRequest = requests.find((r) => r.query.includes('ProvisionUser'));
  assert.deepEqual(provisionRequest.variables.groups, ['org-members', 'proj-gamma']);

  const regrouped = await adapter.setGroups('newmember', ['org-admins', 'proj-delta']);
  assert.deepEqual(regrouped.groups, ['org-admins', 'proj-delta']);
  assert.equal(regrouped.role, 'admin');
  assert.deepEqual(regrouped.silos, ['delta']);

  const healthy = await adapter.health();
  assert.equal(healthy.status, 'ok');
  const healthRequest = requests.at(-1);
  assert.equal(healthRequest.url, 'https://auth.example.org/api/health');
  assert.equal(healthRequest.method, 'GET');
});
