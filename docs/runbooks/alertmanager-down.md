# Runbook: AlertmanagerDown

## Symptom
Prometheus can't scrape Alertmanager (`up{job="alertmanager"}` absent/0) for ≥ 3m. **Alert delivery may be broken** — other alerts might be firing silently.

## First look
```
${COMMONS_HOST} "sudo systemctl status alertmanager --no-pager | head -20"
${COMMONS_HOST} "sudo journalctl -u alertmanager -n 60 --no-pager"
${COMMONS_HOST} "sudo amtool check-config /etc/alertmanager/alertmanager.yml"
```

## Common causes
1. **Bad config after an edit** — `amtool check-config` shows the error; fix and `sudo systemctl reload alertmanager`.
2. **Crashed** — `sudo systemctl restart alertmanager`.
3. **SMTP creds wrong** — alerts fire but emails fail; check `smtp_auth_password` in alertmanager.yml.

## Fix
Restore Alertmanager; confirm target `up` and send a test (`amtool alert add Test`). NOTE: the external dead-man's-switch (Watchdog consumer) is the backstop if this whole path dies — see watchdog.md.
