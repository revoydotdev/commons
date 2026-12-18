// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * learning/v1 over Moodle's REST web service (POST /webservice/rest/server.php).
 *
 * The function names and response shapes used here come from Moodle's web service API
 * documentation and are exercised against fake-moodle.mjs only. They have not been run
 * against a live site; see the plugin README, "What is and is not tested".
 *
 * config:
 *   baseUrl         loopback URL of the web container, e.g. http://127.0.0.1:8094
 *   token           web-service token (never logged, never put in an error)
 *   fetch           injectable fetch, default globalThis.fetch
 *   timeoutMs       per call, default 8000
 *   learnerRoleId   Moodle role id given on enrol, default 5 (the built-in student role)
 *   runExport       optional async (courseId, { format }) -> { filename, path }; the
 *                   course backup is a CLI job in the container, not a web service
 */

import {
  LearningError, pageCourses, requireId, requireLearner,
} from './interface.mjs';

const NOT_FOUND_CODES = new Set(['invalidcourseid', 'invalidrecord', 'invalidparameter_course']);

/** Moodle's PHP-style form encoding: a[0][b]=c. */
export function flattenParams(params, prefix = '', out = []) {
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) v.forEach((item, i) => (item !== null && typeof item === 'object'
      ? flattenParams(item, `${key}[${i}]`, out)
      : out.push([`${key}[${i}]`, String(item)])));
    else if (typeof v === 'object') flattenParams(v, key, out);
    else out.push([key, typeof v === 'boolean' ? (v ? '1' : '0') : String(v)]);
  }
  return out;
}

const stripTags = (html) => String(html ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const truthy = (v) => v === true || v === 1 || v === '1' || v === 'true' || v === 'True';

export function createMoodleClient(config = {}) {
  const { baseUrl, token } = config;
  const fetchImpl = config.fetch ?? globalThis.fetch;
  const timeoutMs = config.timeoutMs ?? 8000;
  if (!baseUrl || !token) throw new TypeError('createMoodleClient requires baseUrl and token');
  const root = String(baseUrl).replace(/\/+$/, '');

  return {
    root,
    async call(wsfunction, params = {}) {
      const body = new URLSearchParams([
        ['wstoken', token], ['wsfunction', wsfunction], ['moodlewsrestformat', 'json'],
        ...flattenParams(params),
      ]);
      let res;
      try {
        res = await fetchImpl(`${root}/webservice/rest/server.php`, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
          body,
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (e) {
        throw new LearningError('upstream', `moodle ${wsfunction}: ${e?.name === 'TimeoutError' ? 'timed out' : 'unreachable'}`);
      }
      if (!res.ok) throw new LearningError('upstream', `moodle ${wsfunction}: HTTP ${res.status}`);
      let data;
      try { data = await res.json(); } catch { throw new LearningError('upstream', `moodle ${wsfunction}: response was not JSON`); }
      if (data && typeof data === 'object' && !Array.isArray(data) && data.exception) {
        const code = String(data.errorcode ?? 'error');
        throw new LearningError(NOT_FOUND_CODES.has(code) ? 'not_found' : 'upstream', `moodle ${wsfunction}: ${code}`, { moodleCode: code });
      }
      return data;
    },
  };
}

export function createMoodleLearning(config = {}) {
  const client = createMoodleClient(config);
  const learnerRoleId = config.learnerRoleId ?? 5;
  const exporter = typeof config.runExport === 'function' ? config.runExport : null;
  const SITE_COURSE_ID = 1;

  async function methodsFor(courseId) {
    const rows = await client.call('core_enrol_get_course_enrolment_methods', { courseid: Number(courseId) });
    const on = (type) => (Array.isArray(rows) ? rows : []).some((r) => r.type === type && truthy(r.status));
    return { guest: on('guest'), self: on('self') };
  }

  async function toCourse(row) {
    const m = await methodsFor(row.id);
    return {
      id: String(row.id),
      shortName: String(row.shortname),
      title: String(row.fullname),
      summary: stripTags(row.summary),
      visible: truthy(row.visible),
      guestPreview: m.guest,
      selfEnrolment: m.self,
      completionEnabled: truthy(row.enablecompletion),
    };
  }

  async function userId(learner) {
    const rows = await client.call('core_user_get_users_by_field', { field: 'username', values: [learner] });
    const u = Array.isArray(rows) ? rows[0] : null;
    if (!u) throw new LearningError('not_found', `learner "${learner}" has no Moodle account yet (accounts are created at first sign-in)`);
    return Number(u.id);
  }

  const courseIdNum = (id) => {
    const n = Number(requireId(id));
    if (!Number.isInteger(n) || n < 1) throw new LearningError('not_found', `course "${id}" not found`);
    return n;
  };

  const learning = {
    async capabilities() {
      return {
        export: Boolean(exporter),
        setGuestPreview: false,
        unsupported: {
          ...(exporter ? {} : { export: 'course backup runs as a CLI job in the Moodle container; configure runExport (see infra/scripts/export-course.sh)' }),
          setGuestPreview: 'Moodle has no web-service call for guest access; set it under the course enrolment methods, or with the install scripts',
        },
      };
    },

    async listCourses(opts = {}) {
      const rows = await client.call('core_course_get_courses', {});
      const real = (Array.isArray(rows) ? rows : []).filter((r) => Number(r.id) !== SITE_COURSE_ID);
      const courses = [];
      for (const r of real) courses.push(await toCourse(r));
      return pageCourses(courses, opts);
    },

    async getCourse(courseId) {
      const id = courseIdNum(courseId);
      if (id === SITE_COURSE_ID) throw new LearningError('not_found', `course "${courseId}" not found`);
      const rows = await client.call('core_course_get_courses', { options: { ids: [id] } });
      const row = Array.isArray(rows) ? rows.find((r) => Number(r.id) === id) : null;
      if (!row) throw new LearningError('not_found', `course "${courseId}" not found`);
      return toCourse(row);
    },

    async enrol(courseId, learner) {
      const course = await learning.getCourse(courseId);
      const uid = await userId(requireLearner(learner));
      await client.call('enrol_manual_enrol_users', {
        enrolments: [{ roleid: learnerRoleId, userid: uid, courseid: Number(course.id) }],
      });
      return { courseId: course.id, learner: learner.trim(), enrolled: true };
    },

    async unenrol(courseId, learner) {
      const course = await learning.getCourse(courseId);
      const uid = await userId(requireLearner(learner));
      await client.call('enrol_manual_unenrol_users', { enrolments: [{ userid: uid, courseid: Number(course.id) }] });
    },

    async listEnrolments(learner) {
      const uid = await userId(requireLearner(learner));
      const rows = await client.call('core_enrol_get_users_courses', { userid: uid });
      return (Array.isArray(rows) ? rows : []).map((r) => String(r.id));
    },

    async completionState(courseId, learner) {
      const course = await learning.getCourse(courseId);
      const who = requireLearner(learner);
      const uid = await userId(who);
      const mine = await client.call('core_enrol_get_users_courses', { userid: uid });
      if (!(Array.isArray(mine) ? mine : []).some((r) => String(r.id) === course.id)) {
        throw new LearningError('not_enrolled', `learner "${who}" is not enrolled in course "${course.id}"`);
      }
      if (!course.completionEnabled) return { courseId: course.id, learner: who, complete: null, activities: [] };
      const acts = await client.call('core_completion_get_activities_completion_status', { courseid: Number(course.id), userid: uid });
      const activities = (acts?.statuses ?? [])
        .filter((s) => Number(s.tracking) !== 0)
        .map((s) => ({
          id: String(s.cmid),
          type: String(s.modname),
          state: Number(s.state) === 3 ? 'failed' : Number(s.state) === 0 ? 'incomplete' : 'complete',
          completedAt: Number(s.timecompleted) > 0 ? new Date(Number(s.timecompleted) * 1000).toISOString() : null,
        }));
      let complete = null;
      try {
        const st = await client.call('core_completion_get_course_completion_status', { courseid: Number(course.id), userid: uid });
        if (st?.completionstatus) complete = truthy(st.completionstatus.completed);
      } catch (e) {
        if (e.details?.moodleCode !== 'nocriteriaset') throw e; // no criteria configured: stay unknown
      }
      return { courseId: course.id, learner: who, complete, activities };
    },

    async exportCourse(courseId, { format = 'mbz' } = {}) {
      if (!exporter) throw new LearningError('unsupported', 'export is not configured for this adapter');
      if (format !== 'mbz') throw new LearningError('validation', `unsupported export format "${format}"; only mbz`);
      const course = await learning.getCourse(courseId);
      const out = await exporter(course.id, { format });
      return { format: 'mbz', filename: String(out.filename), path: String(out.path) };
    },

    async setGuestPreview() {
      throw new LearningError('unsupported', (await learning.capabilities()).unsupported.setGuestPreview);
    },
  };

  return { learning, client };
}
