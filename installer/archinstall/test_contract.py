# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
"""commons-install against the real commons_setup engine and catalog, not a fake.

The two halves were written in parallel; each one's own tests passed while the
adapter read the wrong catalog key, passed resolve() the wrong argument and
looked for the checklist in the wrong module. This test pins the seam.
"""
import os
import sys
import unittest
import unittest.mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import commons_install as PI  # noqa: E402


class ContractTest(unittest.TestCase):
    def setUp(self):
        self.assertIsNotNone(PI._import_setup(), "installer/commons_setup must be importable")
        self.catalog = PI.load_catalog()

    def test_catalog_entries_are_components(self):
        ids = [c["id"] for c in PI.catalog_entries(self.catalog)]
        self.assertIn("portal", ids)
        self.assertTrue(all(isinstance(c, dict) and "id" in c for c in PI.catalog_entries(self.catalog)))

    def test_resolve_through_the_adapter(self):
        sel = PI.build_selection(services=["nextcloud"], domain="org.example", hostname="h",
                                 admin_email="you@org.example", timezone="UTC")
        plan = PI.resolve_plan(self.catalog, sel)
        self.assertIn("nextcloud", plan.selected)
        self.assertIn("portal", plan.selected)  # core is always on
        self.assertTrue(PI.plan_has_containers(plan))
        for pkg in PI.plan_pacman(plan):
            self.assertIsInstance(pkg, str)

    def test_checklist_comes_from_the_engine(self):
        answers = iter(["a"])
        lines = []
        chosen = PI.ask_services(self.catalog, ask=lambda _p: next(answers), out=lines.append)
        defaults = [c["id"] for c in PI.catalog_entries(self.catalog) if c.get("default") and not c.get("core")]
        self.assertEqual(sorted(chosen), sorted(defaults))
        self.assertTrue(any("Core services are always installed" in l for l in lines))


class LayoutGuardTest(unittest.TestCase):
    """A layout archinstall would drop must stop the install before the destructive prompt."""

    def _run(self, verify):
        import json as _json
        import tempfile
        import types
        fake = {"blockdevices": [{"name": "vdz", "path": "/dev/vdz", "size": 64 * 2**30, "model": "FAKE",
                                  "type": "disk", "ro": False, "mountpoints": [None], "children": []}]}
        calls = []

        def run(cmd, *a, **k):
            calls.append(cmd)
            return types.SimpleNamespace(returncode=0, stdout=_json.dumps(fake), stderr="")

        asked = []
        lines = []
        with tempfile.TemporaryDirectory() as d:
            with unittest.mock.patch.object(PI.os, "geteuid", return_value=0), \
                 unittest.mock.patch.object(PI.os.path, "isdir", return_value=True), \
                 unittest.mock.patch.object(PI.shutil, "which", return_value="/usr/bin/archinstall"):
                rc = PI.main(["--disk", "/dev/vdz", "--hostname", "h", "--domain", "org.example",
                              "--admin-email", "you@org.example", "--timezone", "UTC", "--select", "",
                              "--out-dir", d],
                             ask=lambda p: asked.append(p) or "no", out=lines.append, run=run,
                             verify_layout=verify)
        return rc, calls, asked, lines

    def test_dropped_layout_aborts_before_confirmation(self):
        rc, calls, asked, lines = self._run(lambda _c, _d: "archinstall did not recognise /dev/vdz")
        self.assertEqual(rc, 1)
        self.assertEqual(asked, [])  # never reached the destructive prompt
        self.assertTrue(all(c[0] == "lsblk" for c in calls))  # archinstall never ran
        self.assertTrue(any("Refusing to continue" in l for l in lines))

    def test_good_layout_reaches_the_confirmation(self):
        rc, calls, asked, _ = self._run(lambda _c, _d: None)
        self.assertEqual(rc, 1)  # we answered "no" at the typed confirmation
        self.assertTrue(asked)
        self.assertTrue(all(c[0] == "lsblk" for c in calls))


if __name__ == "__main__":
    unittest.main()
