# Runbook: DiskSpaceLow

## Symptom
Root filesystem < 10% free for ≥ 15m (`node_filesystem_avail_bytes{mountpoint="/"}`).

## First look
```
${COMMONS_HOST} "df -h /"
${COMMONS_HOST} "sudo du -xhd1 /var/www/${ORG_DOMAIN} 2>/dev/null | sort -h | tail"
${COMMONS_HOST} "sudo du -xhd1 /var/log /var/lib 2>/dev/null | sort -h | tail"
${COMMONS_HOST} "ls -lhS /var/www/${ORG_DOMAIN}/server/logs/"
```

## Common causes
1. **Log growth** — `combined.log` unbounded (see log rotation policy). Truncate safely: `sudo truncate -s 0 <log>` after archiving if needed.
2. **Old build dirs** — prune stale `server-builds/` and `builds/` (keep the last 3 + current).
3. **DB / nocodb data growth or stray backups in /home/operator/backups**.

## Fix
Reclaim space, then confirm `df -h /` recovers above 10%. Consider logrotate + build pruning to prevent recurrence.
