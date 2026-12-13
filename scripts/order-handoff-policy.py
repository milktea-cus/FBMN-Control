#!/usr/bin/env python3
"""Independently verify the existing locked Order policy and reviewed Order main.
The older policy can have unknown public origins; it cannot change resource
identities or authorize general releases. This workflow does not edit it.
"""
import json
import os
import re
import subprocess
import sys
from pathlib import Path

def check(ok):
    if not ok:
        raise ValueError("order_handoff_policy")

def verify_target(pins, current, trusted):
    old = trusted["target"]
    check(old["productionEnabled"] is False and current["productionEnabled"] is False)
    check(old["connector"]["enabled"] is False and current["connector"]["enabled"] is False)
    check(current["instanceId"] == old["instanceId"] == "fbmn-order")
    check(current["repository"] == old["repository"] == {
        "fullName": pins["repo"], "id": pins["repoId"], "ownerId": 301684921,
        "ownerType": "User", "releaseActorId": 301684921, "issue": 2})
    # Null public values were intentionally locked during commissioning. All
    # non-null protected fields still must agree with the reviewed new target.
    for group in ("backend", "cloudflare", "admin", "connector"):
        check(set(old[group]) == set(current[group]))
        check(all(v is None or current[group][k] == v for k, v in old[group].items()))
    b, c = current["backend"], current["cloudflare"]
    check(b == {"prismaProjectId": pins["projectId"].removeprefix("proj_"),
                "prismaServiceId": pins["serviceId"], "apiOrigin": pins["origin"],
                "tursoUrl": pins["database"], "neonAuthUrl": pins["neon"]})
    check(c["pagesOrigin"] == pins["pages"] and c["imageOrigin"] == pins["image"]
          and current["connector"]["origin"] == pins["control"])
    observed = trusted["inventory"]
    check(observed["prisma"]["projectId"] == b["prismaProjectId"] and
          observed["prisma"]["serviceId"] == b["prismaServiceId"] and
          observed["prisma"]["origin"] in (None, b["apiOrigin"]) and
          observed["turso"] == {"url": b["tursoUrl"]})

def main():
    root = Path(os.environ["GITHUB_WORKSPACE"])
    pins = json.loads((root / "scripts/order-handoff-target.json").read_text())
    order = root / "order"
    upgrade_sha = os.environ.get("FBMN_ORDER_UPGRADE_SHA")
    operation = "order-handoff"
    compatible = False
    if upgrade_sha is not None:
        event = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text())
        preflight = json.loads(Path(os.environ["RUNNER_TEMP"], "fbmn-order-upgrade-preflight.json").read_text())
        sha = os.environ["GITHUB_SHA"]
        rollout = (upgrade_sha == "9bc31257e4398b8cdc071c176c09fce94b43035f"
                   and preflight == {"orderSha": upgrade_sha, "controlSha": sha, "pr": 42}
                   and event["comment"]["body"] == "/rollout fbmn invitation " + sha)
        compatible = (preflight == {"orderSha": upgrade_sha, "controlSha": sha, "orderOnly": True}
                      and event["comment"]["body"] == "/rollout fbmn order " + sha + " " + upgrade_sha)
        incident = (preflight == {"orderSha": upgrade_sha, "controlSha": sha, "pr": 31}
                    and event["comment"]["body"] == "/upgrade fbmn order " + sha + " " + upgrade_sha)
        check(re.fullmatch("[a-f0-9]{40}", upgrade_sha) and upgrade_sha != pins["sourceSha"]
              and (compatible or rollout or incident))
        operation = "order-rollout" if compatible else "invitation-rollout" if rollout else "order-handoff"
        pins["sourceSha"] = upgrade_sha
    check(subprocess.check_output(["git", "-C", str(order), "rev-parse", "HEAD"], text=True).strip() == pins["sourceSha"])
    # The newly eligible Order checkout provides data only. Never execute its
    # Python modules with the cross-repo production config/receipt credential.
    verifier = root / "order-policy" if compatible else order
    if compatible:
        check(subprocess.check_output(["git", "-C", str(verifier), "rev-parse", "HEAD"], text=True).strip()
              == "9bc31257e4398b8cdc071c176c09fce94b43035f")
    sys.path.insert(0, str(verifier / "infra/instance"))
    from manifest import validate_instance, load_json
    from release_policy import api, verify_environment, verify_reviewed_main
    current = validate_instance(load_json(order / "config/instance.json"))
    trusted = verify_environment("repos/" + pins["repo"], "fbmn-instance-production", api)
    validate_instance(trusted["target"])
    verify_target(pins, current, trusted)
    proof = verify_reviewed_main(current["repository"], {**os.environ, "GITHUB_SHA": pins["sourceSha"]},
                                 current["admin"]["applicationId"], api)
    auth = json.loads(Path(os.environ["RUNNER_TEMP"], "fbmn-first-schema-policy.json").read_text())
    check(auth["instance"] == "fbmn-control" and auth["operation"] == operation
          and auth["sourceSha"] == os.environ["GITHUB_SHA"] and auth["productionAuthorized"] is False)
    Path(os.environ["RUNNER_TEMP"], "fbmn-order-handoff-policy.json").write_text(json.dumps({
        "orderSha": pins["sourceSha"], "controlSha": os.environ["GITHUB_SHA"], **proof}))
    print("FBMN independently protected Order target and reviewed CI verified")

if __name__ == "__main__":
    try:
        main()
    except Exception:
        raise SystemExit("FBMN Order handoff refused: independent policy or reviewed CI not verified") from None
