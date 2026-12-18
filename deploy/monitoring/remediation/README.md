# Commons alert watcher and remediation units

Scrubbed systemd assets for two optional workflows:

1. **Desktop alert watcher** (`commons-alert-watcher.{sh,service,timer}`) — polls
   Alertmanager over SSH from a workstation and raises `notify-send`
   notifications on firing/resolved transitions for one alert name.
2. **Unattended remediation** (`commons-remediation-webhook.service`,
   `commons-remediation-agent@.service`) — a loopback webhook receiver that
   triggers one bounded agent run per critical alert.

All paths, users, and hosts are placeholders. Replace `example.org` and
`/opt/commons` with your deployment values, and never commit a populated
environment file.

## 1. Desktop alert watcher

Copy the script and units into the user systemd tree:

```sh
install -d ~/.local/bin ~/.config/systemd/user ~/.config/commons
install -m 0755 deploy/monitoring/remediation/commons-alert-watcher.sh \
  ~/.local/bin/commons-alert-watcher.sh
install -m 0644 deploy/monitoring/remediation/commons-alert-watcher.service \
  deploy/monitoring/remediation/commons-alert-watcher.timer \
  ~/.config/systemd/user/
```

Configure the monitoring host in `~/.config/commons/alert-watcher.env` (mode
`0600`):

```dotenv
COMMONS_ALERTMANAGER_SSH_HOST=monitoring.example.org
COMMONS_ALERTMANAGER_SSH_USER=alertwatch
COMMONS_ALERTMANAGER_SSH_PORT=22
# Optional overrides:
# COMMONS_ALERTMANAGER_API_URL=http://127.0.0.1:9093/api/v2/alerts
# COMMONS_WATCH_ALERT=BlackboxProbeFailing
```

The watcher needs `jq` and `libnotify` (`notify-send`) locally, plus
passphrase-less SSH key authentication to the monitoring host, where
Alertmanager must be reachable at the configured API URL. The remote user
only needs permission to run that single `curl` query; the local state file
is stored under `${XDG_RUNTIME_DIR}/commons-alert-watcher/`.

Enable the timer:

```sh
systemctl --user daemon-reload
systemctl --user enable --now commons-alert-watcher.timer
systemctl --user status commons-alert-watcher.timer --no-pager
journalctl --user -u commons-alert-watcher.service -f
```

The timer starts 30s after login, then runs every 60s with up to 5s of
randomised delay. To test a notification locally:

```sh
notify-send -u critical 'Commons test' 'BlackboxProbeFailing'
systemctl --user start commons-alert-watcher.service
```

## 2. Alertmanager routing

Render the Alertmanager template with the webhook URL and on-call address:

```sh
ALERT_WEBHOOK_URL=http://127.0.0.1:5055/alerts \
ALERT_EMAIL=oncall@example.org \
  envsubst '${ALERT_WEBHOOK_URL} ${ALERT_EMAIL}' \
  < deploy/monitoring/alertmanager/alertmanager.yml.tmpl \
  > /etc/alertmanager/alertmanager.yml
```

The default route emails every alert; critical alerts also continue to the
loopback webhook receiver. Edit the SMTP sender and relay in
`deploy/monitoring/alertmanager/alertmanager.yml.tmpl` before rendering.

## 3. Remediation webhook and agent

Create the service account, directories, and environment file:

```sh
sudo useradd --system --home-dir /var/lib/commons-remediation \
  --shell /usr/sbin/nologin commons
sudo install -d -m 0750 -o commons -g commons /var/lib/commons-remediation
sudo install -d -m 0750 -o commons -g commons /var/log/commons-remediation
sudo install -d -m 0750 -o root -g root /etc/commons
sudo install -m 0600 -o root -g root /dev/null /etc/commons/remediation.env
```

Populate `/etc/commons/remediation.env` with secrets and policy knobs, for
example:

```dotenv
# Dry-run during burn-in; switch to 0 only after reviewing transcripts.
REMEDIATION_DRY_RUN=1
# Webhook listener and rate limits.
REMEDIATION_BIND=127.0.0.1:5055
REMEDIATION_MAX_PER_HOUR=3
REMEDIATION_COOLDOWN_SECONDS=900
# Database connection used for the audit trail; use a dedicated role.
DATABASE_URL=postgresql://commons:CHANGE_ME@127.0.0.1:5432/commons
```

Install the units and wrapper:

```sh
install -m 0644 deploy/monitoring/remediation/commons-remediation-webhook.service \
  /etc/systemd/system/commons-remediation-webhook.service
install -m 0644 deploy/monitoring/remediation/commons-remediation-agent@.service \
  /etc/systemd/system/commons-remediation-agent@.service
install -d -m 0755 /usr/local/lib/commons-monitoring
# Install your remediation wrapper, webhook script, and sudoers allowlist
# from the deployment overlay at:
#   /usr/local/lib/commons-monitoring/remediation-agent.sh
#   /opt/commons/scripts/remediationWebhook.mjs
#   /etc/sudoers.d/commons-remediation
sudo systemctl daemon-reload
sudo systemctl enable --now commons-remediation-webhook.service
```

The webhook service is the only long-running process. It binds
`127.0.0.1:5055`, validates the Alertmanager payload, enforces the rate cap
and cooldown, takes a lock, and starts
`commons-remediation-agent@<service>.service`. The agent template is
`Type=oneshot` and must never be enabled directly.

### Safety boundaries

- `User=commons`, not root. Privileged commands are limited to the explicit
  sudoers allowlist in `/etc/sudoers.d/commons-remediation`.
- The agent runs with a 30-minute systemd timeout and an internal 1700s
  timeout so it can record a `run_timeout` audit row before exit.
- Each run writes a stream-json transcript under `/var/log/commons-remediation/`
  and an append-only audit row; the agent cannot mark its own incident
  resolved.
- `REMEDIATION_DRY_RUN=1` must stay set during burn-in and is checked by the
  wrapper before any repair command executes.
- `commons-remediation-agent@.service` intentionally does not order after
  `commons-api.service`, because it must be able to run when the API is down.
  Its `ReadWritePaths=` entries must exist before the first run, or systemd
  fails the unit with `226/NAMESPACE`.

### Verification

```sh
systemctl status commons-remediation-webhook.service --no-pager
journalctl -u commons-remediation-webhook.service -f
# Simulate a firing critical alert after enabling the Alertmanager route:
curl -fsS http://127.0.0.1:5055/healthz
```

License: AGPL-3.0-or-later, copyright SL Revoy / Commons contributors.
