// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { createLearningMoodlePlugin, SOVEREIGNTY } from './plugin.mjs';
import { runLearningConformance, FIXTURE } from './conformance.mjs';
import { startFakeMoodle, FAKE_TOKEN } from './fake-moodle.mjs';
import { flattenParams } from './moodle-adapter.mjs';
import { schemaModule } from './graphql.mjs';
import { validatePluginManifest } from '../../packages/core/src/manifest.mjs';

async function pluginOver(fixture = FIXTURE, extra = {}) {
  const fake = await startFakeMoodle(structuredClone(fixture));
  const plugin = createLearningMoodlePlugin({ baseUrl: fake.url, token: fake.token, ...extra });
  return { fake, plugin };
}

test('learning-moodle passes the learning/v1 conformance suite against a fake Moodle', async (t) => {
  const open = [];
  await runLearningConformance(t, async (fixture) => {
    const { fake, plugin } = await pluginOver(fixture);
    open.push(fake);
    return plugin.learning;
  });
  await Promise.all(open.map((f) => f.close()));
});

test('the conformance suite also passes when export is configured', async (t) => {
  const open = [];
  await runLearningConformance(t, async (fixture) => {
    const { fake, plugin } = await pluginOver(fixture, {
      runExport: async (id) => ({ filename: `course-${id}.mbz`, path: `/tmp/course-${id}.mbz` }),
    });
    open.push(fake);
    return plugin.learning;
  });
  await Promise.all(open.map((f) => f.close()));
});

test('manifest is a valid v2 upstream-adapter with an honest sovereignty block', async () => {
  const p = createLearningMoodlePlugin({});
  const r = validatePluginManifest(p);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(p.provides, [{ interface: 'learning/v1', kind: 'upstream-adapter' }]);
  assert.equal(p.sovereignty.runsOn, 'self-hosted');
  assert.equal(p.sovereignty.upstream.name, 'Moodle');
  assert.match(p.sovereignty.exitPath, /\.mbz/);
  assert.match(p.sovereignty.exitPath, /pg_dump/);
  assert.deepEqual(p.capabilities, ['cap-learning-read', 'cap-learning-manage']);
});

test('no runtime phone-home service is enabled by default', () => {
  const runtime = SOVEREIGNTY.externalServices.filter((s) => s.dataShared.length > 0);
  assert.ok(runtime.length >= 5, 'runtime services are declared');
  for (const s of runtime) assert.equal(s.defaultEnabled, false, `${s.name} must default off`);
  // Build-time sources are declared too, and carry no member data.
  assert.ok(SOVEREIGNTY.externalServices.some((s) => /GitHub/.test(s.name) && s.dataShared.length === 0));
});

test('the declared hardening is really in the infra files', async () => {
  const entry = await readFile(new URL('./infra/docker-entrypoint.sh', import.meta.url), 'utf8');
  for (const flag of ['disableupdatenotifications', 'disableupdateautodeploy', 'disableonclickaddoninstall']) {
    assert.match(entry, new RegExp(`\\$CFG->${flag} = true`));
  }
  const configure = await readFile(new URL('./infra/cli/configure.php', import.meta.url), 'utf8');
  assert.match(configure, /h5p_get_content_types_task/);
  assert.match(configure, /mathjaxloader/);
});

test('the Dockerfile pins every source to a 40-character commit', async () => {
  const df = await readFile(new URL('./infra/Dockerfile', import.meta.url), 'utf8');
  const shas = [...df.matchAll(/^ARG (\w+_SHA)=([0-9a-f]+)$/gm)];
  assert.deepEqual(shas.map((m) => m[1]), ['MOODLE_SHA', 'STUDENTQUIZ_SHA', 'CUSTOMCERT_SHA', 'MOOVE_SHA']);
  for (const [, name, sha] of shas) assert.equal(sha.length, 40, `${name} must be a full commit hash`);
  assert.match(df, /pin mismatch/);
});

test('health: unknown when unconfigured, never ok', async () => {
  const h = await createLearningMoodlePlugin({ env: {} }).health();
  assert.equal(h.status, 'unknown');
});

test('health: ok against a live fake, with the release probed', async () => {
  const { fake, plugin } = await pluginOver();
  try {
    const h = await plugin.health();
    assert.equal(h.status, 'ok');
    assert.deepEqual(h.probes.map((p) => p.name), ['moodle-web', 'moodle-webservice']);
    assert.equal((await plugin.reconcile()).inSync, true);
  } finally { await fake.close(); }
});

test('health: a release outside the pin is degraded; a bad token is degraded; no answer is down', async () => {
  const old = await startFakeMoodle(structuredClone(FIXTURE), { release: '4.5.1 (Build: 1)' });
  try {
    const h = await createLearningMoodlePlugin({ baseUrl: old.url, token: FAKE_TOKEN }).health();
    assert.equal(h.status, 'degraded');
    assert.match(h.probes[1].message, /outside the tested range/);
  } finally { await old.close(); }

  const { fake, plugin } = await pluginOver();
  try {
    const bad = await createLearningMoodlePlugin({ baseUrl: fake.url, token: 'wrong' }).health();
    assert.equal(bad.status, 'degraded');
    assert.doesNotMatch(JSON.stringify(bad), /wrong/);
    await fake.close();
    assert.equal((await plugin.health()).status, 'down');
  } finally { await fake.close().catch(() => {}); }
});

test('upstream failures become LearningError("upstream") without the upstream body or the token', async () => {
  const { fake, plugin } = await pluginOver();
  try {
    for (const mode of ['http500', 'accessexception']) {
      fake.stats.failNext = mode;
      await assert.rejects(plugin.learning.listCourses(), (e) => {
        assert.equal(e.code, 'upstream');
        assert.doesNotMatch(`${e.message} ${JSON.stringify(e.details ?? {})}`, /upstream body|test-token/);
        return true;
      });
    }
  } finally { await fake.close(); }
});

test('an unconfigured provider refuses calls instead of faking data', async () => {
  const p = createLearningMoodlePlugin({ env: {} });
  await assert.rejects(p.learning.listCourses(), (e) => e.name === 'LearningError' && /not configured/.test(e.message));
  assert.equal((await p.reconcile()).status, 'unknown');
});

test('flattenParams uses Moodle PHP-array notation', () => {
  assert.deepEqual(flattenParams({ enrolments: [{ roleid: 5, userid: 7 }], options: { ids: [3] }, flag: true }), [
    ['enrolments[0][roleid]', '5'], ['enrolments[0][userid]', '7'], ['options[ids][0]', '3'], ['flag', '1'],
  ]);
});

test('graphql module: SDL names, access map and node loader', async () => {
  const sdl = schemaModule.typeDefs;
  assert.equal(schemaModule.interface, 'learning/v1');
  const types = [...sdl.matchAll(/^\s*(?:type|enum|input)\s+(\w+)/gm)].map((m) => m[1]);
  assert.deepEqual(types.sort(), [
    'LearningActivity', 'LearningActivityState', 'LearningCapabilities', 'LearningCompletion', 'LearningCourse',
    'LearningCoursePage', 'LearningEnrolment', 'LearningExport',
  ]);
  assert.match(sdl, /type LearningCourse implements Node/);
  const roots = [...sdl.matchAll(/^\s+(learning\w+)\s*[(:]/gm)].map((m) => m[1]);
  assert.equal(roots.length, 9);
  for (const name of roots) {
    const root = /^learning(Enrol|Unenrol|ExportCourse|SetGuestPreview)$/.test(name) ? 'Mutation' : 'Query';
    assert.ok(schemaModule.access[`${root}.${name}`], `${root}.${name} has no grant`);
  }
  assert.equal(schemaModule.access['Node.LearningCourse'], 'cap-learning-read');
  assert.deepEqual(Object.keys(schemaModule.access).length, 10); // 9 root fields + Node.LearningCourse
  assert.equal(schemaModule.nodes.LearningCourse.prefix, 'learning.course');
});

test('graphql resolvers run against the fake-Moodle-backed adapter', async () => {
  const { fake, plugin } = await pluginOver();
  try {
    const r = schemaModule.resolvers({ provider: plugin });
    const page = await r.Query.learningCourses(null, { visibleOnly: true });
    assert.equal(page.total, 2);
    const intro = page.courses.find((c) => c.shortName === 'intro');
    assert.equal(intro.guestPreview, true);
    assert.equal((await r.Query.learningCourse(null, { id: intro.id })).title, intro.title);
    assert.equal(await r.Query.learningCourse(null, { id: '999999' }), null);
    const node = await schemaModule.nodes.LearningCourse.load(intro.id, { provider: plugin });
    assert.equal(node.shortName, 'intro');

    const done = await r.Query.learningCompletion(null, { courseId: intro.id, learner: 'ada' });
    assert.equal(done.complete, true);
    assert.equal(r.LearningActivity.state(done.activities[0]), 'COMPLETE');

    const closed = page.courses.find((c) => c.shortName === 'members-only');
    assert.equal((await r.Mutation.learningEnrol(null, { courseId: closed.id, learner: 'grace' })).enrolled, true);
    assert.ok((await r.Query.learningEnrolments(null, { learner: 'grace' })).includes(closed.id));
    assert.equal(await r.Mutation.learningUnenrol(null, { courseId: closed.id, learner: 'grace' }), true);
    assert.deepEqual(await r.Query.learningCapabilities(), { export: false, setGuestPreview: false });
    await assert.rejects(r.Mutation.learningSetGuestPreview(null, { courseId: closed.id, enabled: true }), (e) => e.code === 'unsupported');
    await assert.rejects(r.Mutation.learningExportCourse(null, { courseId: closed.id }), (e) => e.code === 'unsupported');
    assert.throws(() => schemaModule.resolvers({ provider: {} }).Query.learningCourses(null, {}));
  } finally { await fake.close(); }
});
