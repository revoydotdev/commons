# Asset Provenance Manifest

This file is the authoritative ledger for **fonts, SVG artwork, images, and
binary assets** committed to the Commons repository. It exists so every
redistributed asset has a known origin, a clear license, and enough
attribution for downstream users and distributors.

The repository is at an early scaffold stage. Rows marked **planned** record
required assets whose extraction has not yet landed; the extracting pull
request must update the path and status before merge. No asset may be committed
without a completed row here.

## Legend

- **Status:** `required` means the asset is a project requirement awaiting
  extraction/import; `confirmed` means the exact file and provenance have been
  verified against the upstream source; `generated` means build output excluded
  from version control.
- **License identifiers** use SPDX expressions (`AGPL-3.0-or-later`,
  `OFL-1.1`, etc.).
- **Origin** records the upstream project, release/commit, or "original work
  for Commons"; private URLs and internal sources are forbidden.

## Manifest

| ID | Asset | Path (or planned path) | Type | Origin | License | Attribution / notice | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| A-001 | Nunito font family | Font files bundled by the web/UI package that imports them; record exact paths here at import (proposed root: `packages/portal/assets/fonts/nunito/`) | Font binary (`.woff2`/`.ttf`) | Upstream **Nunito** release, e.g. the public Google Fonts distribution of Nunito | `OFL-1.1` | Retain upstream copyright and license metadata; ship `OFL.txt` alongside; do not sell the font by itself | Required — update paths at import |
| A-002 | Nunito license text | `packages/portal/assets/fonts/nunito/OFL.txt` (or alongside the imported copy) | License text (plain text) | Upstream Nunito distribution | `OFL-1.1` | Verbatim SIL Open Font License 1.1 text; no edits | Required |
| A-003 | ProjectHub app icon | `nextcloud/projecthub/img/app.svg` | SVG | Original ProjectHub artwork | `AGPL-3.0-or-later` | Copyright (C) 2026 SL Revoy and Commons contributors | Required — verify at extraction (Phase 2) |
| A-004 | ProjectHub app icon (dark) | `nextcloud/projecthub/img/app-dark.svg` | SVG | Original ProjectHub artwork | `AGPL-3.0-or-later` | Copyright (C) 2026 SL Revoy and Commons contributors | Required — verify at extraction (Phase 2) |
| A-005 | ProjectHub UI SVG icon set | `nextcloud/projecthub/img/` and its subdirectories | SVG | First-party artwork created for ProjectHub, unless a specific file has its own upstream row | `AGPL-3.0-or-later` for first-party files; upstream license for any third-party file | First-party: SL Revoy and Commons contributors. Third-party files must record their own source, author, and license text here | Required — audit every SVG during Phase 2 extraction |
| A-006 | ProjectHub build chunks | `nextcloud/projecthub/js/chunks/`, `nextcloud/projecthub/css/chunks/` | Generated JS/CSS bundles | Built from ProjectHub source | Follows source-file licenses | Not a source asset; gitignored and must not be committed | Generated — excluded |
| A-007 | Any new font, SVG, image, or binary | The committed path | Font, SVG, image, binary, or archive | Public upstream release/commit, or "original work for Commons" | SPDX identifier matching included license text | Copyright holder and notice requirements; keep license file nearby | Must be added before merge |
| A-008 | Nunito font (Moodle theme copy) | `plugins/learning/infra/theme/commons/fonts/Nunito.woff2` | Font binary (`.woff2`) | Upstream **Nunito** release | `OFL-1.1` | Licence text ships alongside as `OFL.txt` in the same directory | Recorded |
| A-009 | `theme_commons` Moodle theme | `plugins/learning/infra/theme/commons/` | PHP, Mustache, SCSS | Child theme of Moodle's Boost theme; forked layouts and templates | `GPL-3.0-or-later` | Derived from Moodle (Boost), copyright Moodle Pty Ltd and contributors; Commons changes copyright SL Revoy and Commons contributors | Recorded |

For ProjectHub SVGs, the extraction pull request must walk the
`nextcloud/projecthub/img/` tree: confirm each file is first-party or add a
separate row for third-party icons with source URL, release/commit, copyright
holder, and license text. If an icon set is imported from an upstream library,
record that library's attribution and license rather than relying on the
first-party row.

## Rules for adding or changing assets

1. **Row first, then merge.** Add or update a manifest row in the same pull
   request that adds the asset. Include the exact path, type, public origin,
   SPDX license, attribution requirement, and whether the file was modified.
2. **Reproducible origin.** Link to a public upstream release, commit, or
   project page, or state "original work for Commons". Unknown, "found online",
   and private-deployment sources are not acceptable.
3. **License text.** Bundle verbatim license text for every non-AGPL asset
   (for example, `OFL.txt` for Nunito) and update [`NOTICE`](NOTICE) when a
   third-party component requires attribution. Do not add a license that
   conflicts with AGPL-3.0-or-later for code that links with Commons.
4. **Fonts (including Nunito, OFL-1.1).** Preserve copyright notices and the
   license text. Subsetting or format conversion is allowed only as the OFL
   permits; do not rename the font where a Reserved Font Name applies. Never
   sell the font by itself. Do not load fonts from third-party CDNs at runtime;
   serve the recorded local copies.
5. **SVGs and images.** Sanitize SVGs: no scripts, event handlers, remote
   fetches, tracking pixels, or embedded references to private systems.
   Prefer editable source SVG files and record any raster exports separately.
   Third-party marks in images must comply with
   [`TRADEMARKS.md`](TRADEMARKS.md).
6. **Binaries and archives.** Avoid committing compiled binaries or archives.
   If one is required for runtime use, record SHA-256 checksums, upstream
   signatures where available, build/source provenance, and license terms in
   the row and its notes. Generated chunks and build outputs remain gitignored.
7. **Privacy and scrub-gate.** Assets must not contain real member data,
   personal photos, private hostnames, internal screenshots, or embedded
   metadata that leaks private information. Run `npm run scrub:check` and
   review binary metadata before commit.
8. **Review.** Maintainers verify provenance, license compatibility, and this
   manifest during pull-request review. Missing or inaccurate provenance is a
   merge blocker.

## License texts and contacts

- Project license: [`LICENSE`](LICENSE) (`AGPL-3.0-or-later`).
- Nunito upstream license: SIL Open Font License 1.1, as shipped with the
  upstream font files (see [`https://openfontlicense.org`](https://openfontlicense.org)).
- Questions about an asset row: use the public issue tracker or follow
  [`CONTRIBUTING.md`](CONTRIBUTING.md). Do not include private source URLs in
  issues or pull requests.
