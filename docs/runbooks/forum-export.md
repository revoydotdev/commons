# Export the forum

<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- Copyright SL Revoy / Commons contributors -->

Use to take a copy of everything members wrote, for a backup check, a
migration to another provider, or leaving Lemmy.

## Complete copy (use this to leave)

```bash
sudo -u postgres pg_dump --format=custom lemmy > lemmy-$(date +%F).dump
sudo tar -C /var/lib/lemmy -czf pictrs-$(date +%F).tar.gz pictrs
```

The dump holds accounts (`person`, `local_user`), areas (`community`),
posts, comments, moderators and the moderation log. The pict-rs volume holds
uploaded images. Both files contain member data: store them encrypted.
Restore into an empty database with `pg_restore` before starting Lemmy of the
same version.

## JSON copy through the provider interface

```js
const out = await plugin.forum.exportAll();
// { format, exportedAt, communities[], posts[], comments[] }
```

This is what the configured service account can read, so it can miss content
a moderator account would see. Removed posts and comments are flagged, and
removed comment bodies are null. It does not include accounts, votes or
images. Use it to feed a migration to another `forum/v1` provider.
<!-- FILL: whether removed posts are returned to the service account on the live Lemmy -->

## Per-member export

Lemmy's own "export user data" returns settings, follows, blocks and saved
items. It does not return what the member posted, so do not offer it as a
copy of their contributions.
