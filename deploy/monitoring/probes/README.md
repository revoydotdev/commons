<!--
SPDX-License-Identifier: AGPL-3.0-or-later
Copyright SL Revoy / Commons contributors
-->

# Commons monitoring probes and timers

This directory contains the scrubbed, parameterized Prometheus textfile-collector
probes for a Commons host. The matching systemd service/timer units are in
[`../systemd/`](../systemd/).

The probes write Prometheus exposition files into `TEXTFILE_DIR` (the
`node_exporter` textfile collector directory). Prometheus scrapes those files;
none of the probes exposes an HTTP endpoint of their own.

## Configuration

All scripts and units read `/etc/commons/commons.env` (root-owned, mode 0600).
The core variables are:

```ini
ORG_DOMAIN=example.org
COMMONS_ROOT=/opt/commons
TEXTFILE_DIR=/var/lib/node_exporter/textfile_collector
```

- `ORG_DOMAIN` is the public domain used for default URLs and log names.
- `COMMONS_ROOT` is the release/application tree (the units run probes from
  `${COMMONS_ROOT}/deploy/monitoring/probes/` and companion scripts from
  `${COMMONS_ROOT}/scripts/`).
- `TEXTFILE_DIR` is where the `.prom` files are published.

Optional overrides, with safe defaults:

| Variable | Used by | Default |
|---|---|---|
| `COMMONS_DATABASE_URL` | `check-background-jobs.sh` | `postgresql://commons@localhost:5432/commons?sslmode=disable` |
| `COMMONS_DB_USER`, `COMMONS_DB_HOST`, `COMMONS_DB_PORT`, `COMMONS_DB_NAME` | `check-background-jobs.sh` | `commons`, `localhost`, `5432`, `commons` |
| `NEXTCLOUD_DB`, `NEXTCLOUD_DB_USER` | `check-collective-parity.sh`, `check-talk-calls.sh` | `nextcloud`, `postgres` / `nextcloud` |
| `NGINX_TIMING_LOG` | `nginx-edge-metrics.mjs` | `/var/log/nginx/${ORG_DOMAIN}-timing.json` |
| `EDGE_STATE` | `nginx-edge-metrics.mjs` | `${COMMONS_ROOT}/var/monitoring/nginx-edge-state.json` |
| `COMMONS_BASE_URL` | `check-nocodb-assets.sh` | `https://${ORG_DOMAIN}` |
| `COMMONS_NOCODB_ASSET_COOKIE` | `check-nocodb-assets.sh` | unset |
| `STALWART_CONFIG` | `check-stalwart-queue.sh` | `/etc/stalwart-mail/config.toml` |
| `STALWART_QUEUE_API` | `check-stalwart-queue.sh` | `http://localhost:8443/api/queue/messages?limit=1000&values=1` |
| `COMMONS_NEXTCLOUD_URL` | `checkins-runner.sh` | `https://${ORG_DOMAIN}/cloud` |
| `COMMONS_CHECKINS_CONFIG` | `checkins-runner.sh` | `/etc/commons/checkins/config.sh` |
| `COMMONS_CHECKINS_CREDS` | `checkins-runner.sh` | `/etc/commons/checkins/api-creds` |
| `COMMONS_CHECKINS_STATE_DIR` | `checkins-runner.sh` | `/var/lib/commons/checkins` |
| `COMMONS_CHECKINS_LOG` | `checkins-runner.sh` | `/var/log/commons-checkins.log` |

Do not put real credentials in unit files or probe scripts. The Stalwart queue
probe reads its admin secret directly from Stalwart's `config.toml` into a
mode-0600 temporary curl config. Check-ins read their API credentials from a
mode-0600 file. Synthetic-probe credentials belong in
`/etc/commons/synthetic-probe.env` (copy from `synthetic-probe.env.example`).

## Files

### Probes

| File | Installed/run by | Exported metrics |
|---|---|---|
| `check-background-jobs.sh` | `commons-background-jobs.timer` | `commons_background_jobs`, `commons_background_jobs_dead_letter_recent`, `commons_background_jobs_dead_letter_by_type`, `commons_background_jobs_oldest_pending_seconds`, `commons_background_job_last_success_timestamp_seconds`, `commons_background_jobs_check_timestamp_seconds` |
| `check-collective-parity.sh` | `commons-collective-parity.timer` | `commons_collective_group_parity_missing`, `commons_collective_parity_check_timestamp_seconds` |
| `check-failed-units.sh` | `commons-failed-units.timer` | `commons_systemd_failed_units`, `commons_failed_units_check_timestamp_seconds` |
| `check-nextcloud-release.sh` | `commons-nextcloud-release.timer` | `commons_nextcloud_release_probe_ok`, `commons_nextcloud_pinned`, `commons_nextcloud_installed_major`, `commons_nextcloud_repo_version_known`, `commons_nextcloud_repo_major`, `commons_nextcloud_update_available`, `commons_nextcloud_major_update_available`, `commons_nextcloud_release_check_timestamp_seconds` |
| `nginx-edge-metrics.mjs` | `commons-nginx-edge.timer` | `commons_nginx_responses_total`, `commons_nginx_responses_by_status_total`, `commons_nginx_request_duration_seconds`, `commons_nginx_edge_check_timestamp_seconds`, `commons_nginx_edge_read_ok` |
| `check-nocodb-assets.sh` | `commons-nocodb-asset-check.timer` | `commons_nocodb_dashboard_asset_ok`, `commons_nocodb_dashboard_asset_check_timestamp_seconds` |
| `check-stalwart-queue.sh` | `commons-stalwart-queue.timer` | `commons_stalwart_probe_success`, `commons_stalwart_queue_messages`, `commons_stalwart_queue_oldest_message_age_seconds`, `commons_stalwart_queue_recipients`, `commons_stalwart_queue_max_retry_num`, `commons_stalwart_queue_check_timestamp_seconds` |
| `check-talk-calls.sh` | `commons-talk-calls.timer` | `commons_talk_active_calls`, `commons_talk_calls_probe_timestamp_seconds` |
| `checkins-runner.sh` | `commons-checkins.timer` | none (posts Talk reminders; uses `/etc/commons/checkins/config.sh`) |
| `run-synthetic-probe.sh` | `commons-synthetic-probe.timer` | none directly; atomically publishes `scripts/syntheticProbe.mjs` output as `commons_synthetic.prom` |

The `-1` sentinel on gauge metrics means the probe could not read its source
(database, systemctl, login API, etc.). A failed probe is never rendered as a
healthy zero.

Fixtures for the Stalwart queue parser live in `fixtures/`:

```bash
./check-stalwart-queue.sh --fixture fixtures/queue-empty.json --out /tmp --now 1762347600
./check-stalwart-queue.sh --fixture fixtures/queue-temp-failure.json --out /tmp --now 1762347600
```

### Systemd units

All service/timer units live in [`../systemd/`](../systemd/) and load
`/etc/commons/commons.env`:

- `commons-background-jobs` (5 min)
- `commons-collective-parity` (6 h)
- `commons-failed-units` (10 min)
- `commons-nextcloud-release` (daily)
- `commons-nextcloud-upgrade-guard` (5 min)
- `commons-nginx-edge` (1 min; needs an nginx JSON timing log named
  `${ORG_DOMAIN}-timing.json` by default, or set `NGINX_TIMING_LOG`)
- `commons-nocodb-asset-check` (5 min)
- `commons-stalwart-queue` (5 min)
- `commons-status-poller` (30 s)
- `commons-synthetic-probe` (2 min)
- `commons-talk-calls` (30 s)
- `commons-checkins` (every minute)
- `commons-lemmy-admin-mods` (5 min)
- `commons-image-optimize` (daily)

Some units invoke companion scripts that live in the application tree rather
than in this monitoring directory:

| Unit | Companion script (under `COMMONS_ROOT`) |
|---|---|
| `commons-nextcloud-upgrade-guard.service` | `scripts/nextcloud-finish-upgrade.sh` |
| `commons-status-poller.service` | `scripts/statusPoller.mjs` |
| `commons-synthetic-probe.service` | `scripts/syntheticProbe.mjs` |
| `commons-lemmy-admin-mods.service` | `scripts/sync-admin-mods.py` |
| `commons-image-optimize.service` | `scripts/optimizeSharedImages.mjs` |

## Install

1. Populate `/etc/commons/commons.env` with your `ORG_DOMAIN`, `COMMONS_ROOT`, and
   `TEXTFILE_DIR` and any optional overrides above.
2. Ensure the textfile collector directory exists and is a shared drop-box:
   `node_exporter` (for example user `prometheus`) reads it, while probes may
   run as `http` or as another user. A setgid directory with mode `2775`
   (group `http` or equivalent) works; individual `.prom` files are written
   `0644`.
3. Enable the node_exporter textfile collector and point it at `TEXTFILE_DIR`.
4. Install/copy the probe scripts under
   `${COMMONS_ROOT}/deploy/monitoring/probes/` and the units under
   `/etc/systemd/system/`.
5. For each enabled timer:

   ```bash
   sudo systemctl daemon-reload
   sudo systemctl enable --now commons-<name>.timer
   ```

6. For the check-ins runner, create `/etc/commons/checkins/config.sh` and
   `/etc/commons/checkins/api-creds` (mode 0600), and create writable state/log
   paths matching the unit's `ReadWritePaths`.
7. For the synthetic probe, copy `synthetic-probe.env.example` to
   `/etc/commons/synthetic-probe.env`, replace the example values, and set its
   mode to 0600.

## Conventions

- Every probe writes atomically: a temporary dot-file beside the target is
  written, chmodded `0644`, then renamed over the `.prom` file.
- Probe/metric names use the `commons_` / `commons-` prefix. No production host,
  operator, or credential values belong in this directory.
- Alerts and runbooks are maintained in `deploy/monitoring/alerts.yml` and
  `docs/RUNBOOKS.md`.
