# Runbook: NextcloudReleaseBehind / NextcloudMajorReleaseAvailable / NextcloudReleaseProbeFailing / NextcloudReleaseUnknown

Nextcloud is pinned (`IgnorePkg = nextcloud` in `/etc/pacman.conf`) and its own update signals are off
(`appstoreenabled=false`, `updatechecker=false`), so this probe is the only thing that reports a newer release
Probe: `docs/infra/monitoring/textfile-probes/check-nextcloud-release.sh`, deployed to
`/usr/local/lib/commons-monitoring/check-nextcloud-release.sh`, run daily as `http` by `commons-nextcloud-release.timer`.
Metrics are `commons_nextcloud_*` in the node_exporter textfile directory.

The upgrade procedure itself, and the list of apps that block it, is the **Nextcloud pin advisory** in the
repository operations documentation. This runbook only says which alert means what.

## NextcloudReleaseBehind / NextcloudMajorReleaseAvailable

A newer Nextcloud is in the repo than the pinned one. This is a prompt to act, not an outage.

```bash
${COMMONS_HOST} "sudo journalctl -u commons-nextcloud-release -n 20 --no-pager -o cat"
```

- Same major (a point release): usually security fixes. Check the release notes, then follow the advisory's upgrade steps.
  Installed apps already declare the current major, so a point release does not disable them.
- New major: do **not** lift the pin until every blocking app in the advisory declares the new major. Run the advisory's
  weekly check and record the result in its "Last checked" line.
- Never run a bare `pacman -Sy` to look; use `checkupdates`.

## NextcloudReleaseProbeFailing

The probe has not reported in 48 hours, or `pacman`/`checkupdates` failed.

```bash
${COMMONS_HOST} "systemctl status commons-nextcloud-release.timer commons-nextcloud-release.service --no-pager | head -20"
${COMMONS_HOST} "sudo journalctl -u commons-nextcloud-release -n 40 --no-pager -o cat"
```

- `checkupdates: command not found`: install `pacman-contrib`.
- Mirror or network errors: re-run `sudo systemctl start commons-nextcloud-release.service`; success rewrites the metric.
- The probe must run as `http`, never root (`checkupdates` refuses root).

## NextcloudReleaseUnknown

`checkupdates` does not list `nextcloud` while it is pinned, so the probe cannot compare versions (see the caveat in
the probe script). Check by hand:

```bash
${COMMONS_HOST} "pacman -Q nextcloud; checkupdates | grep -w nextcloud || pacman -Si nextcloud 2>/dev/null | grep -E '^Version'"
```

`pacman -Si` reads the existing sync DB, which may be stale; that is acceptable for a manual look and does not refresh it.
