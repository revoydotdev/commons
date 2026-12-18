// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

/**
 * learning-moodle: the learning/v1 provider backed by a self-hosted Moodle (infra/).
 *
 * Config (or the matching environment variable):
 *   baseUrl  COMMONS_LEARN_BASE_URL  loopback URL of the Moodle web container
 *   token    COMMONS_LEARN_WS_TOKEN  web-service token written by infra/scripts/install.sh
 *   runExport                       optional course-export hook (see moodle-adapter.mjs)
 *   fetch, timeoutMs                injectable for tests
 */

import { INTERFACE_ID, LearningError } from './interface.mjs';
import { createMoodleClient, createMoodleLearning } from './moodle-adapter.mjs';

const PLUGIN_ID = 'learning-moodle';

export const VERSION_PINS = Object.freeze([
  Object.freeze({
    provider: 'moodle',
    min: '5.3.0',
    max: '5.3.99',
    reason: 'Theme forks (layout/navbar/footer) and plugin pins are reviewed against the 5.3 LTS line',
  }),
]);

const svc = (name, purpose, dataShared, optional, defaultEnabled, exitPath) =>
  Object.freeze({ name, purpose, dataShared: Object.freeze(dataShared), optional, defaultEnabled, exitPath });

export const SOVEREIGNTY = Object.freeze({
  runsOn: 'self-hosted',
  upstream: Object.freeze({ name: 'Moodle', license: 'GPL-3.0-or-later', project: 'https://github.com/moodle/moodle' }),
  dataLocation:
    'Moodle Postgres database (compose volume moodle-db) and the moodledata volume (uploaded files, H5P packages, course backups) on the deployment host',
  externalServices: Object.freeze([
    // Build time: nothing here runs while the site is serving.
    svc('GitHub (source checkout)', 'Build time: clone the pinned Moodle tag and the pinned third-party plugins (StudentQuiz, Custom Certificate, Moove); each is checked against a commit hash', [], false, true,
      'Vendor the pinned sources into your own registry or git host and change the clone URLs in infra/Dockerfile'),
    svc('Docker Hub and Debian package mirrors', 'Build time: base images (php, postgres) and OS packages', [], false, true,
      'Mirror the images and apt sources internally'),
    // Runtime calls Moodle makes unless switched off. defaultEnabled is the state this
    // plugin's install leaves them in, not Moodle's own default.
    svc('Moodle update check (download.moodle.org)', 'Moodle asks whether a newer release or plugin version exists', ['site release and plugin versions', 'server IP address'], true, false,
      'Left off: config.php sets disableupdatenotifications. Watch Moodle security announcements yourself'),
    svc('H5P content-type hub', 'Moodle downloads the catalogue of H5P content types', ['server IP address', 'installed H5P library versions'], true, false,
      'Left off: the scheduled task is disabled by cli/configure.php. Upload .h5p packages instead'),
    svc('Moodle plugins directory (one-click install)', 'An admin installs a plugin straight from moodle.org', ['server IP address', 'site URL'], true, false,
      'Left off: config.php sets disableonclickaddoninstall. Add plugins to the Dockerfile with a pin'),
    svc('Moodle site registration (moodle.net)', 'Optional registration of the site with Moodle HQ', ['site name and URL', 'admin contact', 'aggregate counts'], true, false,
      'Never registered by this plugin; an admin can do it by hand and can unregister'),
    svc('MathJax CDN', 'The MathJax text filter loads its script from a public CDN into members\' browsers', ['member IP address (from the browser)'], true, false,
      'Left off: the filter is disabled by cli/configure.php. Self-host MathJax before enabling it'),
    svc('SMTP relay', 'Moodle notification email (forum posts, grades, enrolment)', ['member email addresses', 'notification text'], true, false,
      'Left off unless COMMONS_LEARN_SMTP_HOSTS is set; point it at your own mail server (see the mail plugin)'),
  ]),
  exitPath:
    'Course backups (.mbz, from admin/cli/backup.php via infra/scripts/export-course.sh) restore into any Moodle; pg_dump of the moodle database plus a copy of the moodledata volume is a full copy; Moodle also offers per-course export formats beyond .mbz that depend on the release (check yours)',
});

function parseRelease(text) {
  const m = /^(\d+)\.(\d+)(?:\.(\d+))?/.exec(String(text ?? ''));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)] : null;
}
function inPin(v, pin) {
  const lo = parseRelease(pin.min);
  const hi = pin.max.split('.').map((x) => Number(x));
  const cmp = (a, b) => { for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i]; return 0; };
  return cmp(v, lo) >= 0 && cmp(v, hi) <= 0;
}

const SEVERITY = { ok: 0, unknown: 1, degraded: 2, down: 3 };

export function createLearningMoodlePlugin(config = {}) {
  const env = config.env ?? process.env;
  const baseUrl = config.baseUrl ?? env.COMMONS_LEARN_BASE_URL ?? '';
  const token = config.token ?? env.COMMONS_LEARN_WS_TOKEN ?? '';
  const fetchImpl = config.fetch ?? globalThis.fetch;
  const timeoutMs = config.timeoutMs ?? 3000;
  const configured = Boolean(baseUrl && token);

  const built = configured
    ? createMoodleLearning({ baseUrl, token, fetch: fetchImpl, timeoutMs: config.timeoutMs ?? 8000, runExport: config.runExport, learnerRoleId: config.learnerRoleId })
    : null;

  // Unconfigured: every call refuses with a clear reason instead of throwing a TypeError.
  const notConfigured = async () => { throw new LearningError('upstream', 'learning-moodle is not configured: set baseUrl and token (COMMONS_LEARN_BASE_URL, COMMONS_LEARN_WS_TOKEN)'); };
  const learning = built?.learning ?? {
    capabilities: async () => ({ export: false, setGuestPreview: false, unsupported: { export: 'provider not configured', setGuestPreview: 'provider not configured' } }),
    listCourses: notConfigured, getCourse: notConfigured, enrol: notConfigured, unenrol: notConfigured,
    listEnrolments: notConfigured, completionState: notConfigured, exportCourse: notConfigured, setGuestPreview: notConfigured,
  };

  async function siteRelease() {
    const client = createMoodleClient({ baseUrl, token, fetch: fetchImpl, timeoutMs });
    const info = await client.call('core_webservice_get_site_info');
    return String(info?.release ?? '');
  }

  async function probes() {
    if (!baseUrl) return [{ name: 'moodle-web', status: 'unknown', message: 'COMMONS_LEARN_BASE_URL is not configured' }];
    const out = [];
    try {
      // A redirect is expected when the request host differs from Moodle's wwwroot; it still
      // proves Apache, PHP and Moodle's bootstrap are answering. A 5xx or no answer is down.
      const res = await fetchImpl(`${baseUrl.replace(/\/+$/, '')}/login/index.php`, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
      out.push(res.status < 500
        ? { name: 'moodle-web', status: 'ok', message: `HTTP ${res.status}` }
        : { name: 'moodle-web', status: 'down', message: `HTTP ${res.status}` });
    } catch {
      out.push({ name: 'moodle-web', status: 'down', message: 'no answer from the web container' });
    }
    if (!token) {
      out.push({ name: 'moodle-webservice', status: 'unknown', message: 'COMMONS_LEARN_WS_TOKEN is not configured' });
    } else {
      try {
        const release = await siteRelease();
        const v = parseRelease(release);
        if (!v) out.push({ name: 'moodle-webservice', status: 'degraded', message: 'answered, but the release string was not understood' });
        else if (!inPin(v, VERSION_PINS[0])) out.push({ name: 'moodle-webservice', status: 'degraded', message: `release ${v.join('.')} is outside the tested range ${VERSION_PINS[0].min} to ${VERSION_PINS[0].max}` });
        else out.push({ name: 'moodle-webservice', status: 'ok', message: `release ${v.join('.')}` });
      } catch (e) {
        out.push({ name: 'moodle-webservice', status: 'degraded', message: String(e?.message ?? e) });
      }
    }
    return out;
  }

  return {
    id: PLUGIN_ID,
    contractVersion: 2,
    capabilities: ['cap-learning-read', 'cap-learning-manage'],
    provides: [{ interface: INTERFACE_ID, kind: 'upstream-adapter' }],
    sovereignty: SOVEREIGNTY,
    versionPins: VERSION_PINS,
    infra: {
      containers: ['commons-learning-web-1', 'commons-learning-cron-1', 'commons-learning-db-1'],
      volumes: ['moodle-db', 'moodle-data', 'moodle-config'],
      requiredEnv: ['COMMONS_LEARN_BASE_URL', 'COMMONS_LEARN_WS_TOKEN'],
    },
    learning,

    async health() {
      const list = await probes();
      let status = 'unknown';
      let worst = -1;
      for (const p of list) if (SEVERITY[p.status] > worst) { worst = SEVERITY[p.status]; status = p.status; }
      return {
        pluginId: PLUGIN_ID,
        status,
        probes: list,
        total: list.length,
        summary: list.map((p) => `${p.name}: ${p.status}`).join('; '),
        checkedAt: new Date().toISOString(),
      };
    },

    async reconcile() {
      const checkedAt = new Date().toISOString();
      if (!configured) {
        return { pluginId: PLUGIN_ID, status: 'unknown', driftCount: 1, inSync: false, checkedAt,
          items: [{ id: 'learning:unconfigured', kind: 'missing', resource: 'learning:moodle', message: 'baseUrl or token not configured', repairable: false }] };
      }
      try {
        const v = parseRelease(await siteRelease());
        const drift = !v || !inPin(v, VERSION_PINS[0]);
        return { pluginId: PLUGIN_ID, status: drift ? 'degraded' : 'ok', driftCount: drift ? 1 : 0, inSync: !drift, checkedAt,
          items: drift ? [{ id: 'learning:moodle-version', kind: 'changed', resource: 'learning:moodle', message: 'Moodle release is outside the pinned range', repairable: false }] : [] };
      } catch {
        return { pluginId: PLUGIN_ID, status: 'down', driftCount: 1, inSync: false, checkedAt,
          items: [{ id: 'learning:unreachable', kind: 'missing', resource: 'learning:moodle', message: 'Moodle web service did not answer', repairable: false }] };
      }
    },
  };
}

export default createLearningMoodlePlugin;
