# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
import io
import json
import os
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from commons_setup import cli, shellui  # noqa: E402
from commons_setup import resolve as R  # noqa: E402
from test_apply import running_host  # noqa: E402

CATALOG = R.load_catalog()


def scripted(*answers):
    it = iter(answers)
    return lambda prompt: next(it)


def run_cli(argv, **kw):
    lines = []
    fake = running_host()
    code = cli.main(argv + ["--source", ROOT], out=lines.append, executor_factory=lambda **_: fake, **kw)
    return code, "\n".join(lines), fake


class ChecklistTests(unittest.TestCase):
    def test_toggle_info_accept(self):
        out = []
        optional = [c for c in CATALOG["components"] if not c["core"]]
        n_nocodb = [c["id"] for c in optional].index("nocodb") + 1
        n_forum = [c["id"] for c in optional].index("forum") + 1
        res = shellui.checklist(CATALOG, ["tables-native"], scripted(str(n_nocodb), f"?{n_forum}", str(n_forum), "a"), out.append)
        self.assertEqual(sorted(res), ["forum", "nocodb"])
        text = "\n".join(out)
        self.assertIn("removed Tables (native)", text)
        self.assertIn("external: Link metadata fetch (ON by default", text)
        self.assertIn("[*]", text)

    def test_quit_returns_none(self):
        self.assertIsNone(shellui.checklist(CATALOG, [], scripted("q"), lambda s: None))

    def test_bad_input_reprompts(self):
        res = shellui.checklist(CATALOG, [], scripted("zzz", "99", "?", "a"), lambda s: None)
        self.assertEqual(res, [])

    def test_confirm_screen_lists_everything(self):
        plan = R.resolve(CATALOG, ["forum", "compute"], domain="example.org", admin_email="a@example.org")
        text = shellui.confirm_screen(plan, CATALOG)
        for needle in ("Forum (Lemmy)", "dessalines/lemmy:0.19.22", "OpenRouter", "Link metadata fetch", "(core)", "a@example.org"):
            self.assertIn(needle, text)


class CliTests(unittest.TestCase):
    def test_select_yes_applies(self):
        code, text, fake = run_cli(["--select", "nocodb", "--domain", "example.org", "--admin-email", "a@example.org", "--yes"],
                                   interactive=False)
        self.assertEqual(code, 0, text)
        self.assertIn("/etc/commons/org.config.json", fake.files)
        self.assertIn("Commons portal: https://example.org", "\n".join(fake.logged))

    def test_no_yes_when_not_interactive_refuses(self):
        code, text, fake = run_cli(["--select", "nocodb", "--domain", "example.org"], interactive=False)
        self.assertEqual(code, 2)
        self.assertEqual(fake.commands, [])

    def test_conflict_exit_code(self):
        code, text, _ = run_cli(["--select", "nocodb,tables-native", "--domain", "example.org", "--yes"], interactive=False)
        self.assertEqual(code, 2)
        self.assertIn("tables/v1", text)

    def test_config_file_and_override(self):
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as fh:
            json.dump({"select": ["nocodb"], "domain": "a.example.net", "admin_email": "x@a.example.net"}, fh)
        try:
            code, text, fake = run_cli(["--config", fh.name, "--domain", "b.example.net", "--yes"], interactive=False)
        finally:
            os.unlink(fh.name)
        self.assertEqual(code, 0, text)
        cfg = json.loads(fake.files["/etc/commons/org.config.json"])
        self.assertEqual(cfg["org"]["domain"], "b.example.net")
        sel = json.loads(fake.files["/etc/commons/selection.json"])
        self.assertEqual(sel["select"], ["nocodb"])

    def test_interactive_flow(self):
        optional = [c["id"] for c in CATALOG["components"] if not c["core"]]
        answers = scripted(str(optional.index("compute") + 1), "a", "example.org", "a@example.org", "y")
        code, text, fake = run_cli([], input_fn=answers, interactive=True)
        self.assertEqual(code, 0, text)
        self.assertIn("ai-inference/v1", fake.files["/etc/commons/org.config.json"])

    def test_dry_run_flag_prints_confirm_screen_only_once(self):
        code, text, _ = run_cli(["--select", "compute", "--domain", "example.org", "--dry-run"], interactive=False)
        self.assertEqual(code, 0)
        self.assertEqual(text.count("The following will be installed"), 1)

    def test_list(self):
        code, text, _ = run_cli(["--list"], interactive=False)
        self.assertEqual(code, 0)
        self.assertIn("nocodb", text)

    def test_missing_selection_non_tty(self):
        code, text, _ = run_cli(["--domain", "example.org"], interactive=False)
        self.assertEqual(code, 2)


if __name__ == "__main__":
    unittest.main()
