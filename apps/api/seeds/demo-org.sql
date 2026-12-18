-- Demo organization seed for Commons (fictional organization: Open Civic Research Network)
-- License: AGPL-3.0-or-later

INSERT INTO site_pages (slug, title, published)
VALUES ('home', 'Open Civic Research Network', TRUE)
ON CONFLICT (slug) DO NOTHING;

INSERT INTO site_content_blocks (key, page_slug, live_html, draft_html, updated_by)
VALUES
  (
    'home.hero',
    'home',
    '<h1>Open Civic Research Network</h1><p>Self-hosted member portal and collaboration workspace powered by Commons.</p>',
    '<h1>Open Civic Research Network</h1><p>Self-hosted member portal and collaboration workspace powered by Commons.</p>',
    'admin@example.org'
  ),
  (
    'home.about',
    'home',
    '<p>This demo deployment illustrates Commons''s in-place CMS, federated SSO, and plugin architecture.</p>',
    '<p>This demo deployment illustrates Commons''s in-place CMS, federated SSO, and plugin architecture.</p>',
    'admin@example.org'
  )
ON CONFLICT (key) DO NOTHING;
