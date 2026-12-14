# Plinth live-whisper sidecar

<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- Copyright SL Revoy / Plinth contributors -->

Optional live-caption sidecar for Nextcloud Talk. It provides a Vosk-protocol
websocket router for the Nextcloud `live_transcription` ExApp and the systemd
wiring for that ExApp.

## Topology

```
Talk call -> HPB -> live_transcription ExApp (container, 127.0.0.1:23000)
                         | one websocket per speaker, Vosk protocol
                         v
             plinth-live-whisper-router (127.0.0.1:2700)
                | tunnel up                         | upstream unavailable
                v                                   v
       WHISPER_TUNNEL_URL (GPU ASR server)   hosted fallback (sentences only)
```

The router (`LW_MODE=router`, `app.py`) forwards each speaker stream to the
websocket URL in `WHISPER_TUNNEL_URL`. When that upstream is unreachable it
falls back to a hosted transcription API: OpenRouter when `OPENROUTER_API_KEY`
is set, or MiniMax when `MINIMAX_API_KEY` is set. Fallback output is one
finished sentence per reply with no live partials.

`app.py` also has a `LW_MODE=gpu` mode backed by `faster-whisper` on a local
CUDA GPU. Run that mode on a separate host and expose it through a reverse SSH
tunnel as `WHISPER_TUNNEL_URL` (default `ws://127.0.0.1:2702`), or point
`WHISPER_TUNNEL_URL` at any other Vosk-protocol ASR server.

## Files

| File | Purpose |
| --- | --- |
| `app.py` | Vosk-protocol websocket server; `gpu` and `router` modes. |
| `requirements.txt` | Router Python dependencies. |
| `.env.example` | Router configuration template. |
| `plinth-live-whisper-router.service` | Hardened systemd unit for the router. |
| `plinth-live-transcription.service` | Docker unit for the Nextcloud `live_transcription` ExApp. |
| `exapp/spreed_client.patch` | Patch for the ExApp signaling/media client (declines video streams; optional caption JSONL capture). |
| `exapp/transcriber.patch` | Patch that flushes short gaps so sentence endings do not wait for DTX. |

## Install the router

```bash
sudo install -d -m 0755 /opt/plinth-live-whisper
sudo cp app.py requirements.txt /opt/plinth-live-whisper/
sudo python3 -m venv /opt/plinth-live-whisper/.venv
sudo /opt/plinth-live-whisper/.venv/bin/pip install -r /opt/plinth-live-whisper/requirements.txt

sudo install -d -m 0750 -o root -g root /etc/plinth
sudo install -m 0600 -o root -g root .env.example /etc/plinth/live-whisper.env
# Edit /etc/plinth/live-whisper.env: set WHISPER_TUNNEL_URL and OPENROUTER_API_KEY.

sudo install -m 0644 plinth-live-whisper-router.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now plinth-live-whisper-router.service
curl -s http://127.0.0.1:2700/healthz
```

Key variables:

- `WHISPER_TUNNEL_URL` — upstream Vosk-protocol websocket (`ws://127.0.0.1:2702` by default).
- `OPENROUTER_API_KEY` — hosted fallback key; leave as `CHANGE_ME` until configured.
- `MINIMAX_API_KEY` — optional; when set it replaces OpenRouter as the hosted fallback.
- `LW_CALLS_FILE` — optional Prometheus textfile gauge named `plinth_talk_active_calls`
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
   `/opt/plinth-live-transcription/`, then apply the matching patches:

   ```bash
   sudo install -d -m 0755 /opt/plinth-live-transcription
   # Example: copy the two files from the image, then patch them.
   patch /opt/plinth-live-transcription/spreed_client.py < exapp/spreed_client.patch
   patch /opt/plinth-live-transcription/transcriber.py < exapp/transcriber.patch
   ```

   Re-check both patches against the upstream files whenever the image tag
   changes. The spreed patch also refuses non-audio WebRTC streams, preventing
   unbounded video frame queues.

2. Create `/etc/plinth/live-transcription.env` (root-owned, mode `0600`) with:

   ```dotenv
   APP_SECRET=CHANGE_ME
   PLINTH_INTERNAL_SECRET=CHANGE_ME
   LT_DISABLE_INTERNAL_VOSK=true
   LT_VOSK_SERVER_URL=ws://127.0.0.1:2700
   ```

   `APP_ID`/`APP_VERSION` and any other AppAPI environment required by the
   image belong in the same file. Do not commit real secrets.

3. Enable the unit:

   ```bash
   sudo install -m 0644 plinth-live-transcription.service /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemctl enable --now plinth-live-transcription.service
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
   docker logs --since 10m plinth-live-transcription 2>&1 | tail
   ```

Talk live captions are then enabled per call from the call's bottom bar
("Enable live transcription"). Users may need to toggle captions off and on
after an ExApp restart.

## Hosted fallback notes

- OpenRouter requests use `https://openrouter.ai/api/v1/audio/transcriptions`
  with model `openai/whisper-1` unless `LW_OPENROUTER_MODEL` overrides it.
- MiniMax requests use `https://api.minimax.io/v1/speech_to_text` with model
  `asr-1.0` unless `LW_MINIMAX_MODEL` overrides it.
- Fallback requests are retried on HTTP 429/5xx and limited by
  `LW_FALLBACK_CONCURRENCY`.
