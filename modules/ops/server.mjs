/**
 * Commons Ops Module — honest health aggregation, drift reconciliation, and Prometheus metrics.
 * @license AGPL-3.0-or-later
 */

import { aggregateHealth, normalizeHealthStatus } from '../../packages/core/src/health.mjs';
import { summarizeSovereignty, renderSovereigntyMetrics } from '../../packages/core/src/sovereignty.mjs';

export function createOpsModule({ jobs, commands, plugins = [], identity, sovereignty } = {}) {
  const pluginList = Array.isArray(plugins) ? plugins : Object.values(plugins || {});
  let lastDriftTotal = 0;
  let lastDriftByPlugin = new Map();

  async function health() {
    const probes = [];

    if (identity && typeof identity.health === 'function') {
      try {
        const res = await identity.health();
        probes.push({
          name: 'identity',
          status: normalizeHealthStatus(res?.status ?? res),
          detail: res?.detail || '',
        });
      } catch (err) {
        probes.push({ name: 'identity', status: 'down', detail: err?.message || 'identity probe error' });
      }
    } else {
      probes.push({ name: 'identity', status: 'unknown', detail: 'identity adapter not configured' });
    }

    for (const plugin of pluginList) {
      if (!plugin || !plugin.id) continue;
      if (typeof plugin.health !== 'function') {
        probes.push({ name: plugin.id, status: 'unknown', detail: 'no health probe' });
        continue;
      }
      try {
        const res = await plugin.health({ identity });
        probes.push({
          name: plugin.id,
          status: normalizeHealthStatus(res?.status ?? res),
          detail: res?.detail || '',
        });
      } catch (err) {
        probes.push({ name: plugin.id, status: 'down', detail: err?.message || 'plugin probe error' });
      }
    }

    const agg = aggregateHealth(probes);
    const overall = typeof agg === 'string' ? agg : agg.status;
    return {
      status: overall,
      checkedAt: new Date().toISOString(),
      probes,
    };
  }

  async function reconcileAll() {
    const reports = [];
    let totalDrift = 0;
    const byPlugin = new Map();

    for (const plugin of pluginList) {
      if (!plugin || typeof plugin.reconcile !== 'function') continue;
      const report = await plugin.reconcile({ identity });
      const count = Number(report?.driftCount || (Array.isArray(report?.items) ? report.items.length : 0));
      totalDrift += count;
      byPlugin.set(plugin.id, count);
      reports.push({
        pluginId: plugin.id,
        status: count > 0 ? 'drift' : 'clean',
        driftCount: count,
        items: report?.items || [],
      });
    }

    lastDriftTotal = totalDrift;
    lastDriftByPlugin = byPlugin;
    return {
      checkedAt: new Date().toISOString(),
      totalDrift,
      reports,
    };
  }

  // `sovereignty` is a function returning a sovereignty report. A failing
  // builder reports nothing rather than a made-up value.
  function sovereigntyReport() {
    if (typeof sovereignty !== 'function') return null;
    try {
      return sovereignty();
    } catch {
      return null;
    }
  }

  async function metricsPrometheus() {
    const h = await health();
    const jobStats = jobs && typeof jobs.stats === 'function' ? jobs.stats() : { deadLetterCount: 0, pendingCount: 0, completedCount: 0 };
    const statusValue = h.status === 'ok' ? 1 : 0;

    const lines = [
      '# HELP commons_health_status Overall Commons health (1 = ok, 0 = degraded/down/unknown)',
      '# TYPE commons_health_status gauge',
      `commons_health_status{status="${h.status}"} ${statusValue}`,
      '# HELP commons_durable_jobs_dead_letter_total Number of dead-lettered durable jobs',
      '# TYPE commons_durable_jobs_dead_letter_total gauge',
      `commons_durable_jobs_dead_letter_total ${Number(jobStats.deadLetterCount || 0)}`,
      '# HELP commons_durable_jobs_pending Total pending durable jobs',
      '# TYPE commons_durable_jobs_pending gauge',
      `commons_durable_jobs_pending ${Number(jobStats.pendingCount || 0)}`,
      '# HELP commons_plugin_drift_total Total detected plugin drift items',
      '# TYPE commons_plugin_drift_total gauge',
      `commons_plugin_drift_total ${lastDriftTotal}`,
    ];

    for (const [pid, count] of lastDriftByPlugin.entries()) {
      lines.push(`commons_plugin_drift_items{plugin="${pid}"} ${count}`);
    }

    let text = `${lines.join('\n')}\n`;
    const report = sovereigntyReport();
    if (report) text += renderSovereigntyMetrics(report);
    return text;
  }

  async function summary() {
    const h = await health();
    const jobStats = jobs && typeof jobs.stats === 'function' ? jobs.stats() : {};
    const auditCount = commands && typeof commands.auditLog === 'function' ? commands.auditLog().length : 0;
    return {
      health: h,
      jobs: jobStats,
      auditCount,
      plugins: pluginList.map((p) => p.id),
      totalDrift: lastDriftTotal,
      ...(sovereigntyReport() ? { sovereignty: summarizeSovereignty(sovereigntyReport()) } : {}),
    };
  }

  return { health, reconcileAll, metricsPrometheus, summary };
}
