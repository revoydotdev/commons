# ForumAnonymousGateBroken

**Severity: critical.** This alert does not mean the forum is down. It means the
forum may have stopped being private — that anonymous requests are no longer
being refused, and member posts could be readable by anyone on the internet.

Treat it as a potential content exposure first and an outage second.

## What the probe asserts

`blackbox_forum_gated` requests `https://forum.${ORG_DOMAIN}/`
and `/feeds/all.xml` with no credentials and **requires a 302 to
`https://${ORG_DOMAIN}/login?resume=sso`** (or to
`https://forum.${ORG_DOMAIN}/commons-sso`, which is itself gated).
Anything else — a 200, a 403, a connection failure — fails the probe.

> The portal return destination moved from `/auth?rd=…` into the
> `commons_sso_return` cookie. **Check this regexp before assuming a real
> regression:** a stale assertion on the old URL can alert continuously while
> the gate is intact. A redirect to the portal by *any* path still proves the
> gate; a `200` is the only genuine exposure signal.

`/feeds/all.xml` is probed separately on purpose: RSS is the path most likely to
be left un-gated by a config change, and it serializes whole posts.

## Triage, in order

**1. Is content actually exposed?** This is the only urgent question.

```bash
curl -sS -o /dev/null -w '%{http_code} -> %{redirect_url}\n' \
  https://forum.${ORG_DOMAIN}/
curl -sS https://forum.${ORG_DOMAIN}/api/v3/post/list | head -c 200
```

A `302` to the portal, and `{"error":"instance_is_private"}`, are healthy. A
`200` with real content means **exposure is live** — go straight to step 4.

**2. Is the nginx gate intact?**

```bash
${COMMONS_HOST} "sudo grep -c auth_request /etc/nginx/sites-enabled/forum.${ORG_DOMAIN}.conf"
${COMMONS_HOST} "sudo nginx -t"
```

There should be an `auth_request` in each of the three serving locations
(`/commons-sso`, the backend-paths regex, and `/`). If the file is missing or
truncated, restore it from `docs/infra/nginx/` in the repo and reload.

**3. Are Lemmy's own settings intact?**

```bash
${COMMONS_HOST} "psql 'postgres://lemmy@127.0.0.1:5432/lemmy' -tAc \
  'SELECT private_instance, federation_enabled, registration_mode FROM local_site'"
```

Expected: `t|f|Open`. These are **database** columns, not `config.hjson` keys,
so they do not survive a database rebuild — this is the single most likely cause
of a real regression. They are reasserted on every service start:

```bash
${COMMONS_HOST} "sudo systemctl restart lemmy.service"
${COMMONS_HOST} "sudo journalctl -u lemmy.service --since '5 min ago' | grep apply-site-settings"
```

`apply-site-settings` failing is itself the fix signal: the unit is designed to
fail rather than serve with unknown privacy settings.

**4. If content is genuinely exposed, close it first, diagnose second.**

Stopping the stack is the fastest hard stop, and is preferable to leaving member
content public while investigating:

```bash
${COMMONS_HOST} "sudo systemctl stop lemmy.service"
```

Then work steps 2–3 and restart. Note that `federation_enabled` is only read at
**startup** — flipping it in the database does not retire live ActivityPub
routes, so a change there always needs a restart to take effect.

## Related

- `ForumSSOBridgeDown` — the probe itself stopped reporting, so this check is
  blind. Not an exposure signal on its own, but it means you would not be told.
- ADR-0019 for why the forum is gated at nginx rather than by Lemmy alone.
