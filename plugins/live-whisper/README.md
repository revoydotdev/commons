# Commons live-whisper sidecar

<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- Copyright SL Revoy / Commons contributors -->

Optional live-caption sidecar for Nextcloud Talk. It provides a Vosk-protocol
websocket router for the Nextcloud `live_transcription` ExApp and the systemd
wiring for that ExApp.

## Topology

```
Talk call -> HPB -> live_transcription ExApp (container, 127.0.0.1:23000)
                         | one websocket per speaker, Vosk protocol
                         v
             commons-live-whisper-router (127.0.0.1:2700)
                | first reachable upstream          | none reachable
                v                                   v
   WHISPER_UPSTREAMS / compute pool          empty captions (default), or hosted
   (owned GPUs, reached outbound-only)       fallback if LW_ALLOW_HOSTED_FALLBACK=1
```

The router (`LW_MODE=router`, `app.py`) forwards each speaker stream to the first reachable
Vosk-protocol upstream. Upstreams come from two places, tried in this order:

1. **Compute pool** (optional). With `WHISPER_POOL_URL` and `LW_POOL_GROUP` set, the router asks the pool
   (`plugins/compute`, `POST /lookup`) which registered nodes can serve `ai-captions` right now. The pool
   returns them ranked (warm model, least loaded, preferred owner) and says whether the group's grant
   allows hosted fallback.
2. **Static list.** `WHISPER_UPSTREAMS`, a comma- or space-separated list of `ws://` / `wss://` URLs in
   priority order. `WHISPER_TUNNEL_URL` still works as a one-entry list when `WHISPER_UPSTREAMS` is unset.

A static upstream that fails is skipped for `LW_UPSTREAM_COOLDOWN_SEC` (20) so a dead first entry does not
cost a connect timeout on every attempt. A stream that has moved off an upstream re-dials every
`LW_GPU_RETRY_SEC` and moves back when one answers. A stream on a pool node reports how long it ran to
the pool (`/report-stream`) so the ledger can count it; the report holds a node id and a duration, never
audio, text or a member.

Hosted fallback (OpenRouter, or MiniMax when `MINIMAX_API_KEY` is set) is **off** unless
`LW_ALLOW_HOSTED_FALLBACK=1`. When the pool answers, a group whose policy is `owned-only` also forbids it.
With no upstream and no permitted hosted engine, the stream gets empty captions and `/healthz` counts it
under `no_capacity` and `last_refusal`. Hosted output is one finished sentence per reply, no partials.

`app.py` also has a `LW_MODE=gpu` mode backed by `faster-whisper` on a local CUDA GPU. Run it on a
machine that belongs to a member or the organisation and make it reachable without opening an inbound
port on that machine (a reverse SSH tunnel it starts, or a mesh VPN address). Register that machine with
the pool using `plugins/compute/node-agent`, or list its address in `WHISPER_UPSTREAMS`.

## Files

| File | Purpose |
| --- | --- |
| `app.py` | Vosk-protocol websocket server; `gpu` and `router` modes. |
| `upstreams.py` | Upstream list parsing, cool-downs, pool lookup parsing and the hosted-fallback decision. Standard library only. |
| `test_upstreams.py` | `python3 -m unittest` in this directory; no GPU or network. |
| `requirements.txt` | Router Python dependencies. |
| `.env.example` | Router configuration template. |
| `commons-live-whisper-router.service` | Hardened systemd unit for the router. |
| `commons-live-transcription.service` | Docker unit for the Nextcloud `live_transcription` ExApp. |
| `exapp/spreed_client.patch` | Patch for the ExApp signaling/media client (declines video streams; optional caption JSONL capture). |
| `exapp/transcriber.patch` | Patch that flushes short gaps so sentence endings do not wait for DTX. |

## Install the router

```bash
sudo install -d -m 0755 /opt/commons-live-whisper
sudo cp app.py upstreams.py requirements.txt /opt/commons-live-whisper/
sudo python3 -m venv /opt/commons-live-whisper/.venv
sudo /opt/commons-live-whisper/.venv/bin/pip install -r /opt/commons-live-whisper/requirements.txt

sudo install -d -m 0750 -o root -g root /etc/commons
sudo install -m 0600 -o root -g root .env.example /etc/commons/live-whisper.env
# Edit /etc/commons/live-whisper.env: set WHISPER_UPSTREAMS (or WHISPER_POOL_URL and LW_POOL_GROUP).

sudo install -m 0644 commons-live-whisper-router.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now commons-live-whisper-router.service
curl -s http://127.0.0.1:2700/healthz
```

Key variables:

- `WHISPER_UPSTREAMS` — ordered, comma- or space-separated Vosk-protocol websocket URLs.
- `WHISPER_TUNNEL_URL` — single upstream, kept for older configs; ignored when `WHISPER_UPSTREAMS` is set.
  If neither is set and no pool is configured, `ws://127.0.0.1:2702` is used as before.
- `WHISPER_POOL_URL`, `LW_POOL_GROUP`, `LW_POOL_TOKEN`, `LW_POOL_CAPABILITY` (`ai-captions`),
  `LW_POOL_MODEL` — pool lookup. `LW_POOL_GROUP` is the group whose AI grant the router runs under; one
  router instance serves one group, because the Vosk protocol carries no room or group.
- `LW_ALLOW_HOSTED_FALLBACK` — `1` to let the router send audio to a hosted API when no owned upstream
  is reachable. Default off.
- `OPENROUTER_API_KEY` — hosted fallback key, used only when hosted fallback is allowed.
- `MINIMAX_API_KEY` — optional; when set it replaces OpenRouter as the hosted fallback.
- `LW_CALLS_FILE` — optional Prometheus textfile gauge named `commons_talk_active_calls`
  used to warm the GPU while a Talk call is active.

Runtime tuning such as `LW_PORT`, `LW_UPSTREAM_REPLY_SEC`, `LW_GPU_RETRY_SEC`,
`LW_FALLBACK_TRIES`, `LW_FALLBACK_CONCURRENCY`, `LW_PARTIAL_EVERY_SEC` and
`LW_END_SILENCE_SEC` is read from the environment; see the constants at the top
of `app.py`.

## Wire the Nextcloud Talk ExApp

The ExApp uses the upstream Nextcloud `live_transcription` image with two
patched files mounted read-only. Pin the image tag in the unit to the version
tested with your Nextcloud release.

1. Copy `/ex_app/lib/spreed_client.py` and `/ex_app/lib/transcriber.py` out of
   `ghcr.io/nextcloud-releases/live_transcription:2.1.3` into
   `/opt/commons-live-transcription/`, then apply the matching patches:

   ```bash
   sudo install -d -m 0755 /opt/commons-live-transcription
   # Example: copy the two files from the image, then patch them.
   patch /opt/commons-live-transcription/spreed_client.py < exapp/spreed_client.patch
   patch /opt/commons-live-transcription/transcriber.py < exapp/transcriber.patch
   ```

   Re-check both patches against the upstream files whenever the image tag
   changes. The spreed patch also refuses non-audio WebRTC streams, preventing
   unbounded video frame queues.

2. Create `/etc/commons/live-transcription.env` (root-owned, mode `0600`) with:

   ```dotenv
   APP_SECRET=CHANGE_ME
   COMMONS_INTERNAL_SECRET=CHANGE_ME
   LT_DISABLE_INTERNAL_VOSK=true
   LT_VOSK_SERVER_URL=ws://127.0.0.1:2700
   ```

   `APP_ID`/`APP_VERSION` and any other AppAPI environment required by the
   image belong in the same file. Do not commit real secrets.

3. Enable the unit:

   ```bash
   sudo install -m 0644 commons-live-transcription.service /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemctl enable --now commons-live-transcription.service
   ```

4. Register the ExApp in Nextcloud's AppAPI manual-install daemon:

   ```bash
   sudo -u www-data php /var/www/nextcloud/occ app_api:app:register \
     live_transcription manual_install \
     --json-info '{"id":"live_transcription","name":"Live Transcription in Talk","daemon_config_name":"manual_install","version":"2.1.3","secret":"<app_secret>","port":23000}' \
     --wait-finish
   ```

   Use the same secret as `APP_SECRET`. If the ExApp is re-registered after an
   image upgrade, run `occ app_api:app:unregister live_transcription` first.

5. Check health:

   ```bash
   curl -s http://127.0.0.1:2700/healthz
   curl -s http://127.0.0.1:23000/heartbeat
   docker logs --since 10m commons-live-transcription 2>&1 | tail
   ```

Talk live captions are then enabled per call from the call's bottom bar
("Enable live transcription"). Users may need to toggle captions off and on
after an ExApp restart.

## Upgrade notes

**Hosted fallback is now off by default (behaviour change).** Earlier versions sent caption audio to
OpenRouter or MiniMax whenever the GPU upstream was down and an API key was present. The router now does
that only with `LW_ALLOW_HOSTED_FALLBACK=1`. If you upgrade without setting it, captions stop (empty
text, no error to the call) whenever no owned upstream is reachable; `/healthz` shows `no_capacity`
rising and `hosted_fallback_allowed: false`. To keep the old behaviour, set
`LW_ALLOW_HOSTED_FALLBACK=1` and accept that audio then leaves your hardware. Third parties that receive
it are declared as `externalServices` (`defaultEnabled: false`) by `plugins/compute`.

Also new: copy `upstreams.py` next to `app.py` (the install step above does). `WHISPER_TUNNEL_URL` needs
no change.

## Hosted fallback notes

These apply only when `LW_ALLOW_HOSTED_FALLBACK=1`.


- OpenRouter requests use `https://openrouter.ai/api/v1/audio/transcriptions`
  with model `openai/whisper-1` unless `LW_OPENROUTER_MODEL` overrides it.
- MiniMax requests use `https://api.minimax.io/v1/speech_to_text` with model
  `asr-1.0` unless `LW_MINIMAX_MODEL` overrides it.
- Fallback requests are retried on HTTP 429/5xx and limited by
  `LW_FALLBACK_CONCURRENCY`.
