# Runbook: CollectiveGroupParityBroken / CollectiveParityCheckStale

## Symptom
- `CollectiveGroupParityBroken`: `commons_collective_group_parity_missing != 0` for 30m. At least one project groupfolder has a group that its Collective's circle lacks (value -1 means the probe query failed). ProjectHub builds project cards from Collectives, so those members cannot see their project even though Files access and `occ group:list` look correct.
- `CollectiveParityCheckStale`: no probe result for 8h; the invisible-project failure class is unmonitored.

## First look
```
${COMMONS_HOST} "sudo journalctl -u commons-collective-parity -n 30 --no-pager -o cat"
${COMMONS_HOST} "cat /var/lib/node_exporter/textfile_collector/commons_collective_parity.prom"
```
The journal names each gap as folder, collective and missing group.

## Fix a gap
```
${COMMONS_HOST} "sudo -u nextcloud php-legacy /usr/share/webapps/nextcloud/occ circles:members:add <circleId> <group> --type group"
${COMMONS_HOST} "sudo -u nextcloud php-legacy /usr/share/webapps/nextcloud/occ circles:sync --groups"
${COMMONS_HOST} "sudo systemctl start commons-collective-parity.service"
```
`circles:sync --groups` also fixes a brand-new LDAP group whose Collective shows only its creator. If `<group>` is a `_2` suffixed duplicate of an LDAP group, see the operations notes on local groups squatting an LDAP group id.

## Collectives that legitimately have no folder
Groups named `svc-*` are service-account groups (for example a sync service account granted write access to every groupfolder) and are ignored: they grant folder access, not membership. The probe has a SKIP set (test artifacts, archive). A new test collective that trips the alert should be added there in `docs/infra/monitoring/textfile-probes/check-collective-parity.sh`, not hidden.

## -1 or stale
`systemctl status commons-collective-parity.timer commons-collective-parity.service`. -1 means the Postgres query failed (the probe runs as root via `runuser -u postgres`); run the query by hand to see why.
