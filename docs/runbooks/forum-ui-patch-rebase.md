# Forum UI patch no longer applies

<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- Copyright SL Revoy / Commons contributors -->

Use when `plugins/forum/ui/build.sh` fails with `error: patch failed` after the
lemmy-ui tag was bumped. Nothing is broken in production: the running image is
unchanged until you deploy a new one.

1. Note which patch failed (`applied <name>` lines stop at the one before).
2. Clone the new tag with submodules into a scratch directory and apply the
   patches that did apply, in name order, with `git apply`.
3. For the failing patch, `git apply --reject` and fix each `.rej` hunk by
   hand against the new source. Hunks in `navbar.tsx`, `post-form.tsx`,
   `create-post-community.tsx`, `sort-select.tsx` and `home.tsx` change most
   often.
4. Regenerate the patch with `git diff` against the clean tag and replace the
   file in `plugins/forum/ui/`. Keep the numbering and name order.
5. For `community-composer.patch`, regenerate `pnpm-lock.yaml` with the
   upstream pnpm version, then check the tiptap versions are still exact-pinned.
6. `./build.sh --check`, then build the image, then
   `plugins/forum/test/up.sh && plugins/forum/test/smoke.sh`.
7. `forum-terms.py` exits non-zero if an added key now clashes with an upstream
   key, or fewer than 30 strings carry the forum noun. Rename the added key in
   the script and in every patch that uses it.
8. Deploy only after the smoke test passes. If the new tag cannot be patched
   in reasonable time, stay on the old tag and server version: they are pinned
   together.
