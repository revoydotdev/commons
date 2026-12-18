# Runbook: Watchdog

## Symptom
`Watchdog` is an ALWAYS-firing alert (`vector(1)`). It is NOT an incident on its own. It exists to be the heartbeat of the alerting pipeline.

## How it is wired
`alertmanager.yml` routes `alertname="Watchdog"` to the `watchdog-heartbeat` receiver: a webhook POST to the URL in `/etc/alertmanager/watchdog-ping-url`, repeated every 5 minutes (`repeat_interval: 5m`, `group_wait: 0s`). An EXTERNAL dead-man's-switch (for example a hosted heartbeat monitor or a self-hosted ping service) receives the pings. When pings stop, that service alerts through its own channel, which proves Prometheus, Alertmanager and the host are alive or, by absence, that one is not.

By default the route went to a null receiver and nothing was subscribed, so a dead Prometheus or Alertmanager produced no signal at all. The repo config carries the heartbeat receiver; production is not changed until the steps below are run (needs an external account).

## One-time setup (needs the owner)
1. Create a check at an external heartbeat service (for example `https://heartbeat.example.org/`): period 5 minutes, grace 10 minutes, notifications by a channel that is not the alerting SMTP path (Alertmanager's own email goes through it). Copy the ping URL. Treat it as a secret.
2. Install it on prod, then the config:
```bash
printf '%s\n' 'https://heartbeat.example.org/ping/<uuid>' | ${COMMONS_HOST} "sudo install -o alertmanager -g alertmanager -m 0600 /dev/stdin /etc/alertmanager/watchdog-ping-url"
# merge the watchdog-heartbeat receiver and Watchdog route from docs/infra/monitoring/alertmanager/alertmanager.yml
# into the live /etc/alertmanager/alertmanager.yml by hand (the live file holds the SMTP password and webhook secret; do not overwrite it)
${COMMONS_HOST} "sudo amtool check-config /etc/alertmanager/alertmanager.yml"
${COMMONS_HOST} "sudo cp -a /etc/alertmanager/alertmanager.yml /home/operator/backups/alertmanager.yml.pre-watchdog-\$(date +%F)"
${COMMONS_HOST} "sudo systemctl reload alertmanager"
```
The service runs as user `alertmanager` and the live config is `alertmanager:alertmanager 0600`, so the URL file matches. Do the file install BEFORE the config edit: a missing `url_file` makes Alertmanager reject the config.
3. Verify: the external service shows a ping within 5 minutes, and `${COMMONS_HOST} "curl -s localhost:9093/api/v2/alerts | grep -c Watchdog"` is 1.
4. Prove it goes red: `${COMMONS_HOST} "sudo systemctl stop alertmanager"`, wait for the external service to alert (about 15 minutes), then `sudo systemctl start alertmanager`.

## Rollback
Restore the backup file and reload: `sudo cp -a /home/operator/backups/alertmanager.yml.pre-watchdog-<date> /etc/alertmanager/alertmanager.yml && sudo systemctl reload alertmanager`. The old behaviour (route to `watchdog-null`) returns.

## If the external monitor reports the heartbeat stopped
The alerting pipeline itself is broken. Triage in order:
```
${COMMONS_HOST} "sudo systemctl status prometheus alertmanager --no-pager | head -30"
${COMMONS_HOST} "curl -s http://127.0.0.1:9099/-/healthy; echo; curl -s http://127.0.0.1:9093/-/healthy; echo"
${COMMONS_HOST} "sudo journalctl -u alertmanager -n 30 --no-pager | grep -i -E 'webhook|watchdog|url_file'"
```
Also rule out the host being offline or the uplink down (the external service cannot tell the difference). See AlertmanagerDown / TargetDown.
