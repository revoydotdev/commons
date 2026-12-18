# Commons Nextcloud office sidecars

<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- Copyright SL Revoy / Commons contributors -->

Optional container/systemd templates for Nextcloud document editing and push
notifications. Both units are templates: render them with the deployment
environment so `${ORG_DOMAIN}` (and `${COMMONS_HOST}` in the notification
comment) match your Commons host before installing.

## Files

| File | Purpose |
| --- | --- |
| `collabora.service` | Collabora Online Development Edition container on host networking. |
| `notify_push.service` | Nextcloud `notify_push` daemon for push notifications. |
| `README.md` | This guide. |

## Collabora Online (Nextcloud Office)

`collabora.service` runs `collabora/code` with `--network host` and allows the
Nextcloud origin in `aliasgroup1`:

```text
https://${ORG_DOMAIN}:443
```

TLS is terminated by the reverse proxy; Collabora itself listens on loopback.
Pin the `collabora/code` image tag after testing it with your Nextcloud
version, and keep the reverse-proxy route for `/collabora` pointed at the
container.

```bash
sed "s/\${ORG_DOMAIN}/cloud.example.org/g" collabora.service |
  sudo tee /etc/systemd/system/collabora.service >/dev/null
sudo systemctl daemon-reload
sudo systemctl enable --now collabora.service
```

In Nextcloud, install and configure the `richdocuments` (Nextcloud Office) app
with the Collabora server URL matching the reverse-proxied `/collabora`
endpoint. If the proxy uses a custom `extra_params` host setting, adjust the
`-e "extra_params=..."` line in the unit.

## notify_push

`notify_push.service` runs the `notify_push` binary from the Nextcloud app
directory and reads `/var/www/nextcloud/config/config.php`. Adjust the binary
architecture path (`bin/x86_64/notify_push`) and `User`/`Group` for the host if
Nextcloud runs under a different account or architecture.

```bash
sed "s/\${ORG_DOMAIN}/cloud.example.org/g" notify_push.service |
  sudo tee /etc/systemd/system/notify_push.service >/dev/null
sudo systemctl daemon-reload
systemctl enable --now notify_push.service
```

Configure the reverse proxy so `https://${COMMONS_HOST}/push` forwards to
`http://127.0.0.1:7867` (including websocket upgrade headers), then enable
the app and register the endpoint:

```bash
sudo -u www-data php /var/www/nextcloud/occ app:enable notify_push
sudo -u www-data php /var/www/nextcloud/occ notify_push:setup https://${ORG_DOMAIN}
```

Check the service and endpoint:

```bash
systemctl status notify_push.service
curl -s http://127.0.0.1:7867/health
```

No credentials, certificates or keys belong in this directory; keep them in
root-owned files under `/etc/commons` or in your secret store.
