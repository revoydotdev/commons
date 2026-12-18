# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
"""Upstream selection for the live-whisper router. Standard library only, no network, no GPU.

The router asks this module three questions, and app.py does the actual I/O:

  1. Which ASR upstreams exist?          parse_upstreams(env), merge_candidates(...)
  2. Which of them should be tried now?  UpstreamSelector.ordered(now)
  3. If none, may the hosted API be used?  decide_route(...)

Hosted fallback is off unless LW_ALLOW_HOSTED_FALLBACK=1, and when a compute pool is in use a
group's 'owned-only' policy (hostedFallbackAllowed=false in the lookup answer) also forbids it.
"""

from __future__ import annotations

import json
import time
from dataclasses import dataclass
from typing import Callable, Iterable, Mapping, Optional

DEFAULT_UPSTREAM = "ws://127.0.0.1:2702"
_TRUE = {"1", "true", "yes", "on"}


@dataclass(frozen=True)
class Candidate:
	url: str
	node_id: Optional[str] = None  # set for pool-provided upstreams
	source: str = "static"  # "static" | "pool"


@dataclass(frozen=True)
class Route:
	kind: str  # "upstream" | "hosted" | "none"
	candidates: tuple = ()
	reason: str = ""


def _valid_url(u: str) -> bool:
	return u.startswith("ws://") or u.startswith("wss://")


def parse_upstreams(env: Mapping[str, str]) -> list[str]:
	"""WHISPER_UPSTREAMS (comma or whitespace separated, in priority order) wins. Otherwise the
	single WHISPER_TUNNEL_URL / LW_UPSTREAM of earlier releases, otherwise the usual tunnel port.
	Entries that are not ws:// or wss:// are dropped, and duplicates keep their first position."""
	raw = (env.get("WHISPER_UPSTREAMS") or "").replace(",", " ").split()
	if not raw:
		single = env.get("WHISPER_TUNNEL_URL") or env.get("LW_UPSTREAM")
		raw = [single] if single else ([] if env.get("LW_POOL_URL") else [DEFAULT_UPSTREAM])
	out: list[str] = []
	for u in raw:
		u = u.strip()
		if _valid_url(u) and u not in out:
			out.append(u)
	return out


def hosted_fallback_allowed(env: Mapping[str, str]) -> bool:
	return str(env.get("LW_ALLOW_HOSTED_FALLBACK", "")).strip().lower() in _TRUE


class UpstreamSelector:
	"""Ordered upstreams with a per-URL cool-down after a failure, so a dead first entry does not
	cost a connect timeout on every attempt while a healthy second one is waiting."""

	def __init__(self, urls: Iterable[str], cooldown_sec: float = 20.0, clock: Callable[[], float] = time.monotonic):
		self.urls = list(urls)
		self.cooldown = cooldown_sec
		self.clock = clock
		self._down_until: dict[str, float] = {}

	def mark_failed(self, url: str) -> None:
		self._down_until[url] = self.clock() + self.cooldown

	def mark_ok(self, url: str) -> None:
		self._down_until.pop(url, None)

	def ordered(self) -> list[Candidate]:
		now = self.clock()
		return [Candidate(u) for u in self.urls if self._down_until.get(u, 0.0) <= now]

	def state(self) -> dict:
		now = self.clock()
		return {u: ("cooling-down" if self._down_until.get(u, 0.0) > now else "untried-or-ok") for u in self.urls}


def merge_candidates(pool: Iterable[Candidate], static: Iterable[Candidate]) -> list[Candidate]:
	"""Pool answers come first (the pool already ranked them: warm, least loaded, preferred owner),
	then the operator's static list. Same URL twice keeps the first."""
	out: list[Candidate] = []
	seen: set[str] = set()
	for c in list(pool) + list(static):
		if c.url not in seen:
			seen.add(c.url)
			out.append(c)
	return out


def decide_route(candidates: list[Candidate], hosted_allowed: bool, hosted_configured: bool,
		pool_allows_hosted: Optional[bool] = None) -> Route:
	"""Upstream if any is available. Hosted only when the operator allows it, it is configured, and
	(when a pool answered) the group's policy allows it. Otherwise an explicit "none", never a silent
	hosted call."""
	if candidates:
		return Route("upstream", tuple(candidates))
	if not hosted_allowed:
		return Route("none", reason="no owned upstream available; hosted fallback is disabled (LW_ALLOW_HOSTED_FALLBACK)")
	if pool_allows_hosted is False:
		return Route("none", reason="no owned upstream available; the group's hardware policy is owned-only")
	if not hosted_configured:
		return Route("none", reason="no owned upstream available; hosted fallback is allowed but no API key is configured")
	return Route("hosted", reason="no owned upstream available")


# --------------------------------------------------------------------------- pool lookup

def parse_lookup_response(body: object) -> tuple[list[Candidate], Optional[bool]]:
	"""Reads the pool's lookup answer. Returns (candidates, hostedFallbackAllowed or None if absent).
	Anything malformed gives no candidates, and None so the operator's setting alone decides."""
	if isinstance(body, (str, bytes)):
		try:
			body = json.loads(body)
		except ValueError:
			return [], None
	if not isinstance(body, dict):
		return [], None
	allow = body.get("hostedFallbackAllowed")
	out = []
	for c in body.get("candidates") or []:
		if isinstance(c, dict) and isinstance(c.get("endpoint"), str) and _valid_url(c["endpoint"]):
			out.append(Candidate(c["endpoint"], node_id=c.get("nodeId") if isinstance(c.get("nodeId"), str) else None, source="pool"))
	return out, (allow if isinstance(allow, bool) else None)


class PoolLookup:
	"""Cached pool lookup. `fetch()` does the HTTP call and returns the decoded JSON body; a failure
	is treated as "pool unreachable" (no candidates, policy unknown) and is not cached for long."""

	def __init__(self, fetch: Optional[Callable[[], object]], ttl_sec: float = 5.0, clock: Callable[[], float] = time.monotonic):
		self.fetch = fetch
		self.ttl = ttl_sec
		self.clock = clock
		self._at = -1e9
		self._val: tuple[list[Candidate], Optional[bool]] = ([], None)
		self.errors = 0

	@property
	def enabled(self) -> bool:
		return self.fetch is not None

	def lookup(self) -> tuple[list[Candidate], Optional[bool]]:
		if self.fetch is None:
			return [], None
		now = self.clock()
		if now - self._at < self.ttl:
			return self._val
		self._at = now
		try:
			self._val = parse_lookup_response(self.fetch())
		except Exception:
			self.errors += 1
			self._val = ([], None)
		return self._val


# --------------------------------------------------------------------------- usage accounting

class StreamAccount:
	"""Tracks which engine a stream is on so usage can be reported per stretch: how long, on which
	node (or hosted). Holds no audio, text or member identifiers."""

	def __init__(self, clock: Callable[[], float] = time.monotonic):
		self.clock = clock
		self._cur: Optional[tuple[Optional[str], bool, float]] = None

	def on_hosted(self) -> bool:
		return self._cur is not None and self._cur[1]

	def start(self, node_id: Optional[str], hosted: bool = False) -> Optional[dict]:
		prev = self.stop()
		self._cur = (node_id, hosted, self.clock())
		return prev

	def stop(self, ok: bool = True) -> Optional[dict]:
		if self._cur is None:
			return None
		node_id, hosted, t0 = self._cur
		self._cur = None
		return {"nodeId": node_id, "hosted": hosted, "durationMs": int(max(0.0, self.clock() - t0) * 1000), "ok": ok}
