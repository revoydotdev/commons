# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
import json
import os
import sys
import threading
import unittest
import urllib.error
import urllib.parse
import urllib.request
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
INSTALLER = os.path.dirname(HERE)
ROOT = os.path.dirname(INSTALLER)
sys.path.insert(0, INSTALLER)
sys.path.insert(0, os.path.join(INSTALLER, "commons_setup"))
from gui import server as S  # noqa: E402
from commons_setup import resolve as R  # noqa: E402
from test_apply import running_host  # noqa: E402

CATALOG = R.load_catalog()


class Live:
    def __init__(self, **kw):
        self.fake = running_host()
        self.httpd, self.token = S.make_server(CATALOG, {}, source=ROOT, executor_factory=lambda **k: self._ex(k), **kw)
        self.port = self.httpd.server_address[1]
        self.base = f"http://127.0.0.1:{self.port}"
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)

    def _ex(self, k):
        self.fake._log = k.get("log")
        self.fake.log = k["log"]
        return self.fake

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, *a):
        self.httpd.shutdown()
        self.thread.join(5)
        self.httpd.server_close()

    def req(self, method, path, body=None, headers=None, form=None):
        data = None
        h = dict(headers or {})
        if form is not None:
            data = urllib.parse.urlencode(form, doseq=True).encode()
            h["Content-Type"] = "application/x-www-form-urlencoded"
        elif body is not None:
            data = json.dumps(body).encode()
            h["Content-Type"] = "application/json"
        r = urllib.request.Request(self.base + path, data=data, method=method, headers=h)
        try:
            with urllib.request.urlopen(r, timeout=10) as resp:
                return resp.status, resp.read().decode()
        except urllib.error.HTTPError as e:
            return e.code, e.read().decode()


class TokenGateTests(unittest.TestCase):
    def test_every_route_needs_the_token(self):
        with Live() as s:
            for method, path in (("GET", "/"), ("GET", "/api/catalog"), ("POST", "/api/plan"), ("POST", "/plan"), ("POST", "/apply")):
                self.assertEqual(s.req(method, path, body={} if method == "POST" else None)[0], 403, path)
                self.assertEqual(s.req(method, path + "?token=wrong", body={} if method == "POST" else None)[0], 403, path)
            self.assertEqual(s.fake.commands, [])

    def test_token_accepted_as_query_header_and_bearer(self):
        with Live() as s:
            self.assertEqual(s.req("GET", f"/?token={s.token}")[0], 200)
            self.assertEqual(s.req("GET", "/api/catalog", headers={"X-Commons-Token": s.token})[0], 200)
            self.assertEqual(s.req("GET", "/api/catalog", headers={"Authorization": "Bearer " + s.token})[0], 200)

    def test_compare_is_constant_time(self):
        with Live() as s, mock.patch.object(S.hmac, "compare_digest", wraps=S.hmac.compare_digest) as cd:
            s.req("GET", "/?token=nope")
            s.req("GET", f"/?token={s.token}")
            self.assertEqual(cd.call_count, 2)

    def test_foreign_host_header_refused(self):
        with Live() as s:
            code, _ = s.req("GET", f"/?token={s.token}", headers={"Host": "evil.example"})
            self.assertEqual(code, 403)

    def test_token_is_random_per_server(self):
        with Live() as a, Live() as b:
            self.assertNotEqual(a.token, b.token)
            self.assertGreaterEqual(len(a.token), 24)

    def test_binds_loopback_only(self):
        with Live() as s:
            self.assertEqual(s.httpd.server_address[0], "127.0.0.1")


class PageTests(unittest.TestCase):
    def test_page_lists_catalog_with_facts_and_works_without_js(self):
        with Live() as s:
            code, page = s.req("GET", f"/?token={s.token}")
            self.assertEqual(code, 200)
            for c in CATALOG["components"]:
                self.assertIn(S.esc(c["title"]), page)
            self.assertIn('<form method="post" action="/plan">', page)
            self.assertIn('name="select" value="forum"', page)
            self.assertIn("Link metadata fetch", page)
            self.assertIn("ON by default", page)
            self.assertIn('value="tables-native" aria-describedby="d-tables-native" checked', page)
            self.assertNotIn("http://", page.replace("http://127.0.0.1", ""))  # no CDN or remote asset

    def test_output_is_escaped(self):
        with Live() as s:
            code, page = s.req("POST", "/plan", form={"token": s.token, "domain": "<script>x</script>", "select": ["nocodb"]})
            self.assertEqual(code, 200)
            self.assertNotIn("<script>x</script>", page)
            self.assertIn("&lt;script&gt;", page)


class PlanTests(unittest.TestCase):
    def test_plan_endpoint_matches_resolve(self):
        with Live() as s:
            code, body = s.req("POST", "/api/plan", body={"select": ["nocodb", "compute"], "domain": "example.org", "admin_email": "a@example.org"},
                               headers={"X-Commons-Token": s.token})
            self.assertEqual(code, 200)
            got = json.loads(body)
            want = R.resolve(CATALOG, ["nocodb", "compute"], domain="example.org", admin_email="a@example.org").to_dict()
            self.assertEqual(got, want)

    def test_conflict_is_a_400_with_detail(self):
        with Live() as s:
            code, body = s.req("POST", "/api/plan", body={"select": ["nocodb", "tables-native"], "domain": "example.org"},
                               headers={"X-Commons-Token": s.token})
            self.assertEqual(code, 400)
            self.assertEqual(json.loads(body)["conflicts"][0]["key"], "tables/v1")

    def test_form_plan_page_shows_external_services_and_confirm(self):
        with Live() as s:
            code, page = s.req("POST", "/plan", form={"token": s.token, "domain": "example.org", "select": ["forum"]})
            self.assertEqual(code, 200)
            self.assertIn("Services outside this host", page)
            self.assertIn("Link metadata fetch", page)
            self.assertIn('name="confirm" value="yes" required', page)
            self.assertIn("dessalines/lemmy:0.19.22", page)

    def test_missing_domain_rejected(self):
        with Live() as s:
            code, _ = s.req("POST", "/api/plan", body={"select": []}, headers={"X-Commons-Token": s.token})
            self.assertEqual(code, 400)


class ApplyTests(unittest.TestCase):
    def test_apply_needs_confirmation(self):
        with Live() as s:
            code, _ = s.req("POST", "/apply", form={"token": s.token, "domain": "example.org", "select": ["nocodb"]})
            self.assertEqual(code, 400)
            self.assertEqual(s.fake.commands, [])

    def test_apply_streams_log_then_server_exits(self):
        with Live() as s:
            code, text = s.req("POST", "/apply", form={"token": s.token, "confirm": "yes", "domain": "example.org",
                                                      "admin_email": "a@example.org", "select": ["nocodb"]})
            self.assertEqual(code, 200)
            self.assertIn("[postgres]", text)
            self.assertIn("Commons portal: https://example.org", text)
            self.assertIn("Done.", text)
            s.thread.join(5)
            self.assertFalse(s.thread.is_alive())
            self.assertIs(s.httpd.state["result"], True)
            self.assertIn("/etc/commons/org.config.json", s.fake.files)
            secrets = json.loads(s.fake.files["/etc/commons/secrets.json"])
            for v in secrets.values():
                self.assertNotIn(v, text)

    def test_second_apply_refused(self):
        with Live() as s:
            s.httpd.state["applying"] = True
            code, _ = s.req("POST", "/apply", form={"token": s.token, "confirm": "yes", "domain": "example.org", "select": []})
            self.assertEqual(code, 409)


if __name__ == "__main__":
    unittest.main()
