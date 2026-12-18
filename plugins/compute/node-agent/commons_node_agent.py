#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
"""Commons compute node agent.

Runs on a member's machine (or a hub's mini-PC) and offers local AI models to the network's compute
pool. It only ever makes OUTBOUND HTTPS requests to the pool, so nothing on this machine listens for
the pool. Python standard library only; Python 3.11+ (tomllib).

  commons_node_agent.py run        [--config FILE]   register, heartbeat, take jobs
  commons_node_agent.py pause      [--config FILE]   stop accepting work now (until `resume`)
  commons_node_agent.py resume     [--config FILE]
  commons_node_agent.py status     [--config FILE]   print what the agent would do right now

The owner's controls are local files and local config; the pool cannot override them:
  * the pause file exists            -> paused, no work accepted, nothing polled
  * outside `only_between` / `days` -> same
The agent tells the pool it is paused so the pool stops choosing it, but even a job that was already
on its way is refused when the agent is paused.
"""

from __future__ import annotations

import argparse
import base64
import json
import logging
import os
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Optional

LOG = logging.getLogger("commons-node-agent")
MAX_RESULT_BYTES = 1 << 20


# --------------------------------------------------------------------------- owner schedule

def _hhmm(s: str) -> int:
	h, m = s.strip().split(":")
	return int(h) * 60 + int(m)


@dataclass
class Schedule:
	"""Local-time hours the owner allows. `only_between = "22:00-07:00"` may cross midnight; no value
	means any hour. `days` uses 0=Sunday..6=Saturday (the pool's numbering); empty means every day."""

	only_between: str = ""
	days: tuple = ()

	def windows(self, utc_offset_min: int) -> list[dict]:
		"""The same schedule in the form the pool's registry understands."""
		if not self.only_between and not self.days:
			return []
		start, end = ("00:00", "00:00")
		if self.only_between:
			start, end = [p.strip() for p in self.only_between.split("-")]
		w = {"start": start, "end": end, "utcOffsetMin": utc_offset_min}
		if self.days:
			w["days"] = list(self.days)
		return [w]

	def allows(self, now: float, utc_offset_min: int) -> bool:
		local = time.gmtime(now + utc_offset_min * 60)
		day = (local.tm_wday + 1) % 7  # Python Monday=0 -> pool Sunday=0
		minute = local.tm_hour * 60 + local.tm_min
		days = self.days or tuple(range(7))
		if not self.only_between:
			return day in days
		s, e = [_hhmm(p) for p in self.only_between.split("-")]
		if s == e:
			return day in days
		if s < e:
			return day in days and s <= minute < e
		return (day in days and minute >= s) or (((day + 6) % 7) in days and minute < e)


# --------------------------------------------------------------------------- local engines

def ws_send_once(url: str, text: str, timeout: float = 10.0) -> str:
	"""Minimal websocket client: connect, send one text frame, return the first text reply. Used only
	to tell a local Vosk-protocol server to warm its model. ws:// to this machine only."""
	u = urllib.parse.urlparse(url)
	if u.scheme != "ws" or u.hostname not in ("127.0.0.1", "localhost", "::1"):
		raise ValueError("warm hint endpoints must be ws:// on this machine")
	key = base64.b64encode(os.urandom(16)).decode()
	with socket.create_connection((u.hostname, u.port or 80), timeout=timeout) as s:
		s.sendall((f"GET {u.path or '/'} HTTP/1.1\r\nHost: {u.netloc}\r\nUpgrade: websocket\r\n"
			f"Connection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n").encode())
		buf = b""
		while b"\r\n\r\n" not in buf:
			chunk = s.recv(4096)
			if not chunk:
				raise OSError("closed during handshake")
			buf += chunk
		if b" 101 " not in buf.split(b"\r\n", 1)[0]:
			raise OSError("websocket upgrade refused")
		payload = text.encode()
		mask = os.urandom(4)
		masked = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
		n = len(payload)
		head = bytes([0x81]) + (bytes([0x80 | n]) if n < 126 else bytes([0x80 | 126]) + n.to_bytes(2, "big"))
		s.sendall(head + mask + masked)
		rest = buf.split(b"\r\n\r\n", 1)[1]
		while len(rest) < 2:
			rest += s.recv(4096)
		ln = rest[1] & 0x7F
		off = 2
		if ln == 126:
			while len(rest) < 4:
				rest += s.recv(4096)
			ln, off = int.from_bytes(rest[2:4], "big"), 4
		while len(rest) < off + ln:
			rest += s.recv(4096)
		return rest[off:off + ln].decode(errors="replace")


def http_json(url: str, data: Optional[bytes], headers: dict, timeout: float):
	req = urllib.request.Request(url, data=data, headers=headers, method="POST" if data is not None else "GET")
	with urllib.request.urlopen(req, timeout=timeout) as r:
		body = r.read(MAX_RESULT_BYTES + 1)
	if len(body) > MAX_RESULT_BYTES:
		raise ValueError("result too large")
	return body


@dataclass
class Model:
	"""One thing this machine offers. `kind`:
	  stream  a Vosk-protocol server that callers reach at `endpoint` (e.g. the live-whisper gpu mode
	          behind a reverse tunnel you set up). The agent advertises it and checks `health_url`;
	          it does not carry the audio.
	  http    a local HTTP service (e.g. the NLLB sidecar). The agent fetches the job input from the
	          pool, POSTs it to `url`, and returns the JSON answer."""

	capability: str
	model: str
	kind: str = "http"
	url: str = ""  # local service for kind=http
	endpoint: str = ""  # address callers use for kind=stream
	health_url: str = ""  # local, optional: only advertise while this answers 200
	warm_url: str = ""  # local ws:// for a warm hint (stream kind)
	vram_mb: Optional[int] = None

	def advert(self) -> dict:
		d = {"capability": self.capability, "model": self.model}
		if self.vram_mb is not None:
			d["vramMb"] = self.vram_mb
		if self.kind == "stream" and self.endpoint:
			d["endpoint"] = self.endpoint
		return d


# --------------------------------------------------------------------------- the agent

@dataclass
class Config:
	pool_url: str
	node_id: str
	credential: str
	hardware_owner: str = "member"
	models: list = field(default_factory=list)
	schedule: Schedule = field(default_factory=Schedule)
	pause_file: str = ""
	on_pause: list = field(default_factory=list)  # argv run when the agent pauses (e.g. stop your tunnel)
	on_resume: list = field(default_factory=list)
	labels: dict = field(default_factory=dict)
	poll_wait_sec: int = 25


class Agent:
	def __init__(self, cfg: Config, post: Callable[[str, dict], dict], clock: Callable[[], float] = time.time,
			utc_offset_min: Callable[[], int] = lambda: time.localtime().tm_gmtoff // 60,
			run_local: Optional[Callable[[Model, bytes], object]] = None,
			fetch_payload: Optional[Callable[[str], bytes]] = None,
			local_ok: Optional[Callable[[Model], bool]] = None,
			warm: Optional[Callable[[Model], None]] = None,
			run_hook: Callable[[list], None] = lambda argv: subprocess.run(argv, check=False, timeout=60)):
		self.cfg = cfg
		self.post = post
		self.clock = clock
		self.utc_offset = utc_offset_min
		self.run_local = run_local or self._run_local
		self.fetch_payload = fetch_payload or self._fetch_payload
		self.local_ok = local_ok or self._local_ok
		self.warm = warm or self._warm
		self.run_hook = run_hook
		self.lease_id: Optional[str] = None
		self.heartbeat_sec = 10
		self._was_accepting: Optional[bool] = None
		self.stop = threading.Event()

	# ---- owner controls

	def paused_by_file(self) -> bool:
		return bool(self.cfg.pause_file) and os.path.exists(self.cfg.pause_file)

	def accepting(self) -> bool:
		if self.paused_by_file():
			return False
		return self.cfg.schedule.allows(self.clock(), self.utc_offset())

	def reason(self) -> str:
		if self.paused_by_file():
			return f"paused (file {self.cfg.pause_file} exists; `pause`/`resume` toggle it)"
		if not self.cfg.schedule.allows(self.clock(), self.utc_offset()):
			return f"outside allowed hours ({self.cfg.schedule.only_between or 'any'}, days {list(self.cfg.schedule.days) or 'all'})"
		return "accepting work"

	def _transition_hooks(self, accepting: bool):
		if self._was_accepting is None or accepting == self._was_accepting:
			self._was_accepting = accepting
			return
		self._was_accepting = accepting
		argv = self.cfg.on_resume if accepting else self.cfg.on_pause
		if argv:
			try:
				self.run_hook(argv)
			except Exception as e:
				LOG.warning("hook failed: %s", e)

	# ---- pool protocol

	def _advert_models(self) -> list[dict]:
		return [m.advert() for m in self.cfg.models if self.local_ok(m)]

	def register(self) -> bool:
		adverts = self._advert_models()
		if not adverts:
			LOG.warning("no local model is healthy; not registering")
			return False
		reg = {"nodeId": self.cfg.node_id, "hardwareOwner": self.cfg.hardware_owner, "capabilities": adverts,
			"availability": self.cfg.schedule.windows(self.utc_offset()), "labels": self.cfg.labels,
			"maxConcurrent": 1, "paused": not self.accepting()}
		try:
			r = self.post("register", {"registration": reg, "credential": self.cfg.credential})
		except Exception as e:
			LOG.warning("register failed: %s", e)
			return False
		if not r.get("ok"):
			LOG.warning("pool refused registration: %s", r.get("error"))
			return False
		self.lease_id = r["leaseId"]
		self.heartbeat_sec = max(1, int(r.get("heartbeatSec", 10)))
		return True

	def heartbeat_once(self) -> bool:
		acc = self.accepting()
		self._transition_hooks(acc)
		if self.lease_id is None and not self.register():
			return False
		try:
			r = self.post("heartbeat", {"nodeId": self.cfg.node_id, "leaseId": self.lease_id, "paused": not acc,
				"availability": self.cfg.schedule.windows(self.utc_offset())})
		except Exception as e:
			LOG.info("heartbeat failed: %s", e)
			return False
		if not r.get("ok"):  # lease unknown (pool restarted or lease dropped): register again next beat
			self.lease_id = None
			return False
		return True

	def work_once(self) -> str:
		"""One poll cycle. Returns 'paused', 'no-lease', 'idle', 'job', 'refused' or 'hint'."""
		if not self.accepting():
			return "paused"  # nothing is polled while paused
		if self.lease_id is None:
			return "no-lease"
		try:
			r = self.post("poll", {"nodeId": self.cfg.node_id, "leaseId": self.lease_id, "waitMs": self.cfg.poll_wait_sec * 1000})
		except Exception as e:
			LOG.info("poll failed: %s", e)
			return "idle"
		if not r.get("ok"):
			self.lease_id = None
			return "no-lease"
		msg = r.get("message")
		if not msg:
			return "idle"
		if not self.accepting():  # paused while the poll was open: give the job back
			if msg.get("type") == "job":
				self._answer(msg["jobId"], False, error="node-paused")
			return "refused"
		if msg.get("type") == "hint":
			self._handle_hint(msg)
			return "hint"
		if msg.get("type") == "job":
			self._handle_job(msg)
			return "job"
		return "idle"

	def _answer(self, job_id, ok, result=None, error=None):
		try:
			self.post("result", {"nodeId": self.cfg.node_id, "leaseId": self.lease_id, "jobId": job_id, "ok": ok,
				**({"result": result} if ok else {"error": error or "error"})})
		except Exception as e:
			LOG.warning("could not post result: %s", e)

	def _model_for(self, capability, model) -> Optional[Model]:
		for m in self.cfg.models:
			if m.capability == capability and m.model == model:
				return m
		return None

	def _handle_job(self, msg):
		m = self._model_for(msg.get("capability"), msg.get("model"))
		if m is None or m.kind != "http":
			return self._answer(msg["jobId"], False, error="model-not-served-here")
		try:
			data = self.fetch_payload(msg["payloadRef"])
			result = self.run_local(m, data)
		except Exception as e:  # report the failure, never the input
			LOG.warning("job failed: %s", type(e).__name__)
			return self._answer(msg["jobId"], False, error=type(e).__name__)
		self._answer(msg["jobId"], True, result=result)

	def _handle_hint(self, msg):
		if msg.get("action") != "warm":
			return
		m = self._model_for(msg.get("capability"), msg.get("model"))
		if m is not None:
			try:
				self.warm(m)
			except Exception as e:
				LOG.info("warm failed: %s", type(e).__name__)

	# ---- default I/O (replaced in tests)

	def _fetch_payload(self, ref: str) -> bytes:
		pool, u = urllib.parse.urlparse(self.cfg.pool_url), urllib.parse.urlparse(ref)
		if (u.scheme, u.netloc) != (pool.scheme, pool.netloc):
			raise ValueError("payload is not on the pool host")  # the pool cannot point this machine elsewhere
		return http_json(ref, None, {"Authorization": f"Bearer {self.lease_id}"}, 30)

	def _run_local(self, m: Model, data: bytes):
		return json.loads(http_json(m.url, data, {"Content-Type": "application/octet-stream"}, 120))

	def _local_ok(self, m: Model) -> bool:
		if not m.health_url:
			return True
		try:
			http_json(m.health_url, None, {}, 3)
			return True
		except Exception:
			return False

	def _warm(self, m: Model):
		if m.warm_url:
			ws_send_once(m.warm_url, json.dumps({"warm": 1}))

	# ---- loops

	def run(self):
		threading.Thread(target=self._heartbeat_loop, daemon=True).start()
		while not self.stop.is_set():
			if self.work_once() in ("paused", "no-lease", "idle"):
				self.stop.wait(1.0 if self.accepting() else 5.0)

	def _heartbeat_loop(self):
		while not self.stop.is_set():
			self.heartbeat_once()
			self.stop.wait(self.heartbeat_sec)

	def shutdown(self):
		self.stop.set()
		if self.lease_id:
			try:
				self.post("deregister", {"nodeId": self.cfg.node_id, "leaseId": self.lease_id})
			except Exception:
				pass


# --------------------------------------------------------------------------- config and CLI

def default_config_path() -> Path:
	return Path(os.environ.get("XDG_CONFIG_HOME", Path.home() / ".config")) / "commons-node" / "config.toml"


def load_config(path: Path) -> Config:
	import tomllib
	raw = tomllib.loads(path.read_text())
	base = path.parent
	cred = raw.get("credential") or (base / raw.get("credential_file", "credential")).read_text().strip()
	sched = raw.get("schedule", {})
	models = [Model(capability=m["capability"], model=m["model"], kind=m.get("kind", "http"), url=m.get("url", ""),
		endpoint=m.get("endpoint", ""), health_url=m.get("health_url", ""), warm_url=m.get("warm_url", ""),
		vram_mb=m.get("vram_mb")) for m in raw.get("models", [])]
	return Config(
		pool_url=raw["pool_url"].rstrip("/"), node_id=raw["node_id"], credential=cred,
		hardware_owner=raw.get("hardware_owner", "member"), models=models,
		schedule=Schedule(sched.get("only_between", ""), tuple(sched.get("days", ()))),
		pause_file=str(raw.get("pause_file") or (base / "PAUSED")),
		on_pause=raw.get("on_pause", []), on_resume=raw.get("on_resume", []),
		labels=raw.get("labels", {}), poll_wait_sec=int(raw.get("poll_wait_sec", 25)),
	)


def http_post_factory(cfg: Config):
	def post(op: str, body: dict) -> dict:
		req = urllib.request.Request(f"{cfg.pool_url}/node/{op}", data=json.dumps(body).encode(), method="POST",
			headers={"Content-Type": "application/json"})
		try:
			with urllib.request.urlopen(req, timeout=cfg.poll_wait_sec + 10) as r:
				return json.loads(r.read() or b"{}")
		except urllib.error.HTTPError as e:
			try:
				return json.loads(e.read() or b"{}")
			except ValueError:
				return {"ok": False, "error": f"http-{e.code}"}
	return post


def main(argv=None) -> int:
	ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
	ap.add_argument("command", choices=["run", "pause", "resume", "status"])
	ap.add_argument("--config", type=Path, default=default_config_path())
	args = ap.parse_args(argv)
	logging.basicConfig(level=os.environ.get("COMMONS_NODE_LOG", "INFO"), format="%(asctime)s %(levelname)s %(message)s")
	cfg = load_config(args.config)
	if args.command == "pause":
		Path(cfg.pause_file).touch()
		print(f"paused: {cfg.pause_file} created. The agent stops taking work within seconds.")
		return 0
	if args.command == "resume":
		Path(cfg.pause_file).unlink(missing_ok=True)
		print("resumed (subject to your allowed hours).")
		return 0
	agent = Agent(cfg, http_post_factory(cfg))
	if args.command == "status":
		print(agent.reason())
		return 0
	LOG.info("starting node %s against %s; %s", cfg.node_id, cfg.pool_url, agent.reason())
	try:
		agent.run()
	except KeyboardInterrupt:
		pass
	finally:
		agent.shutdown()
	return 0


if __name__ == "__main__":
	sys.exit(main())
