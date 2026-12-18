// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * Provider-agnostic conformance suite for learning/v1.
 *
 *   import test from 'node:test';
 *   await runLearningConformance(test, async (fixture) => makeServiceHoldingFixture(fixture));
 *
 * The interface is deliberately read-mostly (courses are authored in the upstream, not
 * through this API), so the suite hands the provider a FIXTURE to load into its upstream
 * and checks that the service reflects it. `makeProvider(fixture)` must return a fresh
 * service every call. Tests for a capability the provider reports as false are skipped
 * with the provider's own reason, and the refusal itself is tested (never faked).
 */

import assert from 'node:assert/strict';
import { LearningError, assertLearningService } from './interface.mjs';

/** Synthetic data only. */
export const FIXTURE = Object.freeze({
  learners: ['ada', 'grace', 'newcomer'],
  courses: [
    {
      shortName: 'intro', title: 'Introduction to the Example', summary: 'A first course.',
      visible: true, guestPreview: true, selfEnrol: true, completionEnabled: true,
      activities: [{ name: 'Reading', type: 'page' }, { name: 'Quiz', type: 'quiz' }],
    },
    {
      shortName: 'members-only', title: 'Members Only', summary: 'Enrolled learners only.',
      visible: true, guestPreview: false, selfEnrol: false, completionEnabled: true,
      activities: [{ name: 'Task', type: 'assign' }],
    },
    {
      shortName: 'draft', title: 'Draft Course', summary: 'Not published.',
      visible: false, guestPreview: false, selfEnrol: false, completionEnabled: false,
      activities: [],
    },
  ],
  enrolments: [{ learner: 'ada', course: 'intro' }, { learner: 'grace', course: 'intro' }],
  completions: [
    { learner: 'ada', course: 'intro', activities: ['Reading', 'Quiz'] },
    { learner: 'grace', course: 'intro', activities: ['Reading'] },
  ],
});

async function rejects(promise, code) {
  await assert.rejects(promise, (e) => {
    assert.ok(e instanceof LearningError || e?.name === 'LearningError', `expected LearningError, got ${e?.name}: ${e?.message}`);
    assert.equal(e.code, code, `expected code ${code}, got ${e.code} (${e.message})`);
    return true;
  });
}

export async function runLearningConformance(t, makeProvider) {
  const fresh = async () => assertLearningService(await makeProvider(structuredClone(FIXTURE)));
  const probe = await fresh();
  const caps = await probe.capabilities();
  const reason = (key) => `capability "${key}" not provided: ${caps.unsupported?.[key] ?? 'no reason given'}`;
  const sub = (name, opts, fn) => {
    const o = typeof opts === 'function' ? {} : opts;
    const f = typeof opts === 'function' ? opts : fn;
    return typeof t.test === 'function' ? t.test(name, o, f) : t(name, o, f);
  };
  const needs = (key) => (caps[key] ? {} : { skip: reason(key) });
  const byShort = async (s, name) => (await s.listCourses()).courses.find((c) => c.shortName === name);

  await sub('capabilities declare a reason for everything they refuse', async () => {
    for (const key of ['export', 'setGuestPreview']) {
      assert.equal(typeof caps[key], 'boolean', `${key} must be a boolean`);
      if (!caps[key]) assert.ok(caps.unsupported?.[key], `${key} is false but has no reason`);
    }
  });

  await sub('lists every course with the documented fields', async () => {
    const s = await fresh();
    const { courses, total } = await s.listCourses();
    assert.equal(total, 3);
    assert.deepEqual(courses.map((c) => c.shortName).sort(), ['draft', 'intro', 'members-only']);
    const intro = courses.find((c) => c.shortName === 'intro');
    assert.equal(typeof intro.id, 'string');
    assert.equal(intro.title, 'Introduction to the Example');
    assert.equal(intro.summary, 'A first course.');
    assert.equal(intro.visible, true);
    assert.equal(intro.completionEnabled, true);
  });

  await sub('visibleOnly hides unpublished courses', async () => {
    const s = await fresh();
    const { courses, total } = await s.listCourses({ visibleOnly: true });
    assert.equal(total, 2);
    assert.ok(courses.every((c) => c.visible));
  });

  await sub('limit and offset page the list; total stays the full count', async () => {
    const s = await fresh();
    const a = await s.listCourses({ limit: 2 });
    const b = await s.listCourses({ limit: 2, offset: 2 });
    assert.equal(a.courses.length, 2);
    assert.equal(b.courses.length, 1);
    assert.equal(a.total, 3);
    assert.equal(new Set([...a.courses, ...b.courses].map((c) => c.id)).size, 3);
    await rejects(s.listCourses({ limit: 0 }), 'validation');
    await rejects(s.listCourses({ offset: -1 }), 'validation');
  });

  await sub('guestPreview and selfEnrolment mirror the course settings', async () => {
    const s = await fresh();
    const intro = await byShort(s, 'intro');
    const closed = await byShort(s, 'members-only');
    assert.equal(intro.guestPreview, true);
    assert.equal(intro.selfEnrolment, true);
    assert.equal(closed.guestPreview, false);
    assert.equal(closed.selfEnrolment, false);
  });

  await sub('getCourse returns the same record as the list; unknown ids are not_found', async () => {
    const s = await fresh();
    const intro = await byShort(s, 'intro');
    assert.deepEqual(await s.getCourse(intro.id), intro);
    await rejects(s.getCourse('999999'), 'not_found');
    await rejects(s.getCourse(''), 'validation');
  });

  await sub('enrol is idempotent and visible in listEnrolments', async () => {
    const s = await fresh();
    const closed = await byShort(s, 'members-only');
    const r1 = await s.enrol(closed.id, 'grace');
    const r2 = await s.enrol(closed.id, 'grace');
    assert.deepEqual(r1, { courseId: closed.id, learner: 'grace', enrolled: true });
    assert.deepEqual(r2, r1);
    const mine = await s.listEnrolments('grace');
    assert.equal(mine.filter((id) => id === closed.id).length, 1);
  });

  await sub('unenrol removes the enrolment and is idempotent', async () => {
    const s = await fresh();
    const intro = await byShort(s, 'intro');
    await s.unenrol(intro.id, 'ada');
    await s.unenrol(intro.id, 'ada');
    assert.ok(!(await s.listEnrolments('ada')).includes(intro.id));
  });

  await sub('an unknown learner is refused, never created', async () => {
    const s = await fresh();
    const intro = await byShort(s, 'intro');
    await rejects(s.enrol(intro.id, 'nobody'), 'not_found');
    await rejects(s.listEnrolments('nobody'), 'not_found');
    await rejects(s.enrol(intro.id, ''), 'validation');
    await rejects(s.enrol('999999', 'ada'), 'not_found');
  });

  await sub('completionState reports per-activity state from the upstream', async () => {
    const s = await fresh();
    const intro = await byShort(s, 'intro');
    const ada = await s.completionState(intro.id, 'ada');
    assert.equal(ada.complete, true);
    assert.equal(ada.activities.length, 2);
    assert.ok(ada.activities.every((a) => a.state === 'complete' && typeof a.completedAt === 'string'));
    const grace = await s.completionState(intro.id, 'grace');
    assert.equal(grace.complete, false);
    assert.deepEqual(grace.activities.map((a) => a.state).sort(), ['complete', 'incomplete']);
    assert.equal(grace.activities.find((a) => a.state === 'incomplete').completedAt, null);
  });

  await sub('a course without completion tracking reports complete: null, not false', async () => {
    const s = await fresh();
    const draft = await byShort(s, 'draft');
    await s.enrol(draft.id, 'ada');
    const state = await s.completionState(draft.id, 'ada');
    assert.equal(state.complete, null);
    assert.deepEqual(state.activities, []);
  });

  await sub('completionState for a learner who is not enrolled is not_enrolled', async () => {
    const s = await fresh();
    const closed = await byShort(s, 'members-only');
    await rejects(s.completionState(closed.id, 'ada'), 'not_enrolled');
  });

  await sub('exportCourse returns an mbz when supported', needs('export'), async () => {
    const s = await fresh();
    const intro = await byShort(s, 'intro');
    const out = await s.exportCourse(intro.id, { format: 'mbz' });
    assert.equal(out.format, 'mbz');
    assert.match(out.filename, /\.mbz$/);
    assert.ok(out.path);
    await rejects(s.exportCourse(intro.id, { format: 'zip' }), 'validation');
  });

  await sub('exportCourse is refused, not faked, when unsupported', { skip: caps.export ? 'export is supported' : false }, async () => {
    const s = await fresh();
    const intro = await byShort(s, 'intro');
    await rejects(s.exportCourse(intro.id), 'unsupported');
  });

  await sub('setGuestPreview changes the flag when supported', needs('setGuestPreview'), async () => {
    const s = await fresh();
    const closed = await byShort(s, 'members-only');
    assert.equal((await s.setGuestPreview(closed.id, true)).guestPreview, true);
    assert.equal((await s.getCourse(closed.id)).guestPreview, true);
  });

  await sub('setGuestPreview is refused, not faked, when unsupported', { skip: caps.setGuestPreview ? 'setGuestPreview is supported' : false }, async () => {
    const s = await fresh();
    const closed = await byShort(s, 'members-only');
    await rejects(s.setGuestPreview(closed.id, true), 'unsupported');
    assert.equal((await s.getCourse(closed.id)).guestPreview, false);
  });
}
