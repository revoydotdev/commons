# Runbook: Talk film screenings ("Screen a film")

Design, decisions and test evidence: `docs/plans/talk-screening-backend.md`. Code: `services/commons-screening/` (service + encoder) and Talk patch `0064-screening-backend.patch` plus overlay (`nextcloud-apps/spreed-project-chat/`).

**Where and who.** Only in the rooms listed in spreed `commons_screening_rooms` (the same list that switches on the screening profile for ordinary screen shares). List chosen group rooms by token in that setting. In those rooms, during a call, the screen-share button offers "Share your screen" or "Screen a film" to Nextcloud admins, global admins (`proj-admin`, legacy `proj-superadmin`), every portal admin (`org-admins`) and the room's moderators; everyone else gets the ordinary button. The "…" menu has the same entry.

**Shape.** An admin or room moderator picks a video file in Talk. Nextcloud hands the service a signed download URL. The service encodes the file once, on ${ENCODER_HOST}, into a VP8 simulcast ladder plus stereo Opus, and caches it by content hash. When the admin presses Start, the service joins the call as the Nextcloud user `commons-screening` and publishes the film as a screen share into Janus, which runs on the same box. Viewers get an ordinary screen-share stream and a fullscreen button.

| Piece | Where |
|---|---|
| Service (`commons-screening serve`), encoder queue, publisher | ${ENCODER_HOST} `~/commons-screening/`, loopback `127.0.0.1:11290` |
| TLS terminator (socat, pinned self-signed cert) | ${ENCODER_HOST} public `203.0.113.10:38450` |
| Watchdog | ${ENCODER_HOST} crontab, `*/2 * * * * ~/commons-screening/start.sh` |
| Logs | ${ENCODER_HOST} `~/logs/commons-screening.log`, `~/logs/commons-screening-watchdog.log`, `~/logs/commons-screening-tls.log` |
| Cache (one dir per source SHA-256) | ${ENCODER_HOST} `~/commons-screening/cache/` (cap `COMMONS_SCREENING_MAX_CACHE_GB=200`, LRU eviction) |
| Nextcloud → service path | prod nginx `location ^~ /screening-wb/` (loopback/LAN-only) → ${ENCODER_HOST} TLS |
| Talk config (app `spreed`) | `commons_screening_backend_url`, `commons_screening_backend_secret` (sensitive), `commons_screening_service_uid` |

## First install (one time, by the operator)

Do these in order. Nothing here is done by `deploy.sh` except steps 3 and 4.

1. **Service account.** Create the Nextcloud user `commons-screening` (display name "Screening"), local backend, no groups, no email. It needs no lldap entry and no portal row. Do not make it an admin.
   ```bash
   ${COMMONS_HOST} "sudo -u nextcloud OC_PASS='<random, from your password manager>' php-legacy /usr/share/webapps/nextcloud/occ user:add --password-from-env --display-name Screening commons-screening"
   ```
   Note that ProjectHub's hourly `HideProfileEmail` job will touch it like any account, which is harmless.
2. **App password.** Create one for that user, `occ user:auth-tokens:add commons-screening` (prints the token once), and write it on ${ENCODER_HOST} straight into the file, without echoing it into any log:
   ```bash
   ${ENCODER_HOST} "umask 077; cat > ~/commons-screening/conf/app-password"   # paste, then Ctrl-D
   ```
   Until this file exists, `remote-install.sh` warns and screenings fail at `join_failed`.
3. **Install the service:** `./deploy.sh --screening-only`. It builds the static binary, ships it with the encoder, generates the TLS cert and HMAC secret if they are missing, starts the service and its cron watchdog, and pins the cert on prod at `/etc/nginx/commons-screening-encoder.crt`.
4. **nginx.** Paste `docs/infra/nextcloud-talk/encoder/screening/nginx-screening-wb.conf` into `docs/infra/nginx/${ORG_DOMAIN}.conf` next to `/talk-recording-wb/`, then run `./deploy.sh --nginx-only`. Check it:
   ```bash
   ${COMMONS_HOST} "curl -s -o /dev/null -w '%{http_code}\n' https://${ORG_DOMAIN}/screening-wb/healthz"   # 200
   curl -s -o /dev/null -w '%{http_code}\n' https://${ORG_DOMAIN}/screening-wb/healthz                 # from outside: 403
   ```
   A 403 from ${COMMONS_HOST} means Nextcloud's requests leave through an address not in the allow list. Add that address.
5. **Talk config.** Copy the secret from ${ENCODER_HOST} to prod without printing it, and pipe it through a file that only root can read:
   ```bash
   ${ENCODER_HOST} "cat ~/commons-screening/conf/secret" | ${COMMONS_HOST} "sudo install -m 600 /dev/stdin /root/commons-screening-secret"
   ${COMMONS_HOST} "sudo -u nextcloud php-legacy /usr/share/webapps/nextcloud/occ config:app:set spreed commons_screening_backend_url --value https://${ORG_DOMAIN}/screening-wb"
   ${COMMONS_HOST} "sudo sh -c 'sudo -u nextcloud php-legacy /usr/share/webapps/nextcloud/occ config:app:set spreed commons_screening_backend_secret --sensitive --value \"\$(cat /root/commons-screening-secret)\"' && sudo rm /root/commons-screening-secret"
   ${COMMONS_HOST} "sudo -u nextcloud php-legacy /usr/share/webapps/nextcloud/occ config:app:set spreed commons_screening_service_uid --value commons-screening"
   ```
   The feature is off while either the URL or the secret is empty, so clearing either one is the kill switch.
6. **Ship Talk 0064** with `./deploy.sh --spreed-patch-only`, if it is not already live.
7. **Smoke test** in a throwaway public room with a short clip (see "Testing" below) before the first real screening.

## Before a real screening

- Prepare the film the day before. Preparing a 2-hour film takes about 50 minutes on ${ENCODER_HOST} (26 s per film-minute with 3 chunks × 48 threads). A file that has already been prepared, with the same bytes, is ready at once.
- Use Preview to check picture and sound.
- **Screening rooms.** For anything over about 5 viewers, list the room in `commons_screening_rooms` so viewers get the screening profile (cameras yield, stereo, and the layer governor). Check it with `occ config:app:get spreed commons_screening_rooms`; it is a JSON list of room tokens.
- **Bandwidth.** Each viewer receives one layer: h is about 4 Mbit/s on average and can peak at about 9 Mbit/s on hard scenes (more for synthetic noise); m is about 1.4 Mbit/s; l is about 0.45 Mbit/s. Viewers on weak links are moved down a layer by the governor. Janus on ${ENCODER_HOST} carries the total.
- **Do not deploy** the service (`--screening-only`) while a screening runs. `remote-install.sh` refuses to restart when `/healthz` reports an active screening; `FORCE=1` overrides.

## During a screening: symptoms

| Symptom | Check | Fix |
|---|---|---|
| "Screen a film" missing | Is the room in `commons_screening_rooms`? Is the user in a call, and a moderator, Nextcloud admin, `proj-admin` or `org-admins` member? Is the backend URL/secret set? | Add the token to the list or set the config; one-to-one rooms are not supported. |
| Preparing stays at 0% | `${ENCODER_HOST} "tail -50 ~/logs/commons-screening.log"` for `download` errors | The signed URL expires after 6 h; pick the file again. A 401 means the app password is wrong or revoked. |
| `unsupported_file` | ffprobe could not read the file, or it has no video stream | Re-export the file (MP4 H.264/AAC or MKV are all fine). |
| Start says `no_active_call` | Nobody is in the call | Start the call first; the service joins an existing call, it never starts one. |
| `join_failed` | Service log: the OCS join or signaling hello failed | App password, the `commons-screening` user disabled, or the HPB down (`docs/runbooks/talk-call-quality.md`). |
| `reconnecting` | The signaling connection or Janus publisher dropped | It retries by itself with backoff, rewinds to the last keyframe and resumes. If it stays there for over 30 s, check the HPB; Stop, then Seek to the position after a new Start. |
| One viewer frozen or blocky, the others fine | That viewer's downlink | The governor moves them to a lower layer; they can also reload. |
| Everyone stutters | ${ENCODER_HOST} load (`${ENCODER_HOST} "uptime"`), and whether an encode is running (it is niced, but 48 threads) | Don't prepare films during a screening. |
| Audio on captions | Should not happen: the service joins the call without the audio flag, and live transcription only subscribes to `video` streams from participants who joined with audio (checked in `/opt/commons-live-transcription/spreed_client.py`). | If it does, Stop and report it. |

## Health and logs

```bash
${ENCODER_HOST} "curl -s http://127.0.0.1:11290/healthz"             # {"ok":true,"active":<n>}
${ENCODER_HOST} "tail -100 ~/logs/commons-screening.log"                 # service log (joins, encodes, errors)
${ENCODER_HOST} "tail -20 ~/logs/commons-screening-watchdog.log"         # restarts by cron
${ENCODER_HOST} "du -sh ~/commons-screening/cache; ls ~/commons-screening/cache | wc -l"
```

Publisher cost, measured: 3–4% of one core and about 105 MB RSS for 3 layers into Janus; encoding is the only heavy part.

## Rollback / disable

- **Disable the feature:** `occ config:app:delete spreed commons_screening_backend_url`. The button disappears; nothing else changes.
- **Stop the service:** `${ENCODER_HOST} "crontab -l | grep -v commons-screening/start.sh | crontab -; pkill -f 'commons-screening/bin/commons-screening serve'; pkill -f 'OPENSSL-LISTEN:38450,'"`.
- **Remove the nginx block** with the normal `--nginx-only` flow.
- **Remove the service account** with `occ user:delete commons-screening`. Its rooms show it as a deleted user afterwards.

## Testing

The test suite and how to run it are in `services/commons-screening/tests/README.md`. Live tests through the real HPB use one temporary public room that is created and then deleted. They never use a real room, user or `commons_screening_rooms`.
