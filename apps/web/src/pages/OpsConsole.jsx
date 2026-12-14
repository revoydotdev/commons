import { useCallback, useEffect, useState } from 'react';

const ACTOR = 'web-portal';
const STATUSES = new Set(['ok', 'degraded', 'down', 'unknown']);
const SEVERITY = { ok: 0, unknown: 1, degraded: 2, down: 3 };

function normalizeStatus(value) {
  return typeof value === 'string' && STATUSES.has(value.toLowerCase())
    ? value.toLowerCase()
    : 'unknown';
}

function probesFrom(payload) {
  if (!payload) return [];
  const raw = payload.probes ?? payload.services ?? payload.components ?? payload.checks;
  if (Array.isArray(raw)) {
    return raw.map((probe, index) => {
      if (typeof probe === 'string') {
        return { name: `probe-${index + 1}`, status: normalizeStatus(probe) };
      }
      return {
        name: probe?.name ?? probe?.id ?? `probe-${index + 1}`,
        status: normalizeStatus(probe?.status),
        message: probe?.message ?? probe?.details?.message ?? '',
        latencyMs: typeof probe?.latencyMs === 'number' ? probe.latencyMs : null,
      };
    });
  }
  if (raw && typeof raw === 'object') {
    return Object.entries(raw).map(([name, probe]) => {
      if (typeof probe === 'string') {
        return { name, status: normalizeStatus(probe), message: '', latencyMs: null };
      }
      return {
        name: probe?.name ?? name,
        status: normalizeStatus(probe?.status),
        message: probe?.message ?? '',
        latencyMs: typeof probe?.latencyMs === 'number' ? probe.latencyMs : null,
      };
    });
  }
  return [];
}

function overallStatus(health, probes) {
  if (health && typeof health === 'object' && typeof health.status === 'string') {
    return normalizeStatus(health.status);
  }
  if (probes.length === 0) return 'unknown';
  return probes.reduce(
    (worst, probe) => (SEVERITY[probe.status] > SEVERITY[worst] ? probe.status : worst),
    'ok',
  );
}

function extractSummary(payload) {
  const rawJobs = payload?.jobs;
  const jobContainer =
    rawJobs && typeof rawJobs === 'object'
      ? rawJobs.stats && typeof rawJobs.stats === 'object'
        ? rawJobs.stats
        : rawJobs
      : {};
  const queue =
    payload?.queue && typeof payload?.queue === 'object' ? payload.queue : {};
  const sources = [jobContainer, queue, payload?.jobStats ?? {}, payload ?? {}];

  function pick(...keys) {
    for (const source of sources) {
      for (const key of keys) {
        const value = source?.[key];
        if (typeof value === 'number' && Number.isFinite(value)) return value;
      }
    }
    return null;
  }

  const deadRaw =
    payload?.deadLetters ??
    payload?.dead_letters ??
    payload?.deadLetterCount ??
    jobContainer.deadLetters ??
    jobContainer.dead ??
    queue.deadLetters ??
    queue.dead;
  const deadLetters = Array.isArray(deadRaw)
    ? deadRaw.length
    : typeof deadRaw === 'number' && Number.isFinite(deadRaw)
      ? deadRaw
      : pick('deadLetters', 'dead_letters', 'dead') ?? 0;

  const pending = pick('pending', 'queued', 'enqueued', 'waiting');
  const active = pick('active', 'leased', 'running', 'processing');
  const completed = pick('completed', 'succeeded', 'done', 'finished');
  const failed = pick('failed', 'errored');

  let durableJobs = pick('total', 'count', 'durableJobs', 'durableJobCount', 'jobsTotal');
  if (durableJobs === null && typeof rawJobs === 'number') durableJobs = rawJobs;
  if (durableJobs === null) {
    const parts = [pending, active, completed, failed].filter((value) => value !== null);
    durableJobs = parts.length > 0 ? parts.reduce((sum, value) => sum + value, 0) : 0;
  }

  return { durableJobs, deadLetters, pending, active, completed, failed };
}

function StatCard({ label, value }) {
  return (
    <div className="ph-stat-card">
      <p className="ph-stat-label">{label}</p>
      <p className="ph-stat-value">{value === null || value === undefined ? '—' : value}</p>
    </div>
  );
}

async function fetchJson(url) {
  const response = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`Request to ${url} failed (${response.status})`);
  return response.json();
}

export function OpsConsole() {
  const [health, setHealth] = useState(null);
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reconcileState, setReconcileState] = useState({ running: false, message: '', error: '' });

  const refresh = useCallback(async () => {
    setLoading(true);
    setError('');
    const [healthResult, summaryResult] = await Promise.allSettled([
      fetchJson('/api/healthz'),
      fetchJson('/api/ops/summary'),
    ]);

    const failures = [];
    if (healthResult.status === 'fulfilled') {
      setHealth(healthResult.value);
    } else {
      failures.push(healthResult.reason?.message ?? 'Could not load health status.');
    }
    if (summaryResult.status === 'fulfilled') {
      setSummary(summaryResult.value);
    } else {
      failures.push(summaryResult.reason?.message ?? 'Could not load operations summary.');
    }
    setError(failures.join(' '));
    setLoading(false);
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  async function handleReconcile() {
    setReconcileState({ running: true, message: '', error: '' });
    try {
      const response = await fetch('/api/ops/reconcile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ actor: ACTOR }),
      });
      if (!response.ok) {
        throw new Error(`Reconcile request failed (${response.status})`);
      }
      let result = null;
      try {
        result = await response.json();
      } catch {
        result = null;
      }
      const itemCount = Array.isArray(result?.items) ? result.items.length : null;
      const repaired = typeof result?.repaired === 'number' ? result.repaired : null;
      const detail =
        itemCount !== null
          ? ` ${itemCount} drift ${itemCount === 1 ? 'item' : 'items'} examined.`
          : repaired !== null
            ? ` ${repaired} ${repaired === 1 ? 'change' : 'changes'} applied.`
            : '';
      setReconcileState({
        running: false,
        message: `Reconcile complete.${detail}`,
        error: '',
      });
      await refresh();
    } catch (reconcileError) {
      setReconcileState({
        running: false,
        message: '',
        error: reconcileError instanceof Error ? reconcileError.message : 'Reconcile failed.',
      });
    }
  }

  const probes = probesFrom(health);
  const status = overallStatus(health, probes);
  const stats = extractSummary(summary);

  return (
    <div className="ph-page" style={{ color: 'var(--ph-ink)' }}>
      <header className="ph-page-header">
        <p className="ph-eyebrow">Operations</p>
        <h1>Ops Console</h1>
        <p>Service health, durable job counts, and configuration drift reconciliation.</p>
      </header>

      <div className="ph-toolbar">
        <button
          type="button"
          className="ph-button ph-button--primary"
          onClick={handleReconcile}
          disabled={reconcileState.running}
        >
          {reconcileState.running ? 'Reconciling…' : 'Reconcile Drift'}
        </button>
        <button type="button" className="ph-button" onClick={refresh} disabled={loading}>
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
        {reconcileState.message ? (
          <p className="ph-editor-status" role="status" aria-live="polite">
            {reconcileState.message}
          </p>
        ) : null}
        {reconcileState.error ? (
          <p className="ph-alert" role="alert">
            {reconcileState.error}
          </p>
        ) : null}
      </div>

      {error ? (
        <p className="ph-alert" role="alert">
          {error}
        </p>
      ) : null}

      <section className="ph-section" aria-labelledby="ph-health-heading">
        <div className="ph-section-header">
          <h2 id="ph-health-heading">Service health</h2>
          <p>Live probes from the portal health endpoint.</p>
        </div>
        <div className="ph-health-overall">
          <span className="ph-muted">Overall:</span>
          <span className={`ph-badge ph-badge--${status}`}>{status}</span>
        </div>
        {probes.length === 0 ? (
          <p className="ph-empty">No health probes reported.</p>
        ) : (
          <ul className="ph-probe-list">
            {probes.map((probe, index) => (
              <li className="ph-probe-row" key={`${probe.name}-${index}`}>
                <div>
                  <div className="ph-probe-name">{probe.name}</div>
                  {probe.message ? <div className="ph-probe-message">{probe.message}</div> : null}
                </div>
                <div className="ph-meta-row">
                  {probe.latencyMs !== null ? (
                    <span className="ph-chip">{probe.latencyMs} ms</span>
                  ) : null}
                  <span className={`ph-badge ph-badge--${probe.status}`}>{probe.status}</span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="ph-section" aria-labelledby="ph-jobs-heading">
        <div className="ph-section-header">
          <h2 id="ph-jobs-heading">Durable jobs</h2>
          <p>Queue totals and dead-letter counts from the operations summary.</p>
        </div>
        <div className="ph-stat-grid">
          <StatCard label="Durable jobs" value={stats.durableJobs} />
          <StatCard label="Dead letters" value={stats.deadLetters} />
          <StatCard label="Pending" value={stats.pending} />
          <StatCard label="Active" value={stats.active} />
          <StatCard label="Completed" value={stats.completed} />
          <StatCard label="Failed" value={stats.failed} />
        </div>
      </section>
    </div>
  );
}

export default OpsConsole;
