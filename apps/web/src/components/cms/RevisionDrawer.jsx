// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

import { useEffect, useMemo, useState } from 'react';
import { sanitizeHtml } from './sanitizeHtml.mjs';

const DEFAULT_ACTOR = 'web-portal';
const MAX_DIFF_TOKENS = 500;
const MAX_DIFF_CELLS = 250000;

const styles = {
  drawer: {
    position: 'fixed',
    top: 0,
    right: 0,
    bottom: 0,
    width: 'min(30rem, 100vw)',
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--ph-space-3)',
    padding: 'var(--ph-space-4)',
    background: 'var(--ph-surface-raised)',
    color: 'var(--ph-ink)',
    borderLeft: '1px solid var(--ph-border-strong)',
    boxShadow: 'var(--ph-shadow-sm)',
    fontFamily: 'var(--ph-font-sans)',
    overflowY: 'auto',
    zIndex: 20,
  },
  header: {
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 'var(--ph-space-3)',
  },
  title: {
    margin: 0,
    fontSize: '1rem',
    color: 'var(--ph-ink)',
  },
  muted: {
    margin: 'var(--ph-space-1) 0 0',
    color: 'var(--ph-ink-muted)',
    fontSize: '0.875rem',
  },
  closeButton: {
    padding: 'var(--ph-space-1) var(--ph-space-3)',
    background: 'var(--ph-surface-sunken)',
    color: 'var(--ph-ink)',
    border: '1px solid var(--ph-border)',
    borderRadius: 'var(--ph-radius-sm)',
    cursor: 'pointer',
  },
  list: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--ph-space-3)',
    margin: 0,
    padding: 0,
    listStyle: 'none',
  },
  card: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--ph-space-2)',
    padding: 'var(--ph-space-3)',
    background: 'var(--ph-surface)',
    border: '1px solid var(--ph-border)',
    borderRadius: 'var(--ph-radius-md)',
  },
  cardSelected: {
    border: '1px solid var(--ph-accent)',
    background: 'var(--ph-accent-soft)',
  },
  meta: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 'var(--ph-space-2)',
  },
  version: {
    margin: 0,
    fontSize: '0.9375rem',
    color: 'var(--ph-ink)',
  },
  actions: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: 'var(--ph-space-2)',
  },
  button: {
    padding: 'var(--ph-space-1) var(--ph-space-3)',
    background: 'var(--ph-surface-raised)',
    color: 'var(--ph-ink)',
    border: '1px solid var(--ph-border-strong)',
    borderRadius: 'var(--ph-radius-sm)',
    fontFamily: 'var(--ph-font-sans)',
    cursor: 'pointer',
  },
  primaryButton: {
    padding: 'var(--ph-space-1) var(--ph-space-3)',
    background: 'var(--ph-accent)',
    color: 'var(--ph-accent-ink)',
    border: '1px solid var(--ph-accent)',
    borderRadius: 'var(--ph-radius-sm)',
    fontFamily: 'var(--ph-font-sans)',
    cursor: 'pointer',
  },
  preview: {
    padding: 'var(--ph-space-2)',
    background: 'var(--ph-surface-raised)',
    border: '1px solid var(--ph-border)',
    borderRadius: 'var(--ph-radius-sm)',
    lineHeight: 1.5,
    fontSize: '0.875rem',
  },
  diff: {
    padding: 'var(--ph-space-2)',
    background: 'var(--ph-surface-raised)',
    border: '1px solid var(--ph-border)',
    borderRadius: 'var(--ph-radius-sm)',
    fontFamily: 'var(--ph-font-mono)',
    fontSize: '0.8125rem',
    lineHeight: 1.5,
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
  },
  diffAdded: {
    background: 'var(--ph-badge-ok-bg)',
    color: 'var(--ph-badge-ok-ink)',
  },
  diffRemoved: {
    background: 'var(--ph-danger-soft)',
    color: 'var(--ph-danger)',
    textDecoration: 'line-through',
  },
  status: {
    margin: 0,
    fontSize: '0.875rem',
    color: 'var(--ph-ink-muted)',
  },
  error: {
    margin: 0,
    fontSize: '0.875rem',
    color: 'var(--ph-danger)',
  },
};

function splitTokens(html) {
  return String(html || '').match(/<[^>]+>|\s+|[^\s<]+|</g) || [];
}

function wholeReplacement(before, after) {
  const changes = [];
  if (before) changes.push({ type: 'removed', value: before });
  if (after) changes.push({ type: 'added', value: after });
  return changes;
}

/**
 * Produce a safe, token-level diff of two HTML strings. The result is always
 * rendered as text (never as HTML) so diff markup cannot inject tags.
 */
export function diffHtml(beforeHtml, afterHtml) {
  const before = String(beforeHtml || '');
  const after = String(afterHtml || '');
  if (before === after) return before ? [{ type: 'same', value: before }] : [];

  const a = splitTokens(before);
  const b = splitTokens(after);
  if (
    a.length > MAX_DIFF_TOKENS ||
    b.length > MAX_DIFF_TOKENS ||
    a.length * b.length > MAX_DIFF_CELLS
  ) {
    return wholeReplacement(before, after);
  }

  const rows = a.length;
  const cols = b.length;
  const lcs = Array.from({ length: rows + 1 }, () => new Uint32Array(cols + 1));
  for (let i = rows - 1; i >= 0; i -= 1) {
    for (let j = cols - 1; j >= 0; j -= 1) {
      lcs[i][j] =
        a[i] === b[j]
          ? lcs[i + 1][j + 1] + 1
          : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }

  const changes = [];
  const pushChange = (type, value) => {
    const last = changes[changes.length - 1];
    if (last && last.type === type) last.value += value;
    else changes.push({ type, value });
  };

  let i = 0;
  let j = 0;
  while (i < rows && j < cols) {
    if (a[i] === b[j]) {
      pushChange('same', a[i]);
      i += 1;
      j += 1;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      pushChange('removed', a[i]);
      i += 1;
    } else {
      pushChange('added', b[j]);
      j += 1;
    }
  }
  while (i < rows) {
    pushChange('removed', a[i]);
    i += 1;
  }
  while (j < cols) {
    pushChange('added', b[j]);
    j += 1;
  }
  return changes;
}

function describeActor(actor) {
  if (!actor) return 'unknown';
  if (typeof actor === 'string') return actor;
  if (typeof actor === 'object') {
    return actor.email || actor.id || actor.role || 'unknown';
  }
  return String(actor);
}

function formatTimestamp(value) {
  if (!value) return 'unknown time';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString();
}

/**
 * Revision history drawer for a CMS block: lists published revisions, shows a
 * diff preview against the current draft, and restores a revision to draft via
 * PUT /api/cms/blocks/:key/draft.
 */
export function RevisionDrawer({
  blockKey,
  revisions = [],
  currentHtml = '',
  actor = DEFAULT_ACTOR,
  open = true,
  onClose,
  onRestored,
}) {
  const [selectedVersion, setSelectedVersion] = useState(null);
  const [busyVersion, setBusyVersion] = useState(null);
  const [status, setStatus] = useState({ kind: 'idle', text: '' });

  useEffect(() => {
    setSelectedVersion((previous) => {
      if (!revisions.length) return null;
      const stillExists = revisions.some(
        (revision) => String(revision.version) === String(previous),
      );
      if (stillExists) return previous;
      const latest = revisions[revisions.length - 1];
      return latest ? latest.version : null;
    });
  }, [revisions]);

  useEffect(() => {
    setBusyVersion(null);
    setStatus({ kind: 'idle', text: '' });
  }, [blockKey]);

  const safeCurrentHtml = useMemo(() => sanitizeHtml(currentHtml), [currentHtml]);
  const selectedRevision = useMemo(
    () =>
      revisions.find((revision) => String(revision.version) === String(selectedVersion)) ??
      null,
    [revisions, selectedVersion],
  );
  const selectedHtml = useMemo(
    () => (selectedRevision ? sanitizeHtml(selectedRevision.html ?? '') : ''),
    [selectedRevision],
  );
  const diff = useMemo(
    () => (selectedRevision ? diffHtml(safeCurrentHtml, selectedHtml) : []),
    [selectedRevision, safeCurrentHtml, selectedHtml],
  );
  const busy = busyVersion !== null;

  async function handleRestore(revision) {
    if (busy || !blockKey) return;
    setBusyVersion(revision.version);
    setStatus({ kind: 'idle', text: '' });
    const html = sanitizeHtml(revision.html ?? '');
    try {
      const response = await fetch(
        `/api/cms/blocks/${encodeURIComponent(blockKey)}/draft`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ html, actor }),
        },
      );
      if (!response.ok) {
        throw new Error(`Restore failed (${response.status})`);
      }
      setStatus({
        kind: 'ok',
        text: `Revision v${revision.version} restored to draft.`,
      });
      if (typeof onRestored === 'function') {
        onRestored({ ...revision, html });
      }
    } catch (error) {
      setStatus({
        kind: 'error',
        text: error instanceof Error ? error.message : 'Restore failed.',
      });
    } finally {
      setBusyVersion(null);
    }
  }

  if (!open) return null;

  return (
    <aside style={styles.drawer} role="dialog" aria-label={`Revision history for ${blockKey ?? 'block'}`}>
      <header style={styles.header}>
        <div>
          <h3 style={styles.title}>Revision history</h3>
          <p style={styles.muted}>
            {blockKey ? `Block ${blockKey}` : 'Select a block to inspect revisions.'}
          </p>
        </div>
        {typeof onClose === 'function' ? (
          <button type="button" style={styles.closeButton} onClick={onClose}>
            Close
          </button>
        ) : null}
      </header>

      {revisions.length === 0 ? (
        <p style={styles.muted}>No revisions recorded for this block yet.</p>
      ) : (
        <ul style={styles.list}>
          {revisions.map((revision) => {
            const isSelected =
              String(revision.version) === String(selectedVersion);
            const isBusy = String(revision.version) === String(busyVersion);
            return (
              <li
                key={String(revision.version)}
                style={isSelected ? { ...styles.card, ...styles.cardSelected } : styles.card}
              >
                <div style={styles.meta}>
                  <p style={styles.version}>Version {revision.version}</p>
                  <span style={styles.muted}>
                    {formatTimestamp(revision.publishedAt)} · {describeActor(revision.actor)}
                  </span>
                </div>
                <div style={styles.actions}>
                  <button
                    type="button"
                    style={styles.button}
                    onClick={() => setSelectedVersion(revision.version)}
                    aria-pressed={isSelected}
                  >
                    Preview diff
                  </button>
                  <button
                    type="button"
                    style={styles.primaryButton}
                    onClick={() => handleRestore(revision)}
                    disabled={busy || !blockKey}
                  >
                    {isBusy ? 'Restoring…' : 'Restore to draft'}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {selectedRevision ? (
        <section aria-label="Revision diff preview">
          <p style={styles.muted}>
            Diff preview against current draft · version {selectedRevision.version}
          </p>
          <div style={styles.preview}>
            <div
              aria-label="Selected revision preview"
              dangerouslySetInnerHTML={{
                __html: selectedHtml || '<p>This revision is empty.</p>',
              }}
            />
          </div>
          <p style={styles.muted}>Source diff</p>
          <div style={styles.diff}>
            {diff.map((change, index) => {
              if (change.type === 'added') {
                return (
                  <ins key={index} style={styles.diffAdded}>
                    {change.value}
                  </ins>
                );
              }
              if (change.type === 'removed') {
                return (
                  <del key={index} style={styles.diffRemoved}>
                    {change.value}
                  </del>
                );
              }
              return <span key={index}>{change.value}</span>;
            })}
          </div>
        </section>
      ) : null}

      {status.text ? (
        <p
          style={status.kind === 'error' ? styles.error : styles.status}
          role={status.kind === 'error' ? 'alert' : 'status'}
        >
          {status.text}
        </p>
      ) : null}
    </aside>
  );
}

export default RevisionDrawer;
