/**
 * Commons Nextcloud integration plugin.
 *
 * Provisions Collectives and ProjectHub project metadata when a silo is
 * created, reconciles collective-to-`proj-*` circle parity, and enforces the
 * supported Nextcloud 33-34 window for ProjectHub.
 *
 * @license AGPL-3.0-or-later
 */

const PLUGIN_ID = 'nextcloud';
const CAPABILITIES = Object.freeze(['cap-nextcloud']);
const VERSION_PINS = Object.freeze([
  Object.freeze({
    provider: 'nextcloud',
    min: '33.0.0',
    max: '34.99.99',
    reason: 'ProjectHub NC 33-34 compatibility',
  }),
]);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isThenable(value) {
  return value !== null && typeof value === 'object' && typeof value.then === 'function';
}

function mergeConfig(config, ctx) {
  const base = isPlainObject(config) ? config : {};
  const contextConfig = ctx && isPlainObject(ctx.config) ? ctx.config : {};
  return { ...base, ...contextConfig };
}

function makeEffects(pluginId, effects) {
  const list = effects.map((effect) => ({ pluginId, ...effect }));
  Object.defineProperties(list, {
    pluginId: { value: pluginId, enumerable: false },
    effects: { get: () => list, enumerable: false },
    jobs: { get: () => list, enumerable: false },
  });
  return list;
}

function slugify(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function siloPrefix(cfg) {
  const prefix = cfg.siloPrefix || cfg.projectPrefix || 'proj-';
  return String(prefix).trim().toLowerCase() || 'proj-';
}

function canonicalSiloName(value, prefix) {
  if (value === null || value === undefined) return null;
  const raw = String(value).trim();
  if (!raw) return null;
  const lower = raw.toLowerCase();
  if (lower.startsWith(prefix)) return lower;
  if (prefix.endsWith('-') && lower.startsWith(prefix.slice(0, -1))) {
    return `${prefix}${lower.slice(prefix.length - 1)}`;
  }
  const slug = slugify(raw);
  return slug ? `${prefix}${slug}` : null;
}

function circleNameFromValue(value) {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (Array.isArray(value)) {
    for (const item of value) {
      const name = circleNameFromValue(item);
      if (name) return name;
    }
    return null;
  }
  if (isPlainObject(value)) {
    for (const key of ['name', 'circleName', 'circle_name', 'displayName', 'display_name', 'slug', 'id']) {
      if (typeof value[key] === 'string' && value[key].trim()) return value[key].trim();
    }
  }
  return null;
}

function normalizeCollective(raw, key, cfg) {
  const prefix = siloPrefix(cfg);
  let source = raw;
  if (typeof source === 'string') source = { slug: source, name: source };
  if (Array.isArray(source)) source = { slug: source[0], name: source[1] };
  if (!isPlainObject(source)) source = {};

  const explicitCircleRaw =
    source.circleName ||
    source.circle_name ||
    source.circle ||
    source.teamCircle ||
    source.team_circle ||
    source.circleId ||
    source.circle_id;
  const explicitCircle = circleNameFromValue(explicitCircleRaw);

  const slugRaw =
    source.slug ||
    source.silo ||
    source.siloSlug ||
    source.silo_slug ||
    source.projectSlug ||
    source.project_slug ||
    source.project ||
    source.id ||
    key;
  const nameRaw = source.name || source.title || source.displayName || source.label || slugRaw;
  const slug = slugRaw !== undefined && slugRaw !== null ? String(slugRaw).trim() : '';
  const name = nameRaw !== undefined && nameRaw !== null ? String(nameRaw).trim() : slug;
  const group = source.group || source.groupId || source.memberGroup || source.membersGroup || null;

  let target = canonicalSiloName(slug || name, prefix);
  if (!target && explicitCircle) target = canonicalSiloName(explicitCircle, prefix);
  if (!target) target = explicitCircle ? canonicalSiloName(explicitCircle, prefix) : null;

  const identifiers = new Set();
  for (const value of [slug, name, key, source.id, target, explicitCircle]) {
    if (typeof value === 'string' && value.trim()) identifiers.add(value.trim().toLowerCase());
  }
  if (isPlainObject(source.collective)) {
    const nested = circleNameFromValue(source.collective);
    if (nested) identifiers.add(nested.toLowerCase());
  }

  return {
    slug: slug || target || name,
    name: name || slug || target,
    group,
    target,
    explicitCircle,
    identifiers,
    raw: source,
  };
}

function normalizeCircle(raw, key) {
  let source = raw;
  if (typeof source === 'string') source = { name: source };
  if (Array.isArray(source)) source = { name: source[0], id: source[1] };
  if (!isPlainObject(source)) source = {};

  const names = new Set();
  const addName = (value) => {
    if (typeof value === 'string' && value.trim()) names.add(value.trim().toLowerCase());
  };
  addName(source.name);
  addName(source.displayName);
  addName(source.display_name);
  addName(source.circleName);
  addName(source.circle_name);
  addName(source.teamName);
  addName(source.slug);
  addName(source.label);
  addName(source.id);
  addName(source.circleId);
  addName(key);

  const links = new Set();
  const addLink = (value) => {
    if (typeof value === 'string' && value.trim()) links.add(value.trim().toLowerCase());
    if (isPlainObject(value)) {
      for (const field of ['slug', 'name', 'id', 'collectiveId', 'collectiveName']) {
        if (typeof value[field] === 'string' && value[field].trim()) {
          links.add(value[field].trim().toLowerCase());
        }
      }
    }
  };
  for (const field of [
    'collective',
    'collectiveId',
    'collective_id',
    'collectiveSlug',
    'collectiveName',
    'silo',
    'project',
    'projectSlug',
    'team',
    'group',
  ]) {
    if (source[field] !== undefined) addLink(source[field]);
  }

  const display =
    (typeof source.name === 'string' && source.name.trim()) ||
    (typeof source.displayName === 'string' && source.displayName.trim()) ||
    (typeof source.circleName === 'string' && source.circleName.trim()) ||
    (typeof source.slug === 'string' && source.slug.trim()) ||
    (typeof source.id === 'string' && source.id.trim()) ||
    (typeof source.name === 'string' && source.name) ||
    key ||
    [...names][0] ||
    'unknown';

  return { names, links, display, raw: source };
}

function entriesFromSource(source) {
  if (source === null || source === undefined) return [];
  if (Array.isArray(source)) return source;
  if (typeof source === 'string') return [source];
  if (isPlainObject(source)) {
    if (Array.isArray(source.collectives)) return source.collectives;
    if (Array.isArray(source.silos)) return source.silos;
    if (Array.isArray(source.circles)) return source.circles;
    if (Array.isArray(source.items)) return source.items;
    if (Array.isArray(source.list)) return source.list;
    if (isPlainObject(source.data)) return entriesFromSource(source.data);
    const values = Object.values(source).filter(
      (value) => typeof value === 'string' || isPlainObject(value),
    );
    if (values.length > 0 && !source.name && !source.slug && !source.id) return values;
  }
  return [];
}

function collectivesFromSource(source, cfg) {
  const rawEntries = entriesFromSource(source);
  return rawEntries.map((entry, index) =>
    normalizeCollective(
      entry,
      isPlainObject(source) && !Array.isArray(source) && !source.collectives && !source.silos
        ? Object.keys(source)[index]
        : undefined,
      cfg,
    ),
  );
}

function circlesFromSource(source) {
  const rawEntries = entriesFromSource(source);
  return rawEntries.map((entry, index) =>
    normalizeCircle(
      entry,
      isPlainObject(source) && !Array.isArray(source) && !source.circles
        ? Object.keys(source)[index]
        : undefined,
    ),
  );
}

function pickIntendedCollectiveSource(cfg, ctx) {
  const container = isPlainObject(ctx) ? ctx : {};
  const intended = isPlainObject(container.intended) ? container.intended : undefined;
  const explicit = [
    container.intendedCollectives,
    container.intendedSilos,
    container.silos,
    container.projects,
    intended && intended.collectives,
    intended && intended.silos,
    cfg.intendedCollectives,
    cfg.intendedSilos,
    cfg.silos,
    cfg.projects,
    container.intended,
  ];
  for (const value of explicit) {
    if (value !== undefined && value !== null) return { value, explicit: true };
  }
  const fallback = [
    container.collectives,
    container.observedCollectives,
    container.observed && container.observed.collectives,
    container.nextcloud && container.nextcloud.collectives,
    cfg.collectives,
    cfg.observed && cfg.observed.collectives,
  ];
  for (const value of fallback) {
    if (value !== undefined && value !== null) return { value, explicit: false };
  }
  return { value: undefined, explicit: false };
}

function pickObservedCollectiveSource(cfg, ctx, intendedExplicit) {
  const container = isPlainObject(ctx) ? ctx : {};
  const candidates = [
    container.observedCollectives,
    container.observed && container.observed.collectives,
    container.nextcloud && container.nextcloud.collectives,
    container.observed && container.observed.silos,
    cfg.observedCollectives,
    cfg.observed && cfg.observed.collectives,
  ];
  if (intendedExplicit && container.collectives !== undefined) {
    candidates.unshift(container.collectives);
  }
  for (const value of candidates) {
    if (value !== undefined && value !== null) return { value, explicit: true };
  }
  return { value: undefined, explicit: false };
}

function pickCircleSource(cfg, ctx) {
  const container = isPlainObject(ctx) ? ctx : {};
  const observed = isPlainObject(container.observed) ? container.observed : undefined;
  const sources = [
    container.observedCircles,
    container.circles,
    observed && observed.circles,
    container.nextcloud && container.nextcloud.circles,
    cfg.observedCircles,
    cfg.observed && cfg.observed.circles,
    cfg.circles,
  ];
  for (const value of sources) {
    if (value !== undefined && value !== null) return value;
  }
  return undefined;
}

function buildReport(cfg, ctx, intendedSource, observedCollectiveSource, circleSource, observedCollectivesExplicit) {
  const collectives = collectivesFromSource(intendedSource, cfg);
  const observedCollectives = observedCollectivesExplicit
    ? collectivesFromSource(observedCollectiveSource, cfg)
    : [];
  const circles = circlesFromSource(circleSource);
  const prefix = siloPrefix(cfg);
  const items = [];

  if (observedCollectivesExplicit) {
    const matchedObserved = new Set();
    for (const collective of collectives) {
      let matchIndex = -1;
      for (let index = 0; index < observedCollectives.length; index += 1) {
        const observed = observedCollectives[index];
        for (const identifier of collective.identifiers) {
          if (observed.identifiers.has(identifier)) {
            matchIndex = index;
            break;
          }
        }
        if (matchIndex !== -1) break;
      }
      if (matchIndex !== -1) {
        matchedObserved.add(matchIndex);
      } else {
        const identifier = collective.target || collective.slug || collective.name;
        items.push({
          id: `collective:${identifier}`,
          kind: 'missing',
          resource: `nextcloud:collective:${identifier}`,
          message: `Missing Nextcloud Collective for silo "${identifier}"`,
          expected: {
            slug: collective.slug,
            name: collective.name,
            circle: collective.target,
            group: collective.group,
          },
          actual: null,
          repairable: true,
          type: 'collective',
          target: collective.target,
          slug: collective.slug,
          name: collective.name,
          group: collective.group,
        });
      }
    }
    if (collectives.length > 0) {
      for (let index = 0; index < observedCollectives.length; index += 1) {
        if (matchedObserved.has(index)) continue;
        const observed = observedCollectives[index];
        const identifier = observed.slug || observed.name;
        if (!observed.identifiers || observed.identifiers.size === 0) continue;
        items.push({
          id: `collective:${identifier}`,
          kind: 'extra',
          resource: `nextcloud:collective:${identifier}`,
          message: `Observed Nextcloud Collective "${identifier}" has no intended silo`,
          expected: null,
          actual: { slug: observed.slug, name: observed.name, circle: observed.target },
          repairable: false,
          type: 'collective',
          target: observed.target,
          slug: observed.slug,
          name: observed.name,
          group: observed.group,
        });
      }
    }
  }

  const usedCircles = new Set();
  for (const collective of collectives) {
    const target = collective.target;
    if (!target) continue;
    const targetLower = target.toLowerCase();
    let viaNameIndex = -1;
    let viaLinkIndex = -1;
    for (let index = 0; index < circles.length; index += 1) {
      if (usedCircles.has(index)) continue;
      const circle = circles[index];
      if (circle.names.has(targetLower)) {
        viaNameIndex = index;
        break;
      }
      if (viaLinkIndex === -1) {
        for (const link of circle.links) {
          if (collective.identifiers.has(link) || link === targetLower) {
            viaLinkIndex = index;
            break;
          }
        }
      }
    }

    if (viaNameIndex !== -1) {
      usedCircles.add(viaNameIndex);
      continue;
    }
    if (viaLinkIndex !== -1) {
      usedCircles.add(viaLinkIndex);
      const circle = circles[viaLinkIndex];
      items.push({
        id: `circle:${target}`,
        kind: 'mismatched',
        resource: `nextcloud:circle:${target}`,
        message: `Collective circle for "${collective.slug}" is "${circle.display}", expected "${target}"`,
        expected: target,
        actual: circle.display,
        repairable: true,
        type: 'circle',
        target,
        collective: collective.slug,
        group: collective.group,
        name: collective.name,
      });
      continue;
    }
    items.push({
      id: `circle:${target}`,
      kind: 'missing',
      resource: `nextcloud:circle:${target}`,
      message: `Missing proj-* circle "${target}" for Collective "${collective.slug}"`,
      expected: target,
      actual: null,
      repairable: true,
      type: 'circle',
      target,
      collective: collective.slug,
      group: collective.group,
      name: collective.name,
    });
  }

  for (let index = 0; index < circles.length; index += 1) {
    if (usedCircles.has(index)) continue;
    const circle = circles[index];
    const projName = [...circle.names].find((name) => name.startsWith(prefix));
    if (!projName) continue;
    items.push({
      id: `circle:${projName}`,
      kind: 'extra',
      resource: `nextcloud:circle:${projName}`,
      message: `Orphan ${prefix}* circle "${circle.display}" has no matching Collective`,
      expected: null,
      actual: circle.display,
      repairable: true,
      type: 'circle',
      target: projName,
      orphan: true,
    });
  }

  items.sort((a, b) => a.id.localeCompare(b.id));
  return {
    pluginId: PLUGIN_ID,
    status: items.length === 0 ? 'clean' : 'drift',
    driftCount: items.length,
    items,
    inSync: items.length === 0,
    summary:
      items.length === 0
        ? 'Collectives and proj-* circles are in parity'
        : `${items.length} Nextcloud collective/circle drift item(s) detected`,
    checkedAt: new Date().toISOString(),
  };
}

function normalizeVersionInput(value) {
  if (isPlainObject(value)) {
    return value.targetVersion ?? value.version ?? value.target ?? value.tag;
  }
  return value;
}

export function parseSemver(value) {
  if (typeof value !== 'string') return null;
  const match = value
    .trim()
    .replace(/^v/i, '')
    .match(/^(\d+)\.(\d+)(?:\.(\d+))?(?:[-+].*)?$/);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: match[3] === undefined ? 0 : Number(match[3]),
  };
}

export function compareSemver(a, b) {
  const left = typeof a === 'string' ? parseSemver(a) : a;
  const right = typeof b === 'string' ? parseSemver(b) : b;
  if (!left || !right) return null;
  if (left.major !== right.major) return left.major < right.major ? -1 : 1;
  if (left.minor !== right.minor) return left.minor < right.minor ? -1 : 1;
  if (left.patch !== right.patch) return left.patch < right.patch ? -1 : 1;
  return 0;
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
    return { name, status: status || 'ok', message: status ? undefined : result };
  }
  if (result === null || result === undefined) return { name, status: 'ok' };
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
  return { name, status: 'ok' };
}

function healthReport(probes, details = {}) {
  const counts = { ok: 0, degraded: 0, down: 0, unknown: 0 };
  const severity = { ok: 0, unknown: 1, degraded: 2, down: 3 };
  let worst = 'ok';
  for (const probe of probes) {
    counts[probe.status] = (counts[probe.status] || 0) + 1;
    if (severity[probe.status] > severity[worst]) worst = probe.status;
  }
  return {
    pluginId: PLUGIN_ID,
    status: probes.length === 0 ? 'unknown' : worst,
    probes,
    total: probes.length,
    counts,
    summary: probes.map((probe) => `${probe.name}: ${probe.status}`).join('; '),
    checkedAt: new Date().toISOString(),
    details,
  };
}

function nextcloudBase(cfg) {
  return String(cfg.baseUrl || cfg.url || cfg.instanceUrl || cfg.nextcloudUrl || cfg.cloudUrl || '').replace(
    /\/+$/,
    '',
  );
}

function nextcloudProbeUrl(cfg) {
  if (typeof cfg.healthUrl === 'string' && cfg.healthUrl.trim()) return cfg.healthUrl.trim();
  if (typeof cfg.probeUrl === 'string' && cfg.probeUrl.trim()) return cfg.probeUrl.trim();
  return `${nextcloudBase(cfg)}/status.php`;
}

function invokeProbe(cfg, ctx) {
  const candidates = [
    cfg.probe,
    cfg.healthProbe,
    ctx && ctx.probe,
    ctx && ctx.healthProbe,
    ctx && ctx.nextcloud && ctx.nextcloud.health,
    ctx && ctx.nextcloud && ctx.nextcloud.ping,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'function') return candidate;
  }
  return null;
}

const PROVIDES = Object.freeze([
  Object.freeze({ interface: 'files/v1', kind: 'upstream-adapter' }),
  Object.freeze({ interface: 'projects/v1', kind: 'upstream-adapter' }),
  Object.freeze({ interface: 'calendar/v1', kind: 'upstream-adapter' }),
  Object.freeze({ interface: 'chat/v1', kind: 'upstream-adapter' }),
]);

const SOVEREIGNTY = Object.freeze({
  runsOn: 'self-hosted',
  upstream: Object.freeze({
    name: 'Nextcloud',
    license: 'AGPL-3.0-or-later',
    project: 'https://github.com/nextcloud/server',
  }),
  dataLocation: 'Nextcloud data directory and database on the deployment',
  externalServices: Object.freeze([]),
  exitPath:
    'Copy the Nextcloud data directory (files are plain files) and dump its database; group folders, collectives and calendars export through standard WebDAV, Markdown and iCalendar.',
});

export function createNextcloudPlugin(config = {}) {
  const baseConfig = isPlainObject(config) ? config : {};
  const versionPin = VERSION_PINS[0];

  const plugin = {
    id: PLUGIN_ID,
    contractVersion: 2,
    provides: PROVIDES,
    sovereignty: SOVEREIGNTY,
    capabilities: CAPABILITIES,
    versionPins: VERSION_PINS,

    checkUpgradeGuard(targetVersion) {
      const raw = normalizeVersionInput(targetVersion);
      const parsed = parseSemver(raw);
      if (!parsed) {
        return {
          allowed: false,
          reason: `Invalid Nextcloud version "${String(raw)}"; supported range is ${versionPin.min} - ${versionPin.max} (${versionPin.reason})`,
        };
      }
      const minCompare = compareSemver(parsed, versionPin.min);
      const maxCompare = compareSemver(parsed, versionPin.max);
      const normalized = `${parsed.major}.${parsed.minor}.${parsed.patch}`;
      if (minCompare === null || maxCompare === null) {
        return { allowed: false, reason: `Unable to compare Nextcloud version ${normalized}` };
      }
      if (minCompare < 0) {
        return {
          allowed: false,
          reason: `Nextcloud ${normalized} is below the supported minimum ${versionPin.min} (${versionPin.reason})`,
        };
      }
      if (maxCompare > 0) {
        return {
          allowed: false,
          reason: `Nextcloud ${normalized} is above the supported maximum ${versionPin.max} (${versionPin.reason})`,
        };
      }
      return {
        allowed: true,
        reason: `Nextcloud ${normalized} is supported (${versionPin.min} - ${versionPin.max}; ${versionPin.reason})`,
      };
    },

    onUserProvisioned(context, member = {}) {
      const cfg = mergeConfig(baseConfig, context);
      const email = member.email ? String(member.email).trim().toLowerCase() : undefined;
      const username = member.username || member.userName || member.login;
      const identifier = email || username || member.id || 'unknown';
      const groups = Array.isArray(member.groups) ? member.groups : [];
      const capabilities = Array.isArray(member.capabilities) ? member.capabilities : [];
      const effects = [
        {
          type: 'nextcloud.user.provision',
          payload: {
            email: email || null,
            username: username || null,
            displayName: member.displayName || username || email || identifier,
            groups,
            capabilities,
            silos: Array.isArray(member.silos) ? member.silos : [],
            ensureGroups: true,
            destructive: false,
          },
          idempotencyKey: `nextcloud:user:${identifier}`,
          pluginId: PLUGIN_ID,
        },
        ...(groups.some((group) => typeof group === 'string' && group.toLowerCase().startsWith(siloPrefix(cfg)))
          ? [
              {
                type: 'nextcloud.group.sync',
                payload: {
                  email: email || null,
                  username: username || null,
                  groups: groups.filter(
                    (group) =>
                      typeof group === 'string' &&
                      group.toLowerCase().startsWith(siloPrefix(cfg)),
                  ),
                  mode: 'ensure-membership',
                  destructive: false,
                },
                idempotencyKey: `nextcloud:groups:${identifier}`,
                pluginId: PLUGIN_ID,
              },
            ]
          : []),
      ];
      return makeEffects(PLUGIN_ID, effects);
    },

    onSiloCreated(context, silo = {}) {
      const cfg = mergeConfig(baseConfig, context);
      const prefix = siloPrefix(cfg);
      const descriptor = isPlainObject(silo) ? silo : { slug: silo };
      const collective = normalizeCollective(descriptor, undefined, cfg);
      const target =
        collective.target || canonicalSiloName(descriptor.slug || descriptor.name || 'silo', prefix);
      const name = descriptor.name || collective.name || target;
      const group = descriptor.group || collective.group || target;
      const slug = descriptor.slug || collective.slug || target;

      const effects = [
        {
          type: 'nextcloud.collective.provision',
          payload: {
            slug,
            silo: target,
            name,
            group,
            circleId: target,
            circleName: target,
            createCircle: true,
            enableProjectHub: true,
            preserveExisting: true,
            destructive: false,
          },
          idempotencyKey: `nextcloud:collective:${target}:${slug}`,
          pluginId: PLUGIN_ID,
        },
        {
          type: 'nextcloud.projecthub.provision',
          payload: {
            slug,
            silo: target,
            projectSlug: target,
            name,
            group,
            collective: target,
            circleId: target,
            registerProject: true,
            destructive: false,
          },
          idempotencyKey: `nextcloud:projecthub:${target}:${slug}`,
          pluginId: PLUGIN_ID,
        },
      ];
      return makeEffects(PLUGIN_ID, effects);
    },

    reconcile(context = {}) {
      const cfg = mergeConfig(baseConfig, context);
      const intended = pickIntendedCollectiveSource(cfg, context);
      const observedCollectives = pickObservedCollectiveSource(cfg, context, intended.explicit);
      const circlesRaw = pickCircleSource(cfg, context);
      const resolve = (value) => (typeof value === 'function' ? value(context) : value);
      let intendedValue;
      let observedValue;
      let circlesValue = circlesRaw;
      try {
        intendedValue = resolve(intended.value);
        observedValue = resolve(observedCollectives.value);
        circlesValue = resolve(circlesValue);
      } catch (error) {
        if (
          isThenable(intendedValue) ||
          isThenable(observedValue) ||
          isThenable(circlesValue)
        ) {
          return Promise.all([
            Promise.resolve(intendedValue),
            Promise.resolve(observedValue),
            Promise.resolve(circlesValue),
          ]).then(([i, o, c]) =>
            buildReport(cfg, context, i, o, c, observedCollectives.explicit),
          );
        }
        throw error;
      }
      if (
        isThenable(intendedValue) ||
        isThenable(observedValue) ||
        isThenable(circlesValue)
      ) {
        return Promise.all([
          Promise.resolve(intendedValue),
          Promise.resolve(observedValue),
          Promise.resolve(circlesValue),
        ]).then(([i, o, c]) =>
          buildReport(cfg, context, i, o, c, observedCollectives.explicit),
        );
      }
      return buildReport(
        cfg,
        context,
        intendedValue,
        observedValue,
        circlesValue,
        observedCollectives.explicit,
      );
    },

    repair(context = {}, drift = {}) {
      const cfg = mergeConfig(baseConfig, context);
      const items = Array.isArray(drift)
        ? drift
        : Array.isArray(drift && drift.items)
          ? drift.items
          : [];
      const prefix = siloPrefix(cfg);
      const repaired = [];
      const failed = [];
      const effects = [];

      for (const item of items) {
        if (!isPlainObject(item)) continue;
        if (item.repairable === false) {
          failed.push({ id: item.id || 'unknown', reason: 'item marked non-repairable' });
          continue;
        }
        const isCollective =
          item.type === 'collective' ||
          (typeof item.id === 'string' && item.id.startsWith('collective:')) ||
          (typeof item.resource === 'string' && item.resource.includes(':collective:'));
        const target =
          item.target ||
          (item.expected && typeof item.expected === 'object' ? item.expected.circle : item.expected) ||
          (typeof item.id === 'string' ? item.id.slice(item.id.indexOf(':') + 1) : undefined);

        if (isCollective) {
          if (item.kind === 'extra') {
            const orphanTarget = canonicalSiloName(
              (item.target && String(item.target).replace(new RegExp(`^${prefix}`, 'i'), '')) ||
                item.slug ||
                item.name,
              prefix,
            );
            effects.push({
              type: 'nextcloud.collective.register',
              payload: {
                slug: item.slug || orphanTarget,
                silo: orphanTarget,
                name: item.name || orphanTarget,
                group: item.group || orphanTarget,
                circleId: orphanTarget,
                preserveExisting: true,
                destructive: false,
              },
              idempotencyKey: `nextcloud:collective:register:${orphanTarget}`,
            });
            repaired.push(item.id || `collective:${orphanTarget}`);
          } else {
            const slug = item.slug || (typeof item.expected === 'object' ? item.expected.slug : item.id);
            const circleName =
              (item.expected && typeof item.expected === 'object' && item.expected.circle) ||
              target ||
              canonicalSiloName(slug, prefix);
            const name =
              item.name ||
              (item.expected && typeof item.expected === 'object' ? item.expected.name : undefined) ||
              slug ||
              circleName;
            const group =
              item.group ||
              (item.expected && typeof item.expected === 'object'
                ? item.expected.group
                : undefined) ||
              circleName;
            effects.push({
              type: 'nextcloud.collective.provision',
              payload: {
                slug,
                silo: circleName,
                name,
                group,
                circleId: circleName,
                circleName,
                createCircle: true,
                enableProjectHub: true,
                preserveExisting: true,
                destructive: false,
              },
              idempotencyKey: `nextcloud:collective:${circleName}:${slug}`,
            });
            repaired.push(item.id || `collective:${circleName}`);
          }
          continue;
        }

        if (item.kind === 'extra' || item.orphan) {
          const orphanName = target || item.target || 'proj-unknown';
          const baseSlug = String(orphanName).toLowerCase().startsWith(prefix)
            ? String(orphanName).slice(prefix.length)
            : String(orphanName);
          effects.push({
            type: 'nextcloud.collective.provision',
            payload: {
              slug: baseSlug || orphanName,
              silo: orphanName,
              name: orphanName,
              group: orphanName,
              circleId: orphanName,
              circleName: orphanName,
              adoptExistingCircle: true,
              preserveExisting: true,
              destructive: false,
            },
            idempotencyKey: `nextcloud:collective:adopt:${orphanName}`,
          });
          repaired.push(item.id || `circle:${orphanName}`);
          continue;
        }

        const circleName = target || canonicalSiloName(item.collective || item.slug, prefix);
        effects.push({
          type: 'nextcloud.circle.ensure',
          payload: {
            circleId: circleName,
            circleName,
            name: circleName,
            collective: item.collective || null,
            projectSlug: canonicalSiloName(item.collective || item.slug || circleName, prefix),
            silo: circleName,
            group: item.group || circleName,
            exists: item.kind !== 'missing',
            preserveMembership: true,
            destructive: false,
          },
          idempotencyKey: `nextcloud:circle:${circleName}`,
        });
        repaired.push(item.id || `circle:${circleName}`);
      }

      return {
        pluginId: PLUGIN_ID,
        repaired,
        failed,
        effects: makeEffects(PLUGIN_ID, effects),
        checkedAt: new Date().toISOString(),
      };
    },

    health(context = {}) {
      const cfg = mergeConfig(baseConfig, context);
      const base = nextcloudBase(cfg);
      const probeFn = invokeProbe(cfg, context);
      if (!base && !probeFn) {
        return healthReport([
          {
            name: 'configuration',
            status: 'unknown',
            message: 'Nextcloud base URL is not configured',
          },
        ]);
      }

      if (probeFn) {
        try {
          const result = probeFn(context, { pluginId: PLUGIN_ID, config: cfg });
          if (isThenable(result)) {
            return Promise.resolve(result)
              .then((value) => healthReport([normalizeProbeOutcome(value, 'nextcloud')]))
              .catch((error) =>
                healthReport([
                  {
                    name: 'nextcloud',
                    status: 'down',
                    message: String((error && error.message) || error),
                  },
                ]),
              );
          }
          return healthReport([normalizeProbeOutcome(result, 'nextcloud')]);
        } catch (error) {
          return healthReport([
            {
              name: 'nextcloud',
              status: 'down',
              message: String((error && error.message) || error),
            },
          ]);
        }
      }

      const url = nextcloudProbeUrl(cfg);
      const fetchFn = cfg.fetch || (context && context.fetch) || globalThis.fetch;
      if (typeof fetchFn !== 'function') {
        return healthReport([
          { name: 'nextcloud', status: 'down', message: 'fetch is unavailable' },
        ]);
      }
      const timeoutMs =
        typeof cfg.timeoutMs === 'number' && cfg.timeoutMs > 0 ? cfg.timeoutMs : 3000;
      let signal;
      try {
        if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
          signal = AbortSignal.timeout(timeoutMs);
        }
      } catch {
        signal = undefined;
      }
      const headers = {
        Accept: 'application/json',
        'OCS-APIRequest': 'true',
      };
      const username = cfg.username || cfg.user || cfg.adminUser;
      const password = cfg.password || cfg.appPassword || cfg.adminPassword;
      const token = cfg.token || cfg.apiToken;
      if (username && password) {
        try {
          headers.Authorization = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
        } catch {
          // Buffer should always exist on Node; leave the header off if not.
        }
      } else if (token) {
        headers.Authorization = `Bearer ${token}`;
      }

      const request = { method: 'GET', headers, ...(signal ? { signal } : {}) };
      try {
        const response = fetchFn(url, request);
        if (isThenable(response)) {
          return Promise.resolve(response)
            .then((result) =>
              healthReport([{ ...normalizeProbeOutcome(result, 'nextcloud'), details: { url } }], {
                url,
              }),
            )
            .catch((error) =>
              healthReport(
                [
                  {
                    name: 'nextcloud',
                    status: 'down',
                    message: String((error && error.message) || error),
                    details: { url },
                  },
                ],
                { url },
              ),
            );
        }
        return healthReport([{ ...normalizeProbeOutcome(response, 'nextcloud'), details: { url } }], {
          url,
        });
      } catch (error) {
        return healthReport([
          {
            name: 'nextcloud',
            status: 'down',
            message: String((error && error.message) || error),
            details: { url },
          },
        ]);
      }
    },
  };

  return plugin;
}

export default createNextcloudPlugin;
