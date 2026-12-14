/**
 * Health aggregation helpers. An `unknown` probe never aggregates to `ok`.
 * @license AGPL-3.0-or-later
 */

/** @type {readonly ['ok', 'degraded', 'down', 'unknown']} */
export const HEALTH_STATUSES = Object.freeze(['ok', 'degraded', 'down', 'unknown']);

const SEVERITY = Object.freeze({
  ok: 0,
  unknown: 1,
  degraded: 2,
  down: 3,
});

function isStatus(value) {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(SEVERITY, value);
}

/**
 * Coerce an arbitrary value to a known health status; unrecognised or missing
 * statuses become `unknown`.
 * @param {unknown} status
 * @returns {'ok' | 'degraded' | 'down' | 'unknown'}
 */
export function normalizeHealthStatus(status) {
  return isStatus(status) ? status : 'unknown';
}

function toProbeList(probes) {
  if (probes === null || probes === undefined) return [];

  if (typeof probes === 'string') {
    return [{ name: 'probe-0', status: normalizeHealthStatus(probes) }];
  }

  if (Array.isArray(probes)) {
    return probes.map((probe, index) => fromProbe(probe, `probe-${index}`));
  }

  if (typeof probes[Symbol.iterator] === 'function') {
    return [...probes].map((probe, index) => fromProbe(probe, `probe-${index}`));
  }

  if (typeof probes === 'object') {
    return Object.entries(probes).map(([name, probe]) => {
      if (probe !== null && typeof probe === 'object' && !Array.isArray(probe)) {
        return {
          ...probe,
          name: typeof probe.name === 'string' && probe.name ? probe.name : name,
          status: normalizeHealthStatus(probe.status),
        };
      }
      return { name, status: normalizeHealthStatus(probe) };
    });
  }

  return [];
}

function fromProbe(probe, fallbackName) {
  if (probe !== null && typeof probe === 'object' && !Array.isArray(probe)) {
    return {
      ...probe,
      name: typeof probe.name === 'string' && probe.name ? probe.name : fallbackName,
      status: normalizeHealthStatus(probe.status),
    };
  }
  return { name: fallbackName, status: normalizeHealthStatus(probe) };
}

/**
 * Aggregate probe results into a single health report.
 * Precedence (worst wins): down > degraded > unknown > ok. An empty probe set
 * is `unknown`, never `ok`, so missing data cannot report healthy.
 * @param {Iterable<{ name?: string, status?: string } | string> | Record<string, unknown> | null | undefined} probes
 * @returns {{
 *   status: 'ok' | 'degraded' | 'down' | 'unknown',
 *   probes: Array<{ name: string, status: 'ok' | 'degraded' | 'down' | 'unknown', [key: string]: unknown }>,
 *   total: number,
 *   counts: Record<'ok' | 'degraded' | 'down' | 'unknown', number>
 * }}
 */
export function aggregateHealth(probes) {
  const list = toProbeList(probes);
  const counts = { ok: 0, degraded: 0, down: 0, unknown: 0 };
  let worst = 'ok';

  for (const probe of list) {
    counts[probe.status] += 1;
    if (SEVERITY[probe.status] > SEVERITY[worst]) worst = probe.status;
  }

  const status = list.length === 0 ? 'unknown' : worst;
  return { status, probes: list, total: list.length, counts };
}
