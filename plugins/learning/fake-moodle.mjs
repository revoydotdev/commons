// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * A fake Moodle web-service server for tests. Implements only the REST functions the
 * adapter calls, with Moodle's response shapes and its habit of returning HTTP 200 with
 * { exception, errorcode, message } on failure. It models state from a learning fixture
 * (see conformance.mjs FIXTURE). It is not Moodle: it proves the adapter's wire format and
 * mapping, not that a real site answers this way.
 */

import http from 'node:http';

export const FAKE_TOKEN = 'test-token-not-a-secret';

export async function startFakeMoodle(fixture, { token = FAKE_TOKEN, release = '5.3.0 (Build: 20260101)' } = {}) {
  const courses = fixture.courses.map((c, i) => ({ ...c, id: i + 2 }));
  const users = fixture.learners.map((u, i) => ({ id: 100 + i, username: u }));
  const byShort = (s) => courses.find((c) => c.shortName === s);
  const enrolled = new Set((fixture.enrolments ?? []).map((e) => `${users.find((u) => u.username === e.learner).id}:${byShort(e.course).id}`));
  const done = new Map();
  for (const c of fixture.completions ?? []) {
    const u = users.find((x) => x.username === c.learner);
    done.set(`${u.id}:${byShort(c.course).id}`, new Set(c.activities));
  }
  const stats = { calls: [], failNext: null };

  const fail = (errorcode) => ({ exception: 'moodle_exception', errorcode, message: errorcode });
  const idx = (obj, re) => Object.keys(obj).filter((k) => re.test(k));

  const handlers = {
    core_webservice_get_site_info: () => ({ sitename: 'Fake', release, version: '2026100200' }),
    core_course_get_courses: (p) => {
      const ids = idx(p, /^options\[ids\]\[\d+\]$/).map((k) => Number(p[k]));
      const rows = [{ id: 1, shortname: 'site', fullname: 'Site', summary: '', visible: 1, enablecompletion: 0 }];
      for (const c of courses) {
        if (ids.length && !ids.includes(c.id)) continue;
        rows.push({ id: c.id, shortname: c.shortName, fullname: c.title, summary: `<p>${c.summary ?? ''}</p>`, visible: c.visible ? 1 : 0, enablecompletion: c.completionEnabled ? 1 : 0 });
      }
      return ids.length ? rows.filter((r) => ids.includes(r.id)) : rows;
    },
    core_enrol_get_course_enrolment_methods: (p) => {
      const c = courses.find((x) => x.id === Number(p.courseid));
      if (!c) return fail('invalidcourseid');
      const rows = [{ id: 1, courseid: c.id, type: 'manual', name: 'Manual enrolments', status: true }];
      if (c.guestPreview) rows.push({ id: 2, courseid: c.id, type: 'guest', name: 'Guest access', status: true });
      if (c.selfEnrol) rows.push({ id: 3, courseid: c.id, type: 'self', name: 'Self enrolment', status: true });
      rows.push({ id: 4, courseid: c.id, type: 'cohort', name: 'Cohort sync', status: false });
      return rows;
    },
    core_user_get_users_by_field: (p) => users.filter((u) => u.username === p['values[0]']).map((u) => ({ id: u.id, username: u.username })),
    enrol_manual_enrol_users: (p) => {
      if (Number(p['enrolments[0][roleid]']) < 1) return fail('invalidparameter');
      enrolled.add(`${p['enrolments[0][userid]']}:${p['enrolments[0][courseid]']}`);
      return null;
    },
    enrol_manual_unenrol_users: (p) => {
      enrolled.delete(`${p['enrolments[0][userid]']}:${p['enrolments[0][courseid]']}`);
      return null;
    },
    core_enrol_get_users_courses: (p) => courses.filter((c) => enrolled.has(`${p.userid}:${c.id}`)).map((c) => ({ id: c.id, shortname: c.shortName })),
    core_completion_get_activities_completion_status: (p) => {
      const c = courses.find((x) => x.id === Number(p.courseid));
      if (!enrolled.has(`${p.userid}:${p.courseid}`)) return fail('notenrolled');
      const set = done.get(`${p.userid}:${p.courseid}`) ?? new Set();
      return {
        statuses: (c.activities ?? []).map((a, i) => ({
          cmid: c.id * 100 + i, modname: a.type, instance: i, state: set.has(a.name) ? 1 : 0,
          timecompleted: set.has(a.name) ? 1798000000 : 0, tracking: 2,
        })),
        warnings: [],
      };
    },
    core_completion_get_course_completion_status: (p) => {
      const c = courses.find((x) => x.id === Number(p.courseid));
      if (!c.completionEnabled) return fail('nocriteriaset');
      const set = done.get(`${p.userid}:${p.courseid}`) ?? new Set();
      const all = (c.activities ?? []).length > 0 && c.activities.every((a) => set.has(a.name));
      return { completionstatus: { completed: all, aggregation: 1, completions: [] }, warnings: [] };
    },
  };

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    const send = (status, body, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(body)); };
    if (req.method === 'GET' && req.url === '/login/index.php') return send(303, {}, { location: 'https://example.org/learn/login/index.php' });
    if (req.method !== 'POST' || !req.url.startsWith('/webservice/rest/server.php')) return send(404, {});
    const p = Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString()));
    if (p.wstoken !== token) return send(200, fail('invalidtoken'));
    stats.calls.push(p.wsfunction);
    if (stats.failNext) { const s = stats.failNext; stats.failNext = null; return s === 'http500' ? send(500, { secret: 'upstream body' }) : send(200, fail(s)); }
    const h = handlers[p.wsfunction];
    if (!h) return send(200, fail('invalidrecord'));
    return send(200, h(p));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    token,
    stats,
    close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }),
  };
}
