import { useCallback, useEffect, useState } from 'react';

/*
 * Commons member account settings.
 * License: AGPL-3.0-or-later
 * Copyright SL Revoy / Commons contributors
 */

function normalizeSession(payload) {
  if (!payload || typeof payload !== 'object') return null;
  if (payload.session && typeof payload.session === 'object') {
    return { ...payload.session, user: payload.user ?? payload.session.user ?? null };
  }
  if (payload.user && typeof payload.user === 'object') {
    return { ...payload, user: payload.user };
  }
  return payload;
}

function capabilityList(session) {
  const raw =
    session?.capabilities ?? session?.roles ?? session?.entitlements ?? session?.permissions ?? [];
  if (Array.isArray(raw)) {
    return raw
      .map((entry) =>
        typeof entry === 'string'
          ? { id: entry, label: entry }
          : entry && typeof entry === 'object'
            ? { id: entry.id ?? entry.name ?? entry.capability, label: entry.label ?? entry.name ?? entry.id }
            : null,
      )
      .filter((entry) => entry && entry.id);
  }
  if (typeof raw === 'string') {
    return raw
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => ({ id: entry, label: entry }));
  }
  return [];
}

function capabilityTone(capability) {
  const id = String(capability.id ?? '').toLowerCase();
  if (id.includes('admin') || id.includes('write') || id.includes('manage')) return 'ok';
  if (id.includes('suspend') || id.includes('deny')) return 'degraded';
  return 'unknown';
}

const TONES = {
  ok: { bg: 'var(--ph-badge-ok-bg)', ink: 'var(--ph-badge-ok-ink)', border: 'var(--ph-badge-ok-border)' },
  degraded: {
    bg: 'var(--ph-badge-degraded-bg)',
    ink: 'var(--ph-badge-degraded-ink)',
    border: 'var(--ph-badge-degraded-border)',
  },
  down: { bg: 'var(--ph-badge-down-bg)', ink: 'var(--ph-badge-down-ink)', border: 'var(--ph-badge-down-border)' },
  unknown: {
    bg: 'var(--ph-badge-unknown-bg)',
    ink: 'var(--ph-badge-unknown-ink)',
    border: 'var(--ph-badge-unknown-border)',
  },
};

function formatDate(value) {
  if (!value) return '';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return String(value);
  return parsed.toLocaleString();
}

export function AccountSettings() {
  const [state, setState] = useState({ loading: true, session: null, error: '' });
  const [reloadTick, setReloadTick] = useState(0);

  const refresh = useCallback(() => setReloadTick((tick) => tick + 1), []);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();

    setState((previous) => ({ ...previous, loading: true, error: '' }));
    (async () => {
      try {
        const response = await fetch('/api/auth/session', {
          headers: { Accept: 'application/json' },
          credentials: 'same-origin',
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new Error(`Session request failed (${response.status})`);
        }
        const payload = await response.json();
        if (!cancelled) {
          setState({ loading: false, session: normalizeSession(payload), error: '' });
        }
      } catch (error) {
        if (!cancelled && error?.name !== 'AbortError') {
          setState({
            loading: false,
            session: null,
            error: error instanceof Error ? error.message : 'Could not load your session.',
          });
        }
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [reloadTick]);

  const session = state.session;
  const user = session?.user ?? session?.profile ?? session;
  const displayName = user?.displayName ?? user?.name ?? user?.username ?? 'Member';
  const email = user?.email ?? session?.email ?? '';
  const username = user?.username ?? session?.username ?? '';
  const capabilities = capabilityList(session);
  const authenticated = session
    ? Boolean(session.authenticated ?? session.active ?? session.user ?? session.email)
    : false;
  const ssoStatus = !session ? 'unknown' : authenticated ? 'ok' : 'down';
  const ssoLabel = !session
    ? 'Unknown'
    : authenticated
      ? 'SSO session active'
      : 'Signed out';
  const expiresAt = session?.expiresAt ?? session?.expires ?? session?.validUntil ?? null;
  const provider = session?.provider ?? session?.ssoProvider ?? session?.identityProvider ?? 'Single sign-on';
  const ssoTone = TONES[ssoStatus];

  const cardStyle = {
    background: 'var(--ph-surface-raised)',
    border: '1px solid var(--ph-border)',
    borderRadius: 'var(--ph-radius-md)',
    padding: 'var(--ph-space-5)',
  };

  return (
    <div className="ph-page ph-account-settings" style={{ color: 'var(--ph-ink)' }}>
      <header className="ph-page-header">
        <p className="ph-eyebrow">Account</p>
        <h1>Account Settings</h1>
        <p>Review your member profile, SSO session status, and assigned capabilities.</p>
      </header>

      {state.error ? (
        <p
          className="ph-alert"
          role="alert"
          style={{
            background: 'var(--ph-danger-soft)',
            borderRadius: 'var(--ph-radius-sm)',
            color: 'var(--ph-danger)',
            padding: 'var(--ph-space-3)',
          }}
        >
          {state.error}
        </p>
      ) : null}

      {state.loading ? (
        <p style={{ color: 'var(--ph-ink-muted)' }}>Loading account settings…</p>
      ) : null}

      {!state.loading && session ? (
        <div
          className="ph-account-grid"
          style={{
            display: 'grid',
            gap: 'var(--ph-space-4)',
            gridTemplateColumns: 'repeat(auto-fit, minmax(18rem, 1fr))',
          }}
        >
          <section className="ph-card" aria-label="Member profile" style={cardStyle}>
            <h2 style={{ marginTop: 0 }}>Profile</h2>
            <dl style={{ margin: 0 }}>
              <dt style={{ color: 'var(--ph-ink-muted)', fontSize: '0.8125rem' }}>Display name</dt>
              <dd style={{ margin: '0 0 var(--ph-space-3)' }}>{displayName}</dd>
              {username ? (
                <>
                  <dt style={{ color: 'var(--ph-ink-muted)', fontSize: '0.8125rem' }}>Username</dt>
                  <dd style={{ margin: '0 0 var(--ph-space-3)' }}>
                    @{String(username).replace(/^@/, '')}
                  </dd>
                </>
              ) : null}
              {email ? (
                <>
                  <dt style={{ color: 'var(--ph-ink-muted)', fontSize: '0.8125rem' }}>Email</dt>
                  <dd style={{ margin: '0 0 var(--ph-space-3)' }}>{email}</dd>
                </>
              ) : null}
            </dl>
          </section>

          <section className="ph-card" aria-label="SSO session status" style={cardStyle}>
            <h2 style={{ marginTop: 0 }}>SSO session</h2>
            <p
              className={`ph-badge ph-badge-${ssoStatus}`}
              style={{
                background: ssoTone.bg,
                border: `1px solid ${ssoTone.border}`,
                borderRadius: 'var(--ph-radius-sm)',
                color: ssoTone.ink,
                display: 'inline-block',
                fontFamily: 'var(--ph-font-mono)',
                fontSize: '0.8125rem',
                margin: '0 0 var(--ph-space-3)',
                padding: 'var(--ph-space-1) var(--ph-space-2)',
              }}
            >
              {ssoLabel}
            </p>
            <dl style={{ margin: 0 }}>
              <dt style={{ color: 'var(--ph-ink-muted)', fontSize: '0.8125rem' }}>Provider</dt>
              <dd style={{ margin: '0 0 var(--ph-space-3)' }}>{provider}</dd>
              {expiresAt ? (
                <>
                  <dt style={{ color: 'var(--ph-ink-muted)', fontSize: '0.8125rem' }}>
                    Session expires
                  </dt>
                  <dd style={{ margin: '0 0 var(--ph-space-3)' }}>
                    <time dateTime={String(expiresAt)}>{formatDate(expiresAt)}</time>
                  </dd>
                </>
              ) : null}
            </dl>
            <button
              type="button"
              className="ph-button"
              onClick={refresh}
              style={{
                background: 'var(--ph-surface-sunken)',
                border: '1px solid var(--ph-border-strong)',
                borderRadius: 'var(--ph-radius-sm)',
                color: 'var(--ph-ink)',
                padding: 'var(--ph-space-2) var(--ph-space-4)',
              }}
            >
              Refresh session
            </button>
          </section>

          <section className="ph-card" aria-label="Capability badges" style={cardStyle}>
            <h2 style={{ marginTop: 0 }}>Capabilities</h2>
            {capabilities.length === 0 ? (
              <p style={{ color: 'var(--ph-ink-muted)' }}>No capabilities are assigned to this account.</p>
            ) : (
              <ul
                className="ph-capability-list"
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: 'var(--ph-space-2)',
                  listStyle: 'none',
                  margin: 0,
                  padding: 0,
                }}
              >
                {capabilities.map((capability) => {
                  const tone = TONES[capabilityTone(capability)];
                  return (
                    <li
                      key={capability.id}
                      className={`ph-badge ph-badge-${capabilityTone(capability)} ph-capability-badge`}
                      style={{
                        background: tone.bg,
                        border: `1px solid ${tone.border}`,
                        borderRadius: 'var(--ph-radius-sm)',
                        color: tone.ink,
                        fontFamily: 'var(--ph-font-mono)',
                        fontSize: '0.8125rem',
                        padding: 'var(--ph-space-1) var(--ph-space-2)',
                      }}
                    >
                      {capability.label}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      ) : null}
    </div>
  );
}

export default AccountSettings;
