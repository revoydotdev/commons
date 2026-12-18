# Commons NLLB translation sidecar

<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- Copyright SL Revoy / Commons contributors -->

Self-hosted NLLB-200 (Meta's 200-language translation model) HTTP service for
Commons. It is intentionally lazy-loading and single-flight so it can share a
CUDA GPU with other work, or run on CPU when no GPU is available.

## Contract

- `POST /translate` with `{"text": "...", "src": "eng_Latn", "tgt": "spa_Latn"}`
  returns `{"text": "..."}`.
- `GET /healthz` returns model, load state, device, idle time and in-flight
  count.
- `src` and `tgt` use NLLB language codes (three-letter language plus script,
  for example `eng_Latn`, `spa_Latn`, `fra_Latn`).

## Files

| File | Purpose |
| --- | --- |
| `app.py` | FastAPI application: lazy load, idle unload, serialized inference. |
| `requirements.txt` | Pinned Python dependencies. |
| `commons-nllb.service` | Hardened systemd unit listening on `127.0.0.1:8084`. |
| `README.md` | This guide. |

## Behaviour

- The model loads on the first `/translate` request, so startup is cheap when
  the service is idle.
- An `asyncio.Lock` serializes generation through one model instance to keep
  VRAM use predictable.
- After `NLLB_IDLE_TTL_SEC` seconds without activity, a background task
  unloads the model and calls `torch.cuda.empty_cache()` when CUDA is present.
- Configuration is environment-driven:

  | Variable | Default | Purpose |
  | --- | --- | --- |
  | `NLLB_MODEL` | `facebook/nllb-200-distilled-600M` | Hugging Face model id |
  | `NLLB_IDLE_TTL_SEC` | `60` | Idle seconds before unloading |
  | `NLLB_MAX_LENGTH` | `512` | Maximum generated tokens |
  | `HF_HOME` | set by the unit | Writable model cache |

  Put optional overrides in `/etc/commons/nllb.env` (root-owned, mode `0600`).

## Install

Create the service account if it does not exist, then install the code and
unit:

```bash
sudo useradd --system --home /opt/commons-nllb --shell /usr/sbin/nologin commons
sudo install -d -m 0755 /opt/commons-nllb
sudo cp app.py requirements.txt /opt/commons-nllb/
sudo python3 -m venv /opt/commons-nllb/.venv
sudo /opt/commons-nllb/.venv/bin/pip install -r /opt/commons-nllb/requirements.txt

sudo install -m 0644 commons-nllb.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now commons-nllb.service
```

Install a PyTorch build matching your CUDA runtime before starting the service
(for example from the PyTorch wheel index), or let the CPU fallback load plain
CPU wheels.

## Verify

```bash
curl -s http://127.0.0.1:8084/healthz
curl -s http://127.0.0.1:8084/translate \
  -H 'Content-Type: application/json' \
  -d '{"text":"Hello world","src":"eng_Latn","tgt":"spa_Latn"}'
```

## Remote portal use

Commons can reach the sidecar through a private tunnel or private network. If
the API host is separate from the GPU host, forward the loopback port over SSH
(for example `autossh -R 127.0.0.1:8084:127.0.0.1:8084 commons@${COMMONS_HOST}`)
or set the Commons translation upstream URL to the reachable endpoint (for
example `http://${COMMONS_HOST}:8084`). Keep the sidecar bound to loopback and do
not expose port 8084 to the public internet; the service has no authentication.
