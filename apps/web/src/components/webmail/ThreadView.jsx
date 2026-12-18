import { useMemo, useState } from 'react';

/*
 * Commons shared-mailbox thread view.
 * License: AGPL-3.0-or-later
 * Copyright SL Revoy / Commons contributors
 */

const RELAY_PATTERN = /reply\+([A-Za-z0-9._-]+)@/i;

function messagesFor(thread) {
  if (!thread) return [];
  const raw = thread.messages ?? thread.entries ?? thread.items;
  if (Array.isArray(raw)) return raw;
  if (thread.body || thread.subject) return [thread];
  return [];
}

function relayDetails(thread, message) {
  const candidate =
    thread?.relayAddress ??
    thread?.replyAddress ??
    message?.relayAddress ??
    message?.replyAddress ??
    message?.to ??
    message?.recipient ??
    '';
  const match = String(candidate).match(RELAY_PATTERN);
  if (match) {
    return { address: String(candidate), token: match[1] };
  }
  const token = thread?.replyToken ?? thread?.token ?? null;
  return {
    address: token ? `reply+${token}@commons.example.org` : '',
    token,
  };
}

function formatDate(value) {
  if (!value) return '';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return String(value);
  return parsed.toLocaleString();
}

export function ThreadView({ thread, onReplied }) {
  const messages = useMemo(() => messagesFor(thread), [thread]);
  const token =
    thread?.token ??
    thread?.replyToken ??
    messages.map((message) => relayDetails(thread, message).token).find(Boolean) ??
    null;
  const relay = relayDetails(thread, messages[0]);
  const [body, setBody] = useState('');
  const [sending, setSending] = useState(false);
  const [status, setStatus] = useState({ error: '', notice: '' });

  if (!thread) {
    return (
      <section
        className="ph-thread-view ph-thread-empty"
        aria-label="Thread"
        style={{
          background: 'var(--ph-surface-raised)',
          border: '1px solid var(--ph-border)',
          borderRadius: 'var(--ph-radius-md)',
          color: 'var(--ph-ink-muted)',
          padding: 'var(--ph-space-6)',
        }}
      >
        <p style={{ color: 'var(--ph-ink-muted)' }}>
          Select a conversation from the shared inbox to read it.
        </p>
      </section>
    );
  }

  async function handleReply(event) {
    event.preventDefault();
    const trimmed = body.trim();
    if (!trimmed) {
      setStatus({ error: 'Write a reply before sending.', notice: '' });
      return;
    }
    if (!token) {
      setStatus({ error: 'This thread has no reply relay token.', notice: '' });
      return;
    }
    setSending(true);
    setStatus({ error: '', notice: '' });
    try {
      const response = await fetch(
        `/api/webmail/threads/${encodeURIComponent(token)}/reply`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ body: trimmed }),
        },
      );
      if (!response.ok) {
        throw new Error(`Reply failed (${response.status})`);
      }
      setBody('');
      setStatus({ error: '', notice: 'Reply queued for relay.' });
      if (typeof onReplied === 'function') onReplied();
    } catch (error) {
      setStatus({
        error: error instanceof Error ? error.message : 'Could not send the reply.',
        notice: '',
      });
    } finally {
      setSending(false);
    }
  }

  return (
    <section
      className="ph-thread-view"
      aria-label="Thread conversation"
      style={{
        background: 'var(--ph-surface-raised)',
        border: '1px solid var(--ph-border)',
        borderRadius: 'var(--ph-radius-md)',
        color: 'var(--ph-ink)',
        padding: 'var(--ph-space-5)',
      }}
    >
      <header
        className="ph-thread-header"
        style={{
          borderBottom: '1px solid var(--ph-border)',
          marginBottom: 'var(--ph-space-4)',
          paddingBottom: 'var(--ph-space-3)',
        }}
      >
        <h2 style={{ margin: 0 }}>{thread.subject || '(no subject)'}</h2>
        {relay.address ? (
          <p
            className="ph-relay-badge"
            data-relay-token={relay.token ?? ''}
            style={{
              background: 'var(--ph-accent-soft)',
              border: '1px solid var(--ph-border-strong)',
              borderRadius: 'var(--ph-radius-sm)',
              color: 'var(--ph-accent)',
              display: 'inline-block',
              fontFamily: 'var(--ph-font-mono)',
              fontSize: '0.8125rem',
              marginTop: 'var(--ph-space-2)',
              padding: 'var(--ph-space-1) var(--ph-space-2)',
            }}
          >
            reply+{relay.token ?? 'relay'}@{relay.address.split('@')[1] || 'commons.example.org'}
          </p>
        ) : null}
      </header>

      <ol className="ph-thread-messages" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {messages.map((message, index) => {
          const key = message.id ?? message.messageId ?? `${index}`;
          const sender = message.from ?? message.sender ?? 'unknown@example.org';
          return (
            <li
              key={key}
              className="ph-thread-message"
              style={{
                background: 'var(--ph-surface-sunken)',
                borderRadius: 'var(--ph-radius-sm)',
                marginBottom: 'var(--ph-space-3)',
                padding: 'var(--ph-space-3)',
              }}
            >
              <div
                className="ph-thread-message-meta"
                style={{
                  color: 'var(--ph-ink-muted)',
                  display: 'flex',
                  flexWrap: 'wrap',
                  fontSize: '0.875rem',
                  gap: 'var(--ph-space-2)',
                  justifyContent: 'space-between',
                }}
              >
                <span style={{ color: 'var(--ph-ink)', fontWeight: 600 }}>{sender}</span>
                <time dateTime={message.createdAt ?? undefined}>{formatDate(message.createdAt)}</time>
              </div>
              <p
                className="ph-thread-message-body"
                style={{
                  color: 'var(--ph-ink)',
                  marginBottom: 0,
                  marginTop: 'var(--ph-space-2)',
                  whiteSpace: 'pre-wrap',
                }}
              >
                {message.body ?? message.text ?? ''}
              </p>
            </li>
          );
        })}
      </ol>

      <form
        className="ph-reply-form"
        onSubmit={handleReply}
        style={{
          borderTop: '1px solid var(--ph-border)',
          marginTop: 'var(--ph-space-4)',
          paddingTop: 'var(--ph-space-3)',
        }}
      >
        <label
          htmlFor="ph-reply-body"
          style={{ display: 'block', fontWeight: 600, marginBottom: 'var(--ph-space-2)' }}
        >
          Reply via relay
        </label>
        <textarea
          id="ph-reply-body"
          className="ph-textarea"
          rows={4}
          value={body}
          onChange={(event) => setBody(event.target.value)}
          placeholder="Write your reply…"
          disabled={sending}
          style={{
            border: '1px solid var(--ph-border-strong)',
            borderRadius: 'var(--ph-radius-sm)',
            color: 'var(--ph-ink)',
            fontFamily: 'var(--ph-font-sans)',
            padding: 'var(--ph-space-2)',
            width: '100%',
          }}
        />
        {status.error ? (
          <p role="alert" style={{ color: 'var(--ph-danger)', margin: 'var(--ph-space-2) 0' }}>
            {status.error}
          </p>
        ) : null}
        {status.notice ? (
          <p role="status" style={{ color: 'var(--ph-badge-ok-ink)', margin: 'var(--ph-space-2) 0' }}>
            {status.notice}
          </p>
        ) : null}
        <button
          type="submit"
          className="ph-button"
          disabled={sending || !token}
          style={{
            background: 'var(--ph-accent)',
            borderRadius: 'var(--ph-radius-sm)',
            color: 'var(--ph-accent-ink)',
            padding: 'var(--ph-space-2) var(--ph-space-4)',
          }}
        >
          {sending ? 'Sending…' : 'Send reply'}
        </button>
      </form>
    </section>
  );
}

export default ThreadView;
