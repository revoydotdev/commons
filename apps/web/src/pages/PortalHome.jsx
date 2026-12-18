import { useEffect, useState } from 'react';
import EditableRegion from '../components/EditableRegion.jsx';

const DEFAULT_HERO_HTML =
  '<h1>Welcome to your member portal</h1><p>Find people, shared services, and updates in one place.</p>';
const DEFAULT_ABOUT_HTML =
  '<p>This portal connects the people and shared services of your organization.</p>';

const STATUSES = new Set(['ok', 'degraded', 'down', 'unknown']);

function normalizeStatus(value) {
  return typeof value === 'string' && STATUSES.has(value.toLowerCase())
    ? value.toLowerCase()
    : 'unknown';
}

function titleize(value) {
  return String(value ?? '')
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function normalizePlugins(payload) {
  const raw =
    payload?.plugins ?? payload?.modules ?? payload?.enabledPlugins ?? payload?.enabledModules ?? [];
  const entries = Array.isArray(raw)
    ? raw.map((plugin) =>
        typeof plugin === 'string' ? { id: plugin, name: titleize(plugin), enabled: true } : plugin,
      )
    : raw && typeof raw === 'object'
      ? Object.entries(raw).map(([id, value]) =>
          typeof value === 'string'
            ? { id, name: titleize(id), enabled: true, description: value }
            : { id, ...value },
        )
      : [];

  return entries
    .filter(Boolean)
    .filter((plugin) => plugin.enabled !== false && plugin.active !== false)
    .filter((plugin) => plugin.status !== 'disabled')
    .map((plugin, index) => {
      const id = plugin.id ?? plugin.key ?? plugin.slug ?? plugin.name ?? `plugin-${index}`;
      const rawStatus =
        typeof plugin.health === 'string' ? plugin.health : plugin.health?.status ?? plugin.status;
      return {
        id: String(id),
        name: plugin.name ?? plugin.title ?? titleize(id),
        description: plugin.description ?? plugin.summary ?? '',
        status: rawStatus ? normalizeStatus(rawStatus) : null,
        href: plugin.url ?? plugin.href ?? plugin.portalUrl ?? plugin.link ?? '',
      };
    });
}

function readBlockHtml(payload, key, fallback) {
  const blocks = payload?.blocks ?? payload?.cms?.blocks ?? payload?.content;
  if (!blocks || typeof blocks !== 'object') return fallback;
  const block = blocks[key];
  if (typeof block === 'string') return block;
  if (block && typeof block === 'object') {
    return block.publishedHtml ?? block.html ?? block.draftHtml ?? block.content ?? fallback;
  }
  return fallback;
}

export function PortalHome() {
  const [state, setState] = useState({ loading: true, data: null, error: '' });

  useEffect(() => {
    let cancelled = false;

    async function loadConfig() {
      try {
        const response = await fetch('/api/config/public', {
          headers: { Accept: 'application/json' },
        });
        if (!response.ok) {
          throw new Error(`Configuration request failed (${response.status})`);
        }
        const data = await response.json();
        if (!cancelled) setState({ loading: false, data, error: '' });
      } catch (error) {
        if (!cancelled) {
          setState({
            loading: false,
            data: null,
            error: error instanceof Error ? error.message : 'Could not load portal configuration.',
          });
        }
      }
    }

    loadConfig();
    return () => {
      cancelled = true;
    };
  }, []);

  if (state.loading) {
    return (
      <div className="ph-page" style={{ color: 'var(--ph-ink)' }}>
        <p className="ph-empty">Loading portal configuration…</p>
      </div>
    );
  }

  const data = state.data ?? {};
  const orgName =
    data?.org?.name ?? data?.organization?.name ?? data?.orgName ?? data?.name ?? 'Commons';
  const orgSummary =
    data?.org?.description ?? data?.organization?.description ?? data?.tagline ?? data?.description ?? '';
  const plugins = normalizePlugins(data);
  const heroHtml = readBlockHtml(data, 'hero', DEFAULT_HERO_HTML);
  const aboutHtml = readBlockHtml(data, 'about', DEFAULT_ABOUT_HTML);

  return (
    <div className="ph-page" style={{ color: 'var(--ph-ink)' }}>
      <header className="ph-page-header">
        <p className="ph-eyebrow">Member portal</p>
        <h1>{orgName}</h1>
        {orgSummary ? <p>{orgSummary}</p> : null}
      </header>

      {state.error ? (
        <p className="ph-alert" role="alert">
          {state.error}
        </p>
      ) : null}

      <section className="ph-section" aria-labelledby="ph-enabled-services-heading">
        <div className="ph-section-header">
          <h2 id="ph-enabled-services-heading">Enabled services</h2>
          <p>Services enabled for this organization.</p>
        </div>
        {plugins.length === 0 ? (
          <p className="ph-empty">No services are enabled yet.</p>
        ) : (
          <ul className="ph-plugin-grid">
            {plugins.map((plugin) => {
              const body = (
                <>
                  <h3>{plugin.name}</h3>
                  {plugin.description ? <p>{plugin.description}</p> : null}
                  <div className="ph-meta-row">
                    <span className="ph-chip">Enabled</span>
                    {plugin.status ? (
                      <span className={`ph-badge ph-badge--${plugin.status}`}>{plugin.status}</span>
                    ) : null}
                  </div>
                </>
              );
              return (
                <li key={plugin.id}>
                  {plugin.href ? (
                    <a className="ph-plugin-tile" href={plugin.href}>
                      {body}
                    </a>
                  ) : (
                    <div className="ph-plugin-tile">{body}</div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="ph-section" aria-labelledby="ph-editable-content-heading">
        <div className="ph-section-header">
          <h2 id="ph-editable-content-heading">Portal content</h2>
          <p>Edit the hero and about blocks directly on this page.</p>
        </div>
        <EditableRegion
          blockKey="hero"
          title="Hero"
          description="Headline and introduction shown at the top of the portal."
          initialHtml={heroHtml}
        />
        <EditableRegion
          blockKey="about"
          title="About"
          description="Background information about this organization."
          initialHtml={aboutHtml}
        />
      </section>
    </div>
  );
}

export default PortalHome;
