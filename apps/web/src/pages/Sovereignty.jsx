import { useCallback, useEffect, useState } from 'react';

const OWNERS = [
  { key: 'member', label: 'Member hardware' },
  { key: 'organisation', label: 'Organisation hardware' },
  { key: 'third-party', label: 'Third-party hardware' },
  { key: 'unknown', label: 'Unknown (not counted as owned)' },
];
const STATUSES = new Set(['ok', 'degraded', 'down', 'unknown']);

function pct(value) {
  return typeof value === 'number' && Number.isFinite(value) ? `${(value * 100).toFixed(1)}%` : 'no data';
}

function ShareBar({ capability }) {
  const label = OWNERS.map((o) => `${o.label} ${pct(capability.share?.[o.key])}`).join(', ');
  return (
    <div className="ph-share-bar" role="img" aria-label={`${capability.capability}: ${label}`}>
      {OWNERS.map((o) => {
        const value = capability.share?.[o.key];
        if (!(typeof value === 'number' && value > 0)) return null;
        return (
          <span
            key={o.key}
            className={`ph-share-seg ph-share-seg--${o.key}`}
            style={{ width: `${value * 100}%` }}
            title={`${o.label}: ${pct(value)}`}
          />
        );
      })}
    </div>
  );
}

export function Sovereignty() {
  const [report, setReport] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const response = await fetch('/api/sovereignty', { headers: { Accept: 'application/json' } });
      // A 503 still carries a body with status "unknown"; anything else is an error.
      if (!response.ok && response.status !== 503) {
        throw new Error(`Request failed (${response.status})`);
      }
      setReport(await response.json());
    } catch (err) {
      setReport(null);
      setError(err instanceof Error ? err.message : 'Could not load the sovereignty report.');
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const status = report && STATUSES.has(report.status) ? report.status : 'unknown';
  const capabilities = Array.isArray(report?.capabilities) ? report.capabilities : [];
  const dependencies = Array.isArray(report?.dependencies) ? report.dependencies : [];
  const reasons = Array.isArray(report?.reasons) ? report.reasons : [];

  return (
    <div className="ph-page" style={{ color: 'var(--ph-ink)' }}>
      <header className="ph-page-header">
        <p className="ph-eyebrow">Transparency</p>
        <h1>Sovereignty</h1>
        <p>
          Which hardware runs the network&apos;s AI features, and which outside services it depends on.
          Unknown hardware is shown separately and is never counted as owned.
        </p>
      </header>

      <div className="ph-toolbar">
        <button type="button" className="ph-button" onClick={refresh} disabled={loading}>
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      {error ? (
        <p className="ph-alert" role="alert">
          {error}
        </p>
      ) : null}

      <section className="ph-section" aria-labelledby="ph-sov-status">
        <div className="ph-section-header">
          <h2 id="ph-sov-status">Overall</h2>
          {report?.window ? <p>Window ends {report.window.end}.</p> : null}
        </div>
        <div className="ph-health-overall">
          <span className="ph-muted">Status:</span>
          <span className={`ph-badge ph-badge--${status}`}>{status}</span>
        </div>
        {reasons.length > 0 ? (
          <ul className="ph-probe-list">
            {reasons.map((r, i) => (
              <li className="ph-probe-row" key={i}>
                <span className={`ph-badge ph-badge--${STATUSES.has(r.status) ? r.status : 'unknown'}`}>{r.status}</span>
                <span className="ph-probe-message">{r.reason}</span>
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      <section className="ph-section" aria-labelledby="ph-sov-share">
        <div className="ph-section-header">
          <h2 id="ph-sov-share">Inference by hardware owner</h2>
          <p>Share of work in the window, per capability.</p>
        </div>
        <ul className="ph-share-legend">
          {OWNERS.map((o) => (
            <li key={o.key}>
              <span className={`ph-share-swatch ph-share-seg--${o.key}`} aria-hidden="true" />
              {o.label}
            </li>
          ))}
        </ul>
        {capabilities.length === 0 ? (
          <p className="ph-empty">No inference recorded in this window. That is unknown, not zero use of hosted services.</p>
        ) : (
          <ul className="ph-probe-list">
            {capabilities.map((c) => (
              <li className="ph-share-row" key={c.capability}>
                <div className="ph-probe-name">{c.capability}</div>
                <ShareBar capability={c} />
                <div className="ph-meta-row">
                  {OWNERS.map((o) => (
                    <span className="ph-chip" key={o.key}>
                      {o.key}: {pct(c.share?.[o.key])}
                    </span>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="ph-section" aria-labelledby="ph-sov-deps">
        <div className="ph-section-header">
          <h2 id="ph-sov-deps">External dependencies</h2>
          <p>Every outside service a provider declares, and how to leave it.</p>
        </div>
        {dependencies.length === 0 ? (
          <p className="ph-empty">No external services declared. Providers without a sovereignty block are listed as unknown below.</p>
        ) : (
          <ul className="ph-probe-list">
            {dependencies.map((d, i) => (
              <li className="ph-probe-row" key={`${d.provider}-${d.name}-${i}`}>
                <div>
                  <div className="ph-probe-name">
                    {d.name} <span className="ph-muted">via {d.provider}</span>
                  </div>
                  {d.purpose ? <div className="ph-probe-message">{d.purpose}</div> : null}
                  <div className="ph-probe-message">
                    Exit path: {d.exitPath ? d.exitPath : <strong>none declared</strong>}
                  </div>
                </div>
                <div className="ph-meta-row">
                  <span className="ph-chip">{d.optional ? 'optional' : 'required'}</span>
                  <span className="ph-chip">{d.defaultEnabled ? 'on by default' : 'off by default'}</span>
                  {(d.dataShared ?? []).map((x) => (
                    <span className="ph-chip" key={x}>shares {x}</span>
                  ))}
                  {d.missingExitPath ? <span className="ph-badge ph-badge--degraded">no exit path</span> : null}
                </div>
              </li>
            ))}
          </ul>
        )}
        {Array.isArray(report?.providers) && report.providers.some((p) => p.sovereignty === 'unknown') ? (
          <p className="ph-alert" role="status">
            Unknown providers (no sovereignty declaration):{' '}
            {report.providers.filter((p) => p.sovereignty === 'unknown').map((p) => p.id).join(', ')}
          </p>
        ) : null}
      </section>
    </div>
  );
}

export default Sovereignty;
