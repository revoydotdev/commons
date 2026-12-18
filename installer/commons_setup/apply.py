# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
"""Idempotent, resumable apply of a Plan. Every step checks before it acts."""
from __future__ import annotations

import json
import os
import re
import secrets as pysecrets
import shlex
from dataclasses import dataclass
from typing import Callable, Dict, List, Optional

from .executor import Executor, display
from .resolve import Plan

ETC = "/etc/commons"
SECRETS_PATH = ETC + "/secrets.json"
SELECTION_PATH = ETC + "/selection.json"
FIRST_ADMIN_PW_PATH = ETC + "/first-admin-password"
RELEASE_DIR = "/opt/commons"
LLDAP_URL = "http://127.0.0.1:17170"
PLACEHOLDER = "<generated>"
APP_UNITS = ("commons-api.service", "commons-worker.service")
VAR_RE = re.compile(r"\$\{([A-Z][A-Z0-9_]*)\}")
PEM_NAMES = re.compile(r"(_PRIVATE_KEY|_JWKS_KEY)$")
AUTHELIA_IMAGE_COMPONENT = "identity"


class ApplyError(RuntimeError):
    def __init__(self, step: str, message: str):
        super().__init__(f"step {step}: {message}")
        self.step = step


# ---------------------------------------------------------------- rendering

def expand(text: str, values: Dict[str, str], strict: bool = True) -> str:
    """Substitute `${NAME}` for names in `values` only (like envsubst with a
    variable list). Multi-line values (PEM keys) replace a quoted placeholder with
    a double-quoted JSON string, which is valid YAML and TOML. With strict=True an
    unresolved `${NAME}` raises KeyError listing the names."""
    for name, value in values.items():
        if "\n" in value:
            text = re.sub(r"(['\"])\$\{%s\}\1" % re.escape(name), lambda _m, v=value: json.dumps(v), text)
    text = VAR_RE.sub(lambda m: values[m.group(1)] if m.group(1) in values and "\n" not in values[m.group(1)] else m.group(0), text)
    left = sorted(set(VAR_RE.findall(text)))
    if strict and left:
        raise KeyError(", ".join(left))
    return text


def settle(values: Dict[str, str]) -> Dict[str, str]:
    """Resolve values that reference other values (up to a few levels)."""
    out = dict(values)
    for _ in range(6):
        changed = False
        for k, v in out.items():
            if "${" in v:
                nv = expand(v, {a: b for a, b in out.items() if a != k}, strict=False)
                if nv != v:
                    out[k] = nv
                    changed = True
        if not changed:
            break
    return out


def container_unit(c: dict, after: List[str]) -> str:
    name = "commons-" + c["name"]
    args = ["/usr/bin/docker", "run", "--rm", "--name", name, "--network", "host"]
    if c.get("envFile"):
        args += ["--env-file", c["envFile"]]
    for v in c.get("volumes", []):
        args += ["-v", v]
    args.append(f"{c['image']}:{c['pin']}")
    deps = " ".join(["docker.service", "network-online.target"] + after)
    return (
        f"[Unit]\nDescription=Commons container {c['name']} ({c['image']}:{c['pin']})\n"
        f"After={deps}\nRequires=docker.service\n\n"
        f"[Service]\nRestart=always\nRestartSec=5\n"
        f"ExecStartPre=-/usr/bin/docker rm -f {name}\n"
        f"ExecStart={display(args)}\nExecStop=/usr/bin/docker stop {name}\n\n"
        f"[Install]\nWantedBy=multi-user.target\n"
    )


def format_summary(plan: Plan) -> str:
    lines = ["Sovereignty summary", ""]
    for s in plan.sovereignty:
        up = f", upstream {s['upstream']}" if s.get("upstream") else ""
        lines.append(f"  {s['title']}: runs on {s['runsOn']}{up}")
        if s.get("dataLocation"):
            lines.append(f"      data: {s['dataLocation']}")
        for e in s.get("externalServices", []):
            state = "ON by default" if e["defaultEnabled"] else "off by default"
            opt = "optional" if e["optional"] else "required"
            lines.append(f"      external: {e['name']} ({state}, {opt}); exit: {e.get('exitPath') or 'none documented'}")
    on = [e for e in plan.external_services if e["defaultEnabled"]]
    lines += ["", f"External services that default on: {len(on)}" + ("" if on else " (none)")]
    return "\n".join(lines)


# ---------------------------------------------------------------- context

@dataclass
class Step:
    id: str
    title: str
    check: Callable[["Ctx"], bool]   # True when nothing needs doing
    run: Callable[["Ctx"], None]


class Ctx:
    def __init__(self, plan: Plan, ex: Executor, source: str, selection: Optional[dict] = None):
        self.plan, self.ex, self.source = plan, ex, source
        self.selection = selection or {"select": [s for s in plan.selected]}
        self.secrets: Dict[str, str] = {}
        self.extra: Dict[str, str] = {}
        self.changed: set = set()      # components whose files changed
        self.units_changed = False
        self.results: List[tuple] = []

    # values available to templates and env files
    def values(self) -> Dict[str, str]:
        v = {**self.plan.vars, **self.secrets, **self.extra}
        for n in self.plan.secrets_to_generate:
            v.setdefault(n, PLACEHOLDER)
        return settle(v)

    def say(self, msg: str) -> None:
        self.ex.log(msg)

    def ensure_file(self, path: str, content: str, mode="0644", owner=None, group=None, component=None) -> bool:
        cur = self.ex.read(path)
        if cur == content:
            return False
        self.ex.write(path, content, mode, owner, group)
        if component:
            self.changed.add(component)
        if path.startswith("/etc/systemd/system/"):
            self.units_changed = True
        self.say(f"  wrote {path}")
        return True

    def run(self, step: str, argv, **kw):
        r = self.ex.run(argv, **kw)
        if r.returncode != 0:
            tail = (r.stderr or r.stdout or "").strip().splitlines()[-1:] or [""]
            raise ApplyError(step, f"`{display(argv)}` failed (exit {r.returncode}): {tail[0][:200]}")
        return r

    def probe(self, argv, **kw) -> bool:
        return self.ex.run(argv, mutating=False, **kw).returncode == 0

    def enabled_and_active(self, unit: str) -> bool:
        return self.probe(["systemctl", "is-enabled", "--quiet", unit]) and self.probe(["systemctl", "is-active", "--quiet", unit])


# ---------------------------------------------------------------- steps

def _preflight(ctx: Ctx) -> None:
    ex = ctx.ex
    if getattr(ex, "requires_root", False) and not ex.dry_run and os.geteuid() != 0:
        raise ApplyError("preflight", "run as root (sudo commons-setup ...)")
    if ex.run(["pacman", "--version"], mutating=False).returncode != 0:
        raise ApplyError("preflight", "pacman not found: commons-setup targets Arch Linux")


def _secrets_check(ctx: Ctx) -> bool:
    raw = ctx.ex.read(SECRETS_PATH)
    ctx.secrets = json.loads(raw) if raw else {}
    return all(n in ctx.secrets for n in ctx.plan.secrets_to_generate)


def _gen(ctx: Ctx, name: str) -> str:
    if PEM_NAMES.search(name):
        argv = ["openssl", "genpkey", "-algorithm", "ed25519"] if "ED25519" in name else ["openssl", "genrsa", "2048"]
        r = ctx.run("secrets", argv, mutating=False)
        return r.stdout.strip() + "\n"
    return pysecrets.token_urlsafe(32)


def _secrets_run(ctx: Ctx) -> None:
    ctx.ex.mkdir(ETC, "0750")
    missing = [n for n in ctx.plan.secrets_to_generate if n not in ctx.secrets]
    for n in missing:
        ctx.secrets[n] = PLACEHOLDER if ctx.ex.dry_run else _gen(ctx, n)
    ctx.say(f"  generated {len(missing)} secret(s): " + ", ".join(missing) + " (values are never printed)")
    ctx.ex.write(SECRETS_PATH, json.dumps(ctx.secrets, indent=2) + "\n", "0600")


def _selection_check(ctx: Ctx) -> bool:
    return ctx.ex.read(SELECTION_PATH) == json.dumps(ctx.selection, indent=2, sort_keys=True) + "\n"


def _selection_run(ctx: Ctx) -> None:
    ctx.ex.mkdir(ETC, "0750")
    ctx.ex.write(SELECTION_PATH, json.dumps(ctx.selection, indent=2, sort_keys=True) + "\n", "0644")


def _packages_check(ctx: Ctx) -> bool:
    return all(ctx.probe(["pacman", "-Qq", p]) for p in ctx.plan.pacman)


def _packages_run(ctx: Ctx) -> None:
    ctx.run("packages", ["pacman", "-S", "--needed", "--noconfirm", *ctx.plan.pacman])


def _release_check(ctx: Ctx) -> bool:
    return ctx.ex.exists(RELEASE_DIR + "/apps/api/src/server.mjs") and ctx.ex.exists(RELEASE_DIR + "/node_modules/graphql")


def _release_run(ctx: Ctx) -> None:
    if not ctx.ex.exists(RELEASE_DIR + "/apps/api/src/server.mjs"):
        src = ctx.source
        ctx.run("release", ["sh", "-c",
                            f"mkdir -p {shlex.quote(RELEASE_DIR)} && tar -C {shlex.quote(str(src))} --exclude=.git --exclude=node_modules --exclude=installer -cf - . | tar -C {shlex.quote(RELEASE_DIR)} -xf -"])
    ctx.run("release", ["npm", "ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], cwd=RELEASE_DIR)


def _psql(ctx: Ctx, sql: str, tuples=False, input=None):
    argv = ["runuser", "-u", "postgres", "--", "psql", "-v", "ON_ERROR_STOP=1"]
    argv += ["-tAc", sql] if tuples else []
    return argv


def _pg_state(ctx: Ctx) -> tuple:
    """(initdb done, role exists, missing databases)."""
    inited = ctx.ex.exists("/var/lib/postgres/data/PG_VERSION")
    role = False
    missing = list(ctx.plan.databases)
    if inited and ctx.probe(["pg_isready", "-q", "-h", "127.0.0.1"]):
        r = ctx.ex.run(_psql(ctx, "SELECT 1 FROM pg_roles WHERE rolname='commons'", True), mutating=False)
        role = r.stdout.strip() == "1"
        missing = []
        for db in ctx.plan.databases:
            r = ctx.ex.run(_psql(ctx, f"SELECT 1 FROM pg_database WHERE datname='{db}'", True), mutating=False)
            if r.stdout.strip() != "1":
                missing.append(db)
        return inited, role, missing
    return inited, role, missing


def _postgres_check(ctx: Ctx) -> bool:
    inited, role, missing = _pg_state(ctx)
    return inited and role and not missing and ctx.enabled_and_active("postgresql.service")


def _postgres_run(ctx: Ctx) -> None:
    if not ctx.ex.exists("/var/lib/postgres/data/PG_VERSION"):
        ctx.run("postgres", ["runuser", "-u", "postgres", "--", "initdb", "--locale=C.UTF-8", "--encoding=UTF8",
                             "--auth-host=scram-sha-256", "--auth-local=peer", "-D", "/var/lib/postgres/data"])
    ctx.run("postgres", ["systemctl", "enable", "--now", "postgresql.service"])
    for _ in range(30):
        if ctx.probe(["pg_isready", "-q", "-h", "127.0.0.1"]) or ctx.ex.dry_run:
            break
        ctx.ex.sleep(1)
    else:
        raise ApplyError("postgres", "server did not become ready")
    _, role, missing = _pg_state(ctx)
    if not role:
        pw = ctx.secrets.get("POSTGRES_PASSWORD", PLACEHOLDER).replace("'", "''")
        ctx.run("postgres", _psql(ctx, ""), input=f"CREATE ROLE commons LOGIN PASSWORD '{pw}';\n")
        ctx.say("  created database role commons")
    for db in (ctx.plan.databases if ctx.ex.dry_run else missing):
        ctx.run("postgres", _psql(ctx, ""), input=f"CREATE DATABASE \"{db}\" OWNER commons;\n")
        ctx.say(f"  created database {db}")


def _docker_check(ctx: Ctx) -> bool:
    return ctx.enabled_and_active("docker.service")


def _docker_run(ctx: Ctx) -> None:
    ctx.run("docker", ["systemctl", "enable", "--now", "docker.service"])


def _image(c: dict) -> str:
    return f"{c['image']}:{c['pin']}"


def _pull_check(ctx: Ctx) -> bool:
    return all(ctx.probe(["docker", "image", "inspect", _image(c)]) for c in ctx.plan.containers)


def _pull_run(ctx: Ctx) -> None:
    for c in ctx.plan.containers:
        if not ctx.probe(["docker", "image", "inspect", _image(c)]):
            ctx.run("containers", ["docker", "pull", _image(c)])
            ctx.say(f"  pulled {_image(c)}")


def _dirs_check(ctx: Ctx) -> bool:
    return all(ctx.ex.exists(d) for d in ctx.plan.dirs)


def _dirs_run(ctx: Ctx) -> None:
    for d in ctx.plan.dirs:
        owner = "991" if d.endswith("/pictrs") else None
        ctx.ex.mkdir(d, "0750" if owner else "0755", owner, owner)


def _cert_paths(ctx: Ctx) -> tuple:
    d = f"/etc/ssl/{ctx.plan.domain}"
    return d + "/fullchain.pem", d + "/privkey.pem"


def _cert_check(ctx: Ctx) -> bool:
    crt, key = _cert_paths(ctx)
    return ctx.ex.exists(crt) and ctx.ex.exists(key)


def _cert_run(ctx: Ctx) -> None:
    crt, key = _cert_paths(ctx)
    d = ctx.plan.domain
    hosts = [d, "auth." + d, "cloud." + d, "forum." + d, "mail." + d]
    ctx.ex.mkdir(os.path.dirname(crt), "0750")
    ctx.run("tls", ["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "90", "-keyout", key,
                    "-out", crt, "-subj", f"/CN={d}", "-addext", "subjectAltName=" + ",".join("DNS:" + h for h in hosts)])
    ctx.run("tls", ["chmod", "0600", key])
    ctx.say(f"  created a self-signed certificate for {d} (90 days); replace it with a real one")


def _derived_vars(ctx: Ctx) -> None:
    """Values computed from other state: Authelia wants a hash of the OIDC client
    secret, Stalwart wants the TLS key inlined."""
    if "AUTHELIA_OIDC_NEXTCLOUD_SECRET" in ctx.plan.secrets_to_generate:
        plain = ctx.secrets.get("AUTHELIA_OIDC_NEXTCLOUD_SECRET", PLACEHOLDER)
        cached = ctx.secrets.get("AUTHELIA_OIDC_NEXTCLOUD_DIGEST")
        if not cached and not ctx.ex.dry_run:
            auth = next(c for c in ctx.plan.containers if c["name"] == "authelia")
            r = ctx.run("derived", ["docker", "run", "--rm", _image(auth), "authelia", "crypto", "hash", "generate",
                                    "pbkdf2", "--password", plain])
            m = re.search(r"Digest:\s*(\S+)", r.stdout)
            if not m:
                raise ApplyError("derived", "could not read the Authelia digest output")
            cached = m.group(1)
            ctx.secrets["AUTHELIA_OIDC_NEXTCLOUD_DIGEST"] = cached
            ctx.ex.write(SECRETS_PATH, json.dumps(ctx.secrets, indent=2) + "\n", "0600")
        ctx.extra["AUTHELIA_OIDC_NEXTCLOUD_SECRET"] = cached or PLACEHOLDER
    if "mail" in ctx.plan.selected:
        _, key = _cert_paths(ctx)
        pem = ctx.ex.read(key)
        ctx.extra["STALWART_TLS_PRIVATE_KEY"] = pem if pem else PLACEHOLDER


def _render_all(ctx: Ctx) -> None:
    vals = ctx.values()
    # org config
    ctx.ensure_file(ETC + "/org.config.json", json.dumps(ctx.plan.org_config, indent=2) + "\n", "0644", component="portal")
    # env files
    for ef in ctx.plan.env_files:
        lines = []
        for k, v in ef["entries"].items():
            try:
                val = expand(v, vals)
            except KeyError as exc:
                raise ApplyError("render", f"{ef['path']}: no value for {exc}")
            if "\n" in val:
                raise ApplyError("render", f"{ef['path']}: {k} is multi-line")
            lines.append(f"{k}={val}")
        ctx.ex.mkdir(os.path.dirname(ef["path"]), "0750" if ef["path"].startswith(ETC) else "0755")
        ctx.ensure_file(ef["path"], "\n".join(lines) + "\n", ef.get("mode", "0600"), ef.get("owner"), ef.get("group"), ef["component"])
    # templates and plain files
    for f in ctx.plan.files_to_render:
        src = os.path.join(ctx.source, f["src"])
        text = ctx.ex.read(src)
        if text is None:
            raise ApplyError("render", f"missing source file {f['src']}")
        if f["src"].endswith(".tmpl"):
            try:
                text = expand(text, vals)
            except KeyError as exc:
                raise ApplyError("render", f"{f['src']}: no value for {exc}; pass it under \"vars\" in the config file")
        dest = f["dest"]
        if f.get("backup") and ctx.ex.exists(dest) and ctx.ex.read(dest) != text and not ctx.ex.exists(dest + ".commons-orig"):
            ctx.ex.write(dest + ".commons-orig", ctx.ex.read(dest) or "", "0644")
        ctx.ex.mkdir(os.path.dirname(dest), "0755")
        ctx.ensure_file(dest, text, f.get("mode", "0644"), f.get("owner"), f.get("group"), f["component"])
    # container units
    infra = [u for u in ("postgresql.service", "valkey.service") if u in ctx.plan.units]
    for c in ctx.plan.containers:
        if c.get("unit", True):
            ctx.ensure_file(f"/etc/systemd/system/commons-{c['name']}.service", container_unit(c, infra),
                            "0644", component=c["component"])


def _render_check(ctx: Ctx) -> bool:
    return False  # cheap and exact: _render_all compares content and reports changes


def _enable(ctx: Ctx, units: List[str], step: str) -> None:
    if ctx.units_changed:
        ctx.run(step, ["systemctl", "daemon-reload"])
        ctx.units_changed = False
    for u in units:
        owner = ctx.plan.unit_owner.get(u)
        if ctx.enabled_and_active(u):
            if owner in ctx.changed and not u.endswith(".timer") and u != "docker.service":
                ctx.run(step, ["systemctl", "restart", u])
                ctx.say(f"  restarted {u} (configuration changed)")
            continue
        ctx.run(step, ["systemctl", "enable", "--now", u])
        ctx.say(f"  enabled {u}")


def _services_units(ctx: Ctx) -> List[str]:
    skip = {"docker.service", "postgresql.service", "nginx.service", *APP_UNITS}
    return [u for u in ctx.plan.units if u not in skip]


def _services_check(ctx: Ctx) -> bool:
    return False


def _services_run(ctx: Ctx) -> None:
    _enable(ctx, _services_units(ctx), "services")
    if "identity" in ctx.plan.selected and not ctx.ex.dry_run:
        for _ in range(60):
            if ctx.ex.http_json("GET", LLDAP_URL + "/health")[0] in (200, 204):
                break
            ctx.ex.sleep(1)


def _migrate_check(ctx: Ctx) -> bool:
    return False  # the migration ledger makes re-runs a no-op


def _migrate_run(ctx: Ctx) -> None:
    script = (
        "import {createDbPool} from '%s/apps/api/src/db/pool.mjs';"
        "import {runAllMigrations} from '%s/apps/api/src/db/migrate.mjs';"
        "const p=createDbPool({connectionString:process.env.DATABASE_URL});"
        "await runAllMigrations(p,{enabledPlugins:JSON.parse(process.env.COMMONS_PLUGINS_JSON)});"
        "if(p.close)await p.close();" % (RELEASE_DIR, RELEASE_DIR)
    )
    vals = ctx.values()
    env = {
        "DATABASE_URL": expand(ctx.plan.env_files[0]["entries"]["DATABASE_URL"], vals),
        "COMMONS_PLUGINS_JSON": json.dumps(ctx.plan.plugin_ids),
    }
    ctx.run("migrations", ["node", "--input-type=module", "-e", script], env=env, cwd=RELEASE_DIR)


def _app_check(ctx: Ctx) -> bool:
    return False


def _app_run(ctx: Ctx) -> None:
    _enable(ctx, [u for u in APP_UNITS if u in ctx.plan.units], "app")


def _nginx_check(ctx: Ctx) -> bool:
    return False


def _nginx_run(ctx: Ctx) -> None:
    ctx.run("nginx", ["nginx", "-t"])
    if ctx.enabled_and_active("nginx.service"):
        ctx.run("nginx", ["systemctl", "reload", "nginx.service"])
    else:
        ctx.run("nginx", ["systemctl", "enable", "--now", "nginx.service"])


def _commands_check(ctx: Ctx) -> bool:
    return all(c.get("creates") and ctx.ex.exists(os.path.join(ctx.source, c["creates"])) for c in ctx.plan.commands)


def _commands_run(ctx: Ctx) -> None:
    vals = ctx.values()
    for c in ctx.plan.commands:
        if c.get("creates") and ctx.ex.exists(os.path.join(ctx.source, c["creates"])):
            continue
        env = {k: expand(v, vals) for k, v in c.get("env", {}).items()}
        ctx.run(c["id"], c["argv"], env=env, cwd=os.path.join(ctx.source, c.get("cwd", "")))
        ctx.say(f"  ran {c['id']}")


def _lldap_login(ctx: Ctx) -> Optional[str]:
    pw = ctx.secrets.get("LLDAP_ADMIN_PASSWORD")
    status, body = ctx.ex.http_json("POST", LLDAP_URL + "/auth/simple/login", {"username": "admin", "password": pw})
    return body.get("token") if status == 200 and isinstance(body, dict) else None


def _gql(ctx: Ctx, token: str, query: str, variables: dict):
    return ctx.ex.http_json("POST", LLDAP_URL + "/api/graphql", {"query": query, "variables": variables},
                            {"Authorization": "Bearer " + token})


def _admin_exists(ctx: Ctx) -> bool:
    token = _lldap_login(ctx)
    if not token:
        return False
    status, body = _gql(ctx, token, "query($id:String!){user(userId:$id){id}}", {"id": ctx.plan.first_admin["username"]})
    return status == 200 and isinstance(body, dict) and bool((body.get("data") or {}).get("user"))


def _admin_check(ctx: Ctx) -> bool:
    return ctx.plan.first_admin is None or _admin_exists(ctx)


def _admin_run(ctx: Ctx) -> None:
    fa = ctx.plan.first_admin
    token = None
    for _ in range(30):
        token = _lldap_login(ctx)
        if token or ctx.ex.dry_run:
            break
        ctx.ex.sleep(2)
    if not token and not ctx.ex.dry_run:
        raise ApplyError("first-admin", "could not log in to lldap with the generated admin password")
    token = token or PLACEHOLDER
    status, body = _gql(ctx, token, "mutation($u:CreateUserInput!){createUser(user:$u){id}}",
                        {"u": {"id": fa["username"], "email": fa["email"], "displayName": fa["username"]}})
    if status != 200 or (isinstance(body, dict) and body.get("errors")):
        raise ApplyError("first-admin", "lldap refused createUser")
    pw = ctx.secrets.get(fa["password_secret"], PLACEHOLDER)
    ctx.run("first-admin", ["docker", "exec", "commons-lldap", "/app/lldap_set_password", "--base-url",
                            "http://localhost:17170", "--token", token, "--username", fa["username"], "--password", pw])
    status, body = _gql(ctx, token, "{groups{id displayName}}", {})
    groups = ((body or {}).get("data") or {}).get("groups", []) if isinstance(body, dict) else []
    gid = next((g["id"] for g in groups if g["displayName"] == "lldap_admin"), None)
    if gid is not None:
        _gql(ctx, token, "mutation($u:String!,$g:Int!){addUserToGroup(userId:$u,groupId:$g){ok}}", {"u": fa["username"], "g": gid})
    ctx.ex.write(FIRST_ADMIN_PW_PATH, pw + "\n", "0600")
    ctx.say(f"  created first admin {fa['username']}; initial password is in {FIRST_ADMIN_PW_PATH} (change it at first login)")


def build_steps(plan: Plan) -> List[Step]:
    S = Step
    steps = [
        S("preflight", "Check host", lambda c: False, _preflight),
        S("secrets", "Generate secrets", _secrets_check, _secrets_run),
        S("selection", "Record selection", _selection_check, _selection_run),
        S("packages", "Install packages", _packages_check, _packages_run),
        S("release", "Install Commons release", _release_check, _release_run),
        S("postgres", "PostgreSQL cluster, role and databases", _postgres_check, _postgres_run),
    ]
    if plan.containers or plan.compose:
        steps += [S("docker", "Enable Docker", _docker_check, _docker_run)]
    if plan.containers:
        steps += [S("containers", "Pull pinned container images", _pull_check, _pull_run)]
    steps += [
        S("dirs", "Create data directories", _dirs_check, _dirs_run),
        S("tls", "TLS certificate", _cert_check, _cert_run),
        S("derived", "Derive values", lambda c: False, _derived_vars),
        S("render", "Write configuration and units", _render_check, _render_all),
        S("services", "Enable services", _services_check, _services_run),
        S("migrations", "Run database migrations", _migrate_check, _migrate_run),
        S("app", "Start Commons API and worker", _app_check, _app_run),
        S("nginx", "Enable nginx", _nginx_check, _nginx_run),
    ]
    if plan.commands:
        steps += [S("commands", "Component setup commands", _commands_check, _commands_run)]
    if plan.first_admin:
        steps += [S("first-admin", "Create the first admin in lldap", _admin_check, _admin_run)]
    return steps


def apply_plan(plan: Plan, ex: Executor, *, source: str, selection: Optional[dict] = None,
               only: Optional[List[str]] = None) -> Ctx:
    """Run every step in order. Stops at the first failure with ApplyError; run it
    again to resume (finished steps report `ok` and are skipped)."""
    ctx = Ctx(plan, ex, source, selection)
    for step in build_steps(plan):
        if only and step.id not in only:
            continue
        # Secrets must be loaded before any other check can evaluate.
        if step.id != "secrets" and not ctx.secrets and ex.exists(SECRETS_PATH):
            ctx.secrets = json.loads(ex.read(SECRETS_PATH) or "{}")
        ex.log(f"[{step.id}] {step.title}")
        if step.check(ctx):
            ex.log("  already done")
            ctx.results.append((step.id, "skipped"))
            continue
        try:
            step.run(ctx)
        except ApplyError:
            ctx.results.append((step.id, "failed"))
            raise
        ctx.results.append((step.id, "done"))
    ex.log("")
    ex.log("Commons portal: https://" + plan.domain)
    if plan.first_admin:
        ex.log(f"First admin: {plan.first_admin['username']} (password in {FIRST_ADMIN_PW_PATH})")
    ex.log(format_summary(plan))
    return ctx
