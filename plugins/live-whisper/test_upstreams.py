# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
"""Tests for upstream selection and fallback policy. No GPU, no network, no third-party packages."""

import importlib.util
import json
import unittest

from upstreams import (Candidate, PoolLookup, StreamAccount, UpstreamSelector, decide_route,
	hosted_fallback_allowed, merge_candidates, parse_lookup_response, parse_upstreams)


class Clock:
	def __init__(self):
		self.t = 100.0

	def __call__(self):
		return self.t


class ParseUpstreams(unittest.TestCase):
	def test_list_in_order_comma_and_space(self):
		env = {"WHISPER_UPSTREAMS": "ws://a:1, ws://b:2 wss://c:3"}
		self.assertEqual(parse_upstreams(env), ["ws://a:1", "ws://b:2", "wss://c:3"])

	def test_list_wins_over_single_tunnel_url(self):
		env = {"WHISPER_UPSTREAMS": "ws://a:1", "WHISPER_TUNNEL_URL": "ws://old:9"}
		self.assertEqual(parse_upstreams(env), ["ws://a:1"])

	def test_tunnel_url_is_a_back_compat_single_entry(self):
		self.assertEqual(parse_upstreams({"WHISPER_TUNNEL_URL": "ws://127.0.0.1:2702"}), ["ws://127.0.0.1:2702"])

	def test_legacy_lw_upstream_still_read(self):
		self.assertEqual(parse_upstreams({"LW_UPSTREAM": "ws://x:1"}), ["ws://x:1"])

	def test_nothing_set_keeps_the_old_default_tunnel(self):
		self.assertEqual(parse_upstreams({}), ["ws://127.0.0.1:2702"])

	def test_pool_only_deployment_has_no_static_default(self):
		self.assertEqual(parse_upstreams({"LW_POOL_URL": "https://pool.example"}), [])

	def test_bad_entries_dropped_duplicates_collapsed(self):
		env = {"WHISPER_UPSTREAMS": "http://nope ws://a:1 ws://a:1 junk"}
		self.assertEqual(parse_upstreams(env), ["ws://a:1"])


class HostedFlag(unittest.TestCase):
	def test_default_off(self):
		self.assertFalse(hosted_fallback_allowed({}))
		self.assertFalse(hosted_fallback_allowed({"LW_ALLOW_HOSTED_FALLBACK": "0"}))
		self.assertFalse(hosted_fallback_allowed({"LW_ALLOW_HOSTED_FALLBACK": ""}))

	def test_on_values(self):
		for v in ("1", "true", "YES", " on "):
			self.assertTrue(hosted_fallback_allowed({"LW_ALLOW_HOSTED_FALLBACK": v}), v)


class Selector(unittest.TestCase):
	def test_order_preserved(self):
		sel = UpstreamSelector(["ws://a", "ws://b"], clock=Clock())
		self.assertEqual([c.url for c in sel.ordered()], ["ws://a", "ws://b"])

	def test_failed_upstream_cools_down_then_returns(self):
		clk = Clock()
		sel = UpstreamSelector(["ws://a", "ws://b"], cooldown_sec=20, clock=clk)
		sel.mark_failed("ws://a")
		self.assertEqual([c.url for c in sel.ordered()], ["ws://b"])
		clk.t += 19
		self.assertEqual([c.url for c in sel.ordered()], ["ws://b"])
		clk.t += 2
		self.assertEqual([c.url for c in sel.ordered()], ["ws://a", "ws://b"])

	def test_mark_ok_clears_cooldown(self):
		sel = UpstreamSelector(["ws://a"], clock=Clock())
		sel.mark_failed("ws://a")
		sel.mark_ok("ws://a")
		self.assertEqual(len(sel.ordered()), 1)

	def test_all_down_is_empty(self):
		sel = UpstreamSelector(["ws://a", "ws://b"], clock=Clock())
		sel.mark_failed("ws://a")
		sel.mark_failed("ws://b")
		self.assertEqual(sel.ordered(), [])


class Merge(unittest.TestCase):
	def test_pool_first_then_static_without_duplicates(self):
		pool = [Candidate("ws://p1", "n1", "pool"), Candidate("ws://s1", "n2", "pool")]
		static = [Candidate("ws://s1"), Candidate("ws://s2")]
		out = merge_candidates(pool, static)
		self.assertEqual([c.url for c in out], ["ws://p1", "ws://s1", "ws://s2"])
		self.assertEqual(out[1].node_id, "n2")  # the pool's record of a shared URL wins


class Route(unittest.TestCase):
	def test_upstream_when_any_available(self):
		r = decide_route([Candidate("ws://a")], hosted_allowed=True, hosted_configured=True)
		self.assertEqual(r.kind, "upstream")

	def test_default_never_goes_hosted(self):
		r = decide_route([], hosted_allowed=False, hosted_configured=True)
		self.assertEqual(r.kind, "none")
		self.assertIn("disabled", r.reason)

	def test_hosted_only_when_allowed_and_configured(self):
		self.assertEqual(decide_route([], True, True).kind, "hosted")
		r = decide_route([], True, False)
		self.assertEqual(r.kind, "none")
		self.assertIn("no API key", r.reason)

	def test_pool_owned_only_policy_overrides_operator_flag(self):
		r = decide_route([], hosted_allowed=True, hosted_configured=True, pool_allows_hosted=False)
		self.assertEqual(r.kind, "none")
		self.assertIn("owned-only", r.reason)

	def test_pool_allowing_hosted_still_needs_operator_flag(self):
		self.assertEqual(decide_route([], False, True, pool_allows_hosted=True).kind, "none")
		self.assertEqual(decide_route([], True, True, pool_allows_hosted=True).kind, "hosted")


class PoolLookupTests(unittest.TestCase):
	BODY = {"status": "completed", "hostedFallbackAllowed": False, "candidates": [
		{"nodeId": "node-b", "endpoint": "ws://127.0.0.1:2711", "warm": True},
		{"nodeId": "node-a", "endpoint": "wss://hub.example/asr"},
		{"nodeId": "bad", "endpoint": "http://not-a-websocket"},
		{"nodeId": "none"},
	]}

	def test_parse(self):
		cands, allow = parse_lookup_response(self.BODY)
		self.assertEqual([(c.node_id, c.url, c.source) for c in cands],
			[("node-b", "ws://127.0.0.1:2711", "pool"), ("node-a", "wss://hub.example/asr", "pool")])
		self.assertIs(allow, False)

	def test_parse_json_string_and_garbage(self):
		self.assertEqual(len(parse_lookup_response(json.dumps(self.BODY))[0]), 2)
		self.assertEqual(parse_lookup_response("not json"), ([], None))
		self.assertEqual(parse_lookup_response([1, 2]), ([], None))
		self.assertEqual(parse_lookup_response({"candidates": "x"}), ([], None))

	def test_missing_policy_is_none_not_allowed(self):
		self.assertIsNone(parse_lookup_response({"candidates": []})[1])

	def test_cache_within_ttl_and_refresh_after(self):
		clk, calls = Clock(), []
		pl = PoolLookup(lambda: calls.append(1) or self.BODY, ttl_sec=5, clock=clk)
		pl.lookup()
		pl.lookup()
		self.assertEqual(len(calls), 1)
		clk.t += 6
		pl.lookup()
		self.assertEqual(len(calls), 2)

	def test_pool_failure_means_no_candidates_and_is_counted(self):
		def boom():
			raise OSError("unreachable")
		pl = PoolLookup(boom, clock=Clock())
		self.assertEqual(pl.lookup(), ([], None))
		self.assertEqual(pl.errors, 1)

	def test_disabled_without_fetch(self):
		pl = PoolLookup(None)
		self.assertFalse(pl.enabled)
		self.assertEqual(pl.lookup(), ([], None))


class Account(unittest.TestCase):
	def test_stretches_are_reported_without_content(self):
		clk = Clock()
		acc = StreamAccount(clk)
		self.assertIsNone(acc.start("node-a"))
		clk.t += 2.5
		rep = acc.start(None, hosted=True)  # moves to hosted
		self.assertEqual(rep, {"nodeId": "node-a", "hosted": False, "durationMs": 2500, "ok": True})
		self.assertTrue(acc.on_hosted())
		clk.t += 1
		self.assertEqual(acc.stop(ok=False)["hosted"], True)
		self.assertIsNone(acc.stop())
		self.assertEqual(set(rep), {"nodeId", "hosted", "durationMs", "ok"})


HAVE_APP_DEPS = all(importlib.util.find_spec(m) for m in ("numpy", "websockets"))


@unittest.skipUnless(HAVE_APP_DEPS, "numpy and websockets not installed")
class RouterWithNoUpstream(unittest.IsolatedAsyncioTestCase):
	"""The router, wired to nothing: it must answer every message, and must not reach for hosted."""

	async def test_empty_captions_not_hosted_by_default(self):
		import app
		app.SELECTOR = UpstreamSelector([], clock=Clock())
		app.POOL = PoolLookup(None)
		app.ALLOW_HOSTED = False

		class Boom:  # a hosted engine that fails the test if it is ever asked to transcribe
			model, key, streams = "boom", "k", 0

			async def transcribe(self, *a, **k):
				raise AssertionError("hosted engine used while fallback is disallowed")

		rs = app.RouterStream(Boom())
		reply, done = await rs.step(json.dumps({"config": {"sample_rate": 48000, "language": "en"}}))
		self.assertEqual(json.loads(reply), {"success": True})
		reply, done = await rs.step(b"\x00\x00" * 4800)
		self.assertEqual(json.loads(reply), {"partial": ""})
		self.assertFalse(done)
		self.assertEqual(app.STATE["no_capacity"], 1)
		self.assertIs(rs.local.engine, app.NULL_ENGINE)
		await rs.close()

	async def test_hosted_engine_used_only_when_allowed(self):
		import app
		app.SELECTOR = UpstreamSelector([], clock=Clock())
		app.POOL = PoolLookup(None)
		app.ALLOW_HOSTED = True

		class Hosted:
			model, key, streams = "fake", "k", 0

			async def transcribe(self, *a, **k):
				return ""

		h = Hosted()
		rs = app.RouterStream(h)
		await rs.step(b"\x00\x00" * 480)
		self.assertIs(rs.local.engine, h)
		await rs.close()
		app.ALLOW_HOSTED = False


if __name__ == "__main__":
	unittest.main()
