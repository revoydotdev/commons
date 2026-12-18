/**
 * Commons CMS Module — in-place EditableRegion draft -> publish workflow with revision history.
 * @license AGPL-3.0-or-later
 */

const DEFAULT_DEMO_BLOCKS = [
  {
    key: 'home.hero',
    page: 'home',
    liveHtml: '<h1>Open Civic Research Network</h1><p>Self-hosted member portal and collaboration workspace powered by Commons.</p>',
    draftHtml: '<h1>Open Civic Research Network</h1><p>Self-hosted member portal and collaboration workspace powered by Commons.</p>',
    updatedAt: '2026-12-14T00:00:00.000Z',
    updatedBy: 'system',
  },
  {
    key: 'home.about',
    page: 'home',
    liveHtml: '<p>Edit any public text block in place with draft previews, revision history, and zero code deploys.</p>',
    draftHtml: '<p>Edit any public text block in place with draft previews, revision history, and zero code deploys.</p>',
    updatedAt: '2026-12-14T00:00:00.000Z',
    updatedBy: 'system',
  },
];

export function createCmsModule({ commands, initialBlocks = DEFAULT_DEMO_BLOCKS } = {}) {
  const blocks = new Map();
  const revMap = new Map();

  for (const b of initialBlocks) {
    blocks.set(b.key, { ...b });
    revMap.set(b.key, []);
  }

  function listBlocks(page) {
    const all = Array.from(blocks.values());
    if (!page) return all.map((b) => ({ ...b }));
    return all.filter((b) => b.page === page).map((b) => ({ ...b }));
  }

  async function saveDraft(key, html, actor = 'admin@example.org') {
    const k = String(key || '').trim();
    if (!k) throw new Error('CMS block key is required');
    const content = String(html ?? '');

    const run = () => {
      const existing = blocks.get(k) || {
        key: k,
        page: k.split('.')[0] || 'home',
        liveHtml: '',
        draftHtml: '',
        updatedAt: new Date().toISOString(),
        updatedBy: actor,
      };
      const updated = {
        ...existing,
        draftHtml: content,
        updatedAt: new Date().toISOString(),
        updatedBy: actor,
      };
      blocks.set(k, updated);
      if (!revMap.has(k)) revMap.set(k, []);
      return { ...updated };
    };

    if (commands && typeof commands.execute === 'function') {
      return commands.execute(
        {
          idempotencyKey: `cms:draft:${k}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
          type: 'cms.draft.saved',
          actor,
          payload: { key: k },
        },
        run,
      );
    }
    return run();
  }

  async function publish(key, actor = 'admin@example.org') {
    const k = String(key || '').trim();
    const existing = blocks.get(k);
    if (!existing) throw new Error(`CMS block not found: ${k}`);

    const run = () => {
      const now = new Date().toISOString();
      const revs = revMap.get(k) || [];
      revs.push({
        version: revs.length + 1,
        html: existing.liveHtml,
        publishedAt: now,
        actor,
      });
      revMap.set(k, revs);
      const updated = {
        ...existing,
        liveHtml: existing.draftHtml,
        updatedAt: now,
        updatedBy: actor,
      };
      blocks.set(k, updated);
      return { ...updated };
    };

    if (commands && typeof commands.execute === 'function') {
      return commands.execute(
        {
          idempotencyKey: `cms:publish:${k}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
          type: 'cms.block.published',
          actor,
          payload: { key: k },
        },
        run,
      );
    }
    return run();
  }

  function revisions(key) {
    return (revMap.get(String(key || '').trim()) || []).map((r) => ({ ...r }));
  }

  return { listBlocks, saveDraft, publish, revisions };
}
