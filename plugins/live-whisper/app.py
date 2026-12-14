"""Plinth live-whisper: Vosk-protocol websocket server for Talk live captions.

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
  router  Proxies each stream to WHISPER_TUNNEL_URL (a GPU/vosk-protocol upstream) when it
          is reachable, otherwise handles the stream with a hosted engine: OpenRouter's
          Whisper, or MiniMax asr-1.0 when MINIMAX_API_KEY is set. Sentences only, no partials.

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

MODE = os.environ.get("LW_MODE", "gpu")
HOST = os.environ.get("LW_HOST", "127.0.0.1")
PORT = int(os.environ.get("LW_PORT", "2702"))
UPSTREAM = os.environ.get("WHISPER_TUNNEL_URL") or os.environ.get("LW_UPSTREAM", "ws://127.0.0.1:2702")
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

# Call-driven warm-up. The router reads the Talk active-calls count (plinth-talk-calls.timer
# writes it every 30 s) and, while a call is on, pings the GPU server with {"warm": 1} every WARM_EVERY_SEC.
# The GPU server loads its model on a ping and unloads IDLE_UNLOAD_SEC after the last ping or caption audio.
CALLS_FILE = os.environ.get("LW_CALLS_FILE", "/var/lib/node_exporter/textfile_collector/plinth_talk_calls.prom")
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

	Each message goes to the GPU upstream when it is connected, otherwise to the hosted fallback. A
	failed upstream send or a late reply moves the stream to the fallback for that very message (the
	client is never left without its reply); while on the fallback the GPU is re-dialled every
	GPU_RETRY_SEC and, once it answers, the stream's config is replayed and the stream moves back.
	The engine is chosen per message: a stream opened while the GPU is down moves back as soon as
	the upstream answers, and a GPU blip affects only the message that hit it.
	"""

	def __init__(self, fallback):
		self.fallback = fallback
		self.local = Stream(fallback)
		self.up = None
		self.configs: list[str] = []  # config messages so far, replayed on every (re)connect
		self.next_dial = 0.0

	async def dial(self) -> bool:
		self.next_dial = time.monotonic() + GPU_RETRY_SEC
		try:
			up = await asyncio.wait_for(ws_connect(UPSTREAM, max_size=None, ping_interval=20), 3)
			for c in self.configs:
				await up.send(c)
				if expects_reply(c):
					await asyncio.wait_for(up.recv(), UPSTREAM_REPLY_SEC)
		except Exception as e:
			LOG.info("GPU upstream unavailable (%s); stream stays on %s", type(e).__name__, self.fallback.model)
			return False
		self.up = up
		return True

	async def drop_up(self, why: str):
		LOG.warning("GPU upstream lost mid-stream (%s); moving the stream to %s", why, self.fallback.model)
		STATE["upstream_lost"] += 1
		up, self.up = self.up, None
		self.next_dial = time.monotonic() + GPU_RETRY_SEC
		try:
			await up.close()
		except Exception:
			pass

	async def step(self, msg):
		if isinstance(msg, str) and _parse_config(msg) is not None:
			self.configs.append(msg)
			await local_step(self.local, self.fallback, msg)  # keep the fallback's rate and language current
		if self.up is None and time.monotonic() >= self.next_dial:
			was_local = STATE_ON_FALLBACK.get(id(self), False)
			if await self.dial():
				if was_local:
					STATE["returned_to_gpu"] += 1
					LOG.info("GPU upstream back; stream returns to it")
				STATE_ON_FALLBACK[id(self)] = False
		if self.up is not None:
			try:
				await self.up.send(msg)
				reply = await asyncio.wait_for(self.up.recv(), UPSTREAM_REPLY_SEC) if expects_reply(msg) else None
				if self.local.finals and reply is not None and not isinstance(msg, str) and '"partial"' in reply:
					# Sentences the fallback finished before the switch go out in place of GPU partials
					# (never in place of a GPU sentence, which would lose it).
					return json.dumps({"text": self.local.finals.pop(0)}), False
				return reply, _is(msg, "eof")
			except (ws.exceptions.ConnectionClosed, asyncio.TimeoutError, OSError) as e:
				await self.drop_up(type(e).__name__)
		STATE_ON_FALLBACK[id(self)] = True
		if not isinstance(msg, str) or _parse_config(msg) is None:
			return await local_step(self.local, self.fallback, msg)
		cfg = _parse_config(msg)
		return (json.dumps({"success": str(cfg.get("language", "")).split("-")[0].lower() in WHISPER_LANGS}) if "language" in cfg else None), False

	async def close(self):
		STATE_ON_FALLBACK.pop(id(self), None)
		if self.up is not None:
			try:
				await self.up.close()
			except Exception:
				pass


def read_active_calls(path: str = CALLS_FILE, now: float | None = None) -> int:
	"""Reads the Talk active-calls gauge from the probe's textfile; -1 when missing, unreadable or stale."""
	try:
		st = os.stat(path)
		if (now if now is not None else time.time()) - st.st_mtime > CALLS_STALE_SEC:
			return -1
		with open(path) as f:
			for line in f:
				if line.startswith("plinth_talk_active_calls "):
					return int(float(line.split()[1]))
	except (OSError, ValueError, IndexError):
		pass
	return -1


async def warm_upstream() -> bool:
	try:
		async with asyncio.timeout(10):
			up = await ws_connect(UPSTREAM, max_size=None)
			try:
				await up.send(json.dumps({"warm": 1}))
				return bool(json.loads(await up.recv()).get("warm"))
			finally:
				await up.close()
	except Exception as e:
		LOG.info("warm ping failed (%s)", type(e).__name__)
		return False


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


async def handle_router(conn, fallback):
	rs = RouterStream(fallback)
	STATE["streams_total"] += 1
	fallback.streams += 1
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
		fallback.streams -= 1
		await rs.close()


# --------------------------------------------------------------------------- server

STATE = {"streams_total": 0, "upstream_lost": 0, "returned_to_gpu": 0, "fallback_errors": 0, "fallback_dropped": 0,
	"active_calls": -1, "warm_ok": 0, "warm_failed": 0}


def health(engine):
	def process_request(conn, request):
		if request.path != "/healthz":
			return None
		body = {"status": "ok", "mode": MODE, "streams": engine.streams}
		if MODE == "gpu":
			body.update(model=MODEL_NAME, model_loaded=engine.model is not None,
				idle_sec=round(time.monotonic() - engine.last_used), unload_after_sec=IDLE_UNLOAD_SEC)
		else:
			body.update(STATE, upstream=UPSTREAM, fallback=engine.model, fallback_configured=bool(engine.key),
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
		engine = OpenRouterEngine()
		asyncio.create_task(call_watch())
		handler = lambda c: handle_router(c, engine)  # noqa: E731
	else:
		raise SystemExit(f"unknown LW_MODE {MODE}")
	async with serve(handler, HOST, PORT, max_size=None, process_request=health(engine)):
		LOG.info("listening on %s:%s mode=%s", HOST, PORT, MODE)
		await asyncio.Future()


if __name__ == "__main__":
	asyncio.run(main())
