import copy
import importlib.util
import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

SCRIPT = Path(__file__).with_name("first-schema-policy.py")
spec = importlib.util.spec_from_file_location("first_schema_policy", SCRIPT)
policy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(policy)

class BootstrapPolicyTests(unittest.TestCase):
    def setUp(self):
        self.repo = "milktea-cus/FBMN-Control"
        self.target = policy.TARGETS[self.repo]
        self.env = {"GITHUB_REPOSITORY": self.repo, "GITHUB_REPOSITORY_ID": "1489891113",
            "GITHUB_REPOSITORY_OWNER_ID": "301684921", "GITHUB_ACTOR_ID": "301684921",
            "GITHUB_ACTOR": "milktea-cus", "GITHUB_REF": "refs/heads/main",
            "GITHUB_SHA": "a" * 40, "GITHUB_EVENT_NAME": "issue_comment", "GITHUB_RUN_ATTEMPT": "1"}
        user = {"id": 301684921, "login": "milktea-cus", "type": "User"}
        self.event = {"action": "created", "repository": {"id": 1489891113, "full_name": self.repo,
            "default_branch": "main"}, "issue": {"number": 14},
            "sender": user, "comment": {"body": "/turso bootstrap " + self.env["GITHUB_SHA"], "user": user}}
        self.root = Path(".")
        self.protected = {"schemaVersion": 1, "environmentId": 9,
            "target": policy.policy_target(self.repo, self.target, self.root),
            "inventory": policy.expected_inventory(self.target)}
        self.branch = "main"
        self.reads = []
    def get(self, path):
        self.reads.append(path)
        if path == "repos/" + self.repo:
            return {"id": 1489891113, "full_name": self.repo, "default_branch": "main",
                    "owner": {"id": 301684921, "type": "User"}}
        if path.endswith("/environments/fbmn-instance-production"):
            return {"name": "fbmn-instance-production", "id": 9,
                "deployment_branch_policy": {"custom_branch_policies": True, "protected_branches": False}}
        if "/deployment-branch-policies?" in path:
            return {"total_count": 1, "branch_policies": [{"name": self.branch, "type": "branch"}]}
        if path.endswith("/variables/FBMN_RELEASE_POLICY"):
            return {"name": "FBMN_RELEASE_POLICY", "value": json.dumps(self.protected)}
        if path.endswith("/permission"):
            return {"permission": "admin", "user": {"id": 301684921}}
        if path.endswith("/branches/main"):
            return {"commit": {"sha": self.env["GITHUB_SHA"]}}
        raise AssertionError(path)
    def verify(self):
        return policy.verify(self.env, self.event, self.root, self.get)
    def test_exact_protected_policy_and_reconcile_only(self):
        result = self.verify()
        self.assertEqual(result["operation"], "first-schema")
        self.assertFalse(result["productionAuthorized"])
        self.event["comment"]["body"] = "/turso reconcile " + self.env["GITHUB_SHA"] + " cpv_fixture"
        result = self.verify()
        self.assertEqual(result["operation"], "reconcile")
        self.assertEqual(result["versionId"], "cpv_fixture")
        self.event["comment"]["body"] += " extra"
        before = len(self.reads)
        with self.assertRaises(ValueError):
            self.verify()
        self.assertEqual(before, len(self.reads))
    def test_missing_mismatched_target_policy_and_wrong_branch_fail(self):
        original = copy.deepcopy(self.protected)
        for path, key, value in (("target", "productionEnabled", True),
                ("target", "instanceId", "fbmn-order"),
                ("inventory", "turso", {"url": "libsql://other.turso.io"})):
            self.protected = copy.deepcopy(original)
            self.protected[path][key] = value
            with self.assertRaises(ValueError):
                self.verify()
        self.protected = copy.deepcopy(original)
        self.protected["environmentId"] = 8
        with self.assertRaises(ValueError):
            self.verify()
        self.protected = original
        self.branch = "*"
        with self.assertRaises(ValueError):
            self.verify()

if __name__ == "__main__":
    unittest.main()
