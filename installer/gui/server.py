# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
"""commons-setup --gui: one page, one token, loopback only. Python stdlib only."""
from __future__ import annotations

import hmac
import html
import json
import os
import secrets
import string
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Callable, Optional
from urllib.parse import parse_qs, urlparse

from commons_setup import resolve as R
from commons_setup.apply import ApplyError, apply_plan
from commons_setup.executor import DryRunExecutor, SystemExecutor

HERE = os.path.dirname(os.path.abspath(__file__))

SCRIPT = """
// Optional enhancement: untick providers that share an interface with the one just ticked.
// The form works without this; the server resolves conflicts either way.
var data = JSON.parse(document.getElementById('catalog-data').textContent);
var ifaces = {};
data.forEach(function (c) { ifaces[c.id] = c.interfaces; });
document.querySelectorAll('input[name=select]').forEach(function (box) {
  box.addEventListener('change', function () {
    if (!box.checked) return;
    document.querySelectorAll('input[name=select]').forEach(function (other) {
      if (other !== box && other.checked && ifaces[other.value].some(function (i) { return ifaces[box.value].indexOf(i) !== -1; })) {
        other.checked = false;
      }
    });
  });
});
"""


def esc(value) -> str:
    return html.escape(str(value), quote=True)


def _facts_html(c: dict) -> str:
    s = c["sovereignty"]
    rows = [f"<li>Runs on: {esc(s['runsOn'])}</li>"]
    if s.get("upstream"):
        rows.append(f"<li>Upstream: {esc(s['upstream'])}</li>")
    if s.get("dataLocation"):
        rows.append(f"<li>Data: {esc(s['dataLocation'])}</li>")
    if s.get("note"):
        rows.append(f"<li>Note: {esc(s['note'])}</li>")
    if c.get("note"):
        rows.append(f"<li>Install note: {esc(c['note'])}</li>")
    ext = s.get("externalServices", [])
    if not ext:
        rows.append("<li>External services: none</li>")
    for e in ext:
        state = "ON by default" if e["defaultEnabled"] else "off by default"
        cls = ' class="on"' if e["defaultEnabled"] else ""
        shared = ", ".join(e.get("dataShared") or []) or "nothing user-visible"
        rows.append(f"<li{cls}>External: {esc(e['name'])} ({state}, {'optional' if e['optional'] else 'required'}): "
                    f"{esc(e['purpose'])}. Data shared: {esc(shared)}. Exit: {esc(e.get('exitPath') or 'none documented')}</li>")
    return "<ul>" + "".join(rows) + "</ul>"


def select_page(catalog: dict, opts: dict, token: str) -> str:
    chosen = set(opts.get("select") or R.defaults(catalog))
    parts = [f'<form method="post" action="/plan"><input type="hidden" name="token" value="{esc(token)}">']
    parts.append("<fieldset><legend>This organisation</legend>"
                 f'<label>Domain name <input type="text" name="domain" required value="{esc(opts.get("domain") or "")}" placeholder="example.org"></label>'
                 f'<label>Organisation name <input type="text" name="org_name" value="{esc(opts.get("org_name") or "")}"></label>'
                 f'<label>First admin email <input type="email" name="admin_email" value="{esc(opts.get("admin_email") or "")}"></label>'
                 f'<label>First admin username <input type="text" name="admin_username" value="{esc(opts.get("admin_username") or "")}"></label>'
                 "</fieldset>")
    parts.append("<fieldset><legend>Core services (always installed)</legend>")
    for c in catalog["components"]:
        if c.get("core"):
            parts.append(f'<div class="row"><label><input type="checkbox" checked disabled> {esc(c["title"])}</label>'
                         f'<div class="meta">{esc(c["summary"])}</div></div>')
    parts.append("</fieldset><fieldset><legend>Services to install</legend>")
    for c in catalog["components"]:
        if c.get("core"):
            continue
        cid = esc(c["id"])
        ck = " checked" if c["id"] in chosen else ""
        parts.append(f'<div class="row"><label><input type="checkbox" name="select" value="{cid}" aria-describedby="d-{cid}"{ck}> {esc(c["title"])}</label>'
                     f'<div class="meta" id="d-{cid}">{esc(c["summary"])}</div>'
                     f'<details><summary>Sovereignty facts</summary>{_facts_html(c)}</details></div>')
    parts.append('</fieldset><button type="submit">Review the plan</button></form>')
    catalog_json = json.dumps([{"id": c["id"], "interfaces": c["interfaces"]} for c in catalog["components"]]).replace("<", "\\u003c")
    parts.append(f'<script type="application/json" id="catalog-data">{catalog_json}</script>')
    return "".join(parts)


def plan_page(plan: R.Plan, catalog: dict, opts: dict, token: str) -> str:
    idx = {c["id"]: c for c in catalog["components"]}
    h = ["<h2>Will be installed</h2><ul>"]
    for sid in plan.selected:
        h.append(f"<li>{esc(idx[sid]['title'])}{' (core)' if idx[sid].get('core') else ''}</li>")
    h.append(f"</ul><p>Domain: {esc(plan.domain)}</p>")
    if plan.first_admin:
        h.append(f"<p>First admin: {esc(plan.first_admin['username'])} &lt;{esc(plan.first_admin['email'])}&gt;</p>")
    h.append(f"<h2>Packages</h2><p>{esc(', '.join(plan.pacman))}</p>")
    if plan.containers:
        h.append("<h2>Pinned containers</h2><ul>" + "".join(f"<li>{esc(c['image'])}:{esc(c['pin'])}</li>" for c in plan.containers) + "</ul>")
    h.append("<h2>Services outside this host</h2>")
    if not plan.external_services:
        h.append("<p>None.</p>")
    else:
        h.append("<ul>")
        for e in plan.external_services:
            state = "ON by default" if e["defaultEnabled"] else "off by default"
            cls = ' class="on"' if e["defaultEnabled"] else ""
            h.append(f"<li{cls}>{esc(e['name'])} ({esc(e['component'])}): {state}; shares "
                     f"{esc(', '.join(e.get('dataShared') or ['nothing']))}; exit: {esc(e.get('exitPath') or 'none documented')}</li>")
        h.append("</ul>")
    if plan.warnings:
        h.append('<h2>Warnings</h2><ul class="warn">' + "".join(f"<li>{esc(w)}</li>" for w in plan.warnings) + "</ul>")
    h.append('<form method="post" action="/apply">')
    h.append(f'<input type="hidden" name="token" value="{esc(token)}">')
    for sid in opts.get("select") or []:
        h.append(f'<input type="hidden" name="select" value="{esc(sid)}">')
    for k in ("domain", "org_name", "admin_email", "admin_username"):
        h.append(f'<input type="hidden" name="{k}" value="{esc(opts.get(k) or "")}">')
    h.append('<label><input type="checkbox" name="confirm" value="yes" required> '
             "I have read the list above, including the services outside this host.</label>"
             '<button type="submit">Install</button></form>'
             f'<p><a href="/?token={esc(token)}">Back to the selection</a></p>')
    return "".join(h)


class Server(ThreadingHTTPServer):
    daemon_threads = True


def make_server(catalog: dict, opts: dict, *, source: str, dry_run: bool = False, token: Optional[str] = None,
                executor_factory: Optional[Callable] = None, port: int = 0):
    """Build the server (not started). Returns (httpd, token). `httpd.result` is set after an apply."""
    token = token or secrets.token_urlsafe(24)
    with open(os.path.join(HERE, "index.html"), "r", encoding="utf-8") as fh:
        shell = string.Template(fh.read())
    state = {"applying": False, "result": None}
    lock = threading.Lock()

    class Handler(BaseHTTPRequestHandler):
        server_version = "commons-setup"
        sys_version = ""

        def log_message(self, fmt, *args):  # no request logging: URLs carry the token
            pass

        # ---- gate
        def _host_ok(self) -> bool:
            host = (self.headers.get("Host") or "").lower()
            p = self.server.server_address[1]
            return host in (f"127.0.0.1:{p}", f"localhost:{p}")

        def _token_ok(self, supplied: Optional[str]) -> bool:
            if not supplied:
                return False
            return hmac.compare_digest(supplied.encode("utf-8"), token.encode("utf-8"))

        def _supplied(self, form: dict) -> Optional[str]:
            auth = self.headers.get("Authorization", "")
            if auth.startswith("Bearer "):
                return auth[7:]
            if self.headers.get("X-Commons-Token"):
                return self.headers["X-Commons-Token"]
            q = parse_qs(urlparse(self.path).query)
            if q.get("token"):
                return q["token"][0]
            if form.get("token"):
                return form["token"][0]
            return None

        def _deny(self, code=403):
            body = b"forbidden\n"
            self.send_response(code)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _read_body(self):
            n = int(self.headers.get("Content-Length") or 0)
            if n > 256 * 1024:
                return None, None
            raw = self.rfile.read(n) if n else b""
            ctype = (self.headers.get("Content-Type") or "").split(";")[0].strip()
            if ctype == "application/json":
                try:
                    return "json", json.loads(raw.decode("utf-8") or "{}")
                except ValueError:
                    return "json", None
            return "form", parse_qs(raw.decode("utf-8"), keep_blank_values=True)

        def _send(self, code, body: bytes, ctype: str, nonce: Optional[str] = None, stream=False):
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            if not stream:
                self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Referrer-Policy", "no-referrer")
            script = f"script-src 'nonce-{nonce}'" if nonce else "script-src 'none'"
            self.send_header("Content-Security-Policy",
                             f"default-src 'none'; style-src 'unsafe-inline'; {script}; form-action 'self'; base-uri 'none'; frame-ancestors 'none'")
            self.end_headers()
            if body:
                self.wfile.write(body)

        def _page(self, code, title, heading, body, script="", nonce=None, stream=False):
            nonce = nonce or secrets.token_urlsafe(12)
            text = shell.substitute(title=esc(title), heading=esc(heading), body=body, script=script, nonce=nonce)
            self._send(code, text.encode("utf-8"), "text/html; charset=utf-8", nonce)

        def _json(self, code, obj):
            self._send(code, (json.dumps(obj) + "\n").encode("utf-8"), "application/json")

        # ---- helpers
        @staticmethod
        def _opts(kind, data) -> Optional[dict]:
            if data is None:
                return None
            get = (lambda k: (data.get(k) if kind == "json" else (data.get(k) or [""])[0]) or None)
            sel = data.get("select") if kind == "json" else data.get("select", [])
            if not isinstance(sel, list):
                return None
            return {"select": [str(s) for s in sel], "domain": get("domain"), "org_name": get("org_name"),
                    "admin_email": get("admin_email"), "admin_username": get("admin_username"), "vars": {}}

        def _plan(self, o: dict):
            if not o["domain"]:
                raise R.ResolveError("a domain name is required")
            return R.resolve(catalog, o["select"], domain=o["domain"], org_name=o["org_name"],
                             admin_email=o["admin_email"], admin_username=o["admin_username"])

        # ---- routes
        def do_GET(self):
            if not self._host_ok():
                return self._deny()
            if not self._token_ok(self._supplied({})):
                return self._deny()
            path = urlparse(self.path).path
            if path == "/":
                nonce = secrets.token_urlsafe(12)
                return self._page(200, "commons-setup", "Choose what to install", select_page(catalog, opts, token), SCRIPT, nonce)
            if path == "/api/catalog":
                return self._json(200, catalog)
            return self._deny(404)

        def do_POST(self):
            if not self._host_ok():
                return self._deny()
            kind, data = self._read_body()
            form = data if kind == "form" and data else {}
            if not self._token_ok(self._supplied(form)):
                return self._deny()
            path = urlparse(self.path).path
            o = self._opts(kind, data)
            if path == "/api/plan":
                if o is None:
                    return self._json(400, {"error": "bad request"})
                try:
                    return self._json(200, self._plan(o).to_dict())
                except R.ResolveError as exc:
                    return self._json(400, {"error": str(exc), "conflicts": exc.conflicts, "unknown": exc.unknown})
            if path == "/plan":
                if o is None:
                    return self._deny(400)
                try:
                    plan = self._plan(o)
                except R.ResolveError as exc:
                    return self._page(400, "commons-setup", "That selection cannot be installed",
                                      f"<p>{esc(exc)}</p><p><a href=\"/?token={esc(token)}\">Back</a></p>")
                if kind == "json":
                    return self._json(200, plan.to_dict())
                return self._page(200, "commons-setup", "Review the plan", plan_page(plan, catalog, o, token))
            if path == "/apply":
                if o is None or (form.get("confirm") or [""])[0] != "yes" and kind != "json":
                    return self._deny(400)
                try:
                    plan = self._plan(o)
                except R.ResolveError as exc:
                    return self._page(400, "commons-setup", "That selection cannot be installed", f"<p>{esc(exc)}</p>")
                with lock:
                    if state["applying"]:
                        return self._deny(409)
                    state["applying"] = True
                return self._apply(plan, o)
            return self._deny(404)

        def _apply(self, plan, o):
            self._send(200, b"", "text/html; charset=utf-8", stream=True)
            w = self.wfile

            def emit(line):
                w.write((esc(line) + "\n").encode("utf-8"))
                w.flush()

            w.write(b"<!doctype html><meta charset=utf-8><title>commons-setup</title><h1>Installing</h1><pre>")
            w.flush()
            if executor_factory:
                ex = executor_factory(log=emit)
            else:
                ex = (DryRunExecutor if dry_run else SystemExecutor)(log=emit)
            rec = {"select": o["select"], "domain": plan.domain, "org_name": o["org_name"],
                   "admin_email": o["admin_email"], "admin_username": o["admin_username"], "vars": {}}
            ok = True
            try:
                apply_plan(plan, ex, source=source, selection=rec)
            except ApplyError as exc:
                ok = False
                emit(f"\nFailed: {exc}\nRun commons-setup again to resume; finished steps are skipped.")
            except Exception as exc:  # keep the stream well-formed whatever happens
                ok = False
                emit(f"\nUnexpected error: {type(exc).__name__}: {exc}")
            w.write(b"</pre><p>" + (b"Done. You can close this page." if ok else b"Stopped with an error.") + b"</p>")
            w.flush()
            state["result"] = ok
            threading.Thread(target=self.server.shutdown, daemon=True).start()

    httpd = Server(("127.0.0.1", port), Handler)
    httpd.state = state
    return httpd, token


def serve(catalog: dict, opts: dict, *, source: str, dry_run: bool = False, out: Callable[[str], None] = print,
          executor_factory: Optional[Callable] = None) -> int:
    httpd, token = make_server(catalog, opts, source=source, dry_run=dry_run, executor_factory=executor_factory)
    port = httpd.server_address[1]
    out(f"commons-setup GUI listening on 127.0.0.1:{port}")
    out(f"Open:  http://127.0.0.1:{port}/?token={token}")
    out(f"Token: {token}")
    out("Remote host: ssh -L %d:127.0.0.1:%d <host>, then open the URL above. Ctrl-C to stop." % (port, port))
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        out("Stopped.")
        return 130
    finally:
        httpd.server_close()
    return 0 if httpd.state["result"] else 1
