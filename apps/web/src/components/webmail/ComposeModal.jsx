import { useEffect, useState } from 'react';

/*
 * Commons compose / draft modal for shared mailboxes.
 * License: AGPL-3.0-or-later
 * Copyright SL Revoy / Commons contributors
 */

const DEFAULT_SIGNATURES = [
  { id: 'none', label: 'No signature', text: '' },
];

function signaturesFor(signatures) {
  const list = Array.isArray(signatures) && signatures.length > 0 ? signatures : DEFAULT_SIGNATURES;
  return list.map((signature, index) =>
    typeof signature === 'string'
      ? { id: `signature-${index}`, label: signature, text: signature }
      : {
          id: String(signature.id ?? signature.key ?? `signature-${index}`),
          label: signature.label ?? signature.name ?? signature.id ?? `Signature ${index + 1}`,
          text: signature.text ?? signature.body ?? '',
        },
  );
}

export function ComposeModal({
  open,
  onClose,
  onSaved,
  signatures = DEFAULT_SIGNATURES,
  mailbox = 'shared',
  initialDraft = null,
}) {
  const options = signaturesFor(signatures);
  const [to, setTo] = useState('');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [signatureId, setSignatureId] = useState(options[0]?.id ?? 'none');
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState({ error: '', notice: '' });

  useEffect(() => {
    if (!open) return;
    setTo(initialDraft?.to ?? '');
    setSubject(initialDraft?.subject ?? '');
    setBody(initialDraft?.body ?? '');
    setSignatureId(initialDraft?.signatureId ?? options[0]?.id ?? 'none');
    setStatus({ error: '', notice: '' });
  }, [open, initialDraft]);

  if (!open) return null;

  async function handleSave(event) {
    event.preventDefault();
    if (!subject.trim() && !body.trim()) {
      setStatus({ error: 'Add a subject or message body before saving.', notice: '' });
      return;
    }
    const signature = options.find((option) => option.id === signatureId) ?? null;
    setSaving(true);
    setStatus({ error: '', notice: '' });
    try {
      const response = await fetch('/api/webmail/drafts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          mailbox,
          to: to.trim(),
          subject: subject.trim(),
          body,
          signatureId: signature?.id ?? 'none',
          signature: signature?.text ?? '',
        }),
      });
      if (!response.ok) {
        throw new Error(`Draft save failed (${response.status})`);
      }
      const payload = await response.json().catch(() => null);
      setStatus({ error: '', notice: 'Draft saved.' });
      if (typeof onSaved === 'function') onSaved(payload);
    } catch (error) {
      setStatus({
        error: error instanceof Error ? error.message : 'Could not save the draft.',
        notice: '',
      });
    } finally {
      setSaving(false);
    }
  }

  const overlayStyle = {
    alignItems: 'center',
    background: 'rgba(29, 39, 51, 0.45)',
    display: 'flex',
    inset: 0,
    justifyContent: 'center',
    position: 'fixed',
    zIndex: 40,
  };
  const dialogStyle = {
    background: 'var(--ph-surface-raised)',
    border: '1px solid var(--ph-border)',
    borderRadius: 'var(--ph-radius-lg)',
    boxShadow: 'var(--ph-shadow-sm)',
    color: 'var(--ph-ink)',
    maxWidth: '38rem',
    padding: 'var(--ph-space-5)',
    width: 'calc(100% - 2rem)',
  };
  const fieldStyle = {
    border: '1px solid var(--ph-border-strong)',
    borderRadius: 'var(--ph-radius-sm)',
    color: 'var(--ph-ink)',
    fontFamily: 'var(--ph-font-sans)',
    padding: 'var(--ph-space-2)',
    width: '100%',
  };

  return (
    <div
      className="ph-modal-overlay"
      role="presentation"
      style={overlayStyle}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && typeof onClose === 'function') onClose();
      }}
    >
      <div
        className="ph-modal ph-compose-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ph-compose-title"
        style={dialogStyle}
      >
        <header
          style={{
            alignItems: 'center',
            borderBottom: '1px solid var(--ph-border)',
            display: 'flex',
            justifyContent: 'space-between',
            marginBottom: 'var(--ph-space-4)',
            paddingBottom: 'var(--ph-space-3)',
          }}
        >
          <h2 id="ph-compose-title" style={{ margin: 0 }}>
            New message
          </h2>
          <button
            type="button"
            className="ph-button ph-button-ghost"
            onClick={onClose}
            style={{
              background: 'transparent',
              border: '1px solid var(--ph-border)',
              borderRadius: 'var(--ph-radius-sm)',
              color: 'var(--ph-ink-muted)',
              padding: 'var(--ph-space-1) var(--ph-space-2)',
            }}
          >
            Close
          </button>
        </header>

        <form className="ph-compose-form" onSubmit={handleSave}>
          <label htmlFor="ph-compose-to" style={{ display: 'block', marginBottom: 'var(--ph-space-3)' }}>
            <span style={{ display: 'block', fontWeight: 600, marginBottom: 'var(--ph-space-1)' }}>
              To
            </span>
            <input
              id="ph-compose-to"
              type="email"
              value={to}
              onChange={(event) => setTo(event.target.value)}
              placeholder="recipient@example.org"
              style={fieldStyle}
            />
          </label>

          <label
            htmlFor="ph-compose-subject"
            style={{ display: 'block', marginBottom: 'var(--ph-space-3)' }}
          >
            <span style={{ display: 'block', fontWeight: 600, marginBottom: 'var(--ph-space-1)' }}>
              Subject
            </span>
            <input
              id="ph-compose-subject"
              type="text"
              value={subject}
              onChange={(event) => setSubject(event.target.value)}
              placeholder="Subject"
              style={fieldStyle}
            />
          </label>

          <label htmlFor="ph-compose-body" style={{ display: 'block', marginBottom: 'var(--ph-space-3)' }}>
            <span style={{ display: 'block', fontWeight: 600, marginBottom: 'var(--ph-space-1)' }}>
              Message
            </span>
            <textarea
              id="ph-compose-body"
              rows={8}
              value={body}
              onChange={(event) => setBody(event.target.value)}
              placeholder="Write your message…"
              style={fieldStyle}
            />
          </label>

          <label
            htmlFor="ph-compose-signature"
            style={{ display: 'block', marginBottom: 'var(--ph-space-3)' }}
          >
            <span style={{ display: 'block', fontWeight: 600, marginBottom: 'var(--ph-space-1)' }}>
              Signature
            </span>
            <select
              id="ph-compose-signature"
              className="ph-select"
              value={signatureId}
              onChange={(event) => setSignatureId(event.target.value)}
              style={fieldStyle}
            >
              {options.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>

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

          <footer
            style={{
              display: 'flex',
              gap: 'var(--ph-space-2)',
              justifyContent: 'flex-end',
              marginTop: 'var(--ph-space-4)',
            }}
          >
            <button
              type="button"
              className="ph-button"
              onClick={onClose}
              style={{
                background: 'var(--ph-surface-sunken)',
                border: '1px solid var(--ph-border)',
                borderRadius: 'var(--ph-radius-sm)',
                color: 'var(--ph-ink)',
                padding: 'var(--ph-space-2) var(--ph-space-4)',
              }}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="ph-button ph-button-primary"
              disabled={saving}
              style={{
                background: 'var(--ph-accent)',
                borderRadius: 'var(--ph-radius-sm)',
                color: 'var(--ph-accent-ink)',
                padding: 'var(--ph-space-2) var(--ph-space-4)',
              }}
            >
              {saving ? 'Saving…' : 'Save draft'}
            </button>
          </footer>
        </form>
      </div>
    </div>
  );
}

export default ComposeModal;
