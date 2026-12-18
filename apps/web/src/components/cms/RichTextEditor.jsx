// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright SL Revoy / Commons contributors

import { useEffect, useMemo, useRef, useState } from 'react';
import { sanitizeHtml } from './sanitizeHtml.mjs';

const DEFAULT_ACTOR = 'web-portal';

const TOOLBAR_ITEMS = [
  { id: 'bold', label: 'B', title: 'Bold', command: 'bold' },
  { id: 'italic', label: 'I', title: 'Italic', command: 'italic' },
  { id: 'h2', label: 'H2', title: 'Heading 2', command: 'h2' },
  { id: 'h3', label: 'H3', title: 'Heading 3', command: 'h3' },
  { id: 'paragraph', label: 'P', title: 'Paragraph', command: 'paragraph' },
  { id: 'bulletList', label: '•', title: 'Bulleted list', command: 'bulletList' },
  { id: 'orderedList', label: '1.', title: 'Numbered list', command: 'orderedList' },
  { id: 'blockquote', label: '❝', title: 'Quote', command: 'blockquote' },
  { id: 'code', label: '</>', title: 'Code', command: 'code' },
  { id: 'link', label: 'Link', title: 'Insert link', command: 'link' },
];

function blockUrl(blockKey, action) {
  return `/api/cms/blocks/${encodeURIComponent(blockKey)}/${action}`;
}

const styles = {
  root: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--ph-space-3)',
    padding: 'var(--ph-space-4)',
    background: 'var(--ph-surface-raised)',
    border: '1px solid var(--ph-border)',
    borderRadius: 'var(--ph-radius-md)',
    color: 'var(--ph-ink)',
    fontFamily: 'var(--ph-font-sans)',
  },
  header: {
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 'var(--ph-space-3)',
    flexWrap: 'wrap',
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
  toolbar: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: 'var(--ph-space-2)',
    padding: 'var(--ph-space-2)',
    background: 'var(--ph-surface-sunken)',
    border: '1px solid var(--ph-border)',
    borderRadius: 'var(--ph-radius-sm)',
  },
  toolButton: {
    minWidth: '2rem',
    padding: 'var(--ph-space-1) var(--ph-space-2)',
    background: 'var(--ph-surface-raised)',
    color: 'var(--ph-ink)',
    border: '1px solid var(--ph-border-strong)',
    borderRadius: 'var(--ph-radius-sm)',
    fontFamily: 'var(--ph-font-sans)',
    fontSize: '0.8125rem',
    cursor: 'pointer',
  },
  surface: {
    minHeight: '8rem',
    padding: 'var(--ph-space-3)',
    background: 'var(--ph-surface)',
    color: 'var(--ph-ink)',
    border: '1px solid var(--ph-border)',
    borderRadius: 'var(--ph-radius-sm)',
    lineHeight: 1.6,
    outlineColor: 'var(--ph-focus-ring)',
  },
  preview: {
    padding: 'var(--ph-space-3)',
    background: 'var(--ph-surface-raised)',
    border: '1px dashed var(--ph-border-strong)',
    borderRadius: 'var(--ph-radius-sm)',
    lineHeight: 1.6,
  },
  actions: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: 'var(--ph-space-2)',
    alignItems: 'center',
  },
  button: {
    padding: 'var(--ph-space-2) var(--ph-space-4)',
    background: 'var(--ph-surface-raised)',
    color: 'var(--ph-ink)',
    border: '1px solid var(--ph-border-strong)',
    borderRadius: 'var(--ph-radius-sm)',
    fontFamily: 'var(--ph-font-sans)',
    cursor: 'pointer',
  },
  primaryButton: {
    padding: 'var(--ph-space-2) var(--ph-space-4)',
    background: 'var(--ph-accent)',
    color: 'var(--ph-accent-ink)',
    border: '1px solid var(--ph-accent)',
    borderRadius: 'var(--ph-radius-sm)',
    fontFamily: 'var(--ph-font-sans)',
    cursor: 'pointer',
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

/**
 * TipTap-compatible in-place CMS rich text editor.
 *
 * Works standalone on a contentEditable surface, and also accepts an optional
 * TipTap `editor` instance: toolbar actions then map onto `editor.chain()`
 * commands and updates are read from `editor.getHTML()`. HTML is always
 * sanitized before preview, draft save, and persistence.
 */
export function RichTextEditor({
  blockKey,
  title,
  description,
  initialHtml = '',
  actor = DEFAULT_ACTOR,
  editor = null,
  hideEditableSurface = false,
  onSaveDraft,
  onPublish,
  onShowRevisions,
}) {
  const cleanInitial = useMemo(() => sanitizeHtml(initialHtml), [initialHtml]);
  const [html, setHtml] = useState(cleanInitial);
  const [savedDraftHtml, setSavedDraftHtml] = useState(cleanInitial);
  const [publishedHtml, setPublishedHtml] = useState(cleanInitial);
  const [phase, setPhase] = useState('idle');
  const [message, setMessage] = useState('');
  const surfaceRef = useRef(null);

  useEffect(() => {
    setHtml(cleanInitial);
    setSavedDraftHtml(cleanInitial);
    setPublishedHtml(cleanInitial);
    setPhase('idle');
    setMessage('');
    if (surfaceRef.current && surfaceRef.current.innerHTML !== cleanInitial) {
      surfaceRef.current.innerHTML = cleanInitial;
    }
  }, [cleanInitial, blockKey]);

  useEffect(() => {
    if (!editor || typeof editor.on !== 'function') return undefined;
    const handleUpdate = () => {
      const next = editor.getHTML ? sanitizeHtml(editor.getHTML()) : '';
      setHtml(next);
      setPhase('idle');
      setMessage('');
    };
    editor.on('update', handleUpdate);
    return () => {
      if (typeof editor.off === 'function') editor.off('update', handleUpdate);
    };
  }, [editor]);

  const previewHtml = useMemo(() => sanitizeHtml(html), [html]);
  const busy = phase === 'saving' || phase === 'publishing';
  const hasUnsavedEdits = html !== savedDraftHtml;

  function currentSourceHtml() {
    if (editor && typeof editor.getHTML === 'function') {
      return sanitizeHtml(editor.getHTML());
    }
    if (surfaceRef.current) {
      return sanitizeHtml(surfaceRef.current.innerHTML);
    }
    return sanitizeHtml(html);
  }

  function syncFromSurface() {
    if (!surfaceRef.current) return;
    setHtml(sanitizeHtml(surfaceRef.current.innerHTML));
    if (phase !== 'idle') {
      setPhase('idle');
      setMessage('');
    }
  }

  function runFormat(command) {
    if (editor && typeof editor.chain === 'function') {
      const chain = editor.chain().focus();
      const invoke = (method, ...args) => {
        if (!chain || typeof chain[method] !== 'function') return;
        chain[method](...args);
      };
      if (command === 'bold') invoke('toggleBold');
      else if (command === 'italic') invoke('toggleItalic');
      else if (command === 'h2') invoke('toggleHeading', { level: 2 });
      else if (command === 'h3') invoke('toggleHeading', { level: 3 });
      else if (command === 'paragraph') invoke('setParagraph');
      else if (command === 'bulletList') invoke('toggleBulletList');
      else if (command === 'orderedList') invoke('toggleOrderedList');
      else if (command === 'blockquote') invoke('toggleBlockquote');
      else if (command === 'code') invoke('toggleCode');
      else if (command === 'link') {
        const href = typeof window !== 'undefined' ? window.prompt('Link URL') : null;
        if (href) invoke('setLink', { href });
      }
      if (typeof chain.run === 'function') chain.run();
      setPhase('idle');
      setMessage('');
      return;
    }

    if (typeof document === 'undefined' || !surfaceRef.current) return;
    surfaceRef.current.focus();
    if (command === 'bold') document.execCommand('bold');
    else if (command === 'italic') document.execCommand('italic');
    else if (command === 'h2') document.execCommand('formatBlock', false, 'h2');
    else if (command === 'h3') document.execCommand('formatBlock', false, 'h3');
    else if (command === 'paragraph') document.execCommand('formatBlock', false, 'p');
    else if (command === 'bulletList') document.execCommand('insertUnorderedList');
    else if (command === 'orderedList') document.execCommand('insertOrderedList');
    else if (command === 'blockquote') document.execCommand('formatBlock', false, 'blockquote');
    else if (command === 'code') document.execCommand('formatBlock', false, 'code');
    else if (command === 'link') {
      const href = window.prompt('Link URL');
      if (href) document.execCommand('createLink', false, href);
    }
    syncFromSurface();
  }

  function handleInput(event) {
    setHtml(sanitizeHtml(event.currentTarget.innerHTML));
    if (phase !== 'idle') {
      setPhase('idle');
      setMessage('');
    }
  }

  function handlePaste(event) {
    // Paste as plain text; never trust pasted markup into the editing surface.
    event.preventDefault();
    const text = event.clipboardData ? event.clipboardData.getData('text/plain') : '';
    if (typeof document !== 'undefined' && text) {
      document.execCommand('insertText', false, text);
    }
    syncFromSurface();
  }

  function handleBlur() {
    if (!surfaceRef.current) return;
    const clean = sanitizeHtml(surfaceRef.current.innerHTML);
    if (surfaceRef.current.innerHTML !== clean) {
      surfaceRef.current.innerHTML = clean;
    }
    setHtml(clean);
  }

  async function handleSaveDraft() {
    if (busy) return;
    setPhase('saving');
    setMessage('');
    const htmlToSave = sanitizeHtml(currentSourceHtml());
    try {
      const response = await fetch(blockUrl(blockKey, 'draft'), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ html: htmlToSave, actor }),
      });
      if (!response.ok) {
        throw new Error(`Draft save failed (${response.status})`);
      }
      setHtml(htmlToSave);
      setSavedDraftHtml(htmlToSave);
      setPhase('saved');
      setMessage('Draft saved.');
      if (typeof onSaveDraft === 'function') onSaveDraft(htmlToSave);
    } catch (error) {
      setPhase('error');
      setMessage(error instanceof Error ? error.message : 'Draft save failed.');
    }
  }

  async function handlePublish() {
    if (busy) return;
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
      setHtml(savedDraftHtml);
      setPhase('published');
      setMessage('Published.');
      if (typeof onPublish === 'function') onPublish(savedDraftHtml);
    } catch (error) {
      setPhase('error');
      setMessage(error instanceof Error ? error.message : 'Publish failed.');
    }
  }

  return (
    <section style={styles.root} aria-label={`${title ?? blockKey} rich text editor`}>
      <header style={styles.header}>
        <div>
          <h3 style={styles.title}>{title ?? blockKey}</h3>
          {description ? <p style={styles.muted}>{description}</p> : null}
        </div>
        {typeof onShowRevisions === 'function' ? (
          <button type="button" style={styles.button} onClick={onShowRevisions}>
            Revision history
          </button>
        ) : null}
      </header>

      <div style={styles.toolbar} role="toolbar" aria-label="Formatting">
        {TOOLBAR_ITEMS.map((item) => (
          <button
            key={item.id}
            type="button"
            style={styles.toolButton}
            title={item.title}
            aria-label={item.title}
            disabled={busy}
            onClick={() => runFormat(item.command)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {!hideEditableSurface && !editor ? (
        <div
          ref={surfaceRef}
          style={styles.surface}
          contentEditable={!busy}
          suppressContentEditableWarning
          role="textbox"
          aria-multiline="true"
          aria-label={`${title ?? blockKey} content`}
          onInput={handleInput}
          onPaste={handlePaste}
          onBlur={handleBlur}
        />
      ) : null}

      <div>
        <p style={styles.muted}>Sanitized preview</p>
        <div
          style={styles.preview}
          aria-label="Sanitized preview"
          data-published={publishedHtml === savedDraftHtml ? 'true' : 'false'}
          dangerouslySetInnerHTML={{
            __html: previewHtml || '<p>No content yet.</p>',
          }}
        />
      </div>

      <div style={styles.actions}>
        <button
          type="button"
          style={styles.button}
          onClick={handleSaveDraft}
          disabled={busy || !hasUnsavedEdits}
        >
          {phase === 'saving' ? 'Saving…' : 'Save Draft'}
        </button>
        <button
          type="button"
          style={styles.primaryButton}
          onClick={handlePublish}
          disabled={busy || hasUnsavedEdits}
          title={hasUnsavedEdits ? 'Save the draft before publishing.' : undefined}
        >
          {phase === 'publishing' ? 'Publishing…' : 'Publish'}
        </button>
        {phase === 'error' ? (
          <p style={styles.error} role="alert">
            {message}
          </p>
        ) : message ? (
          <p style={styles.status} role="status">
            {message}
          </p>
        ) : null}
      </div>
    </section>
  );
}

export default RichTextEditor;
