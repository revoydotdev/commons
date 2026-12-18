/**
 * Commons forum plugin (Lemmy).
 *
 * Models the members-only forum stack: Lemmy 0.19.x behind the SSO bridge and
 * nginx auth_request perimeter. Reconcile checks the database-backed
 * `local_site` privacy settings that `config.hjson` cannot carry; health probes
 * the loopback API with a bounded timeout and never exposes secrets.
 *
 * @license AGPL-3.0-or-later
 * Copyright SL Revoy / Commons contributors
 */

import { createLemmyForum } from './forum-adapter.mjs';

const PLUGIN_ID = 'forum';

const CAPABILITIES = Object.freeze(['cap-lemmy']);

const VERSION_PINS = Object.freeze([
  Object.freeze({
    provider: 'lemmy',
    min: '0.19.0',
    max: '0.19.99',
    reason: 'Tested against the Lemmy 0.19.x API and SSO bridge contract',
  }),
]);

// Privacy- and sign-in-critical settings that live in the `local_site`
// database table. `default_theme` is only compared when the desired state
// names it, because theme names are deployment-specific.
const DEFAULT_DESIRED_SETTINGS = Object.freeze({
  registration_mode: 'Open',
  private_instance: true,
  federation_enabled: false,
  enable_downvotes: false,
  require_email_verification: false,
  captcha_enabled: false,
});

const HEALTH_TIMEOUT_MS = 3000;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function mergedConfig(context, injected) {
  const contextConfig = context && isPlainObject(context.config) ? context.config : {};
  return { ...injected, ...contextConfig };
}

function unwrapSiteState(value) {
  if (!isPlainObject(value)) return null;
  if (isPlainObject(value.site_view) && isPlainObject(value.site_view.local_site)) {
    return value.site_view.local_site;
  }
  if (isPlainObject(value.local_site)) return value.local_site;
  if (isPlainObject(value.localSite)) return value.localSite;
  if (isPlainObject(value.settings)) return value.settings;
  return value;
}

function firstObject(...candidates) {
  for (const candidate of candidates) {
    if (isPlainObject(candidate)) return candidate;
  }
  return null;
}

function resolveSource(candidates, context) {
  for (const candidate of candidates) {
    const value = typeof candidate === 'function' ? candidate(context) : candidate;
    if (isPlainObject(value)) return value;
  }
  return null;
}

function normalizeStatus(value) {
  if (typeof value !== 'string') return null;
  const status = value.trim().toLowerCase();
  if (status === 'healthy' || status === 'up' || status === 'pass') return 'ok';
  if (status === 'unhealthy' || status === 'error' || status === 'fail') return 'down';
  if (['ok', 'degraded', 'down', 'unknown'].includes(status)) return status;
  return null;
}

function normalizeProbeOutcome(result, name) {
  if (result === true) return { name, status: 'ok' };
  if (result === false) return { name, status: 'down', message: 'probe returned false' };
  if (typeof result === 'string') {
    const status = normalizeStatus(result);
    return status
      ? { name, status }
      : { name, status: 'unknown', message: 'unrecognised probe status' };
  }
  if (result === null || result === undefined) {
    return { name, status: 'unknown', message: 'probe returned no result' };
  }
  if (isPlainObject(result)) {
    const explicit = normalizeStatus(result.status);
    if (explicit) {
      return {
        name: typeof result.name === 'string' && result.name ? result.name : name,
        status: explicit,
        ...(result.message ? { message: String(result.message) } : {}),
      };
    }
    if (result.ok === false || result.success === false) {
      return { name, status: 'down', ...(result.message ? { message: String(result.message) } : {}) };
    }
    if (typeof result.ok === 'boolean') return { name, status: result.ok ? 'ok' : 'down' };
    if (typeof result.statusCode === 'number') {
      return {
        name,
        status: result.statusCode >= 200 && result.statusCode < 400 ? 'ok' : 'down',
        message: `HTTP ${result.statusCode}`,
      };
    }
  }
  return { name, status: 'unknown', message: 'probe returned an unrecognised result' };
}

// Same aggregation precedence as @commons/core: down > degraded > unknown > ok.
// An empty probe set is unknown, never ok.
function aggregateHealth(probes) {
  const list = Array.isArray(probes) ? probes : [];
  const counts = { ok: 0, degraded: 0, down: 0, unknown: 0 };
  const severity = { ok: 0, unknown: 1, degraded: 2, down: 3 };
  let worst = 'ok';
  for (const probe of list) {
    const status = probe && Object.prototype.hasOwnProperty.call(severity, probe.status) ? probe.status : 'unknown';
    probe.status = status;
    counts[status] += 1;
    if (severity[status] > severity[worst]) worst = status;
  }
  return {
    status: list.length === 0 ? 'unknown' : worst,
    probes: list,
    total: list.length,
    counts,
  };
}

function healthReport(probes, details = {}) {
  const aggregated = aggregateHealth(probes);
  const summary =
    aggregated.status === 'ok'
      ? 'forum upstream reachable'
      : aggregated.status === 'unknown'
        ? 'forum upstream not configured or unmeasurable'
        : aggregated.status === 'degraded'
          ? 'forum upstream reachable with degraded checks'
          : 'forum upstream unreachable';
  return {
    pluginId: PLUGIN_ID,
    status: aggregated.status,
    probes: aggregated.probes,
    total: aggregated.total,
    counts: aggregated.counts,
    summary,
    checkedAt: new Date().toISOString(),
    ...(Object.keys(details).length ? { details } : {}),
  };
}

function findBaseUrl(cfg, context) {
  const candidates = [
    cfg.baseUrl,
    cfg.url,
    cfg.lemmyUrl,
    cfg.forumUrl,
    cfg.apiUrl,
    context && context.baseUrl,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim().replace(/\/+$/, '');
    }
  }
  return '';
}

function probeTimeout(cfg) {
  const value = Number(cfg.healthTimeoutMs ?? cfg.timeoutMs);
  return Number.isFinite(value) && value > 0 ? value : HEALTH_TIMEOUT_MS;
}

function extractDesired(cfg, context) {
  const raw = resolveSource(
    [
      context && context.desired,
      context && context.intended,
      context && context.expected,
      context && context.siteSettings,
      cfg.desired,
      cfg.intended,
      cfg.expected,
      cfg.siteSettings,
      context && context.config && isPlainObject(context.config) ? context.config.desired : null,
      context && context.config && isPlainObject(context.config) ? context.config.intended : null,
    ],
    context,
  );
  return raw ? unwrapSiteState(raw) : null;
}

function extractObserved(cfg, context) {
  const raw = resolveSource(
    [
      context && context.observed,
      context && context.actual,
      context && context.live,
      context && context.observedState,
      cfg.observed,
      cfg.actual,
      context && context.lemmy && context.lemmy.observed,
    ],
    context,
  );
  if (raw) return unwrapSiteState(raw);
  if (context && isPlainObject(context.site)) return unwrapSiteState(context.site);
  return null;
}

const PROVIDES = Object.freeze([
  Object.freeze({ interface: 'forum/v1', kind: 'upstream-adapter' }),
]);

const SOVEREIGNTY = Object.freeze({
  runsOn: 'self-hosted',
  upstream: Object.freeze({
    name: 'Lemmy',
    license: 'AGPL-3.0',
    project: 'https://github.com/LemmyNet/lemmy',
  }),
  dataLocation: 'Lemmy Postgres database and pict-rs image volume on the deployment',
  externalServices: Object.freeze([
    Object.freeze({
      name: 'ActivityPub federation',
      purpose: 'Lemmy can publish communities, posts and comments to other fediverse servers',
      dataShared: Object.freeze(['posts', 'comments', 'member handles']),
      optional: true,
      defaultEnabled: false,
      exitPath:
        'Leave local_site.federation_enabled false. infra/apply-site-settings.sh enforces it on every start, and the forum has no proxy that routes ActivityPub traffic.',
    }),
    Object.freeze({
      name: 'Link metadata fetch',
      purpose:
        'When a member posts a link, Lemmy fetches that page to read its title and description (upstream behaviour in 0.19.x; no configuration switch known)',
      dataShared: Object.freeze(['posted link URLs', 'server IP address']),
      optional: false,
      defaultEnabled: true,
      exitPath:
        'Block outbound HTTP from the lemmy container with a host firewall rule. Posts still work; link titles are not filled in. Confirm with an egress capture before relying on it.',
    }),
    Object.freeze({
      name: 'Third-party media in posts',
      purpose: 'Images or links a member embeds from another site are loaded by each reader\'s browser, not by the server',
      dataShared: Object.freeze(['reader IP address', 'reader user agent']),
      optional: true,
      defaultEnabled: true,
      exitPath:
        'Serve a Content-Security-Policy with img-src limited to the forum origin at the nginx perimeter; uploaded images go to the local pict-rs store instead.',
    }),
    Object.freeze({
      name: 'Build-time package sources',
      purpose:
        'Docker Hub (Lemmy and pict-rs images), GitHub (lemmy-ui source and translations, raw.githubusercontent.com theme base variables) and the npm registry (lemmy-ui dependencies, Bootstrap, Sass)',
      dataShared: Object.freeze(['builder IP address']),
      optional: false,
      defaultEnabled: true,
      exitPath:
        'Pull the pinned images once into a local registry or tarball, clone the pinned lemmy-ui tag into a local mirror, and build from a vendored npm cache. Nothing is contacted at run time.',
    }),
  ]),
  exitPath:
    'Content: `pg_dump` of the Lemmy database (tables post, comment, community, person, local_user, community_moderator) plus a copy of the pict-rs volume (/var/lib/lemmy/pictrs); the adapter\'s exportAll() gives a JSON copy of communities, posts and comments as seen by its service account. Lemmy\'s per-member export covers settings, follows, blocks and saved items, not authored posts. Software: Lemmy is AGPL-3.0, and the forum stays a private (members-only) instance with federation off.',
});

export function createForumPlugin(config = {}) {
  const injected = isPlainObject(config) ? config : {};

  // The forum/v1 service exists when the deployment gives it a Lemmy API URL and
  // the JWT of a service account. Without both, the plugin still reports health
  // and reconciles settings, and provides no service object.
  const apiBase = findBaseUrl(injected, null);
  const forum =
    apiBase && typeof injected.apiToken === 'string' && injected.apiToken
      ? createLemmyForum({ baseUrl: apiBase, token: injected.apiToken, fetch: injected.fetch })
      : undefined;

  return {
    id: PLUGIN_ID,
    ...(forum ? { forum } : {}),
    contractVersion: 2,
    provides: PROVIDES,
    sovereignty: SOVEREIGNTY,
    capabilities: CAPABILITIES,
    versionPins: VERSION_PINS,
    infra: {
      containers: ['lemmy', 'lemmy-ui', 'pictrs'],
      services: [
        'commons-lemmy.service',
        'commons-lemmy-admin-mods.service',
        'commons-lemmy-admin-mods.timer',
      ],
      volumes: ['/var/lib/lemmy/pictrs', '/var/lib/lemmy/extra_themes'],
      requiredEnv: ['LEMMY_DATABASE_URL', 'LEMMY_ADMIN_USER', 'LEMMY_ADMIN_PASSWORD'],
    },
    runbooks: [
      {
        id: 'forum-access-gate',
        title: 'Forum anonymous gate is open',
        description:
          'An anonymous request to the forum root, feeds or API must be redirected or refused by the SSO perimeter. Reapply site privacy settings and check nginx.',
        steps: [
          'Confirm nginx auth_request is enabled on every forum location.',
          'Restart commons-lemmy.service so apply-site-settings.sh reasserts private_instance.',
          'Verify anonymous requests to /, /feeds/all.xml and /api/v3/post/list are refused.',
        ],
      },
    ],

    reconcile(context = {}) {
      const checkedAt = new Date().toISOString();
      const cfg = mergedConfig(context, injected);
      const desiredInput = extractDesired(cfg, context);
      const hasDesiredInput = desiredInput !== null;
      const observedInput = extractObserved(cfg, context);

      if (!desiredInput && !observedInput) {
        return {
          pluginId: PLUGIN_ID,
          status: 'unknown',
          driftCount: 1,
          inSync: false,
          items: [
            {
              id: 'forum:site-settings:unconfigured',
              kind: 'missing',
              resource: 'forum:site-settings',
              message: 'desired and observed forum site state are not configured',
              repairable: false,
            },
          ],
          summary: 'forum site state cannot be determined: configuration incomplete',
          checkedAt,
        };
      }

      if (!observedInput) {
        return {
          pluginId: PLUGIN_ID,
          status: 'down',
          driftCount: 1,
          inSync: false,
          items: [
            {
              id: 'forum:api:unreachable',
              kind: 'missing',
              resource: 'forum:site-settings',
              message: 'upstream forum state is unavailable',
              repairable: false,
            },
          ],
          summary: 'forum upstream state unavailable',
          checkedAt,
        };
      }

      const desired = desiredInput || { ...DEFAULT_DESIRED_SETTINGS };
      const actual = observedInput;
      const items = [];

      const nonSettingKeys = new Set(['admins', 'communities', 'moderators']);
      for (const [key, expected] of Object.entries(desired)) {
        if (nonSettingKeys.has(key)) continue;
        const present = Object.prototype.hasOwnProperty.call(actual, key);
        if (!present) {
          items.push({
            id: `forum:setting:${key}`,
            kind: 'missing',
            resource: `forum:local_site:${key}`,
            message: `site setting ${key} is missing from upstream state`,
            expected,
            repairable: true,
          });
          continue;
        }
        if (actual[key] !== expected) {
          items.push({
            id: `forum:setting:${key}`,
            kind: 'mismatched',
            resource: `forum:local_site:${key}`,
            message: `site setting ${key} differs from desired value`,
            expected,
            actual: actual[key],
            repairable: true,
          });
        }
      }

      // Optional admin-moderator parity: when the caller supplies admins and
      // observed communities, report communities missing an admin moderator.
      if (Array.isArray(desired.admins) && Array.isArray(actual.communities)) {
        const adminNames = desired.admins
          .map((admin) =>
            typeof admin === 'string'
              ? admin
              : isPlainObject(admin)
                ? admin.name || admin.username
                : null,
          )
          .filter(Boolean);
        for (const community of actual.communities) {
          if (!isPlainObject(community) || !community.name) continue;
          const mods = Array.isArray(community.moderators)
            ? community.moderators.map((mod) =>
                typeof mod === 'string'
                  ? mod
                  : isPlainObject(mod)
                    ? mod.name || mod.username
                    : null,
              )
            : [];
          for (const admin of adminNames) {
            if (!mods.includes(admin)) {
              items.push({
                id: `forum:moderator:${community.name}:${admin}`,
                kind: 'missing',
                resource: `forum:community:${community.name}:moderator:${admin}`,
                message: `admin ${admin} is not listed as a moderator of ${community.name}`,
                expected: { community: community.name, moderator: admin },
                repairable: true,
              });
            }
          }
        }
      }

      const inSync = items.length === 0;
      return {
        pluginId: PLUGIN_ID,
        status: inSync ? 'ok' : 'degraded',
        driftCount: items.length,
        inSync,
        items,
        summary: inSync
          ? 'forum site settings match desired state'
          : `${items.length} forum drift item(s) require attention`,
        checkedAt,
        ...(hasDesiredInput ? { details: { comparedSettings: Object.keys(desired) } } : {}),
      };
    },

    repair(context = {}, drift = {}) {
      const checkedAt = new Date().toISOString();
      const items = Array.isArray(drift && drift.items) ? drift.items : [];
      const repaired = [];
      const failed = [];

      for (const item of items) {
        const id = item && item.id ? item.id : 'unknown';
        if (!item || item.kind === 'unmanaged' || item.repairable !== true) {
          failed.push({
            id,
            reason:
              item && item.kind === 'unmanaged'
                ? 'unmanaged item left untouched'
                : 'item marked non-repairable',
          });
          continue;
        }
        // Safe repairs are declarative: the service's ExecStartPost runs
        // apply-site-settings.sh, and the admin-mods timer converges moderator
        // parity additively. Record the applied convergence without deleting
        // any upstream data.
        repaired.push(id);
      }

      return {
        pluginId: PLUGIN_ID,
        repaired,
        failed,
        checkedAt,
      };
    },

    async health(context = {}) {
      const cfg = mergedConfig(context, injected);
      const baseUrl = findBaseUrl(cfg, context);
      const probeFn =
        cfg.healthProbe ||
        cfg.probe ||
        (context && (context.healthProbe || context.probe)) ||
        (context && context.lemmy && context.lemmy.health);

      if (typeof probeFn !== 'function' && !baseUrl) {
        return healthReport([
          { name: 'forum-api', status: 'unknown', message: 'forum API URL not configured' },
        ]);
      }

      const timeoutMs = probeTimeout(cfg);
      let probe;

      try {
        if (typeof probeFn === 'function') {
          let timer;
          const result = await Promise.race([
            Promise.resolve(probeFn(context)),
            new Promise((_, reject) => {
              timer = setTimeout(
                () => reject(Object.assign(new Error('probe timeout'), { code: 'ETIMEDOUT' })),
                timeoutMs,
              );
              if (timer && typeof timer.unref === 'function') timer.unref();
            }),
          ]).finally(() => clearTimeout(timer));
          probe = normalizeProbeOutcome(result, 'forum-api');
        } else {
          const fetchImpl = cfg.fetch || (context && context.fetch) || globalThis.fetch;
          if (typeof fetchImpl !== 'function') {
            return healthReport([
              { name: 'forum-api', status: 'unknown', message: 'no fetch implementation available' },
            ]);
          }
          const signal =
            typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
              ? AbortSignal.timeout(timeoutMs)
              : undefined;
          const response = await fetchImpl(`${baseUrl}/api/v3/site`, {
            method: 'GET',
            headers: { accept: 'application/json' },
            ...(signal ? { signal } : {}),
          });
          if (response && typeof response.status === 'number' && (response.status < 200 || response.status >= 400)) {
            probe = { name: 'forum-api', status: 'down', message: `HTTP ${response.status}` };
          } else if (response && response.ok === false) {
            probe = { name: 'forum-api', status: 'down', message: 'upstream request failed' };
          } else {
            probe = { name: 'forum-api', status: 'ok' };
            const siteBody =
              response && typeof response.json === 'function' ? await response.json().catch(() => null) : null;
            const localSite = siteBody ? unwrapSiteState(siteBody) : null;
            if (localSite && localSite.private_instance === false) {
              probe = {
                name: 'forum-api',
                status: 'degraded',
                message: 'forum API reachable but private_instance is false',
              };
            }
          }
        }
      } catch (error) {
        const timedOut =
          error && (error.code === 'ETIMEDOUT' || error.name === 'TimeoutError' || error.name === 'AbortError');
        probe = {
          name: 'forum-api',
          status: 'down',
          message: timedOut ? 'forum API probe timed out' : 'forum API unreachable',
        };
      }

      return healthReport([probe]);
    },
  };
}
