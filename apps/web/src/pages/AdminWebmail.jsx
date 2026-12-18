import { useCallback, useEffect, useState } from 'react';
import ThreadView from '../components/webmail/ThreadView.jsx';
import ComposeModal from '../components/webmail/ComposeModal.jsx';

/*
 * Commons admin shared-mailbox webmail.
 * License: AGPL-3.0-or-later
 * Copyright SL Revoy / Commons contributors
 */

const MAILBOXES = [
  { id: 'shared', label: 'Shared mailbox' },
  { id: 'support', label: 'Support' },
  { id: 'admin', label: 'Admin' },
];

const SIGNATURES = [
  { id: 'none', label: 'No signature', text: '' },
  { id: 'team', label: 'Shared mailbox team', text: '— Shared mailbox team' },
  { id: 'admin', label: 'Commons administration', text: '— Commons administration' },
];

function normalizeInbox(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.threads)) return payload.threads;
  if (Array.isArray(payload?.messages)) return payload.messages;
  if (Array.isArray(payload?.items)) return payload.items;
  if (Array.isArray(payload?.inbox)) return payload.inbox;
  return [];
}

function threadKey(thread, index) {
  return String(thread.id ?? thread.threadId ?? thread.token ?? `${thread.subject ?? 'thread'}-${index}`);
}

export function AdminWebmail() {
  const [mailbox, setMailbox] = useState('shared');
  const [inbox, setInbox] = useState({ loading: true, threads: [], error: '' });
  const [selectedKey, setSelectedKey] = useState(null);
  const [composeOpen, setComposeOpen] = useState(false);
  const [draftNotice, setDraftNotice] = useState('');
  const [reloadTick, setReloadTick] = useState(0);

  const reload = useCallback(() => setReloadTick((tick) => tick + 1), []);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const endpoint = `/api/webmail/inbox?mailbox=${encodeURIComponent(mailbox)}`;

    setInbox((previous) => ({ ...previous, loading: true, error: '' }));
    (async () => {
      try {
        const response = await fetch(endpoint, {
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new Error(`Inbox request failed (${response.status})`);
        }
        const payload = await response.json();
        if (!cancelled) {
          setInbox({ loading: false, threads: normalizeInbox(payload), error: '' });
        }
      } catch (error) {
        if (!cancelled && error?.name !== 'AbortError') {
          setInbox({
            loading: false,
            threads: [],
            error: error instanceof Error ? error.message : 'Could not load the shared inbox.',
          });
        }
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [mailbox, reloadTick]);

  const selectedThread =
    inbox.threads.find((thread, index) => threadKey(thread, index) === selectedKey) ??
    (selectedKey ? inbox.threads.find((thread) => thread.token === selectedKey) : null) ??
    null;

  return (
    <div className="ph-page ph-webmail-page" style={{ color: 'var(--ph-ink)' }}>
      <header className="ph-page-header">
        <p className="ph-eyebrow">Admin</p>
        <h1>Shared Mailbox</h1>
        <p>Read and reply to shared-mailbox conversations through the reply relay.</p>
      </header>

      <div
        className="ph-toolbar"
        style={{
          alignItems: 'center',
          display: 'flex',
          flexWrap: 'wrap',
          gap: 'var(--ph-space-3)',
          justifyContent: 'space-between',
          marginBottom: 'var(--ph-space-4)',
        }}
      >
        <label
          htmlFor="ph-webmail-mailbox"
          style={{ alignItems: 'center', display: 'flex', gap: 'var(--ph-space-2)' }}
        >
          <span style={{ color: 'var(--ph-ink-muted)' }}>Mailbox</span>
          <select
            id="ph-webmail-mailbox"
            className="ph-select"
            value={mailbox}
            onChange={(event) => {
              setMailbox(event.target.value);
              setSelectedKey(null);
            }}
            style={{
              border: '1px solid var(--ph-border-strong)',
              borderRadius: 'var(--ph-radius-sm)',
              color: 'var(--ph-ink)',
              padding: 'var(--ph-space-1) var(--ph-space-2)',
            }}
          >
            {MAILBOXES.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </label>

        <div style={{ display: 'flex', gap: 'var(--ph-space-2)' }}>
          <button
            type="button"
            className="ph-button"
            onClick={reload}
            style={{
              background: 'var(--ph-surface-raised)',
              border: '1px solid var(--ph-border-strong)',
              borderRadius: 'var(--ph-radius-sm)',
              color: 'var(--ph-ink)',
              padding: 'var(--ph-space-2) var(--ph-space-4)',
            }}
          >
            Refresh
          </button>
          <button
            type="button"
            className="ph-button ph-button-primary"
            onClick={() => setComposeOpen(true)}
            style={{
              background: 'var(--ph-accent)',
              border: 'none',
              borderRadius: 'var(--ph-radius-sm)',
              color: 'var(--ph-accent-ink)',
              padding: 'var(--ph-space-2) var(--ph-space-4)',
            }}
          >
            Compose
          </button>
        </div>
      </div>

      {inbox.error ? (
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
          {inbox.error}
        </p>
      ) : null}
      {draftNotice ? (
        <p role="status" style={{ color: 'var(--ph-badge-ok-ink)' }}>
          {draftNotice}
        </p>
      ) : null}

      <div
        className="ph-webmail-layout"
        style={{
          display: 'grid',
          gap: 'var(--ph-space-4)',
          gridTemplateColumns: 'repeat(auto-fit, minmax(18rem, 1fr))',
        }}
      >
        <section
          className="ph-inbox-list"
          aria-label="Shared inbox"
          style={{
            background: 'var(--ph-surface-raised)',
            border: '1px solid var(--ph-border)',
            borderRadius: 'var(--ph-radius-md)',
            padding: 'var(--ph-space-4)',
          }}
        >
          <h2 style={{ marginTop: 0 }}>Inbox</h2>
          {inbox.loading ? (
            <p style={{ color: 'var(--ph-ink-muted)' }}>Loading conversations…</p>
          ) : null}
          {!inbox.loading && !inbox.error && inbox.threads.length === 0 ? (
            <p style={{ color: 'var(--ph-ink-muted)' }}>No conversations in this mailbox.</p>
          ) : null}
          <ul className="ph-inbox-items" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {inbox.threads.map((thread, index) => {
              const key = threadKey(thread, index);
              const active = key === selectedKey;
              const sender = thread.from ?? thread.sender ?? thread.lastSender ?? '';
              const count = Array.isArray(thread.messages)
                ? thread.messages.length
                : thread.messageCount ?? null;
              return (
                <li key={key}>
                  <button
                    type="button"
                    className="ph-inbox-item"
                    aria-pressed={active}
                    onClick={() => setSelectedKey(key)}
                    style={{
                      background: active ? 'var(--ph-accent-soft)' : 'var(--ph-surface-sunken)',
                      border: `1px solid ${active ? 'var(--ph-accent)' : 'var(--ph-border)'}`,
                      borderRadius: 'var(--ph-radius-sm)',
                      color: 'var(--ph-ink)',
                      cursor: 'pointer',
                      display: 'block',
                      marginBottom: 'var(--ph-space-2)',
                      padding: 'var(--ph-space-3)',
                      textAlign: 'left',
                      width: '100%',
                    }}
                  >
                    <span style={{ display: 'block', fontWeight: 600 }}>
                      {thread.subject || '(no subject)'}
                    </span>
                    <span
                      style={{
                        color: 'var(--ph-ink-muted)',
                        display: 'block',
                        fontSize: '0.8125rem',
                      }}
                    >
                      {sender}
                      {count ? ` · ${count} ${count === 1 ? 'message' : 'messages'}` : ''}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>

        <ThreadView thread={selectedThread} onReplied={reload} />
      </div>

      <ComposeModal
        open={composeOpen}
        mailbox={mailbox}
        signatures={SIGNATURES}
        onClose={() => setComposeOpen(false)}
        onSaved={() => {
          setDraftNotice('Draft saved to the shared mailbox.');
          setComposeOpen(false);
        }}
      />
    </div>
  );
}

export default AdminWebmail;
