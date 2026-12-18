#!/usr/bin/env python3
"""Make every Lemmy site admin a moderator of every local community.

Deployed to /usr/local/lib/lemmy/sync-admin-mods.py, run every 5 minutes by
commons-lemmy-admin-mods.timer.

WHY: Lemmy does not add admins to a community's moderator list, so each new
community started with only its creator listed and the other admins had to be
added by hand (found when newly created communities appeared with partial lists). Admins can already act site-wide; being listed is what
makes them show as moderators and receive the community's reports.

Additive only: it never removes a moderator, so someone who is a moderator
without being an admin  is left alone, and demoting an
admin does not strip their community roles.

The break-glass account (LEMMY_ADMIN_USER) is skipped: it is a service
identity, and listing it would show it publicly on every community.
"""
import json
import os
import sys
import urllib.parse
import urllib.request

API = os.environ.get("LEMMY_API", "http://127.0.0.1:8536")
ADMIN_ENV = os.environ.get("ADMIN_ENV", "/etc/lemmy/admin.env")


def log(msg):
    print(f"sync-admin-mods: {msg}", flush=True)


def load_env(path):
    env = {}
    with open(path) as fh:
        for line in fh:
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                key, value = line.split("=", 1)
                env[key.strip()] = value.strip().strip("'\"")
    return env


def call(method, path, jwt=None, params=None, body=None):
    url = f"{API}{path}"
    if params:
        url += "?" + urllib.parse.urlencode(params)
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("Content-Type", "application/json")
    if jwt:
        req.add_header("Authorization", f"Bearer {jwt}")
    with urllib.request.urlopen(req, timeout=20) as resp:
        return json.load(resp)


def main():
    env = load_env(ADMIN_ENV)
    user, password = env.get("LEMMY_ADMIN_USER"), env.get("LEMMY_ADMIN_PASSWORD")
    if not user or not password:
        log(f"FATAL: LEMMY_ADMIN_USER/LEMMY_ADMIN_PASSWORD missing from {ADMIN_ENV}")
        return 1

    jwt = call("POST", "/api/v3/user/login",
               body={"username_or_email": user, "password": password}).get("jwt")
    if not jwt:
        log("FATAL: admin login returned no jwt")
        return 1

    admins = [a["person"] for a in call("GET", "/api/v3/site", jwt)["admins"]
              if a["person"]["name"] != user]

    communities, page = [], 1
    while True:
        batch = call("GET", "/api/v3/community/list", jwt,
                     {"type_": "Local", "limit": 50, "page": page})["communities"]
        communities += [c["community"] for c in batch]
        if len(batch) < 50:
            break
        page += 1

    added = failed = 0
    for community in communities:
        if community.get("deleted") or community.get("removed"):
            continue
        mods = {m["moderator"]["id"] for m in
                call("GET", "/api/v3/community", jwt, {"id": community["id"]})["moderators"]}
        for admin in admins:
            if admin["id"] in mods:
                continue
            try:
                call("POST", "/api/v3/community/mod", jwt,
                     body={"community_id": community["id"], "person_id": admin["id"], "added": True})
                log(f"added {admin['name']} as moderator of {community['name']}")
                added += 1
            except Exception as exc:  # keep going; report at the end
                log(f"ERROR adding {admin['name']} to {community['name']}: {exc}")
                failed += 1

    log(f"done: {len(admins)} admins, {len(communities)} communities, {added} added, {failed} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
