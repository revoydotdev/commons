# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
"""commons-setup command line."""
from __future__ import annotations

import argparse
import json
import os
import sys
from typing import Callable, List, Optional

from . import resolve as R
from .apply import ApplyError, apply_plan
from .executor import DryRunExecutor, SystemExecutor
from .shellui import checklist, confirm_screen

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_SOURCE = os.path.dirname(os.path.dirname(HERE))


def parse_args(argv: Optional[List[str]] = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(prog="commons-setup", description="Install the Commons services you choose on this Arch host.")
    p.add_argument("--select", help="comma-separated component ids (core is always included)")
    p.add_argument("--config", help="JSON file: select, domain, org_name, admin_email, admin_username, vars")
    p.add_argument("--dry-run", action="store_true", help="print the exact commands without running them")
    p.add_argument("--gui", action="store_true", help="serve the selection page on 127.0.0.1 with a one-time token")
    p.add_argument("--yes", "-y", action="store_true", help="do not ask for confirmation")
    p.add_argument("--list", action="store_true", help="list the catalog and exit")
    p.add_argument("--domain")
    p.add_argument("--org-name")
    p.add_argument("--admin-email")
    p.add_argument("--admin-username")
    p.add_argument("--catalog", help="path to catalog.json")
    p.add_argument("--source", default=DEFAULT_SOURCE, help="repository root holding deploy/ and plugins/")
    return p.parse_args(argv)


def load_options(args: argparse.Namespace) -> dict:
    opts: dict = {"select": None, "domain": None, "org_name": None, "admin_email": None, "admin_username": None, "vars": {}}
    if args.config:
        with open(args.config, "r", encoding="utf-8") as fh:
            cfg = json.load(fh)
        for k in opts:
            if k in cfg:
                opts[k] = cfg[k]
    if args.select is not None:
        opts["select"] = [s.strip() for s in args.select.split(",") if s.strip()]
    for k in ("domain", "org_name", "admin_email", "admin_username"):
        v = getattr(args, k)
        if v:
            opts[k] = v
    return opts


def make_plan(catalog: dict, opts: dict) -> R.Plan:
    return R.resolve(catalog, opts["select"] or [], domain=opts["domain"] or "example.org", org_name=opts["org_name"],
                     admin_email=opts["admin_email"], admin_username=opts["admin_username"], extra_vars=opts.get("vars") or {})


def selection_record(opts: dict, plan: R.Plan) -> dict:
    rec = {"select": [s for s in opts["select"] or []], "domain": plan.domain, "org_name": opts["org_name"],
           "admin_email": opts["admin_email"], "admin_username": opts["admin_username"], "vars": opts.get("vars") or {}}
    return rec


def main(argv: Optional[List[str]] = None, *, input_fn: Callable[[str], str] = input, out: Callable[[str], None] = print,
         executor_factory: Optional[Callable] = None, interactive: Optional[bool] = None) -> int:
    args = parse_args(argv)
    catalog = R.load_catalog(args.catalog)
    if args.list:
        for c in catalog["components"]:
            out(f"{c['id']:<16} {'core' if c['core'] else ('default' if c['default'] else '')+'':<8} {c['title']}")
        return 0
    opts = load_options(args)
    if interactive is None:
        interactive = sys.stdin.isatty()

    if args.gui:
        from gui.server import serve  # imported lazily: stdlib only, but keeps the CLI start fast
        return serve(catalog, opts, source=args.source, dry_run=args.dry_run, out=out, executor_factory=executor_factory)

    if opts["select"] is None:
        if not interactive:
            out("error: no selection. Pass --select, --config or run on a terminal.")
            return 2
        chosen = checklist(catalog, R.defaults(catalog), input_fn, out)
        if chosen is None:
            out("Cancelled.")
            return 1
        opts["select"] = chosen
        if not opts["domain"]:
            opts["domain"] = input_fn("Domain name members will use (for example example.org): ").strip()
        if not opts["admin_email"]:
            opts["admin_email"] = input_fn("Email address of the first admin: ").strip() or None
    if not opts["domain"]:
        out("error: --domain (or domain in --config) is required")
        return 2

    try:
        plan = make_plan(catalog, opts)
    except R.ResolveError as exc:
        out(f"error: {exc}")
        return 2
    out(confirm_screen(plan, catalog))

    factory = executor_factory or (DryRunExecutor if args.dry_run else SystemExecutor)
    if not args.dry_run and not args.yes:
        if not interactive:
            out("error: refusing to install without --yes when not on a terminal")
            return 2
        if input_fn("\nInstall this? [y/N] ").strip().lower() not in ("y", "yes"):
            out("Cancelled.")
            return 1
    ex = factory(log=out) if factory in (DryRunExecutor, SystemExecutor) else factory()
    out("\nDry run: nothing will be changed.\n" if args.dry_run else "\nApplying.\n")
    try:
        apply_plan(plan, ex, source=args.source, selection=selection_record(opts, plan))
    except ApplyError as exc:
        out(f"\nFailed: {exc}\nFix the problem and run commons-setup again; finished steps are skipped.")
        return 1
    return 0
