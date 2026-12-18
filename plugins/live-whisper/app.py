"""Commons live-whisper: Vosk-protocol websocket server for Talk live captions.

Nextcloud's live_transcription ExApp sends each speaker's audio to
LT_VOSK_SERVER_URL using the vosk-server websocket protocol, and this server
answers in the same protocol:

  text  {"config": {"sample_rate": 48000, "language": "en"}}  -> {"success": true|false}
        (the very first config only gets a reply when it carries "language", like vosk-server)
  bin   s16le mono PCM (about 400 ms per message)               -> {"partial": "..."} or {"text": "..."}
  text  {"eof" : 1}                                            -> {"text": "..."}, then close
  text  {"reset" : 1}                                          -> {"text": "..."}

The client waits for one reply per audio message before sending the next, so replies must be
immediate. Audio is only buffered on receipt; transcription runs in the background and each
reply carries whatever is newest: a finished sentence first ("text"), otherwise the current
partial.

Modes (LW_MODE):
  gpu     Whisper on a local CUDA GPU (faster-whisper).
  router  Proxies each stream to the first reachable upstream (Vosk-protocol ASR servers on
          community-owned hardware): the ordered WHISPER_UPSTREAMS list, the single
          WHISPER_TUNNEL_URL of earlier releases, and/or nodes found through the compute pool
          (WHISPER_POOL_URL). When none is reachable the stream gets empty captions, unless
          LW_ALLOW_HOSTED_FALLBACK=1, in which case a hosted engine handles it: OpenRouter's
          Whisper, or MiniMax asr-1.0 when MINIMAX_API_KEY is set. Sentences only, no partials.
          Hosted fallback is off by default. See upstreams.py for the selection rules.

HTTP GET /healthz on the same port reports the mode, model state and open streams.
"""

import asyncio
import io
import json
import logging
import os
import re
import time
import wave
from http import HTTPStatus

import numpy as np
import websockets as ws
from websockets.asyncio.client import connect as ws_connect
from websockets.asyncio.server import serve

from upstreams import (Candidate, PoolLookup, StreamAccount, UpstreamSelector, decide_route,
	hosted_fallback_allowed, merge_candidates, parse_upstreams)

MODE = os.environ.get("LW_MODE", "gpu")
HOST = os.environ.get("LW_HOST", "127.0.0.1")
PORT = int(os.environ.get("LW_PORT", "2702"))
# Ordered upstream list; WHISPER_TUNNEL_URL (one entry) keeps working. See upstreams.parse_upstreams.
UPSTREAMS = parse_upstreams(os.environ)
UPSTREAM_COOLDOWN_SEC = float(os.environ.get("LW_UPSTREAM_COOLDOWN_SEC", "20"))
# Hosted APIs receive caption audio, so they are opt-in. Before this setting existed the router used
# them whenever its upstream was down.
ALLOW_HOSTED = hosted_fallback_allowed(os.environ)
# Compute pool (plugins/compute). The router asks it which owned nodes can serve captions right now.
POOL_URL = os.environ.get("WHISPER_POOL_URL", "").rstrip("/")
POOL_TOKEN = os.environ.get("LW_POOL_TOKEN", "")
POOL_GROUP = os.environ.get("LW_POOL_GROUP", "")
POOL_CAPABILITY = os.environ.get("LW_POOL_CAPABILITY", "ai-captions")
POOL_MODEL = os.environ.get("LW_POOL_MODEL", "")
MODEL_NAME = os.environ.get("LW_MODEL", "large-v3-turbo")
IDLE_UNLOAD_SEC = int(os.environ.get("LW_IDLE_UNLOAD_SEC", "600"))
PARTIAL_EVERY_SEC = float(os.environ.get("LW_PARTIAL_EVERY_SEC", "0.8"))
END_SILENCE_SEC = float(os.environ.get("LW_END_SILENCE_SEC", "0.7"))
MAX_UTTERANCE_SEC = float(os.environ.get("LW_MAX_UTTERANCE_SEC", "12"))
# How long a reply may wait for a sentence that was just finished, so it goes out now rather than on the
# next audio message (~0.4 s later). Only worth it with a fast engine (Parakeet ~30 ms); 0 = never wait.
FINAL_WAIT_SEC = float(os.environ.get("LW_FINAL_WAIT_SEC", "0"))
OPENROUTER_KEY = os.environ.get("OPENROUTER_API_KEY", "")
OPENROUTER_MODEL = os.environ.get("LW_OPENROUTER_MODEL", "openai/whisper-1")
OPENROUTER_URL = os.environ.get("LW_OPENROUTER_URL", "https://openrouter.ai/api/v1/audio/transcriptions")
MINIMAX_KEY = os.environ.get("MINIMAX_API_KEY", "")
MINIMAX_MODEL = os.environ.get("LW_MINIMAX_MODEL", "asr-1.0")
MINIMAX_URL = os.environ.get("LW_MINIMAX_URL", "https://api.minimax.io/v1/speech_to_text")

# Router resilience: a stream on the hosted fallback re-tries the GPU this often and moves back
# when it answers; hosted requests are retried on 429/5xx and limited to a few at once.
GPU_RETRY_SEC = float(os.environ.get("LW_GPU_RETRY_SEC", "20"))
UPSTREAM_REPLY_SEC = float(os.environ.get("LW_UPSTREAM_REPLY_SEC", "8"))
FALLBACK_TRIES = int(os.environ.get("LW_FALLBACK_TRIES", "3"))
FALLBACK_CONCURRENCY = int(os.environ.get("LW_FALLBACK_CONCURRENCY", "3"))

# Call-driven warm-up. The router reads the Talk active-calls count (commons-talk-calls.timer
# writes it every 30 s) and, while a call is on, pings the GPU server with {"warm": 1} every WARM_EVERY_SEC.
# The GPU server loads its model on a ping and unloads IDLE_UNLOAD_SEC after the last ping or caption audio.
CALLS_FILE = os.environ.get("LW_CALLS_FILE", "/var/lib/node_exporter/textfile_collector/commons_talk_calls.prom")
CALLS_POLL_SEC = float(os.environ.get("LW_CALLS_POLL_SEC", "15"))
CALLS_STALE_SEC = float(os.environ.get("LW_CALLS_STALE_SEC", "300"))
WARM_EVERY_SEC = float(os.environ.get("LW_WARM_EVERY_SEC", "60"))

SR = 16000  # Whisper's rate
LOG = logging.getLogger("live-whisper")

# Whisper invents these on silence, breath and room noise.
HALLUCINATIONS = re.compile(
	r"^\W*(thank you|thanks|thanks for watching|thank you for watching|bye|you|"
	r"subtitles by.*|amara\.org.*|\.+|"
	r"(uh+|um+|hm+|mm+|mhm|ah+|er+|oh)(\W+(uh+|um+|hm+|mm+|mhm|ah+|er+|oh))*)\W*$",  # Parakeet writes breath/noise as "Uh"
	re.I,
)

# Whisper language codes. The ExApp offers a wider list; anything else is refused like Vosk does.
WHISPER_LANGS = set(
	"af am ar as az ba be bg bn bo br bs ca cs cy da de el en es et eu fa fi fo fr gl gu ha haw he "
	"hi hr ht hu hy id is it ja jw ka kk km kn ko la lb ln lo lt lv mg mi mk ml mn mr ms mt my ne "
	"nl nn no oc pa pl ps pt ro ru sa sd si sk sl sn so sq sr su sv sw ta te tg th tk tl tr tt uk "
	"ur uz vi yi yo zh yue".split()
)


# --------------------------------------------------------------------------- Whisper (gpu mode)

class Engine:
	"""One shared model, loaded on first use and unloaded after IDLE_UNLOAD_SEC without streams."""

	def __init__(self):
		self.model = None
		self.lock = asyncio.Lock()  # one transcription at a time on the GPU
		self.streams = 0
		self.last_used = time.monotonic()

	async def ensure(self):
		if self.model is None:
			from faster_whisper import WhisperModel
			t = time.monotonic()
			self.model = await asyncio.to_thread(WhisperModel, MODEL_NAME, device="cuda", compute_type="float16")
			LOG.info("loaded %s in %.1fs", MODEL_NAME, time.monotonic() - t)

	async def transcribe(self, audio: np.ndarray, lang: str, final: bool) -> str:
		await self.ensure()
		async with self.lock:
			self.last_used = time.monotonic()
			return await asyncio.to_thread(self._run, audio, lang, final)

	def _run(self, audio, lang, final):
		segments, _ = self.model.transcribe(
			audio,
			language=lang,
			beam_size=5 if final else 1,
			vad_filter=final,
			condition_on_previous_text=False,
			without_timestamps=True,
			no_speech_threshold=0.6,
		)
		return clean(" ".join(s.text.strip() for s in segments if s.no_speech_prob < 0.6))

	def touch(self):
		self.last_used = time.monotonic()

	async def idle_reaper(self):
		while True:
			await asyncio.sleep(30)
			if self.model is not None and self.streams == 0 and time.monotonic() - self.last_used > IDLE_UNLOAD_SEC:
				async with self.lock:
					self.model = None
				import gc
				import sys
				gc.collect()
				torch = sys.modules.get("torch")
				if torch is not None and torch.cuda.is_available():
					torch.cuda.empty_cache()  # hand the VRAM back, not just to torch's cache
				LOG.info("unloaded model after %ss without a call or caption audio", IDLE_UNLOAD_SEC)


class OpenRouterEngine:
	"""Fallback for router mode: a hosted file-transcription API, finished sentences only.
	MiniMax asr-1.0 when MINIMAX_API_KEY is set, otherwise OpenRouter's Whisper."""

	streams = 0

	def __init__(self):
		if MINIMAX_KEY:
			self.model, self.url, self.key = "minimax", MINIMAX_URL, MINIMAX_KEY
			self.fields = lambda lang: (("model", MINIMAX_MODEL),) + ((("language", lang),) if lang else ())
		else:
			self.model, self.url, self.key = "openrouter", OPENROUTER_URL, OPENROUTER_KEY
			self.fields = lambda lang: (("model", OPENROUTER_MODEL), ("language", lang), ("response_format", "json"))

	async def transcribe(self, audio: np.ndarray, lang: str, final: bool) -> str:
		if not final or not self.key:
			return ""
		# A few at a time across all streams: a meeting's worth of parallel requests is what drew 429s.
		async with FALLBACK_SLOTS:
			return await asyncio.to_thread(self._post, audio, lang)

	def _post(self, audio, lang):
		import urllib.request
		import uuid
		buf = io.BytesIO()
		with wave.open(buf, "wb") as w:
			w.setnchannels(1)
			w.setsampwidth(2)
			w.setframerate(SR)
			w.writeframes((np.clip(audio, -1, 1) * 32767).astype(np.int16).tobytes())
		boundary = uuid.uuid4().hex
		parts = []
		for k, v in self.fields(lang):
			parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode())
		parts.append(
			f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.wav"\r\n'
			f"Content-Type: audio/wav\r\n\r\n".encode() + buf.getvalue() + b"\r\n"
		)
		parts.append(f"--{boundary}--\r\n".encode())
		req = urllib.request.Request(
			self.url,
			data=b"".join(parts),
			headers={"Authorization": f"Bearer {self.key}", "Content-Type": f"multipart/form-data; boundary={boundary}"},
		)
		import urllib.error
		for attempt in range(FALLBACK_TRIES):
			try:
				with urllib.request.urlopen(req, timeout=20) as r:
					return clean(json.loads(r.read()).get("text", ""))
			except urllib.error.HTTPError as e:
				# 429 (rate limit) and 5xx are worth another go after a short pause; anything else is not.
				retry = e.code == 429 or e.code >= 500
				LOG.warning("%s transcription failed (attempt %d): HTTP %s", self.model, attempt + 1, e.code)
				STATE["fallback_errors"] += 1
				if not retry or attempt + 1 == FALLBACK_TRIES:
					break
				ra = e.headers.get("Retry-After") if e.headers else None
				time.sleep(min(8.0, float(ra)) if ra and ra.replace(".", "", 1).isdigit() else 1.5 * (attempt + 1))
			except Exception as e:  # a lost sentence is better than a dead stream
				LOG.warning("%s transcription failed: %s", self.model, e)
				STATE["fallback_errors"] += 1
				break
		STATE["fallback_dropped"] += 1
		return ""


class NullEngine:
	"""Engine for a stream with no owned upstream and no permitted hosted fallback. It transcribes
	nothing: the caller sees empty captions, and health reports the refusal."""

	model = "none"
	key = ""
	streams = 0

	async def transcribe(self, audio, lang: str, final: bool) -> str:
		return ""


def clean(text: str) -> str:
	text = re.sub(r"\s+", " ", text).strip()
	return "" if HALLUCINATIONS.match(text) else text


# --------------------------------------------------------------------------- one audio stream

class Stream:
	def __init__(self, engine):
		self.engine = engine
		self.in_rate = 48000
		self.lang = "en"
		self.utt = []  # 16 kHz float32 chunks of the current utterance
		self.utt_len = 0
		self.speaking = False
		self.silence = 0.0
		self.noise = 0.003  # adaptive noise floor (RMS)
		self.finals: list[str] = []
		self.partial = ""
		self.partial_task = None
		self.last_partial_at = 0.0
		self.pending = set()
		self.gen = 0  # utterance number, so a late partial never lands on the next utterance

	def feed(self, pcm: bytes):
		x = np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768.0
		step = max(1, round(self.in_rate / SR))
		if step > 1:
			x = x[: len(x) - len(x) % step].reshape(-1, step).mean(axis=1)
		dur = len(x) / SR
		rms = float(np.sqrt(np.mean(x * x))) if len(x) else 0.0
		voiced = rms > max(0.006, self.noise * 3)
		if not voiced:
			self.noise = 0.95 * self.noise + 0.05 * rms
		if voiced:
			self.speaking = True
			self.silence = self._trailing_silence(x, max(0.006, self.noise * 3))
		elif self.speaking:
			self.silence += dur
		if self.speaking:
			self.utt.append(x)
			self.utt_len += len(x)
		if self.speaking and (self.silence >= END_SILENCE_SEC or self.utt_len / SR >= MAX_UTTERANCE_SEC):
			self.finish()
		elif self.speaking and self.utt_len / SR >= 0.8:
			self.maybe_partial()

	@staticmethod
	def _trailing_silence(x, threshold):
		"""Seconds of quiet at the end of a voiced message, in 20 ms frames, so the end of a sentence is
		found to within 20 ms instead of to the next whole message."""
		n = 320
		frames = len(x) // n
		quiet = 0
		for i in range(frames - 1, -1, -1):
			f = x[i * n:(i + 1) * n]
			if float(np.sqrt(np.mean(f * f))) > threshold:
				break
			quiet += 1
		return quiet * n / SR

	def finish(self):
		if self.utt_len / SR >= 0.4:
			audio = np.concatenate(self.utt)
			t = asyncio.create_task(self._final(audio))
			self.pending.add(t)
			t.add_done_callback(self.pending.discard)
		self.utt, self.utt_len, self.speaking, self.silence = [], 0, False, 0.0
		self.partial = ""
		self.gen += 1

	async def _final(self, audio):
		text = await self.engine.transcribe(audio, self.lang, final=True)
		if text:
			self.finals.append(text)

	def maybe_partial(self):
		now = time.monotonic()
		if self.partial_task and not self.partial_task.done():
			return
		if now - self.last_partial_at < PARTIAL_EVERY_SEC:
			return
		self.last_partial_at = now
		audio = np.concatenate(self.utt)
		self.partial_task = asyncio.create_task(self._partial(audio))

	async def _partial(self, audio):
		gen = self.gen
		text = await self.engine.transcribe(audio, self.lang, final=False)
		if self.speaking and gen == self.gen:  # the utterance may have ended (or a new one begun) while this ran
			self.partial = text

	def reply(self) -> str:
		if self.finals:
			return json.dumps({"text": self.finals.pop(0)})
		return json.dumps({"partial": self.partial})

	async def drain(self) -> str:
		if self.speaking:
			self.finish()
		if self.pending:
			await asyncio.wait(self.pending, timeout=15)
		text = " ".join(self.finals)
		self.finals.clear()
		return json.dumps({"text": text})


def _parse_config(msg: str):
	try:
		cfg = json.loads(msg).get("config")
	except (json.JSONDecodeError, AttributeError):
		cfg = None
	return cfg or None


def _is(msg, key: str) -> bool:
	return isinstance(msg, str) and msg.replace(" ", "") == '{"%s":1}' % key


def expects_reply(msg) -> bool:
	"""Vosk protocol: every message gets one reply except a config that carries no language."""
	if not isinstance(msg, str):
		return True
	cfg = _parse_config(msg)
	return cfg is None or "language" in cfg


async def local_step(s: "Stream", engine, msg):
	"""One client message handled here. Returns (reply or None, stream_done)."""
	if isinstance(msg, str):
		if _is(msg, "warm"):
			# A call is on (router, see call_watch): load now so the first captions are not ~25 s late.
			if isinstance(engine, Engine):
				engine.touch()
				if engine.model is None:
					asyncio.get_running_loop().create_task(engine.ensure())
				return json.dumps({"warm": True, "loaded": engine.model is not None}), True
			return json.dumps({"warm": False}), True
		if _is(msg, "eof"):
			return await s.drain(), True
		if _is(msg, "reset"):
			return await s.drain(), False
		cfg = _parse_config(msg)
		if not cfg:
			return s.reply(), False
		if "sample_rate" in cfg:
			s.in_rate = int(float(cfg["sample_rate"]))
		if "language" in cfg:
			lang = str(cfg["language"]).split("-")[0].lower()
			ok = lang in WHISPER_LANGS
			if ok:
				if lang != s.lang:
					s.finish()
				s.lang = lang
			if ok and isinstance(engine, Engine):
				await engine.ensure()
			return json.dumps({"success": ok}), False
		return None, False
	s.feed(msg)
	if FINAL_WAIT_SEC and s.pending and not s.finals:
		await asyncio.wait(s.pending, timeout=FINAL_WAIT_SEC)
	return s.reply(), False


async def handle_local(conn, engine, first=None):
	s = Stream(engine)
	engine.streams += 1
	try:
		async for msg in _with_first(conn, first):
			reply, done = await local_step(s, engine, msg)
			if reply is not None:
				await conn.send(reply)
			if done:
				break
	except ws.exceptions.ConnectionClosed:
		pass
	finally:
		engine.streams -= 1
		if isinstance(engine, Engine):
			engine.touch()
		LOG.info("stream closed (lang=%s)", s.lang)


async def _with_first(conn, first):
	if first is not None:
		yield first
	async for m in conn:
		yield m


# --------------------------------------------------------------------------- router mode

class RouterStream:
	"""One caller stream in router mode, in lock-step with the client (one reply per message).

	Each message goes to the connected upstream when there is one. A failed send or a late reply moves
	the stream to the local engine for that very message (the client is never left without its reply):
	the hosted engine when hosted fallback is permitted (see upstreams.decide_route), otherwise
	NullEngine, which yields empty captions. While off an upstream the candidates are re-dialled every
	GPU_RETRY_SEC and, once one answers, the stream's config is replayed and the stream moves back.
	"""

	def __init__(self, hosted):
		self.hosted = hosted  # OpenRouterEngine or None
		self.local = Stream(NULL_ENGINE)
		self.up = None
		self.node_id = None
		self.configs: list[str] = []  # config messages so far, replayed on every (re)connect
		self.next_dial = 0.0
		self.account = StreamAccount()

	def engine_name(self) -> str:
		return self.local.engine.model

	async def candidates(self):
		pool, pool_allows = await asyncio.to_thread(POOL.lookup)
		return merge_candidates(pool, SELECTOR.ordered()), pool_allows

	async def dial(self) -> bool:
		self.next_dial = time.monotonic() + GPU_RETRY_SEC
		cands, pool_allows = await self.candidates()
		for c in cands:
			try:
				up = await asyncio.wait_for(ws_connect(c.url, max_size=None, ping_interval=20), 3)
				for cfg in self.configs:
					await up.send(cfg)
					if expects_reply(cfg):
						await asyncio.wait_for(up.recv(), UPSTREAM_REPLY_SEC)
			except Exception as e:
				LOG.info("upstream %s unavailable (%s)", c.node_id or c.url, type(e).__name__)
				if c.source == "static":
					SELECTOR.mark_failed(c.url)
				continue
			SELECTOR.mark_ok(c.url)
			self.up, self.node_id = up, c.node_id
			self._report(self.account.start(c.node_id))
			return True
		route = decide_route([], ALLOW_HOSTED, self.hosted is not None, pool_allows)
		self.local.engine = self.hosted if route.kind == "hosted" else NULL_ENGINE
		if route.kind == "none":
			STATE["no_capacity"] += 1
			STATE["last_refusal"] = route.reason
			LOG.warning("%s", route.reason)
		else:
			if not self.account.on_hosted():
				self._report(self.account.start(None, hosted=True))
		return False

	def _report(self, rep):
		if rep and POOL.enabled and POOL_URL:
			asyncio.get_running_loop().create_task(asyncio.to_thread(post_usage, rep))

	async def drop_up(self, why: str):
		LOG.warning("upstream lost mid-stream (%s); moving the stream to the local engine", why)
		STATE["upstream_lost"] += 1
		up, self.up, self.node_id = self.up, None, None
		self._report(self.account.stop(ok=False))
		self.next_dial = time.monotonic() + GPU_RETRY_SEC
		try:
			await up.close()
		except Exception:
			pass

	async def step(self, msg):
		if isinstance(msg, str) and _parse_config(msg) is not None:
			self.configs.append(msg)
			await local_step(self.local, self.local.engine, msg)  # keep the local engine's rate and language current
		if self.up is None and time.monotonic() >= self.next_dial:
			was_local = STATE_ON_FALLBACK.get(id(self), False)
			if await self.dial():
				if was_local:
					STATE["returned_to_gpu"] += 1
					LOG.info("upstream back; stream returns to it")
				STATE_ON_FALLBACK[id(self)] = False
		if self.up is not None:
			try:
				await self.up.send(msg)
				reply = await asyncio.wait_for(self.up.recv(), UPSTREAM_REPLY_SEC) if expects_reply(msg) else None
				if self.local.finals and reply is not None and not isinstance(msg, str) and '"partial"' in reply:
					# Sentences the local engine finished before the switch go out in place of upstream partials
					# (never in place of an upstream sentence, which would lose it).
					return json.dumps({"text": self.local.finals.pop(0)}), False
				return reply, _is(msg, "eof")
			except (ws.exceptions.ConnectionClosed, asyncio.TimeoutError, OSError) as e:
				await self.drop_up(type(e).__name__)
		STATE_ON_FALLBACK[id(self)] = True
		if not isinstance(msg, str) or _parse_config(msg) is None:
			return await local_step(self.local, self.local.engine, msg)
		cfg = _parse_config(msg)
		return (json.dumps({"success": str(cfg.get("language", "")).split("-")[0].lower() in WHISPER_LANGS}) if "language" in cfg else None), False

	async def close(self):
		STATE_ON_FALLBACK.pop(id(self), None)
		self._report(self.account.stop())
		if self.up is not None:
			try:
				await self.up.close()
			except Exception:
				pass


def _pool_request(path: str, body: dict, timeout: float = 5.0):
	import urllib.request
	req = urllib.request.Request(POOL_URL + path, data=json.dumps(body).encode(), method="POST",
		headers={"Content-Type": "application/json", **({"Authorization": f"Bearer {POOL_TOKEN}"} if POOL_TOKEN else {})})
	with urllib.request.urlopen(req, timeout=timeout) as r:
		return json.loads(r.read() or b"{}")


def _pool_job() -> dict:
	return {"capability": POOL_CAPABILITY, "groupId": POOL_GROUP, **({"model": POOL_MODEL} if POOL_MODEL else {})}


def post_usage(rep: dict):
	"""Tells the pool how long a stretch of a stream ran and where. Best effort; no audio or text."""
	try:
		_pool_request("/report-stream", {**_pool_job(), "nodeId": rep["nodeId"], "hosted": rep["hosted"],
			"durationMs": rep["durationMs"], "ok": rep["ok"]})
	except Exception as e:
		LOG.info("usage report failed (%s)", type(e).__name__)


SELECTOR = UpstreamSelector(UPSTREAMS, UPSTREAM_COOLDOWN_SEC)
POOL = PoolLookup((lambda: _pool_request("/lookup", _pool_job())) if POOL_URL and POOL_GROUP else None)
NULL_ENGINE = NullEngine()


def read_active_calls(path: str = CALLS_FILE, now: float | None = None) -> int:
	"""Reads the Talk active-calls gauge from the probe's textfile; -1 when missing, unreadable or stale."""
	try:
		st = os.stat(path)
		if (now if now is not None else time.time()) - st.st_mtime > CALLS_STALE_SEC:
			return -1
		with open(path) as f:
			for line in f:
				if line.startswith("commons_talk_active_calls "):
					return int(float(line.split()[1]))
	except (OSError, ValueError, IndexError):
		pass
	return -1


async def warm_upstream() -> bool:
	"""Asks the pool (and the first static upstream) to load their model. True if any answered."""
	ok = False
	if POOL.enabled and POOL_URL:
		try:
			r = await asyncio.to_thread(_pool_request, "/warm", _pool_job())
			ok = bool(r.get("hinted") or r.get("alreadyWarm"))
		except Exception as e:
			LOG.info("pool warm failed (%s)", type(e).__name__)
	for c in SELECTOR.ordered()[:1]:
		try:
			async with asyncio.timeout(10):
				up = await ws_connect(c.url, max_size=None)
				try:
					await up.send(json.dumps({"warm": 1}))
					ok = bool(json.loads(await up.recv()).get("warm")) or ok
				finally:
					await up.close()
		except Exception as e:
			LOG.info("warm ping failed (%s)", type(e).__name__)
	return ok


async def call_watch():
	"""While a Talk call is on, keep the GPU server's model loaded (see CALLS_FILE)."""
	last_warm = 0.0
	was = None
	while True:
		n = read_active_calls()
		STATE["active_calls"] = n
		on = n > 0
		if on != was:
			LOG.info("Talk calls in progress: %s", n)
			was = on
		if on and time.monotonic() - last_warm >= WARM_EVERY_SEC:
			ok = await warm_upstream()
			STATE["warm_ok" if ok else "warm_failed"] += 1
			last_warm = time.monotonic()
		await asyncio.sleep(CALLS_POLL_SEC)


STATE_ON_FALLBACK: dict[int, bool] = {}
FALLBACK_SLOTS: asyncio.Semaphore | None = None


async def handle_router(conn, hosted):
	rs = RouterStream(hosted)
	STATE["streams_total"] += 1
	NULL_ENGINE.streams += 1
	try:
		async for msg in conn:
			reply, done = await rs.step(msg)
			if reply is not None:
				await conn.send(reply)
			if done:
				break
	except ws.exceptions.ConnectionClosed:
		pass
	finally:
		NULL_ENGINE.streams -= 1
		await rs.close()


# --------------------------------------------------------------------------- server

STATE = {"streams_total": 0, "no_capacity": 0, "last_refusal": "", "upstream_lost": 0, "returned_to_gpu": 0, "fallback_errors": 0, "fallback_dropped": 0,
	"active_calls": -1, "warm_ok": 0, "warm_failed": 0}


def health(engine):
	def process_request(conn, request):
		if request.path != "/healthz":
			return None
		body = {"status": "ok", "mode": MODE, "streams": engine.streams if engine is not None else NULL_ENGINE.streams}
		if MODE == "gpu":
			body.update(model=MODEL_NAME, model_loaded=engine.model is not None,
				idle_sec=round(time.monotonic() - engine.last_used), unload_after_sec=IDLE_UNLOAD_SEC)
		else:
			body.update(STATE, upstreams=SELECTOR.state(), pool=bool(POOL.enabled), pool_errors=POOL.errors,
				hosted_fallback_allowed=ALLOW_HOSTED, hosted_configured=engine is not None and bool(engine.key),
				hosted_engine=engine.model if engine is not None else None,
				on_fallback=sum(1 for v in STATE_ON_FALLBACK.values() if v))
		return conn.respond(HTTPStatus.OK, json.dumps(body) + "\n")
	return process_request


async def main():
	logging.basicConfig(level=os.environ.get("LW_LOG_LEVEL", "INFO"), format="%(asctime)s %(levelname)s %(message)s")
	if MODE == "gpu":
		engine = Engine()
		asyncio.create_task(engine.idle_reaper())
		handler = lambda c: handle_local(c, engine)  # noqa: E731
	elif MODE == "router":
		global FALLBACK_SLOTS
		FALLBACK_SLOTS = asyncio.Semaphore(FALLBACK_CONCURRENCY)
		engine = OpenRouterEngine() if ALLOW_HOSTED else None  # no hosted engine unless explicitly allowed
		asyncio.create_task(call_watch())
		handler = lambda c: handle_router(c, engine)  # noqa: E731
	else:
		raise SystemExit(f"unknown LW_MODE {MODE}")
	async with serve(handler, HOST, PORT, max_size=None, process_request=health(engine)):
		LOG.info("listening on %s:%s mode=%s", HOST, PORT, MODE)
		await asyncio.Future()


if __name__ == "__main__":
	asyncio.run(main())
