# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
import json
import os
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from commons_setup import apply as A  # noqa: E402
from commons_setup import resolve as R  # noqa: E402
from commons_setup.executor import DryRunExecutor, FakeExecutor, Result  # noqa: E402

CATALOG = R.load_catalog()
PEM_BEGIN = "-----BEGIN " + "PRIVATE KEY-----"
PEM_END = "-----END " + "PRIVATE KEY-----"
ALL = [c["id"] for c in CATALOG["components"] if not c.get("core") and c["id"] != "tables-native"]


def make_plan(sel, **kw):
    kw.setdefault("domain", "example.org")
    kw.setdefault("admin_email", "chair@example.org")
    return R.resolve(CATALOG, sel, **kw)


def lldap_http(state):
    def handler(method, url, body, headers):
        if url.endswith("/auth/simple/login"):
            return 200, {"token": "jwt-token"}
        if url.endswith("/health"):
            return 200, {}
        q = (body or {}).get("query", "")
        if q.startswith("query($id"):
            return 200, {"data": {"user": {"id": "chair"} if state["exists"] else None}}
        if q.startswith("mutation($u:CreateUserInput"):
            state["exists"] = True
            return 200, {"data": {"createUser": {"id": "chair"}}}
        if "groups" in q and q.startswith("{"):
            return 200, {"data": {"groups": [{"id": 1, "displayName": "lldap_admin"}]}}
        return 200, {"data": {}}
    return handler


def running_host(files=None, state=None):
    """A fake host where every probe says 'already installed and running'."""
    state = state if state is not None else {"exists": False}
    responders = [
        (lambda a: a[:2] == ["runuser", "-u"] and "-tAc" in a and "pg_roles" in a[-1], Result(0, "1\n")),
        (lambda a: a[:2] == ["runuser", "-u"] and "-tAc" in a and "pg_database" in a[-1], Result(0, "1\n")),
        (lambda a: a[:3] == ["docker", "run", "--rm"], Result(0, "Digest: $pbkdf2-sha512$310000$abc\n")),
        (lambda a: a[:2] == ["openssl", "genpkey"], Result(0, PEM_BEGIN + "\nEDED\n" + PEM_END + "\n")),
        (lambda a: a[:3] == ["openssl", "genrsa", "2048"],
         Result(0, PEM_BEGIN + "\nAAAA\nBBBB\n" + PEM_END + "\n")),
    ]
    ex = FakeExecutor(files=dict(files or {}), responders=responders, http=lldap_http(state), passthrough=ROOT)
    ex.files["/var/lib/postgres/data/PG_VERSION"] = "18"
    return ex


class ExpandTests(unittest.TestCase):
    def test_only_named_variables_are_replaced(self):
        out = A.expand("a ${X} $host ${KEEP}", {"X": "1"}, strict=False)
        self.assertEqual(out, "a 1 $host ${KEEP}")

    def test_strict_lists_unresolved(self):
        with self.assertRaises(KeyError) as cm:
            A.expand("${A} ${B}", {}, strict=True)
        self.assertEqual(str(cm.exception.args[0]), "A, B")

    def test_multiline_value_becomes_quoted_string(self):
        out = A.expand("key: '${K}'\nx = \"${K}\"\n", {"K": "l1\nl2"})
        self.assertEqual(out, 'key: "l1\\nl2"\nx = "l1\\nl2"\n')

    def test_settle_resolves_chains(self):
        v = A.settle({"A": "x${B}", "B": "y${C}", "C": "z"})
        self.assertEqual(v["A"], "xyz")


class UnitTests(unittest.TestCase):
    def test_container_unit_pins_and_host_network(self):
        c = {"name": "lldap", "image": "lldap/lldap", "pin": "v0.6.4", "envFile": "/etc/commons/lldap.env", "volumes": ["/a:/b:ro"]}
        u = A.container_unit(c, ["postgresql.service"])
        self.assertIn("lldap/lldap:v0.6.4", u)
        self.assertIn("--network host", u)
        self.assertIn("--env-file /etc/commons/lldap.env", u)
        self.assertIn("After=docker.service network-online.target postgresql.service", u)


class ApplyAllTests(unittest.TestCase):
    def test_every_template_renders_with_no_missing_values(self):
        plan = make_plan(ALL)
        ex = running_host()
        ctx = A.apply_plan(plan, ex, source=ROOT)
        self.assertTrue(all(s != "failed" for _, s in ctx.results), ctx.results)
        nginx = ex.files["/etc/nginx/conf.d/commons.conf"]
        self.assertIn("server_name example.org", nginx)
        self.assertNotIn("${ORG_DOMAIN}", nginx)
        self.assertIn("$http_upgrade", nginx)  # nginx variables untouched

    def test_secrets_never_logged_and_files_are_private(self):
        plan = make_plan(["nocodb", "mail"])
        ex = running_host()
        A.apply_plan(plan, ex, source=ROOT)
        secrets = json.loads(ex.files[A.SECRETS_PATH])
        self.assertEqual(ex.modes[A.SECRETS_PATH], "0600")
        blob = "\n".join(ex.logged)
        for name, value in secrets.items():
            self.assertNotIn(value, blob, name)
        for path in ("/etc/commons/commons.env", "/etc/commons/nocodb.env", "/etc/commons/lldap.env", A.FIRST_ADMIN_PW_PATH):
            self.assertEqual(ex.modes[path], "0600", path)
        self.assertIn("NC_DB=pg://127.0.0.1:5432?u=commons&p=" + secrets["POSTGRES_PASSWORD"], ex.files["/etc/commons/nocodb.env"])

    def test_pem_key_lands_as_escaped_string(self):
        plan = make_plan(["mail"])
        ex = running_host()
        A.apply_plan(plan, ex, source=ROOT)
        authelia = ex.files["/etc/authelia/configuration.yml"]
        self.assertIn(PEM_BEGIN + "\\nAAAA", authelia)
        self.assertIn("$pbkdf2-sha512$", authelia)

    def test_second_run_changes_nothing(self):
        plan = make_plan(["nocodb", "nextcloud"])
        ex = running_host()
        A.apply_plan(plan, ex, source=ROOT)
        for path in ("/opt/commons/apps/api/src/server.mjs", "/opt/commons/node_modules/graphql",
                     "/etc/ssl/example.org/fullchain.pem", "/etc/ssl/example.org/privkey.pem"):
            ex.files[path] = "x"  # the fake host does not execute tar/npm/openssl
        snapshot = dict(ex.files)
        ex.commands.clear()
        ctx = A.apply_plan(plan, ex, source=ROOT)
        self.assertEqual(ex.files, snapshot)
        statuses = dict(ctx.results)
        for sid in ("secrets", "selection", "packages", "release", "postgres", "docker", "containers", "dirs", "tls", "first-admin"):
            self.assertEqual(statuses[sid], "skipped", sid)
        mutating = [c["argv"][0:2] for c in ex.commands if c["mutating"]]
        for cmd in mutating:
            self.assertIn(cmd, [["node", "--input-type=module"], ["nginx", "-t"], ["systemctl", "reload"]], cmd)

    def test_first_run_actions(self):
        plan = make_plan(["nocodb"])
        ex = FakeExecutor(passthrough=ROOT, http=lldap_http({"exists": False}), responders=[
            (lambda a: a[:2] == ["pacman", "-Qq"], Result(1)),
            (lambda a: a[:2] == ["systemctl", "is-enabled"], Result(1)),
            (lambda a: a[:3] == ["docker", "image", "inspect"], Result(1)),
            (lambda a: a[:3] == ["openssl", "genrsa", "2048"], Result(0, PEM_BEGIN + "\nA\n" + PEM_END + "\n")),
            (lambda a: a[:3] == ["docker", "run", "--rm"], Result(0, "Digest: $pbkdf2-sha512$x\n")),
        ])
        ex.files["/var/lib/postgres/data/PG_VERSION"] = None
        del ex.files["/var/lib/postgres/data/PG_VERSION"]
        A.apply_plan(plan, ex, source=ROOT)
        ran = [c["argv"] for c in ex.commands]
        self.assertTrue(any(a[:4] == ["pacman", "-S", "--needed", "--noconfirm"] and "postgresql" in a for a in ran))
        self.assertTrue(any(a[:2] == ["docker", "pull"] and a[2] == "nocodb/nocodb:2026.10.2" for a in ran))
        self.assertTrue(any("initdb" in a for a in ran))
        self.assertTrue(any(a[:3] == ["systemctl", "enable", "--now"] and a[3] == "commons-nocodb.service" for a in ran))
        self.assertTrue(any("/app/lldap_set_password" in a for a in ran))
        pg_input = [c["input"] for c in ex.commands if c["input"] and "CREATE ROLE" in c["input"]]
        self.assertEqual(len(pg_input), 1)
        order = [a[3] for a in ran if a[:3] == ["systemctl", "enable", "--now"]]
        self.assertLess(order.index("commons-lldap.service"), order.index("commons-authelia.service"))
        self.assertLess(order.index("commons-authelia.service"), order.index("commons-api.service"))
        self.assertLess(order.index("commons-api.service"), order.index("nginx.service"))

    def test_failure_stops_and_rerun_resumes(self):
        plan = make_plan([])
        state = {"fail": True}
        ex = running_host()
        ex.responders.insert(0, (lambda a: a[:2] == ["pacman", "-Qq"], Result(1)))
        ex.responders.insert(0, (lambda a: a[:2] == ["pacman", "-S"] and state["fail"], Result(1, "", "boom")))
        with self.assertRaises(A.ApplyError) as cm:
            A.apply_plan(plan, ex, source=ROOT)
        self.assertEqual(cm.exception.step, "packages")
        self.assertIn(A.SECRETS_PATH, ex.files)
        state["fail"] = False
        ctx = A.apply_plan(plan, ex, source=ROOT)
        self.assertEqual(dict(ctx.results)["secrets"], "skipped")
        self.assertEqual(dict(ctx.results)["packages"], "done")

    def test_existing_secrets_are_kept(self):
        plan = make_plan([])
        ex = running_host({A.SECRETS_PATH: json.dumps({"POSTGRES_PASSWORD": "keepme"})})
        A.apply_plan(plan, ex, source=ROOT)
        self.assertEqual(json.loads(ex.files[A.SECRETS_PATH])["POSTGRES_PASSWORD"], "keepme")

    def test_missing_template_value_names_the_variable(self):
        plan = make_plan(["mail"])
        plan.vars.pop("MAIL_HOST")
        ex = running_host()
        with self.assertRaises(A.ApplyError) as cm:
            A.apply_plan(plan, ex, source=ROOT)
        self.assertIn("MAIL_HOST", str(cm.exception))

    def test_org_config_and_selection_written(self):
        plan = make_plan(["nocodb"])
        ex = running_host()
        A.apply_plan(plan, ex, source=ROOT, selection={"select": ["nocodb"], "domain": "example.org"})
        cfg = json.loads(ex.files["/etc/commons/org.config.json"])
        self.assertEqual(cfg["capabilityProviders"]["tables/v1"], "nocodb")
        self.assertEqual(json.loads(ex.files[A.SELECTION_PATH])["select"], ["nocodb"])


class DryRunTests(unittest.TestCase):
    def test_dry_run_prints_commands_and_writes_nothing(self):
        lines = []

        class Probe(DryRunExecutor):
            def run(self, argv, *, input=None, env=None, cwd=None, mutating=True):
                if not mutating:
                    return Result(0 if argv[:2] == ["pacman", "--version"] else 1)
                return super().run(argv, input=input, env=env, cwd=cwd, mutating=mutating)

            def exists(self, path):
                return path.startswith(ROOT)

            def read(self, path):
                if path.startswith(ROOT) and os.path.isfile(path):
                    with open(path, encoding="utf-8") as fh:
                        return fh.read()
                return None

        ex = Probe(log=lines.append)
        plan = make_plan(["nocodb"])
        A.apply_plan(plan, ex, source=ROOT)
        text = "\n".join(lines)
        self.assertIn("+ pacman -S --needed --noconfirm", text)
        self.assertIn("+ docker pull nocodb/nocodb:2026.10.2", text)
        self.assertIn("+ write /etc/commons/secrets.json", text)
        self.assertNotIn("BEGIN " + "PRIVATE KEY", text)


class SummaryTests(unittest.TestCase):
    def test_summary_lists_default_on_external_services(self):
        s = A.format_summary(make_plan(["forum"]))
        self.assertIn("Link metadata fetch", s)
        self.assertIn("ON by default", s)
        self.assertIn("runs on self-hosted", s)


if __name__ == "__main__":
    unittest.main()
