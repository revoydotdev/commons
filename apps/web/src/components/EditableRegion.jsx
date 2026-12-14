import { useEffect, useState } from 'react';

const DEFAULT_ACTOR = 'web-portal';

function blockUrl(blockKey, action) {
  return `/api/cms/blocks/${encodeURIComponent(blockKey)}/${action}`;
}

/**
 * In-place CMS block editor: renders published HTML, edits source text,
 * saves drafts with PUT /api/cms/blocks/:key/draft and publishes the saved
 * draft with POST /api/cms/blocks/:key/publish.
 */
export function EditableRegion({
  blockKey,
  title,
  description,
  initialHtml = '',
  actor = DEFAULT_ACTOR,
}) {
  const [publishedHtml, setPublishedHtml] = useState(initialHtml);
  const [savedDraftHtml, setSavedDraftHtml] = useState(initialHtml);
  const [draftHtml, setDraftHtml] = useState(initialHtml);
  const [editing, setEditing] = useState(false);
  const [phase, setPhase] = useState('idle');
  const [message, setMessage] = useState('');

  useEffect(() => {
    setPublishedHtml(initialHtml);
    setSavedDraftHtml(initialHtml);
    setDraftHtml(initialHtml);
  }, [initialHtml]);

  const busy = phase === 'saving' || phase === 'publishing';
  const hasUnsavedEdits = draftHtml !== savedDraftHtml;

  async function handleSaveDraft() {
    setPhase('saving');
    setMessage('');
    try {
      const response = await fetch(blockUrl(blockKey, 'draft'), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ html: draftHtml, actor }),
      });
      if (!response.ok) {
        throw new Error(`Draft save failed (${response.status})`);
      }
      setSavedDraftHtml(draftHtml);
      setPhase('saved');
      setMessage('Draft saved.');
    } catch (error) {
      setPhase('error');
      setMessage(error instanceof Error ? error.message : 'Draft save failed.');
    }
  }

  async function handlePublish() {
    setPhase('publishing');
    setMessage('');
    try {
      const response = await fetch(blockUrl(blockKey, 'publish'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ actor }),
      });
      if (!response.ok) {
        throw new Error(`Publish failed (${response.status})`);
      }
      setPublishedHtml(savedDraftHtml);
      setDraftHtml(savedDraftHtml);
      setEditing(false);
      setPhase('published');
      setMessage('Published.');
    } catch (error) {
      setPhase('error');
      setMessage(error instanceof Error ? error.message : 'Publish failed.');
    }
  }

  function handleCancel() {
    setDraftHtml(savedDraftHtml);
    setMessage('');
    setPhase('idle');
    setEditing(false);
  }

  return (
    <section
      className="ph-editor"
      style={{ color: 'var(--ph-ink)' }}
      aria-label={`${title ?? blockKey} block`}
    >
      <div className="ph-editor-header">
        <div>
          <h3>{title ?? blockKey}</h3>
          {description ? <p className="ph-muted">{description}</p> : null}
        </div>
        <div className="ph-editor-actions">
          {editing ? (
            <>
              <button
                type="button"
                className="ph-button"
                onClick={handleSaveDraft}
                disabled={busy || !hasUnsavedEdits}
              >
                {phase === 'saving' ? 'Saving…' : 'Save Draft'}
              </button>
              <button
                type="button"
                className="ph-button ph-button--primary"
                onClick={handlePublish}
                disabled={busy || hasUnsavedEdits}
                title={hasUnsavedEdits ? 'Save the draft before publishing.' : undefined}
              >
                {phase === 'publishing' ? 'Publishing…' : 'Publish'}
              </button>
              <button type="button" className="ph-button" onClick={handleCancel} disabled={busy}>
                Cancel
              </button>
            </>
          ) : (
            <button type="button" className="ph-button" onClick={() => setEditing(true)}>
              Edit
            </button>
          )}
        </div>
      </div>

      {editing ? (
        <>
          <label className="ph-muted" htmlFor={`ph-editor-${blockKey}`}>
            Block HTML
          </label>
          <textarea
            id={`ph-editor-${blockKey}`}
            className="ph-textarea"
            value={draftHtml}
            onChange={(event) => {
              setDraftHtml(event.target.value);
              if (phase !== 'idle') {
                setPhase('idle');
                setMessage('');
              }
            }}
            spellCheck="false"
          />
          {hasUnsavedEdits ? (
            <p className="ph-editor-status">Unsaved changes — save the draft before publishing.</p>
          ) : null}
        </>
      ) : (
        <div
          className="ph-editor-preview"
          dangerouslySetInnerHTML={{ __html: publishedHtml || '<p>No content published yet.</p>' }}
        />
      )}

      {message ? (
        <p
          className={`ph-editor-status${phase === 'error' ? ' ph-editor-status--error' : ''}`}
          role={phase === 'error' ? 'alert' : 'status'}
          aria-live="polite"
        >
          {message}
        </p>
      ) : null}
    </section>
  );
}

export default EditableRegion;
