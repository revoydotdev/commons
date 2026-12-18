# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
"""Plain numbered checklist and confirm screen. No curses, no extra packages."""
from __future__ import annotations

from typing import Callable, Dict, List, Optional

from . import resolve as R


def facts(comp: dict) -> str:
    s = comp["sovereignty"]
    lines = [f"{comp['title']}: {comp['summary']}", f"  runs on: {s['runsOn']}"]
    if s.get("upstream"):
        lines.append(f"  upstream: {s['upstream']}")
    if s.get("dataLocation"):
        lines.append(f"  data: {s['dataLocation']}")
    if s.get("note"):
        lines.append(f"  note: {s['note']}")
    ext = s.get("externalServices", [])
    if not ext:
        lines.append("  external services: none")
    for e in ext:
        state = "ON by default" if e["defaultEnabled"] else "off by default"
        lines.append(f"  external: {e['name']} ({state}; {'optional' if e['optional'] else 'required'}): {e['purpose']}")
        if e.get("dataShared"):
            lines.append(f"      data shared: {', '.join(e['dataShared'])}")
        lines.append(f"      exit: {e.get('exitPath') or 'none documented'}")
    if comp.get("interfaces"):
        lines.append(f"  provides: {', '.join(comp['interfaces'])}")
    if comp.get("requires"):
        lines.append(f"  also installs: {', '.join(comp['requires'])}")
    if exit_path := s.get("exitPath"):
        lines.append(f"  exit path: {exit_path}")
    if comp.get("note"):
        lines.append(f"  install note: {comp['note']}")
    return "\n".join(lines)


def _row(n: Optional[int], mark: str, comp: dict) -> str:
    s = comp["sovereignty"]
    ext = s.get("externalServices", [])
    on = sum(1 for e in ext if e["defaultEnabled"])
    tag = f"external: {len(ext)}" + (f" ({on} on by default)" if on else "") if ext else "external: none"
    num = f"{n:>2})" if n else "   "
    return f" [{mark}] {num} {comp['title']:<38} {s['runsOn']:<16} {tag}"


def checklist(catalog: dict, selection: List[str], input_fn: Callable[[str], str] = input,
              out: Callable[[str], None] = print) -> Optional[List[str]]:
    """Returns the chosen non-core ids, or None if the operator quits."""
    idx = {c["id"]: c for c in catalog["components"]}
    optional = [c for c in catalog["components"] if not c.get("core")]
    sel = [s for s in selection if s in idx and not idx[s].get("core")]
    while True:
        out("")
        out("Select the services to install. Core services are always installed.")
        for c in catalog["components"]:
            if c.get("core"):
                out(_row(None, "*", c))
        for n, c in enumerate(optional, 1):
            out(_row(n, "x" if c["id"] in sel else " ", c))
        out("Type a number to toggle, ?N for sovereignty facts, a to accept, q to quit.")
        try:
            raw = input_fn("> ").strip().lower()
        except EOFError:
            return None
        if raw in ("a", "accept"):
            return sel
        if raw in ("q", "quit"):
            return None
        if raw.startswith("?"):
            num = raw[1:].strip()
            if num.isdigit() and 1 <= int(num) <= len(optional):
                out(facts(optional[int(num) - 1]))
            else:
                out("Use ?N with a service number, for example ?3.")
            continue
        if raw.isdigit() and 1 <= int(raw) <= len(optional):
            comp = optional[int(raw) - 1]
            before = set(sel)
            sel = R.toggle(catalog, sel, comp["id"])
            for dropped in sorted(before - set(sel) - {comp["id"]}):
                out(f"  removed {idx[dropped]['title']} (conflicts with or depends on {comp['title']})")
            continue
        out("Not understood.")


def confirm_screen(plan: R.Plan, catalog: dict) -> str:
    idx = {c["id"]: c for c in catalog["components"]}
    L: List[str] = ["", "The following will be installed on this host:", ""]
    for sid in plan.selected:
        tag = " (core)" if idx[sid].get("core") else ""
        L.append(f"  - {idx[sid]['title']}{tag}")
    L += ["", f"Domain: {plan.domain}"]
    if plan.first_admin:
        L.append(f"First admin: {plan.first_admin['username']} <{plan.first_admin['email']}>")
    L += ["", "Packages (pacman --needed): " + ", ".join(plan.pacman)]
    if plan.containers:
        L.append("Containers (pinned):")
        for c in plan.containers:
            L.append(f"  - {c['image']}:{c['pin']}")
    L.append("Units to enable: " + ", ".join(plan.units))
    L += ["", "Providers: " + (", ".join(f"{k} -> {v}" for k, v in plan.capability_providers.items()) or "none")]
    L += ["", "Services outside this host:"]
    if not plan.external_services:
        L.append("  none")
    for e in plan.external_services:
        state = "ON by default" if e["defaultEnabled"] else "off by default"
        L.append(f"  - {e['name']} ({e['component']}): {state}; shares {', '.join(e.get('dataShared') or ['nothing'])}")
    if plan.warnings:
        L += ["", "Warnings:"] + [f"  ! {w}" for w in plan.warnings]
    return "\n".join(L)
