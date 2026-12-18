# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
"""Agent tests: schedule, pause, and the rule that a paused agent never accepts work. No network."""

import os
import tempfile
import unittest
from calendar import timegm

from commons_node_agent import Agent, Config, Model, Schedule


def ts(y, mo, d, h, mi=0):
	return timegm((y, mo, d, h, mi, 0))


MON_NOON = ts(2027, 1, 4, 12)  # Monday 12:00 UTC


class FakePool:
	def __init__(self, messages=()):
		self.calls = []
		self.messages = list(messages)

	def __call__(self, op, body):
		self.calls.append((op, body))
		if op == "register":
			return {"ok": True, "leaseId": "L1", "heartbeatSec": 7}
		if op == "heartbeat":
			return {"ok": True}
		if op == "poll":
			return {"ok": True, "message": self.messages.pop(0) if self.messages else None}
		return {"ok": True}

	def ops(self):
		return [c[0] for c in self.calls]


def make(pool, now=MON_NOON, schedule=None, pause_file="", **kw):
	cfg = Config(pool_url="https://pool.example", node_id="node-a", credential="c",
		models=[Model("ai-translation", "nllb-200-600M", kind="http", url="http://127.0.0.1:9/x"),
			Model("ai-captions", "parakeet", kind="stream", endpoint="ws://127.0.0.1:2711")],
		schedule=schedule or Schedule(), pause_file=pause_file)
	clock = {"t": now}
	agent = Agent(cfg, pool, clock=lambda: clock["t"], utc_offset_min=lambda: 0,
		fetch_payload=lambda ref: b"in", run_local=kw.pop("run_local", lambda m, d: {"text": "out"}),
		local_ok=lambda m: True, run_hook=kw.pop("run_hook", lambda argv: None), **kw)
	agent.clock_box = clock
	return agent


class ScheduleTests(unittest.TestCase):
	def test_no_limits_always_allows(self):
		self.assertTrue(Schedule().allows(MON_NOON, 0))

	def test_daytime_window(self):
		s = Schedule("09:00-17:00")
		self.assertTrue(s.allows(MON_NOON, 0))
		self.assertFalse(s.allows(ts(2027, 1, 4, 18), 0))

	def test_overnight_window_crosses_midnight(self):
		s = Schedule("22:00-07:00")
		self.assertTrue(s.allows(ts(2027, 1, 4, 23), 0))
		self.assertTrue(s.allows(ts(2027, 1, 5, 6), 0))
		self.assertFalse(s.allows(ts(2027, 1, 5, 7, 1), 0))
		self.assertFalse(s.allows(MON_NOON, 0))

	def test_local_offset_applies(self):
		s = Schedule("09:00-17:00")
		self.assertFalse(s.allows(MON_NOON, -300))  # 07:00 local
		self.assertTrue(s.allows(MON_NOON, -180))  # 09:00 local

	def test_days_use_pool_numbering(self):
		s = Schedule("", (1,))  # Monday only
		self.assertTrue(s.allows(MON_NOON, 0))
		self.assertFalse(s.allows(ts(2027, 1, 5, 12), 0))
		self.assertFalse(Schedule("", (0,)).allows(MON_NOON, 0))  # Sunday only

	def test_windows_for_pool(self):
		self.assertEqual(Schedule().windows(60), [])
		self.assertEqual(Schedule("22:00-07:00", (1, 2)).windows(-300),
			[{"start": "22:00", "end": "07:00", "utcOffsetMin": -300, "days": [1, 2]}])


class AgentTests(unittest.TestCase):
	def test_registers_advertising_only_what_is_served_and_the_schedule(self):
		pool = FakePool()
		a = make(pool, schedule=Schedule("09:00-17:00"))
		self.assertTrue(a.heartbeat_once())
		op, body = pool.calls[0]
		self.assertEqual(op, "register")
		reg = body["registration"]
		self.assertEqual(reg["capabilities"], [{"capability": "ai-translation", "model": "nllb-200-600M"},
			{"capability": "ai-captions", "model": "parakeet", "endpoint": "ws://127.0.0.1:2711"}])
		self.assertEqual(reg["availability"][0]["start"], "09:00")
		self.assertEqual(a.heartbeat_sec, 7)

	def test_never_polls_while_paused_by_file(self):
		with tempfile.TemporaryDirectory() as d:
			pf = os.path.join(d, "PAUSED")
			open(pf, "w").close()
			pool = FakePool([{"type": "job", "jobId": "j", "capability": "ai-translation", "model": "nllb-200-600M", "payloadRef": "https://pool.example/p"}])
			a = make(pool, pause_file=pf)
			a.heartbeat_once()
			self.assertEqual(a.work_once(), "paused")
			self.assertNotIn("poll", pool.ops())
			self.assertTrue(pool.calls[-1][1]["paused"])

	def test_never_polls_outside_allowed_hours(self):
		pool = FakePool()
		a = make(pool, schedule=Schedule("22:00-07:00"))
		a.heartbeat_once()
		self.assertEqual(a.work_once(), "paused")
		self.assertNotIn("poll", pool.ops())

	def test_resume_removes_the_block(self):
		with tempfile.TemporaryDirectory() as d:
			pf = os.path.join(d, "PAUSED")
			open(pf, "w").close()
			pool = FakePool()
			a = make(pool, pause_file=pf)
			a.heartbeat_once()
			self.assertEqual(a.work_once(), "paused")
			os.unlink(pf)
			self.assertEqual(a.work_once(), "idle")
			self.assertIn("poll", pool.ops())

	def test_job_that_arrives_after_pausing_is_refused_not_run(self):
		with tempfile.TemporaryDirectory() as d:
			pf = os.path.join(d, "PAUSED")
			ran = []

			class Pausing(FakePool):
				def __call__(self, op, body):
					if op == "poll":  # the owner pauses while the long poll is open
						open(pf, "w").close()
					return super().__call__(op, body)

			pool = Pausing([{"type": "job", "jobId": "j1", "capability": "ai-translation", "model": "nllb-200-600M", "payloadRef": "https://pool.example/p"}])
			a = make(pool, pause_file=pf, run_local=lambda m, d_: ran.append(1))
			a.heartbeat_once()
			self.assertEqual(a.work_once(), "refused")
			self.assertEqual(ran, [])
			res = [c for c in pool.calls if c[0] == "result"][0][1]
			self.assertFalse(res["ok"])
			self.assertEqual(res["error"], "node-paused")

	def test_runs_a_job_and_returns_the_result(self):
		pool = FakePool([{"type": "job", "jobId": "j1", "capability": "ai-translation", "model": "nllb-200-600M", "payloadRef": "https://pool.example/p"}])
		a = make(pool)
		a.heartbeat_once()
		self.assertEqual(a.work_once(), "job")
		res = [c for c in pool.calls if c[0] == "result"][0][1]
		self.assertEqual((res["ok"], res["result"], res["jobId"]), (True, {"text": "out"}, "j1"))

	def test_job_for_a_stream_model_is_refused(self):
		pool = FakePool([{"type": "job", "jobId": "j", "capability": "ai-captions", "model": "parakeet", "payloadRef": "https://pool.example/p"}])
		a = make(pool)
		a.heartbeat_once()
		a.work_once()
		self.assertEqual([c for c in pool.calls if c[0] == "result"][0][1]["error"], "model-not-served-here")

	def test_failure_reports_the_error_class_not_the_input(self):
		def boom(m, d):
			raise RuntimeError("secret input text")
		pool = FakePool([{"type": "job", "jobId": "j", "capability": "ai-translation", "model": "nllb-200-600M", "payloadRef": "https://pool.example/p"}])
		a = make(pool, run_local=boom)
		a.heartbeat_once()
		a.work_once()
		res = [c for c in pool.calls if c[0] == "result"][0][1]
		self.assertEqual(res["error"], "RuntimeError")
		self.assertNotIn("secret", str(res))

	def test_payload_must_be_on_the_pool_host(self):
		pool = FakePool()
		cfg_agent = make(pool)
		cfg_agent.fetch_payload = Agent._fetch_payload.__get__(cfg_agent)
		with self.assertRaises(ValueError):
			cfg_agent.fetch_payload("https://elsewhere.example/p")

	def test_warm_hint_reaches_the_matching_model(self):
		warmed = []
		pool = FakePool([{"type": "hint", "action": "warm", "capability": "ai-captions", "model": "parakeet"}])
		a = make(pool, warm=lambda m: warmed.append(m.model))
		a.heartbeat_once()
		self.assertEqual(a.work_once(), "hint")
		self.assertEqual(warmed, ["parakeet"])

	def test_unknown_lease_triggers_reregistration(self):
		class Forgetful(FakePool):
			def __call__(self, op, body):
				if op == "heartbeat" and not getattr(self, "done", False):
					self.done = True
					self.calls.append((op, body))
					return {"ok": False, "error": "unknown-lease"}
				return super().__call__(op, body)
		pool = Forgetful()
		a = make(pool)
		self.assertFalse(a.heartbeat_once())  # registers, then the pool says the lease is unknown
		self.assertIsNone(a.lease_id)
		self.assertTrue(a.heartbeat_once())
		self.assertEqual(pool.ops().count("register"), 2)

	def test_hooks_run_on_pause_and_resume_transitions_only(self):
		hooks = []
		with tempfile.TemporaryDirectory() as d:
			pf = os.path.join(d, "PAUSED")
			pool = FakePool()
			a = make(pool, pause_file=pf, run_hook=hooks.append)
			a.cfg.on_pause, a.cfg.on_resume = ["stop-tunnel"], ["start-tunnel"]
			a.heartbeat_once()
			a.heartbeat_once()
			self.assertEqual(hooks, [])
			open(pf, "w").close()
			a.heartbeat_once()
			a.heartbeat_once()
			os.unlink(pf)
			a.heartbeat_once()
			self.assertEqual(hooks, [["stop-tunnel"], ["start-tunnel"]])

	def test_does_not_register_when_no_local_model_is_healthy(self):
		pool = FakePool()
		a = make(pool)
		a.local_ok = lambda m: False
		self.assertFalse(a.heartbeat_once())
		self.assertEqual(pool.calls, [])


if __name__ == "__main__":
	unittest.main()
