# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
import copy
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from commons_setup import resolve as R  # noqa: E402

CATALOG = R.load_catalog()
CORE = ["postgres", "identity", "portal", "nginx"]


def plan(sel, **kw):
    kw.setdefault("domain", "example.org")
    return R.resolve(CATALOG, sel, **kw)


class ResolveTests(unittest.TestCase):
    def test_core_always_on(self):
        p = plan([])
        self.assertEqual(p.selected, CORE)
        self.assertIn("postgresql", p.pacman)
        self.assertIn("commons-lldap.service", p.units)

    def test_dependency_closure_pulls_requirements(self):
        p = plan(["forum"])
        self.assertTrue(set(CORE) <= set(p.selected))
        self.assertLess(p.selected.index("identity"), p.selected.index("forum"))

    def test_unknown_component_rejected(self):
        with self.assertRaises(R.ResolveError) as cm:
            plan(["nope"])
        self.assertEqual(cm.exception.unknown, ["nope"])

    def test_two_providers_for_one_interface_conflict(self):
        with self.assertRaises(R.ResolveError) as cm:
            plan(["tables-native", "nocodb"])
        self.assertEqual(cm.exception.conflicts[0]["kind"], "interface")
        self.assertEqual(cm.exception.conflicts[0]["key"], "tables/v1")

    def test_capability_providers_map(self):
        p = plan(["nocodb", "nextcloud", "compute"])
        self.assertEqual(p.capability_providers, {
            "ai-inference/v1": "compute", "calendar/v1": "nextcloud", "chat/v1": "nextcloud", "files/v1": "nextcloud",
            "projects/v1": "nextcloud", "tables/v1": "nocodb"})
        self.assertEqual(p.org_config["capabilityProviders"], p.capability_providers)
        self.assertEqual(p.plugin_ids, ["nocodb", "nextcloud", "compute"])
        env = p.env_files[0]["entries"]
        self.assertEqual(env["COMMONS_ENABLED_PLUGINS"], "nocodb,nextcloud,compute")

    def test_no_plugins_sets_none_not_server_default(self):
        self.assertEqual(plan([]).env_files[0]["entries"]["COMMONS_ENABLED_PLUGINS"], "none")

    def test_default_on_external_services_warn(self):
        p = plan(["forum"])
        self.assertTrue(any("Link metadata fetch" in w for w in p.warnings))
        self.assertEqual({e["name"] for e in p.external_services if e["component"] == "forum"},
                         {s["name"] for s in next(c for c in CATALOG["components"] if c["id"] == "forum")["sovereignty"]["externalServices"]})

    def test_off_by_default_services_do_not_warn_but_are_listed(self):
        p = plan(["compute"])
        self.assertFalse(any("OpenRouter" in w for w in p.warnings))
        self.assertTrue(any(e["name"] == "OpenRouter" and not e["defaultEnabled"] for e in p.external_services))

    def test_secrets_derived_and_unique(self):
        p = plan(["compute", "forum"], admin_email="a@example.org")
        s = p.secrets_to_generate
        self.assertEqual(len(s), len(set(s)))
        for name in ("POSTGRES_PASSWORD", "COMMONS_ADMIN_TOKEN", "COMMONS_COMPUTE_SERVICE_TOKEN",
                     "LEMMY_ADMIN_PASSWORD", "FIRST_ADMIN_PASSWORD"):
            self.assertIn(name, s)
        self.assertEqual(p.env_files[0]["entries"]["COMMONS_COMPUTE_SERVICE_TOKEN"], "${COMMONS_COMPUTE_SERVICE_TOKEN}")

    def test_required_env_secret_like_is_generated(self):
        cat = copy.deepcopy(CATALOG)
        next(c for c in cat["components"] if c["id"] == "compute")["requiredEnv"] = ["COMMONS_X_API_KEY", "COMMONS_X_MODE"]
        p = R.resolve(cat, ["compute"])
        self.assertIn("COMMONS_X_API_KEY", p.secrets_to_generate)
        self.assertNotIn("COMMONS_X_MODE", p.secrets_to_generate)
        self.assertTrue(any("COMMONS_X_MODE" in w for w in p.warnings))

    def test_external_env_is_not_generated(self):
        p = plan(["learning-moodle"])
        self.assertNotIn("COMMONS_LEARN_WS_TOKEN", p.secrets_to_generate)
        self.assertTrue(any("COMMONS_LEARN_WS_TOKEN" in w for w in p.warnings))

    def test_first_admin_and_policy(self):
        p = plan([], admin_email="chair@example.org")
        self.assertEqual(p.first_admin["username"], "chair")
        self.assertEqual(p.org_config["policy"]["superAdmins"], ["chair@example.org"])
        q = plan([])
        self.assertIsNone(q.first_admin)
        self.assertTrue(any("first admin" in w for w in q.warnings))

    def test_containers_imply_docker(self):
        self.assertIn("docker", plan([]).pacman)
        self.assertEqual(plan([]).units[0], "docker.service")

    def test_containers_have_exact_pins(self):
        for k in plan(["nocodb", "nextcloud", "mail", "forum"]).containers:
            self.assertNotIn(k["pin"], ("latest", "stable"))

    def test_toggle_swaps_conflicting_provider(self):
        sel = R.toggle(CATALOG, ["tables-native"], "nocodb")
        self.assertEqual(sel, ["nocodb"])
        plan(sel)  # resolves

    def test_toggle_off_drops_dependents(self):
        sel = R.toggle(CATALOG, ["nextcloud", "forum"], "nginx")
        self.assertEqual(sel, ["nextcloud", "forum"])  # core cannot be toggled
        cat = copy.deepcopy(CATALOG)
        next(c for c in cat["components"] if c["id"] == "compute")["requires"].append("nocodb")
        self.assertEqual(R.toggle(cat, ["nocodb", "compute"], "nocodb"), [])

    def test_defaults(self):
        self.assertEqual(R.defaults(CATALOG), ["tables-native"])
        plan(R.defaults(CATALOG))

    def test_every_entry_resolves_alone(self):
        for c in CATALOG["components"]:
            plan([c["id"]], admin_email="a@example.org")

    def test_org_vars(self):
        v = plan([], domain="coop.example.net").vars
        self.assertEqual(v["LLDAP_BASE_DN"], "dc=coop,dc=example,dc=net")
        self.assertEqual(v["CLOUD_HOST"], "cloud.coop.example.net")

    def test_pure_and_deterministic(self):
        a = plan(["forum", "mail"], admin_email="x@example.org").to_dict()
        b = plan(["mail", "forum"], admin_email="x@example.org").to_dict()
        self.assertEqual(a, b)


if __name__ == "__main__":
    unittest.main()
