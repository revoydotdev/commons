# Nextcloud create-project spool runner

Operations `create_group` for a `proj-*` group enqueues `nextcloud.create-project`. The job worker
(`plinth-job-worker`, user `http`, `NoNewPrivileges=true`) cannot sudo, so it hands the work over
through a spool directory:

```
worker (http) -> /var/spool/plinth-project-create/requests/<jobId>.req
  plinth-project-create.path (DirectoryNotEmpty) -> plinth-project-create-runner.service (User=nextcloud)
    spool-runner.sh -> /usr/local/lib/plinth-ops-runner/create-project.sh NAME SLUG GROUPS  (argv, no shell)
      -> results/<jobId>.res  (exit=N, warning=..., output=...)
worker polls the result (10 min timeout), deletes it, throws on non-zero exit -> job retries, then dead-letters
```

The request id is the job id, so a retry after a timeout resumes the queued request instead of
provisioning twice. The root-owned wrapper (`docs/infra/plinth-ops-runner/create-project.sh`, already
on prod) still re-validates every argument. No sudoers rule is needed any more.

Order matters: the handler is already registered on prod (`OPS_NEXTCLOUD_RUNNER_ENABLED=true`), so
install the spool side (steps 1-4) BEFORE deploying the new handler; until then a job would time out
after 10 minutes and retry. No such job has ever run, so there is nothing to drain.

Files (all under `docs/infra/plinth-ops-runner/`): `spool-runner.sh`, `plinth-project-create.path`,
`plinth-project-create-runner.service`, `tmpfiles-plinth-project-create.conf`. They are not in the
production-config manifest: its validator has no `[Path]` support and `--apply` restarts the job
worker, which is not wanted here.

## Local checks first

```bash
bash docs/infra/plinth-ops-runner/test-spool-runner.sh      # expect pass=11 fail=0
bash docs/infra/plinth-ops-runner/test-create-project.sh    # expect failed=0
```

## Apply

```bash
cd <repo>   # branch containing this change
D=docs/infra/plinth-ops-runner

# 1. Runner script (root-owned, in the already root-owned wrapper directory).
cat $D/spool-runner.sh | ${PLINTH_HOST} "cat > /tmp/spool-runner.sh && sudo install -o root -g root -m 0755 /tmp/spool-runner.sh /usr/local/lib/plinth-ops-runner/spool-runner.sh && rm /tmp/spool-runner.sh"

# 2. Spool directories with owners and modes (setgid keeps the shared group on new files).
cat $D/tmpfiles-plinth-project-create.conf | ${PLINTH_HOST} "cat > /tmp/plinth-pc.conf && sudo install -o root -g root -m 0644 /tmp/plinth-pc.conf /etc/tmpfiles.d/plinth-project-create.conf && rm /tmp/plinth-pc.conf && sudo systemd-tmpfiles --create /etc/tmpfiles.d/plinth-project-create.conf"
${PLINTH_HOST} "ls -ld /var/spool/plinth-project-create /var/spool/plinth-project-create/*"
#   expect: root:root 755 | requests http:nextcloud 2770 | results nextcloud:http 2770 | tmp http:nextcloud 2770 | work nextcloud:nextcloud 700

# 3. Units.
for u in plinth-project-create-runner.service plinth-project-create.path; do
  cat $D/$u | ${PLINTH_HOST} "cat > /tmp/$u && sudo install -o root -g root -m 0644 /tmp/$u /etc/systemd/system/$u && rm /tmp/$u"
done
${PLINTH_HOST} "sudo systemctl daemon-reload && systemd-analyze verify /etc/systemd/system/plinth-project-create-runner.service /etc/systemd/system/plinth-project-create.path && echo verify-ok"

# 4. Enable the watcher (the .service has no [Install]; the path unit starts it).
${PLINTH_HOST} "sudo systemctl enable --now plinth-project-create.path && systemctl is-active plinth-project-create.path"

# 5. Deploy the handler change the normal way (./deploy.sh). It restarts plinth-api and plinth-job-worker.
```

If the hardening drop-in for `plinth-job-worker` is applied later, it already carries
`ReadWritePaths=-/var/spool/plinth-project-create`, and (unlike before) it no longer breaks this job.
The old sudoers rule can be removed (step "Cleanup" below).

## Verify the sandbox (no Nextcloud change)

```bash
# the runner's identity can reach what create-project.sh needs, under the unit's sandbox:
${PLINTH_HOST} "sudo systemd-run --quiet --wait --collect --pipe -p User=nextcloud -p ProtectSystem=strict -p ProtectHome=true -p PrivateTmp=true -p NoNewPrivileges=yes -p ReadWritePaths='/var/spool/plinth-project-create /var/lib/nextcloud /var/log/nextcloud /etc/webapps/nextcloud/config /run/php-fpm-legacy' sh -c 'test -r /etc/plinth-project-create/api-creds && echo creds-readable; touch /var/spool/plinth-project-create/work/.p && rm /var/spool/plinth-project-create/work/.p && echo spool-writable; php-legacy /usr/share/webapps/nextcloud/occ status | head -3'"
```

## End-to-end test with a throwaway slug (safe: rejected before anything is created)

`proj-superadmin` (like `proj-admin`) is forbidden by the wrapper, so a request for it exercises the whole spool path and
exits 64 without touching Nextcloud. Do not use a real slug.

```bash
# Simulate the worker (as http) writing a request; id 999999999 cannot collide with a real job.
${PLINTH_HOST} "sudo -u http sh -c 'printf \"name=Spool Test\nslug=spooltest\ngroups=proj-spooltest,proj-superadmin\n\" > /var/spool/plinth-project-create/tmp/999999999.tmp && mv /var/spool/plinth-project-create/tmp/999999999.tmp /var/spool/plinth-project-create/requests/999999999.req'"
${PLINTH_HOST} "sleep 5; sudo cat /var/spool/plinth-project-create/results/999999999.res; ls -A /var/spool/plinth-project-create/requests"
#   expect: exit=64, output= line mentioning 'proj-superadmin', and an empty requests/
${PLINTH_HOST} "sudo journalctl -u plinth-project-create-runner --since '-2min' --no-pager | tail -8"
# Clean up as http (proves http can delete results, which the handler must do):
${PLINTH_HOST} "sudo -u http rm /var/spool/plinth-project-create/results/999999999.res && ls -A /var/spool/plinth-project-create/results"
```

The handler half is covered by unit tests; no job payload can be accepted by the portal schema and
refused by the wrapper (they validate identically), so a harmless live job test does not exist. The
first real `create_group` for an approved new project is the live proof. Watch it with
`SELECT id,status,attempts,last_error FROM background_jobs WHERE job_type='nextcloud.create-project' ORDER BY id DESC LIMIT 3;`
and `journalctl -u plinth-project-create-runner -f`, then check `occ` and
`plinth_collective_group_parity_missing`.

## Failure modes

| Symptom | Cause | Action |
|---|---|---|
| Job `last_error` "timed out ... waiting for plinth-project-create-runner" | `.path` inactive or runner busy | `systemctl status plinth-project-create.path`; the request stays queued, a retry resumes it |
| `exit=64` | wrapper or runner rejected arguments | read `output=` in the error; fix the payload, not the wrapper |
| `exit=1` with `WARNING` lines | create-project.sh partly provisioned | follow the project provisioning procedure; the script is re-runnable by hand |
| `exit=124` | runner timeout (10 min) | check Nextcloud/php-fpm load; inspect with `occ` before retrying |
| `.path` unit `failed` (start limit) | requests dir cannot be emptied (permissions) | `ls -la` the spool, compare with the table in step 2, `systemctl reset-failed` |

## Rollback

```bash
${PLINTH_HOST} "sudo systemctl disable --now plinth-project-create.path; sudo rm -f /etc/systemd/system/plinth-project-create.path /etc/systemd/system/plinth-project-create-runner.service /etc/tmpfiles.d/plinth-project-create.conf /usr/local/lib/plinth-ops-runner/spool-runner.sh; sudo systemctl daemon-reload"
${PLINTH_HOST} "sudo rm -rf /var/spool/plinth-project-create"   # production DELETE-type action: confirm the dir holds no pending requests first
```

To stop the job being claimed while rolled back, remove `OPS_NEXTCLOUD_RUNNER_ENABLED` from
`server/.env.production` and restart `plinth-api` and `plinth-job-worker`; jobs stay `pending`.
The previous (broken under NoNewPrivileges) sudo handler is only recoverable by reverting the commit.

## Cleanup (optional, after the first successful real run)

`/etc/sudoers.d/plinth-ops-runner` is no longer used: `sudo rm -f /etc/sudoers.d/plinth-ops-runner && sudo visudo -c`.
