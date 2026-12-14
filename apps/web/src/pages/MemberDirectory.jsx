import { useEffect, useState } from 'react';

function normalizeMembers(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.members)) return payload.members;
  if (Array.isArray(payload?.profiles)) return payload.profiles;
  if (Array.isArray(payload?.items)) return payload.items;
  if (Array.isArray(payload?.results)) return payload.results;
  return [];
}

function initialsFor(member) {
  const source = member.displayName || member.username || member.email || '?';
  return String(source)
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('') || '?';
}

function listValues(value) {
  if (Array.isArray(value)) return value.filter(Boolean).map(String);
  if (typeof value === 'string' && value.trim()) {
    return value.split(',').map((entry) => entry.trim()).filter(Boolean);
  }
  return [];
}

export function MemberDirectory() {
  const [query, setQuery] = useState('');
  const [state, setState] = useState({ loading: true, members: [], error: '' });

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const trimmed = query.trim();
    const endpoint = trimmed
      ? `/api/members?query=${encodeURIComponent(trimmed)}`
      : '/api/members';

    const timer = setTimeout(async () => {
      setState((previous) => ({ ...previous, loading: true, error: '' }));
      try {
        const response = await fetch(endpoint, {
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new Error(`Directory request failed (${response.status})`);
        }
        const payload = await response.json();
        if (!cancelled) {
          setState({ loading: false, members: normalizeMembers(payload), error: '' });
        }
      } catch (error) {
        if (!cancelled && error?.name !== 'AbortError') {
          setState({
            loading: false,
            members: [],
            error: error instanceof Error ? error.message : 'Could not load the directory.',
          });
        }
      }
    }, 200);

    return () => {
      cancelled = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  return (
    <div className="ph-page" style={{ color: 'var(--ph-ink)' }}>
      <header className="ph-page-header">
        <p className="ph-eyebrow">People</p>
        <h1>Member Directory</h1>
        <p>Search members by name, username, or email.</p>
      </header>

      <section className="ph-section" aria-label="Directory search">
        <div className="ph-toolbar">
          <div className="ph-search">
            <input
              className="ph-input"
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search members…"
              aria-label="Search members"
            />
            {query ? (
              <button type="button" className="ph-button" onClick={() => setQuery('')}>
                Clear
              </button>
            ) : null}
          </div>
          <span className="ph-muted" aria-live="polite">
            {state.loading
              ? 'Searching…'
              : `${state.members.length} ${state.members.length === 1 ? 'member' : 'members'}`}
          </span>
        </div>

        {state.error ? (
          <p className="ph-alert" role="alert">
            {state.error}
          </p>
        ) : null}

        {!state.loading && !state.error && state.members.length === 0 ? (
          <p className="ph-empty">No members match this search.</p>
        ) : null}

        {state.members.length > 0 ? (
          <ul className="ph-member-grid">
            {state.members.map((member, index) => {
              const key = member.id ?? member.username ?? `${member.email ?? 'member'}-${index}`;
              const name = member.displayName || member.username || member.email || 'Unnamed member';
              const groups = listValues(member.groups);
              const silos = listValues(member.silos);
              return (
                <li className="ph-member-card" key={key}>
                  <div className="ph-member-identity">
                    <span className="ph-avatar" aria-hidden="true">
                      {initialsFor(member)}
                    </span>
                    <div>
                      <h3>{name}</h3>
                      {member.username ? <p>@{String(member.username).replace(/^@/, '')}</p> : null}
                    </div>
                  </div>
                  {member.email ? (
                    <p>
                      <a href={`mailto:${member.email}`}>{member.email}</a>
                    </p>
                  ) : null}
                  {member.role ? (
                    <div className="ph-meta-row">
                      <span className="ph-chip">{member.role}</span>
                    </div>
                  ) : null}
                  {groups.length > 0 ? (
                    <div className="ph-meta-row" aria-label="Groups">
                      {groups.map((group) => (
                        <span className="ph-chip" key={`group-${group}`}>
                          {group}
                        </span>
                      ))}
                    </div>
                  ) : null}
                  {silos.length > 0 ? (
                    <div className="ph-meta-row" aria-label="Silos">
                      {silos.map((silo) => (
                        <span className="ph-chip" key={`silo-${silo}`}>
                          {silo}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : null}
      </section>
    </div>
  );
}

export default MemberDirectory;
