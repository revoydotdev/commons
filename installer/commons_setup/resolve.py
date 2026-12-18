# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
"""Pure planning: catalog + selection -> Plan. No I/O except load_catalog()."""
from __future__ import annotations

import json
import os
import re
from dataclasses import asdict, dataclass, field
from typing import Any, Dict, Iterable, List, Optional

SECRET_NAME = re.compile(r"(SECRET|PASSWORD|TOKEN|KEY)$")
DEFAULT_CATALOG = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "catalog.json")
COMMONS_ENV = "/etc/commons/commons.env"
ORG_CONFIG = "/etc/commons/org.config.json"


class ResolveError(ValueError):
    """Selection cannot be turned into a plan. `unknown` lists unknown ids,
    `conflicts` lists {kind, key, components} (kind: 'interface' or 'port')."""

    def __init__(self, message: str, unknown: Optional[List[str]] = None, conflicts: Optional[List[dict]] = None):
        super().__init__(message)
        self.unknown = unknown or []
        self.conflicts = conflicts or []


@dataclass
class Plan:
    selected: List[str]
    pacman: List[str]
    containers: List[dict]
    units: List[str]
    files_to_render: List[dict]
    secrets_to_generate: List[str]
    capability_providers: Dict[str, str]
    first_admin: Optional[dict]
    warnings: List[str]
    external_services: List[dict]
    # Additions beyond the original contract; consumers may ignore them.
    domain: str = "example.org"
    plugin_ids: List[str] = field(default_factory=list)
    env_files: List[dict] = field(default_factory=list)
    vars: Dict[str, str] = field(default_factory=dict)
    databases: List[str] = field(default_factory=list)
    dirs: List[str] = field(default_factory=list)
    commands: List[dict] = field(default_factory=list)
    compose: List[dict] = field(default_factory=list)
    org_config: Dict[str, Any] = field(default_factory=dict)
    sovereignty: List[dict] = field(default_factory=list)
    ports: List[dict] = field(default_factory=list)
    unit_owner: Dict[str, str] = field(default_factory=dict)

    def to_dict(self) -> dict:
        return asdict(self)


def load_catalog(path: Optional[str] = None) -> dict:
    with open(path or DEFAULT_CATALOG, "r", encoding="utf-8") as fh:
        return json.load(fh)


def _index(catalog: dict) -> Dict[str, dict]:
    return {c["id"]: c for c in catalog["components"]}


def defaults(catalog: dict) -> List[str]:
    """Ids pre-ticked in a UI (default entries; core entries are implied)."""
    return [c["id"] for c in catalog["components"] if c.get("default") and not c.get("core")]


def core_ids(catalog: dict) -> List[str]:
    return [c["id"] for c in catalog["components"] if c.get("core")]


def closure(catalog: dict, selection: Iterable[str]) -> List[str]:
    """Core + selection + transitive `requires`, dependencies first, catalog order for ties."""
    idx = _index(catalog)
    unknown = [s for s in selection if s not in idx]
    if unknown:
        raise ResolveError("unknown component(s): " + ", ".join(sorted(unknown)), unknown=sorted(unknown))
    wanted = set(core_ids(catalog)) | set(selection)
    order: List[str] = []
    done: set = set()

    def visit(cid: str) -> None:
        if cid in done:
            return
        done.add(cid)
        for dep in idx[cid].get("requires", []):
            visit(dep)
        order.append(cid)

    for comp in catalog["components"]:
        if comp["id"] in wanted:
            visit(comp["id"])
    return order


def find_conflicts(catalog: dict, ids: Iterable[str]) -> List[dict]:
    idx = _index(catalog)
    by_iface: Dict[str, List[str]] = {}
    by_port: Dict[int, List[str]] = {}
    for cid in ids:
        for iface in idx[cid].get("interfaces", []):
            by_iface.setdefault(iface, []).append(cid)
        for p in idx[cid].get("ports", []):
            by_port.setdefault(p["port"], []).append(cid)
    out = [{"kind": "interface", "key": k, "components": v} for k, v in by_iface.items() if len(v) > 1]
    out += [{"kind": "port", "key": str(k), "components": v} for k, v in by_port.items() if len(v) > 1]
    return out


def toggle(catalog: dict, selection: Iterable[str], cid: str) -> List[str]:
    """UI helper. Enabling an entry drops selected entries that provide the same
    interface; disabling drops entries that require it. Core entries cannot be toggled."""
    idx = _index(catalog)
    if cid not in idx:
        raise ResolveError(f"unknown component: {cid}", unknown=[cid])
    if idx[cid].get("core"):
        return [s for s in selection if s in idx]
    sel = [s for s in selection if s in idx and not idx[s].get("core")]
    if cid in sel:
        drop = {cid}
        changed = True
        while changed:
            changed = False
            for s in sel:
                if s not in drop and any(r in drop for r in idx[s].get("requires", [])):
                    drop.add(s)
                    changed = True
        return [s for s in sel if s not in drop]
    mine = set(idx[cid].get("interfaces", []))
    kept = [s for s in sel if not (mine & set(idx[s].get("interfaces", [])))]
    return kept + [cid]


def derive_org_vars(domain: str, org_name: str, admin_email: str = "") -> Dict[str, str]:
    base_dn = ",".join("dc=" + part for part in domain.split("."))
    return {
        "ORG_DOMAIN": domain,
        "ORG_NAME": org_name,
        "COMMONS_HOST": domain,
        "CLOUD_HOST": "cloud." + domain,
        "FORUM_HOST": "forum." + domain,
        "MAIL_HOST": "mail." + domain,
        "LLDAP_HOST": "ldap." + domain,
        "LLDAP_BASE_DN": base_dn,
        "LLDAP_BIND_DN": "admin",
        "ADMIN_EMAIL": admin_email or "admin@" + domain,
        "LLDAP_DATABASE_URL": "postgres://commons:${POSTGRES_PASSWORD}@127.0.0.1:5432/lldap",
        "LLDAP_BIND_PASSWORD": "${LLDAP_ADMIN_PASSWORD}",
        "AUTHELIA_REDIS_PASSWORD": "${REDIS_PASSWORD}",
        "AUTHELIA_SMTP_SENDER": "authelia@" + domain,
        "AUTHELIA_SMTP_USER": "authelia@" + domain,
        "LLDAP_SMTP_USER": "lldap@" + domain,
        "LLDAP_SMTP_FROM": "lldap@" + domain,
        "AUTHELIA_OIDC_NEXTCLOUD_REDIRECT_URI": "https://cloud." + domain + "/apps/user_oidc/code",
        "SUPPORT_FORWARD_ADDRESS": admin_email or "admin@" + domain,
        "MEMBERS_FORWARD_ADDRESS": admin_email or "admin@" + domain,
    }


def _slug(domain: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", domain.split(".")[0].lower()).strip("-") or "commons"


def _uniq(seq: Iterable[Any]) -> List[Any]:
    seen: set = set()
    out = []
    for item in seq:
        key = json.dumps(item, sort_keys=True) if isinstance(item, (dict, list)) else item
        if key not in seen:
            seen.add(key)
            out.append(item)
    return out


def resolve(
    catalog: dict,
    selection: Iterable[str],
    *,
    domain: str = "example.org",
    org_name: Optional[str] = None,
    admin_email: Optional[str] = None,
    admin_username: Optional[str] = None,
    extra_vars: Optional[Dict[str, str]] = None,
) -> Plan:
    """Turn a selection of component ids into a Plan. Pure.

    Raises ResolveError for unknown ids and for two selected entries that provide
    the same interface (or claim the same port)."""
    idx = _index(catalog)
    ids = closure(catalog, list(selection))
    conflicts = find_conflicts(catalog, ids)
    if conflicts:
        text = "; ".join(f"{c['kind']} {c['key']}: {' vs '.join(c['components'])}" for c in conflicts)
        raise ResolveError("conflicting selection (one provider per interface): " + text, conflicts=conflicts)
    comps = [idx[i] for i in ids]
    org_name = org_name or domain
    admin_email = admin_email or ""

    containers: List[dict] = []
    units: List[str] = []
    files: List[dict] = []
    env_files: List[dict] = []
    commands: List[dict] = []
    compose: List[dict] = []
    dirs: List[str] = []
    warnings: List[str] = []
    external: List[dict] = []
    sovereignty: List[dict] = []
    pacman: List[str] = []
    secrets: List[str] = []
    plugin_ids: List[str] = []
    providers: Dict[str, str] = {}
    databases: List[str] = []
    ports: List[dict] = []
    unit_owner: Dict[str, str] = {}
    variables = derive_org_vars(domain, org_name, admin_email)
    comp_env: Dict[str, str] = {}
    external_env: List[str] = []
    required_env: List[str] = []

    for c in comps:
        cid = c["id"]
        pacman += c.get("pacman", [])
        databases += c.get("databases", [])
        secrets += c.get("secrets", [])
        plugin_ids += c.get("pluginIds", [])
        providers.update(c.get("providers", {}))
        variables.update(c.get("vars", {}))
        comp_env.update(c.get("env", {}))
        external_env += c.get("externalEnv", [])
        required_env += c.get("requiredEnv", [])
        for k in c.get("containers", []):
            containers.append({**k, "component": cid})
            dirs += k.get("dirs", [])
        dirs += c.get("dirs", [])
        for f in c.get("files", []):
            files.append({**f, "component": cid})
        for e in c.get("envFiles", []):
            env_files.append({"mode": "0600", "owner": "root", "group": "root", **e, "component": cid})
        for cmd in c.get("commands", []):
            commands.append({**cmd, "component": cid})
        if c.get("compose"):
            compose.append({**c["compose"], "component": cid})
        ports += [{**p, "component": cid} for p in c.get("ports", [])]
        units += c.get("units", [])
        for u in c.get("units", []):
            unit_owner.setdefault(u, cid)
        for k in c.get("containers", []):
            if k.get("unit", True):
                units.append(f"commons-{k['name']}.service")
                unit_owner.setdefault(f"commons-{k['name']}.service", cid)
        s = c["sovereignty"]
        sovereignty.append({
            "component": cid, "title": c["title"], "runsOn": s["runsOn"], "upstream": s.get("upstream"),
            "dataLocation": s.get("dataLocation", ""), "exitPath": s.get("exitPath", ""),
            "note": s.get("note", ""), "core": bool(c.get("core")),
            "externalServices": s.get("externalServices", []),
        })
        for svc in s.get("externalServices", []):
            entry = {"component": cid, **svc}
            external.append(entry)
            if svc.get("defaultEnabled"):
                shared = ", ".join(svc.get("dataShared") or []) or "nothing user-visible"
                warnings.append(
                    f"{cid}: external service \"{svc['name']}\" is on by default ({svc.get('purpose', '')}; "
                    f"data shared: {shared}). Exit: {svc.get('exitPath', 'none documented')}"
                )

    if containers or compose:
        pacman.append("docker")
        units.insert(0, "docker.service")
    if "nginx" in ids:
        warnings.append("nginx: a self-signed certificate is created at /etc/ssl/%s if none exists; replace it before inviting members" % domain)
    if "mail" in ids:
        warnings.append("mail: outbound relay is not configured (SMTP_RELAY_HOST defaults to localhost); set it with --config vars before sending external mail")
    for name in _uniq(external_env):
        warnings.append(f"{name} must be supplied by the operator after install (not generated)")

    # commons.env: API environment.
    entries: Dict[str, str] = {
        "HOST": "127.0.0.1",
        "PORT": "5000",
        "COMMONS_CONFIG_PATH": ORG_CONFIG,
        "COMMONS_ENABLED_PLUGINS": ",".join(_uniq(plugin_ids)) or "none",
        "DATABASE_URL": "postgres://commons:${POSTGRES_PASSWORD}@127.0.0.1:5432/commons",
        "COMMONS_WORKER_ID": "commons-1",
    }
    entries.update(comp_env)
    secrets = _uniq(secrets)
    for name in secrets:
        if name.startswith("COMMONS_"):
            entries[name] = "${%s}" % name
    provided = {k for e in env_files for k in e["entries"]} | set(entries)
    for name in _uniq(required_env):
        if name in provided or name in external_env:
            continue
        if SECRET_NAME.search(name):
            entries[name] = "${%s}" % name
            if name not in secrets:
                secrets.append(name)
        else:
            warnings.append(f"{name} is required by an enabled plugin but the installer has no value for it")
    env_files.insert(0, {"path": COMMONS_ENV, "mode": "0600", "owner": "root", "group": "root", "entries": entries, "component": "portal"})

    first_admin = None
    if admin_email:
        first_admin = {
            "username": admin_username or (admin_email.split("@")[0] or "admin"),
            "email": admin_email,
            "password_secret": "FIRST_ADMIN_PASSWORD",
        }
        secrets.append("FIRST_ADMIN_PASSWORD")
    else:
        warnings.append("no first admin requested; no member can sign in until one is created in lldap")
    if extra_vars:
        variables.update(extra_vars)

    org_config = {
        "org": {
            "name": org_name, "shortName": org_name.split()[0] if org_name else "Commons", "slug": _slug(domain),
            "domain": domain, "portalUrl": "https://" + domain, "cloudUrl": "https://cloud." + domain,
        },
        "capabilityProviders": dict(sorted(providers.items())),
    }
    if admin_email:
        org_config["policy"] = {"superAdmins": [admin_email]}

    return Plan(
        selected=ids,
        pacman=_uniq(pacman),
        containers=containers,
        units=_uniq(units),
        files_to_render=files,
        secrets_to_generate=_uniq(secrets),
        capability_providers=dict(sorted(providers.items())),
        first_admin=first_admin,
        warnings=_uniq(warnings),
        external_services=external,
        domain=domain,
        plugin_ids=_uniq(plugin_ids),
        env_files=env_files,
        vars=variables,
        databases=_uniq(databases),
        dirs=_uniq(dirs),
        commands=commands,
        compose=compose,
        org_config=org_config,
        sovereignty=sovereignty,
        ports=ports,
        unit_owner=unit_owner,
    )
