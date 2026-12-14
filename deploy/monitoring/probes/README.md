<!--
SPDX-License-Identifier: AGPL-3.0-or-later
Copyright SL Revoy / Plinth contributors
-->

# Plinth monitoring probes and timers

This directory contains the scrubbed, parameterized Prometheus textfile-collector
probes for a Plinth host. The matching systemd service/timer units are in
[`../systemd/`](../systemd/).

The probes write Prometheus exposition files into `TEXTFILE_DIR` (the
`node_exporter` textfile collector directory). Prometheus scrapes those files;
none of the probes exposes an HTTP endpoint of their own.

## Configuration

All scripts and units read `/etc/plinth/plinth.env` (root-owned, mode 0600).
The core variables are:

```ini
ORG_DOMAIN=example.org
PLINTH_ROOT=/opt/plinth
TEXTFILE_DIR=/var/lib/node_exporter/textfile_collector
```

- `ORG_DOMAIN` is the public domain used for default URLs and log names.
- `PLINTH_ROOT` is the release/application tree (the units run probes from
  `${PLINTH_ROOT}/deploy/monitoring/probes/` and companion scripts from
  `${PLINTH_ROOT}/scripts/`).
- `TEXTFILE_DIR` is where the `.prom` files are published.

Optional overrides, with safe defaults:

| Variable | Used by | Default |
|---|---|---|
| `PLINTH_DATABASE_URL` | `check-background-jobs.sh` | `postgresql://plinth@localhost:5432/plinth?sslmode=disable` |
| `PLINTH_DB_USER`, `PLINTH_DB_HOST`, `PLINTH_DB_PORT`, `PLINTH_DB_NAME` | `check-background-jobs.sh` | `plinth`, `localhost`, `5432`, `plinth` |
| `NEXTCLOUD_DB`, `NEXTCLOUD_DB_USER` | `check-collective-parity.sh`, `check-talk-calls.sh` | `nextcloud`, `postgres` / `nextcloud` |
| `NGINX_TIMING_LOG` | `nginx-edge-metrics.mjs` | `/var/log/nginx/${ORG_DOMAIN}-timing.json` |
| `EDGE_STATE` | `nginx-edge-metrics.mjs` | `${PLINTH_ROOT}/var/monitoring/nginx-edge-state.json` |
| `PLINTH_BASE_URL` | `check-nocodb-assets.sh` | `https://${ORG_DOMAIN}` |
| `PLINTH_NOCODB_ASSET_COOKIE` | `check-nocodb-assets.sh` | unset |
| `STALWART_CONFIG` | `check-stalwart-queue.sh` | `/etc/stalwart-mail/config.toml` |
| `STALWART_QUEUE_API` | `check-stalwart-queue.sh` | `http://localhost:8443/api/queue/messages?limit=1000&values=1` |
| `PLINTH_NEXTCLOUD_URL` | `checkins-runner.sh` | `https://${ORG_DOMAIN}/cloud` |
| `PLINTH_CHECKINS_CONFIG` | `checkins-runner.sh` | `/etc/plinth/checkins/config.sh` |
| `PLINTH_CHECKINS_CREDS` | `checkins-runner.sh` | `/etc/plinth/checkins/api-creds` |
| `PLINTH_CHECKINS_STATE_DIR` | `checkins-runner.sh` | `/var/lib/plinth/checkins` |
| `PLINTH_CHECKINS_LOG` | `checkins-runner.sh` | `/var/log/plinth-checkins.log` |

Do not put real credentials in unit files or probe scripts. The Stalwart queue
probe reads its admin secret directly from Stalwart's `config.toml` into a
mode-0600 temporary curl config. Check-ins read their API credentials from a
mode-0600 file. Synthetic-probe credentials belong in
`/etc/plinth/synthetic-probe.env` (copy from `synthetic-probe.env.example`).

## Files

### Probes

| File | Installed/run by | Exported metrics |
|---|---|---|
| `check-background-jobs.sh` | `plinth-background-jobs.timer` | `plinth_background_jobs`, `plinth_background_jobs_dead_letter_recent`, `plinth_background_jobs_dead_letter_by_type`, `plinth_background_jobs_oldest_pending_seconds`, `plinth_background_job_last_success_timestamp_seconds`, `plinth_background_jobs_check_timestamp_seconds` |
| `check-collective-parity.sh` | `plinth-collective-parity.timer` | `plinth_collective_group_parity_missing`, `plinth_collective_parity_check_timestamp_seconds` |
| `check-failed-units.sh` | `plinth-failed-units.timer` | `plinth_systemd_failed_units`, `plinth_failed_units_check_timestamp_seconds` |
| `check-nextcloud-release.sh` | `plinth-nextcloud-release.timer` | `plinth_nextcloud_release_probe_ok`, `plinth_nextcloud_pinned`, `plinth_nextcloud_installed_major`, `plinth_nextcloud_repo_version_known`, `plinth_nextcloud_repo_major`, `plinth_nextcloud_update_available`, `plinth_nextcloud_major_update_available`, `plinth_nextcloud_release_check_timestamp_seconds` |
| `nginx-edge-metrics.mjs` | `plinth-nginx-edge.timer` | `plinth_nginx_responses_total`, `plinth_nginx_responses_by_status_total`, `plinth_nginx_request_duration_seconds`, `plinth_nginx_edge_check_timestamp_seconds`, `plinth_nginx_edge_read_ok` |
| `check-nocodb-assets.sh` | `plinth-nocodb-asset-check.timer` | `plinth_nocodb_dashboard_asset_ok`, `plinth_nocodb_dashboard_asset_check_timestamp_seconds` |
| `check-stalwart-queue.sh` | `plinth-stalwart-queue.timer` | `plinth_stalwart_probe_success`, `plinth_stalwart_queue_messages`, `plinth_stalwart_queue_oldest_message_age_seconds`, `plinth_stalwart_queue_recipients`, `plinth_stalwart_queue_max_retry_num`, `plinth_stalwart_queue_check_timestamp_seconds` |
| `check-talk-calls.sh` | `plinth-talk-calls.timer` | `plinth_talk_active_calls`, `plinth_talk_calls_probe_timestamp_seconds` |
| `checkins-runner.sh` | `plinth-checkins.timer` | none (posts Talk reminders; uses `/etc/plinth/checkins/config.sh`) |
| `run-synthetic-probe.sh` | `plinth-synthetic-probe.timer` | none directly; atomically publishes `scripts/syntheticProbe.mjs` output as `plinth_synthetic.prom` |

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
`/etc/plinth/plinth.env`:

- `plinth-background-jobs` (5 min)
- `plinth-collective-parity` (6 h)
- `plinth-failed-units` (10 min)
- `plinth-nextcloud-release` (daily)
- `plinth-nextcloud-upgrade-guard` (5 min)
- `plinth-nginx-edge` (1 min; needs an nginx JSON timing log named
  `${ORG_DOMAIN}-timing.json` by default, or set `NGINX_TIMING_LOG`)
- `plinth-nocodb-asset-check` (5 min)
- `plinth-stalwart-queue` (5 min)
- `plinth-status-poller` (30 s)
- `plinth-synthetic-probe` (2 min)
- `plinth-talk-calls` (30 s)
- `plinth-checkins` (every minute)
- `plinth-lemmy-admin-mods` (5 min)
- `plinth-image-optimize` (daily)

Some units invoke companion scripts that live in the application tree rather
than in this monitoring directory:

| Unit | Companion script (under `PLINTH_ROOT`) |
|---|---|
| `plinth-nextcloud-upgrade-guard.service` | `scripts/nextcloud-finish-upgrade.sh` |
| `plinth-status-poller.service` | `scripts/statusPoller.mjs` |
| `plinth-synthetic-probe.service` | `scripts/syntheticProbe.mjs` |
| `plinth-lemmy-admin-mods.service` | `scripts/sync-admin-mods.py` |
| `plinth-image-optimize.service` | `scripts/optimizeSharedImages.mjs` |

## Install

1. Populate `/etc/plinth/plinth.env` with your `ORG_DOMAIN`, `PLINTH_ROOT`, and
   `TEXTFILE_DIR` and any optional overrides above.
2. Ensure the textfile collector directory exists and is a shared drop-box:
   `node_exporter` (for example user `prometheus`) reads it, while probes may
   run as `http` or as another user. A setgid directory with mode `2775`
   (group `http` or equivalent) works; individual `.prom` files are written
   `0644`.
3. Enable the node_exporter textfile collector and point it at `TEXTFILE_DIR`.
4. Install/copy the probe scripts under
   `${PLINTH_ROOT}/deploy/monitoring/probes/` and the units under
   `/etc/systemd/system/`.
5. For each enabled timer:

   ```bash
   sudo systemctl daemon-reload
   sudo systemctl enable --now plinth-<name>.timer
   ```

6. For the check-ins runner, create `/etc/plinth/checkins/config.sh` and
   `/etc/plinth/checkins/api-creds` (mode 0600), and create writable state/log
   paths matching the unit's `ReadWritePaths`.
7. For the synthetic probe, copy `synthetic-probe.env.example` to
   `/etc/plinth/synthetic-probe.env`, replace the example values, and set its
   mode to 0600.

## Conventions

- Every probe writes atomically: a temporary dot-file beside the target is
  written, chmodded `0644`, then renamed over the `.prom` file.
- Probe/metric names use the `plinth_` / `plinth-` prefix. No production host,
  operator, or credential values belong in this directory.
- Alerts and runbooks are maintained in `deploy/monitoring/alerts.yml` and
  `docs/RUNBOOKS.md`.
