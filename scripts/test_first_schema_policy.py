import copy
import importlib.util
import json
import unittest
from unittest.mock import patch
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
from contextlib import redirect_stdout
from io import StringIO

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
    def test_order_handoff_is_exact_control_main_owner_command(self):
        self.event["issue"] = {"number": 1, "state": "closed", "pull_request": {
            "url": "https://api.github.com/repos/milktea-cus/FBMN-Control/pulls/1"}}
        for command in ("/prepare fbmn order " + self.env["GITHUB_SHA"],
                        "/activate fbmn order " + self.env["GITHUB_SHA"],
                        "/upgrade fbmn order " + self.env["GITHUB_SHA"] + " " + "b" * 40):
            self.event["comment"]["body"] = command
            self.assertEqual(self.verify()["operation"], "order-handoff")
        self.event["comment"]["body"] += " extra"
        with self.assertRaises(ValueError):
            self.verify()
        self.event["comment"]["body"] = "/prepare fbmn order " + self.env["GITHUB_SHA"]
        self.event["issue"]["number"] = 2
        with self.assertRaises(ValueError):
            self.verify()

    def test_one_time_order_credentials_handoff_requires_exact_owner_and_closed_pr(self):
        self.event["issue"] = {"number": 1, "state": "closed", "pull_request": {
            "url": "https://api.github.com/repos/milktea-cus/FBMN-Control/pulls/1"}}
        command = "/handoff fbmn order credentials " + self.env["GITHUB_SHA"]
        self.event["comment"]["body"] = command
        proof = self.verify()
        self.assertEqual(proof["operation"], "order-credential-handoff")
        self.assertFalse(proof["productionAuthorized"])
        self.event["comment"]["body"] = command + " extra"
        with self.assertRaises(ValueError):
            self.verify()
        self.event["comment"]["body"] = command
        self.event["issue"]["number"] = 2
        with self.assertRaises(ValueError):
            self.verify()

    def test_invitation_rollout_exact_closed_pr_main_owner(self):
        self.event["issue"] = {"number": 1, "state": "closed", "pull_request": {
            "url": "https://api.github.com/repos/milktea-cus/FBMN-Control/pulls/1"}}
        self.event["comment"]["body"] = "/rollout fbmn invitation " + self.env["GITHUB_SHA"]
        proof = self.verify()
        self.assertEqual(proof["operation"], "invitation-rollout")
        self.assertFalse(proof["productionAuthorized"])
        self.event["comment"]["body"] += " extra"
        with self.assertRaises(ValueError):
            self.verify()
        self.event["comment"]["body"] = "/rollout fbmn invitation " + self.env["GITHUB_SHA"]
        self.event["issue"]["state"] = "open"
        with self.assertRaises(ValueError):
            self.verify()

    def test_compatible_control_rollout_exact_closed_pr_main_owner(self):
        self.event["issue"] = {"number": 1, "state": "closed", "pull_request": {
            "url": "https://api.github.com/repos/milktea-cus/FBMN-Control/pulls/1"}}
        command = "/rollout fbmn control " + self.env["GITHUB_SHA"]
        self.event["comment"]["body"] = command
        proof = self.verify()
        self.assertEqual(proof["operation"], "control-rollout")
        self.assertFalse(proof["productionAuthorized"])
        self.event["comment"]["body"] = command + " extra"
        with self.assertRaises(ValueError):
            self.verify()
        self.event["comment"]["body"] = command
        self.event["issue"]["state"] = "open"
        with self.assertRaises(ValueError):
            self.verify()

    def test_compatible_order_rollout_binds_both_shas_and_closed_pr(self):
        self.event["issue"] = {"number": 1, "state": "closed", "pull_request": {
            "url": "https://api.github.com/repos/milktea-cus/FBMN-Control/pulls/1"}}
        command = "/rollout fbmn order " + self.env["GITHUB_SHA"] + " " + "b" * 40
        self.event["comment"]["body"] = command
        proof = self.verify()
        self.assertEqual(proof["operation"], "order-rollout")
        self.assertFalse(proof["productionAuthorized"])
        self.event["comment"]["body"] = command + " extra"
        with self.assertRaises(ValueError):
            self.verify()
        self.event["comment"]["body"] = command
        self.event["issue"]["state"] = "open"
        with self.assertRaises(ValueError):
            self.verify()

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

    def test_locked_policy_authorizes_exact_initial_api_operation(self):
        self.event["comment"]["body"] = "/deploy fbmn api " + self.env["GITHUB_SHA"]
        result = self.verify()
        self.assertEqual(result["operation"], "deploy-api")
        self.assertFalse(result["productionAuthorized"])
        self.assertIsNone(result["versionId"])
        self.event["comment"]["body"] += " extra"
        with self.assertRaises(ValueError):
            self.verify()

    def test_auth_activation_is_exact_and_preserves_business_lock(self):
        self.event["comment"]["body"] = "/deploy fbmn auth " + self.env["GITHUB_SHA"]
        result = self.verify()
        self.assertEqual(result["operation"], "activate-auth")
        self.assertFalse(result["productionAuthorized"])
        self.event["comment"]["body"] += " extra"
        with self.assertRaises(ValueError):
            self.verify()

    def test_business_activation_requires_canonical_closed_pr_and_exact_owner(self):
        self.event["comment"]["body"] = "/activate fbmn control " + self.env["GITHUB_SHA"]
        with self.assertRaises(ValueError):
            self.verify()
        self.event["issue"] = {"number": 1, "state": "closed",
            "pull_request": {"url": "https://api.github.com/repos/milktea-cus/FBMN-Control/pulls/1"}}
        result = self.verify()
        self.assertEqual(result["operation"], "activate-business")
        self.assertFalse(result["productionAuthorized"])  # APK, Order and other releases stay locked
        self.event["issue"]["state"] = "open"
        with self.assertRaises(ValueError):
            self.verify()

    def test_control_apk_commands_are_exact_and_do_not_authorize_business(self):
        for op in ("bootstrap", "publish"):
            self.event["comment"]["body"] = "/apk " + op + " control " + self.env["GITHUB_SHA"]
            result = self.verify()
            self.assertEqual(result["operation"], "apk-" + op)
            self.assertFalse(result["productionAuthorized"])
            for body in (self.event["comment"]["body"] + " extra",
                         "/apk " + op + " admin " + self.env["GITHUB_SHA"]):
                self.event["comment"]["body"] = body
                with self.assertRaises(ValueError):
                    self.verify()

    def test_safe_diagnostics_do_not_echo_policy_values(self):
        self.protected["target"]["backend"]["prismaServiceId"] = "private-input-fixture"
        with self.assertRaises(policy.PolicyDiagnostic) as cm:
            self.verify()
        self.assertEqual(policy.safe_error(cm.exception), "mismatch: target.backend.prismaServiceId")
        self.assertNotIn("private-input-fixture", policy.safe_error(cm.exception))
        self.assertEqual(policy.safe_error(ValueError("private-input-fixture")), "invalid_response_or_policy_shape")

    def test_api_failure_names_endpoint_and_http_status_without_stderr(self):
        path = "repos/" + self.repo + "/environments/fbmn-instance-production/variables/FBMN_RELEASE_POLICY"
        for status in (401, 403, 404, 429, 500, 503):
            err = subprocess.CalledProcessError(1, ["gh"], stderr="gh: private-input-fixture (HTTP " + str(status) + ")")
            with self.subTest(status=status), patch.dict("os.environ", {"GITHUB_REPOSITORY": self.repo,
                                       "FBMN_POLICY_READ_TOKEN": "fixture-token"}):
                with patch.object(policy.subprocess, "run", side_effect=err):
                    with self.assertRaises(policy.PolicyDiagnostic) as cm:
                        policy.github(path)
            self.assertEqual(policy.safe_error(cm.exception), "environment_variable: HTTP " + str(status))
            self.assertNotIn("private-input-fixture", policy.safe_error(cm.exception))

    def test_prefixed_order_validation_labels_remain_specific_and_allowlisted(self):
        prefix = "Invalid or untrusted instance field: "
        for label in ("main-only protected environment", "protected environment identity",
                      "exact main deployment branch policy"):
            self.assertEqual(policy.safe_error(ValueError(prefix + label)), label)
        self.assertEqual(policy.safe_error(ValueError(prefix + "private-input-fixture")),
                         "invalid_response_or_policy_shape")

    def test_success_diagnostics_do_not_print_environment_values(self):
        path = "repos/" + self.repo + "/environments/fbmn-instance-production"
        output = StringIO()
        with patch.dict("os.environ", {"GITHUB_REPOSITORY": self.repo}), \
                patch.object(policy.subprocess, "run") as run, redirect_stdout(output):
            run.return_value.stdout = json.dumps({"id": 30347892213, "value": "private-input-fixture"})
            result = policy.github(path)
        self.assertEqual(result["id"], 30347892213)
        self.assertEqual(output.getvalue(), "FBMN policy read: environment OK\n")
        self.assertNotIn("private-input-fixture", output.getvalue())

if __name__ == "__main__":
    unittest.main()
