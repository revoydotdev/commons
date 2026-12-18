/**
 * Sovereignty ledger: where inference runs and which providers the deployment
 * depends on. Follows ADR-002: "unknown" is never folded into "owned", and a
 * window with no usage data reports `unknown`, never `ok`.
 *
 * Usage events carry no member identifiers, audio or text. `record` rejects
 * any event with a field outside the allowed set, and restricts identifier
 * fields to a short token alphabet so free text cannot be smuggled in.
 *
 * @license AGPL-3.0-or-later
 * Copyright SL Revoy / Commons contributors
 */

import { HEALTH_STATUSES } from './health.mjs';

export const HARDWARE_OWNERS = Object.freeze(['member', 'organisation', 'third-party', 'unknown']);
export const OWNED_HARDWARE = Object.freeze(['member', 'organisation']);

const EVENT_FIELDS = Object.freeze([
  'type', 'capability', 'model', 'providerId', 'nodeId',
  'hardwareOwner', 'startedAt', 'durationMs', 'ok',
]);
const TOKEN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_RETENTION_MS = 30 * DAY_MS;
const DEFAULT_MAX_EVENTS = 200000;
const SEVERITY = { ok: 0, unknown: 1, degraded: 2, down: 3 };

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function fail(message) {
  const error = new TypeError(message);
  error.name = 'ValidationError';
  error.code = 'INVALID_USAGE_EVENT';
  return error;
}

/**
 * Validate and copy a usage event. Error messages name fields, never values.
 */
export function validateUsageEvent(event) {
  if (!isPlainObject(event)) throw fail('usage event must be an object');
  const extra = Object.keys(event).filter((key) => !EVENT_FIELDS.includes(key));
  if (extra.length > 0) {
    throw fail(`usage event has unexpected fields: ${extra.sort().join(', ')}`);
  }
  if (event.type !== 'inference') throw fail('usage event type must be "inference"');
  for (const key of ['capability', 'model', 'providerId']) {
    if (typeof event[key] !== 'string' || !TOKEN.test(event[key])) {
      throw fail(`usage event ${key} must be a short identifier token`);
    }
  }
  if (event.nodeId !== null && event.nodeId !== undefined
    && (typeof event.nodeId !== 'string' || !TOKEN.test(event.nodeId))) {
    throw fail('usage event nodeId must be a short identifier token or null');
  }
  if (!HARDWARE_OWNERS.includes(event.hardwareOwner)) {
    throw fail(`usage event hardwareOwner must be one of ${HARDWARE_OWNERS.join(', ')}`);
  }
  if (typeof event.startedAt !== 'string' || !Number.isFinite(Date.parse(event.startedAt))) {
    throw fail('usage event startedAt must be an ISO timestamp');
  }
  if (typeof event.durationMs !== 'number' || !Number.isFinite(event.durationMs) || event.durationMs < 0) {
    throw fail('usage event durationMs must be a non-negative number');
  }
  if (typeof event.ok !== 'boolean') throw fail('usage event ok must be a boolean');
  return {
    type: 'inference',
    capability: event.capability,
    model: event.model,
    providerId: event.providerId,
    nodeId: event.nodeId ?? null,
    hardwareOwner: event.hardwareOwner,
    startedAt: new Date(event.startedAt).toISOString(),
    durationMs: event.durationMs,
    ok: event.ok,
  };
}

function resolveClock(clock) {
  if (typeof clock === 'function') return () => Number(clock());
  if (clock && typeof clock.now === 'function') return () => Number(clock.now());
  return () => Date.now();
}

/**
 * In-memory rolling usage ledger. Matches the `usageSink` contract
 * (`record(event)`).
 */
export function createUsageLedger({ clock, retention = DEFAULT_RETENTION_MS, maxEvents = DEFAULT_MAX_EVENTS } = {}) {
  const now = resolveClock(clock);
  if (!Number.isFinite(retention) || retention <= 0) throw new TypeError('retention must be a positive number of ms');
  let events = [];

  function prune() {
    const cutoff = now() - retention;
    events = events.filter((e) => Date.parse(e.startedAt) >= cutoff);
    if (events.length > maxEvents) events = events.slice(events.length - maxEvents);
  }

  return {
    record(event) {
      const clean = validateUsageEvent(event);
      events.push(clean);
      prune();
      return clean;
    },
    /** Events whose startedAt falls in [start, end]. */
    events({ start = -Infinity, end = Infinity } = {}) {
      prune();
      return events.filter((e) => {
        const t = Date.parse(e.startedAt);
        return t >= start && t <= end;
      });
    },
    size() {
      prune();
      return events.length;
    },
    now,
    retention,
  };
}

function resolveWindow(window, nowMs) {
  let durationMs = DAY_MS;
  if (isPlainObject(window)) {
    if (Number.isFinite(window.durationMs) && window.durationMs > 0) durationMs = window.durationMs;
    else if (Number.isFinite(window.hours) && window.hours > 0) durationMs = window.hours * 3600 * 1000;
  }
  return { start: nowMs - durationMs, end: nowMs, durationMs };
}

function ratio(part, total) {
  return total > 0 ? part / total : null;
}

function aggregateUsage(events) {
  const byCapability = new Map();
  for (const e of events) {
    let row = byCapability.get(e.capability);
    if (!row) {
      row = {
        capability: e.capability,
        events: 0,
        durationMs: 0,
        byOwner: Object.fromEntries(HARDWARE_OWNERS.map((o) => [o, { events: 0, durationMs: 0 }])),
      };
      byCapability.set(e.capability, row);
    }
    row.events += 1;
    row.durationMs += e.durationMs;
    row.byOwner[e.hardwareOwner].events += 1;
    row.byOwner[e.hardwareOwner].durationMs += e.durationMs;
  }
  return [...byCapability.values()].sort((a, b) => a.capability.localeCompare(b.capability)).map((row) => {
    // Weight by duration; if every event was instantaneous, fall back to counts.
    const useDuration = row.durationMs > 0;
    const total = useDuration ? row.durationMs : row.events;
    const pick = (o) => (useDuration ? row.byOwner[o].durationMs : row.byOwner[o].events);
    const share = {};
    for (const o of HARDWARE_OWNERS) share[o] = ratio(pick(o), total);
    return {
      capability: row.capability,
      basis: useDuration ? 'durationMs' : 'events',
      events: row.events,
      durationMs: row.durationMs,
      counts: Object.fromEntries(HARDWARE_OWNERS.map((o) => [o, row.byOwner[o].events])),
      share,
      ownedShare: share.member + share.organisation,
      hostedShare: share['third-party'],
      unknownShare: share.unknown,
    };
  });
}

function describeManifests(manifests) {
  const providers = [];
  const dependencies = [];
  for (const m of Array.isArray(manifests) ? manifests : []) {
    if (!isPlainObject(m) || typeof m.id !== 'string') continue;
    const sv = isPlainObject(m.sovereignty) && Number(m.contractVersion) >= 2 ? m.sovereignty : null;
    const provides = Array.isArray(m.provides)
      ? m.provides.filter(isPlainObject).map((p) => ({ interface: p.interface ?? null, kind: p.kind ?? null }))
      : [];
    if (!sv) {
      providers.push({
        id: m.id, provides, contractVersion: Number(m.contractVersion) || 1,
        sovereignty: 'unknown', runsOn: 'unknown', exitPath: null, missingExitPath: true,
        reason: 'no sovereignty block (contract v1 or undeclared)',
      });
      continue;
    }
    const services = Array.isArray(sv.externalServices) ? sv.externalServices.filter(isPlainObject) : [];
    const exitPath = typeof sv.exitPath === 'string' && sv.exitPath.trim() ? sv.exitPath : null;
    providers.push({
      id: m.id, provides, contractVersion: Number(m.contractVersion),
      sovereignty: 'declared', runsOn: sv.runsOn ?? 'unknown', exitPath,
      missingExitPath: exitPath === null,
      reason: exitPath === null ? 'provider declares no exit path' : null,
    });
    for (const s of services) {
      const dep = {
        provider: m.id,
        name: String(s.name ?? 'unnamed'),
        purpose: typeof s.purpose === 'string' ? s.purpose : null,
        dataShared: Array.isArray(s.dataShared) ? s.dataShared.map(String) : [],
        optional: s.optional === true,
        defaultEnabled: s.defaultEnabled === true,
        exitPath: typeof s.exitPath === 'string' && s.exitPath.trim() ? s.exitPath : null,
      };
      dep.missingExitPath = dep.exitPath === null;
      dependencies.push(dep);
    }
  }
  return { providers, dependencies };
}

/**
 * Build the sovereignty report. Pure given its inputs.
 * @param {{
 *   manifests?: object[],
 *   usage?: { events: Function } | object[],
 *   window?: { hours?: number, durationMs?: number },
 *   clock?: Function | { now(): number },
 *   hostedThreshold?: number,
 * }} options
 */
export function buildSovereigntyReport({ manifests = [], usage, window, clock, hostedThreshold = 0.5 } = {}) {
  const nowMs = resolveClock(clock ?? usage?.now)();
  const win = resolveWindow(window, nowMs);
  const rawEvents = Array.isArray(usage)
    ? usage
    : usage && typeof usage.events === 'function'
      ? usage.events({ start: win.start, end: win.end })
      : [];
  const events = rawEvents.filter((e) => {
    const t = Date.parse(e?.startedAt);
    return t >= win.start && t <= win.end;
  });

  const capabilities = aggregateUsage(events);
  const { providers, dependencies } = describeManifests(manifests);

  let totalDuration = 0;
  let hosted = 0;
  let unknown = 0;
  for (const c of capabilities) {
    totalDuration += c.durationMs;
  }
  const allEvents = events.length;
  const useDuration = totalDuration > 0;
  for (const e of events) {
    const w = useDuration ? e.durationMs : 1;
    if (e.hardwareOwner === 'third-party') hosted += w;
    if (e.hardwareOwner === 'unknown') unknown += w;
  }
  const denom = useDuration ? totalDuration : allEvents;
  const overall = {
    events: allEvents,
    hostedShare: ratio(hosted, denom),
    unknownShare: ratio(unknown, denom),
    ownedShare: denom > 0 ? (denom - hosted - unknown) / denom : null,
  };

  const reasons = [];
  let status = 'ok';
  const raise = (level, reason) => {
    reasons.push({ status: level, reason });
    if (SEVERITY[level] > SEVERITY[status]) status = level;
  };
  if (allEvents === 0) raise('unknown', 'no inference usage recorded in the window; nothing can be claimed');
  if (overall.unknownShare > 0) raise('unknown', 'some inference ran on hardware of unknown ownership; it is not counted as owned');
  const unknownProviders = providers.filter((p) => p.sovereignty === 'unknown');
  if (unknownProviders.length > 0) {
    raise('unknown', `${unknownProviders.length} provider(s) declare no sovereignty block: ${unknownProviders.map((p) => p.id).join(', ')}`);
  }
  if (providers.length === 0) raise('unknown', 'no provider manifests supplied');
  if (Number.isFinite(hostedThreshold) && overall.hostedShare !== null && overall.hostedShare > hostedThreshold) {
    raise('degraded', `third-party hardware served ${(overall.hostedShare * 100).toFixed(1)}% of inference, above the ${(hostedThreshold * 100).toFixed(0)}% threshold`);
  }
  const noExit = dependencies.filter((d) => d.missingExitPath && !d.optional);
  if (noExit.length > 0) {
    raise('degraded', `required external services without an exit path: ${noExit.map((d) => `${d.provider}/${d.name}`).join(', ')}`);
  }

  const flags = [
    ...dependencies.filter((d) => d.missingExitPath).map((d) => ({
      kind: 'dependency-without-exit-path', provider: d.provider, name: d.name, optional: d.optional,
    })),
    ...providers.filter((p) => p.sovereignty === 'declared' && p.missingExitPath).map((p) => ({
      kind: 'provider-without-exit-path', provider: p.id,
    })),
  ];

  if (!HEALTH_STATUSES.includes(status)) status = 'unknown';
  return {
    generatedAt: new Date(nowMs).toISOString(),
    window: { start: new Date(win.start).toISOString(), end: new Date(win.end).toISOString(), durationMs: win.durationMs },
    status,
    reasons,
    overall,
    capabilities,
    providers,
    dependencies,
    flags,
  };
}

/** Small form of the report for ops summaries. */
export function summarizeSovereignty(report) {
  return {
    status: report.status,
    window: report.window,
    events: report.overall.events,
    ownedShare: report.overall.ownedShare,
    hostedShare: report.overall.hostedShare,
    unknownShare: report.overall.unknownShare,
    externalDependencies: report.dependencies.length,
    flags: report.flags.length,
  };
}

function esc(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

/**
 * Prometheus text for the report. Shares with no data are omitted, not zero
 * (ADR-002: silence must be distinguishable from none).
 */
export function renderSovereigntyMetrics(report) {
  const lines = [
    '# HELP commons_sovereignty_inference_share Share of inference by hardware owner per capability (0..1); absent when no usage',
    '# TYPE commons_sovereignty_inference_share gauge',
  ];
  for (const c of report.capabilities) {
    for (const owner of HARDWARE_OWNERS) {
      if (c.share[owner] === null) continue;
      lines.push(`commons_sovereignty_inference_share{capability="${esc(c.capability)}",owner="${owner}"} ${c.share[owner]}`);
    }
  }
  const optional = report.dependencies.filter((d) => d.optional).length;
  lines.push(
    '# HELP commons_sovereignty_external_dependencies Declared external services outside the deployment',
    '# TYPE commons_sovereignty_external_dependencies gauge',
    `commons_sovereignty_external_dependencies{optional="true"} ${optional}`,
    `commons_sovereignty_external_dependencies{optional="false"} ${report.dependencies.length - optional}`,
    '# HELP commons_sovereignty_status Sovereignty report status (one-hot)',
    '# TYPE commons_sovereignty_status gauge',
  );
  for (const s of HEALTH_STATUSES) {
    lines.push(`commons_sovereignty_status{status="${s}"} ${report.status === s ? 1 : 0}`);
  }
  lines.push(
    '# HELP commons_sovereignty_window_events Inference events in the report window',
    '# TYPE commons_sovereignty_window_events gauge',
    `commons_sovereignty_window_events ${report.overall.events}`,
    '# HELP commons_sovereignty_hosted_share Overall third-party share of inference (absent when no usage)',
    '# TYPE commons_sovereignty_hosted_share gauge',
  );
  if (report.overall.hostedShare !== null) lines.push(`commons_sovereignty_hosted_share ${report.overall.hostedShare}`);
  return `${lines.join('\n')}\n`;
}
