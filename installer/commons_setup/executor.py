# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
"""Side-effect boundary. apply.py talks only to an Executor, so the planner and
step runner are tested against FakeExecutor with no root and no network."""
from __future__ import annotations

import json
import os
import shlex
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from typing import Callable, Dict, List, Optional, Tuple


@dataclass
class Result:
    returncode: int = 0
    stdout: str = ""
    stderr: str = ""


def display(argv: List[str]) -> str:
    return " ".join(shlex.quote(a) for a in argv)


class Executor:
    dry_run = False

    def __init__(self, log: Optional[Callable[[str], None]] = None):
        self._log = log or (lambda line: print(line, flush=True))

    def log(self, line: str) -> None:
        self._log(line)

    # Subclasses implement these.
    def run(self, argv, *, input=None, env=None, cwd=None, mutating=True) -> Result: ...
    def exists(self, path: str) -> bool: ...
    def read(self, path: str) -> Optional[str]: ...
    def write(self, path: str, content: str, mode: str = "0644", owner: Optional[str] = None, group: Optional[str] = None) -> None: ...
    def mkdir(self, path: str, mode: str = "0755", owner: Optional[str] = None, group: Optional[str] = None) -> None: ...
    def http_json(self, method: str, url: str, body=None, headers=None) -> Tuple[int, object]: ...

    def sleep(self, seconds: float) -> None:
        time.sleep(seconds)


class SystemExecutor(Executor):
    """Runs for real. Needs root for most steps."""

    requires_root = True

    def run(self, argv, *, input=None, env=None, cwd=None, mutating=True) -> Result:
        full_env = {**os.environ, **(env or {})}
        try:
            p = subprocess.run(argv, input=input, env=full_env, cwd=cwd, text=True,
                               stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        except FileNotFoundError as exc:
            return Result(127, "", str(exc))
        return Result(p.returncode, p.stdout, p.stderr)

    def exists(self, path: str) -> bool:
        return os.path.exists(path)

    def read(self, path: str) -> Optional[str]:
        try:
            with open(path, "r", encoding="utf-8") as fh:
                return fh.read()
        except FileNotFoundError:
            return None

    def mkdir(self, path, mode="0755", owner=None, group=None):
        os.makedirs(path, mode=int(mode, 8), exist_ok=True)
        os.chmod(path, int(mode, 8))
        self._chown(path, owner, group)

    def write(self, path, content, mode="0644", owner=None, group=None):
        parent = os.path.dirname(path) or "."
        os.makedirs(parent, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=parent, prefix=".commons-")
        try:
            os.fchmod(fd, int(mode, 8))
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(content)
            self._chown(tmp, owner, group)
            os.replace(tmp, path)
        except BaseException:
            if os.path.exists(tmp):
                os.unlink(tmp)
            raise

    @staticmethod
    def _chown(path, owner, group):
        import grp
        import pwd

        def ident(value, lookup):
            if value in (None, ""):
                return -1
            if str(value).isdigit():
                return int(value)
            return lookup(value)

        uid = ident(owner, lambda n: pwd.getpwnam(n).pw_uid)
        gid = ident(group, lambda n: grp.getgrnam(n).gr_gid)
        if uid != -1 or gid != -1:
            os.chown(path, uid, gid)

    def http_json(self, method, url, body=None, headers=None):
        data = None if body is None else json.dumps(body).encode()
        req = urllib.request.Request(url, data=data, method=method,
                                     headers={"Content-Type": "application/json", **(headers or {})})
        try:
            with urllib.request.urlopen(req, timeout=20) as resp:
                raw = resp.read().decode() or "null"
                return resp.status, json.loads(raw)
        except urllib.error.HTTPError as exc:
            raw = exc.read().decode() or "null"
            try:
                return exc.code, json.loads(raw)
            except ValueError:
                return exc.code, {"error": raw[:200]}
        except (urllib.error.URLError, OSError) as exc:
            return 0, {"error": str(exc)}


class DryRunExecutor(SystemExecutor):
    """Reads and read-only probes run for real; everything that would change the
    host is printed instead. File contents are never printed (they hold secrets)."""

    dry_run = True

    def run(self, argv, *, input=None, env=None, cwd=None, mutating=True) -> Result:
        if not mutating:
            return super().run(argv, input=input, env=env, cwd=cwd)
        where = f" (in {cwd})" if cwd else ""
        self.log(f"  + {display(argv)}{where}")
        return Result(0, "", "")

    def write(self, path, content, mode="0644", owner=None, group=None):
        self.log(f"  + write {path} mode {mode} ({len(content.encode())} bytes)")

    def mkdir(self, path, mode="0755", owner=None, group=None):
        self.log(f"  + mkdir -m {mode} {path}")

    def http_json(self, method, url, body=None, headers=None):
        self.log(f"  + {method} {url}")
        return 200, {}

    def sleep(self, seconds):
        pass


class FakeExecutor(Executor):
    """In-memory host for tests. `responders` is a list of (predicate(argv)->bool,
    Result|callable) consulted in order; unmatched commands succeed with empty output."""

    def __init__(self, files: Optional[Dict[str, str]] = None, responders=None, http=None, log=None,
                 passthrough: Optional[str] = None):
        self.passthrough = passthrough
        super().__init__(log=log or (lambda line: None))
        self.files: Dict[str, str] = dict(files or {})
        self.modes: Dict[str, str] = {}
        self.dirs: set = set()
        self.commands: List[dict] = []
        self.responders = list(responders or [])
        self.http_handler = http
        self.http_calls: List[tuple] = []
        self.logged: List[str] = []

    def log(self, line):
        self.logged.append(line)

    def run(self, argv, *, input=None, env=None, cwd=None, mutating=True) -> Result:
        self.commands.append({"argv": list(argv), "input": input, "env": env, "cwd": cwd, "mutating": mutating})
        for pred, res in self.responders:
            if pred(argv):
                return res(argv) if callable(res) else res
        return Result(0, "", "")

    def exists(self, path):
        if path in self.files or path in self.dirs:
            return True
        return bool(self.passthrough and path.startswith(self.passthrough) and os.path.exists(path))

    def read(self, path):
        if path in self.files:
            return self.files[path]
        if self.passthrough and path.startswith(self.passthrough) and os.path.isfile(path):
            with open(path, "r", encoding="utf-8") as fh:
                return fh.read()
        return None

    def write(self, path, content, mode="0644", owner=None, group=None):
        self.files[path] = content
        self.modes[path] = mode

    def mkdir(self, path, mode="0755", owner=None, group=None):
        self.dirs.add(path)

    def http_json(self, method, url, body=None, headers=None):
        self.http_calls.append((method, url, body, headers))
        if self.http_handler:
            return self.http_handler(method, url, body, headers)
        return 200, {}

    def sleep(self, seconds):
        pass

    def ran(self, *prefix) -> List[List[str]]:
        n = len(prefix)
        return [c["argv"] for c in self.commands if c["argv"][:n] == list(prefix)]
