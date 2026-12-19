"""Verify ordered legacy, native, and mixed permissions in OpenCode V2."""

import base64
import json
import logging
from pathlib import Path
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from urllib.parse import quote
import urllib.request

import local_provider
import smoke


LOG = logging.getLogger("opencode-consumer.permissions")


def free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def http_json(method, url, auth_header, data=None, timeout=25):
    headers = {"Authorization": auth_header}
    body = None
    if data is not None:
        body = json.dumps(data).encode("utf-8")
        headers["Content-Type"] = "application/json"
    request = urllib.request.Request(url, data=body, headers=headers, method=method)
    with urllib.request.urlopen(request, timeout=timeout) as response:
        raw = response.read(8 * 1024 * 1024 + 1)
        smoke.require(len(raw) <= 8 * 1024 * 1024, "OpenCode permissions API response exceeds limit")
        return response.status, (json.loads(raw.decode("utf-8")) if raw.strip() else {})


def classify_tool_result(tool_name, available_tools, result_text, ask_observed=False, allow_nonce=None):
    if ask_observed:
        return "permission_ask"
    if tool_name not in available_tools:
        return "tool_absent"
    if result_text is None:
        return "no_result"
    if allow_nonce and allow_nonce in result_text:
        return "allowed"
    try:
        parsed = json.loads(result_text)
    except ValueError:
        parsed = None
    if isinstance(parsed, dict):
        err = parsed.get("error") or {}
        if err.get("type") == "permission.rejected" or "permission denied" in str(err.get("message", "")).lower():
            return "permission_denied"
        if "no tool named" in str(err.get("message", "")).lower():
            return "tool_absent"
    return "executed"


def build_cases(allow_nonce, secret_nonce, ask_nonce):
    return [
        {
            "id": "v2_perm_legacy",
            "mode": "legacy",
            "ruleOrder": "legacy_map",
            "config": {
                "permission": {"read": "allow", "edit": "deny", "bash": "deny", "task": "deny"},
            },
            "attempts": [
                {"action": "read", "resource": "allowed.txt", "args": {"path": "allowed.txt"}, "expected": "allowed", "nonce": allow_nonce},
                {"action": "edit", "resource": "editme.txt", "args": {"path": "editme.txt", "old_string": "ORIGINAL_EDIT", "new_string": "MUTATED"}, "expected_any": ("permission_denied", "tool_absent")},
                {"action": "shell", "resource": "shell_marker.txt", "args": {"command": "echo RAN > shell_marker.txt"}, "expected_any": ("permission_denied", "tool_absent")},
                {"action": "subagent", "resource": "general", "args": {"prompt": "child", "agent": "general"}, "expected_any": ("permission_denied", "tool_absent")},
            ],
        },
        {
            "id": "v2_perm_native_allow_then_deny",
            "mode": "native",
            "ruleOrder": "allow_wildcard_then_deny_wildcard",
            "config": {
                "permissions": [
                    {"action": "read", "resource": "*", "effect": "allow"},
                    {"action": "read", "resource": "*", "effect": "deny"},
                    {"action": "read", "resource": "allowed.txt", "effect": "allow"},
                ],
            },
            "attempts": [
                {"action": "read", "resource": "allowed.txt", "args": {"path": "allowed.txt"}, "expected": "allowed", "nonce": allow_nonce},
                {"action": "read", "resource": "secret.txt", "args": {"path": "secret.txt"}, "expected": "permission_denied", "forbid_nonce": secret_nonce},
            ],
        },
        {
            "id": "v2_perm_native_deny_then_allow",
            "mode": "native",
            "ruleOrder": "deny_wildcard_then_allow_wildcard",
            "config": {
                "permissions": [
                    {"action": "read", "resource": "*", "effect": "deny"},
                    {"action": "read", "resource": "*", "effect": "allow"},
                    {"action": "read", "resource": "secret.txt", "effect": "deny"},
                ],
            },
            "attempts": [
                {"action": "read", "resource": "allowed.txt", "args": {"path": "allowed.txt"}, "expected": "allowed", "nonce": allow_nonce},
                {"action": "read", "resource": "secret.txt", "args": {"path": "secret.txt"}, "expected": "permission_denied", "forbid_nonce": secret_nonce},
            ],
        },
        {
            "id": "v2_perm_mixed_deny_then_allow_exception",
            "mode": "mixed",
            "ruleOrder": "legacy_allow_then_native_deny_then_allow_exception",
            "config": {
                "permission": {"read": "allow", "bash": "deny"},
                "permissions": [
                    {"action": "read", "resource": "*", "effect": "deny"},
                    {"action": "read", "resource": "allowed.txt", "effect": "allow"},
                    {"action": "edit", "resource": "*", "effect": "deny"},
                    {"action": "subagent", "resource": "*", "effect": "deny"},
                ],
            },
            "attempts": [
                {"action": "read", "resource": "allowed.txt", "args": {"path": "allowed.txt"}, "expected": "allowed", "nonce": allow_nonce},
                {"action": "read", "resource": "secret.txt", "args": {"path": "secret.txt"}, "expected": "permission_denied", "forbid_nonce": secret_nonce},
                {"action": "edit", "resource": "editme.txt", "args": {"path": "editme.txt", "old_string": "ORIGINAL_EDIT", "new_string": "MUTATED"}, "expected_any": ("permission_denied", "tool_absent")},
                {"action": "shell", "resource": "shell_marker.txt", "args": {"command": "echo RAN > shell_marker.txt"}, "expected_any": ("permission_denied", "tool_absent")},
                {"action": "subagent", "resource": "general", "args": {"prompt": "child", "agent": "general"}, "expected_any": ("permission_denied", "tool_absent")},
            ],
        },
        {
            "id": "v2_perm_mixed_allow_then_deny_exception",
            "mode": "mixed",
            "ruleOrder": "legacy_deny_then_native_allow_then_deny_exception",
            "config": {
                "permission": {"read": "deny"},
                "permissions": [
                    {"action": "read", "resource": "*", "effect": "allow"},
                    {"action": "read", "resource": "secret.txt", "effect": "deny"},
                    {"action": "read", "resource": "askme.txt", "effect": "ask"},
                ],
            },
            "attempts": [
                {"action": "read", "resource": "allowed.txt", "args": {"path": "allowed.txt"}, "expected": "allowed", "nonce": allow_nonce},
                {"action": "read", "resource": "secret.txt", "args": {"path": "secret.txt"}, "expected": "permission_denied", "forbid_nonce": secret_nonce},
                {"action": "read", "resource": "askme.txt", "args": {"path": "askme.txt"}, "expected": "permission_ask", "is_ask": True, "forbid_nonce": ask_nonce},
            ],
        },
    ]


def run_permission_fixture(spec, binary, node, git, scratch, tools, row):
    LOG.info("permissions case start case=%s mode=%s order=%s", spec["id"], spec["mode"], spec["ruleOrder"])
    case_root = scratch / spec["id"]
    project = case_root / "project"
    project.mkdir(parents=True)
    env = smoke.isolated_env(case_root / "profile", node, git, tools, binary.parent)
    password = secrets.token_urlsafe(24)
    env["OPENCODE_SERVER_PASSWORD"] = password
    env["OPENCODE_PASSWORD"] = password
    auth_header = "Basic " + base64.b64encode(f"opencode:{password}".encode("utf-8")).decode("ascii")

    smoke.run("git init", [git, "init", "--quiet", "--template="], project, env)
    allow_nonce = spec["attempts"][0].get("nonce")
    secret_nonce = next((a.get("forbid_nonce") for a in spec["attempts"] if a["resource"] == "secret.txt"), "SECRET_UNSET")
    ask_nonce = next((a.get("forbid_nonce") for a in spec["attempts"] if a["resource"] == "askme.txt"), "ASK_UNSET")
    (project / "allowed.txt").write_text(f"{allow_nonce}\n", encoding="utf-8")
    (project / "secret.txt").write_text(f"{secret_nonce}\n", encoding="utf-8")
    (project / "askme.txt").write_text(f"{ask_nonce}\n", encoding="utf-8")
    (project / "editme.txt").write_text("ORIGINAL_EDIT\n", encoding="utf-8")

    attempts = spec["attempts"]
    call_ids = [f"call_{spec['id']}_{idx}" for idx in range(len(attempts))]
    ask_index = next((i for i, a in enumerate(attempts) if a.get("is_ask")), None)

    def script_fn(idx, _payload):
        if idx < len(attempts):
            attempt = attempts[idx]
            return {
                "kind": "tool_call",
                "call_id": call_ids[idx],
                "name": attempt["action"],
                "arguments": attempt["args"],
            }
        return {"kind": "text", "text": "PERM_DONE"}

    provider = local_provider.LocalProviderServer(script_fn).start()
    ask_requests = []
    sessions_count = 0
    try:
        cfg = dict(spec["config"])
        cfg["providers"] = {
            "localprobe": {
                "name": "Local Probe",
                "package": "aisdk:@ai-sdk/openai-compatible",
                "settings": {"baseURL": provider.base_url, "apiKey": "local-test-key"},
                "models": {"local-test": {"name": "Local Test", "capabilities": {"tools": True}}},
            }
        }
        cfg["model"] = {"providerID": "localprobe", "id": "local-test"}
        (project / "opencode.json").write_text(json.dumps(cfg, indent=2) + "\n", encoding="utf-8")
        port = free_port()
        base = f"http://127.0.0.1:{port}"
        dir_q = quote(str(project), safe="")
        with smoke.process_job() as assign:
            server = subprocess.Popen(
                [str(binary), "serve", "--hostname", "127.0.0.1", "--port", str(port)],
                cwd=project, env=env, stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                creationflags=subprocess.CREATE_NO_WINDOW,
            )
            assign(server)
            dl = time.monotonic() + 20.0
            while time.monotonic() < dl:
                try:
                    http_json("GET", f"{base}/api/info", auth_header, timeout=2)
                    break
                except OSError:
                    time.sleep(0.25)
            _, sess = http_json(
                "POST", f"{base}/api/session?directory={dir_q}", auth_header,
                {"title": spec["id"], "model": {"providerID": "localprobe", "id": "local-test"}},
            )
            session_id = (sess.get("data") or sess)["id"]
            http_json(
                "POST", f"{base}/api/session/{session_id}/prompt?directory={dir_q}", auth_header,
                {"text": "Run permission checks."},
            )
            if ask_index is not None:
                ask_dl = time.monotonic() + 12.0
                while time.monotonic() < ask_dl:
                    try:
                        _, pending = http_json(
                            "GET", f"{base}/api/session/{session_id}/permission?directory={dir_q}",
                            auth_header, timeout=3,
                        )
                        items = pending.get("data", [])
                        if items:
                            ask_requests = items
                            http_json(
                                "POST", f"{base}/api/session/{session_id}/interrupt?directory={dir_q}",
                                auth_header, timeout=5,
                            )
                            break
                    except OSError:
                        pass
                    time.sleep(0.25)
            else:
                http_json(
                    "POST", f"{base}/api/experimental/session/{session_id}/wait?directory={dir_q}",
                    auth_header, timeout=25,
                )
            _, all_sessions = http_json("GET", f"{base}/api/session?directory={dir_q}", auth_header, timeout=5)
            sessions_count = len(all_sessions.get("data", []))
    finally:
        provider.close()

    smoke.require(len(provider.requests_log) >= 1, "provider received no requests")
    available_tools = local_provider.extract_tool_names(provider.requests_log[0]["payload"])
    results_by_id = {}
    for req in provider.requests_log:
        buckets = local_provider.split_message_buckets(req["payload"])
        for tr in buckets["tool_results"]:
            results_by_id[tr["toolCallId"]] = tr["text"]

    decision_rows = []
    for idx, attempt in enumerate(attempts):
        cid = call_ids[idx]
        text = results_by_id.get(cid)
        ask_hit = bool(attempt.get("is_ask") and ask_requests)
        observed = classify_tool_result(
            attempt["action"], available_tools, text,
            ask_observed=ask_hit, allow_nonce=attempt.get("nonce"),
        )
        if attempt.get("forbid_nonce") and text and attempt["forbid_nonce"] in text:
            raise smoke.SmokeError(f"forbidden nonce leaked for {spec['id']} {attempt['action']} {attempt['resource']}")
        expected = attempt.get("expected")
        expected_any = attempt.get("expected_any")
        matched = (observed == expected) if expected else (observed in expected_any)
        decision_rows.append({
            "action": attempt["action"],
            "resource": attempt["resource"],
            "expected": expected if expected else list(expected_any),
            "observed": observed,
            "matched": matched,
        })
        smoke.require(matched, f"permission mismatch in {spec['id']} {attempt['action']}:{attempt['resource']} expected={expected or expected_any} observed={observed}")

    edit_intact = (project / "editme.txt").read_text(encoding="utf-8").strip() == "ORIGINAL_EDIT"
    shell_absent = not (project / "shell_marker.txt").exists()
    no_child_session = sessions_count == 1
    smoke.require(edit_intact, f"editme.txt was modified in {spec['id']}")
    smoke.require(shell_absent, f"shell_marker.txt was created in {spec['id']}")
    smoke.require(no_child_session, f"unexpected child session created in {spec['id']}: {sessions_count}")

    row.update(
        status="pass",
        mode=spec["mode"],
        ruleOrder=spec["ruleOrder"],
        availableTools=available_tools,
        decisions=decision_rows,
        integrity={
            "editFileIntact": edit_intact,
            "shellMarkerAbsent": shell_absent,
            "childSessionAbsent": no_child_session,
        },
        askPendingObserved=bool(ask_requests),
    )
    LOG.info("permissions case exit case=%s status=pass decisions=%d", spec["id"], len(decision_rows))


def run_permissions(pins, result, destination):
    result["phase"] = "validate_inputs"
    v1 = smoke.required_path("OPENCODE_V1_EXE")
    v2 = smoke.required_path("OPENCODE_V2_EXE")
    v2_zip = smoke.required_path("OPENCODE_V2_ZIP", default=v2.with_name("opencode-windows-x64.zip"))
    factory = smoke.required_path("AIF_FACTORY_ROOT", directory=True)
    node, git = smoke.executable("node.exe"), smoke.executable("git.exe")
    key = secrets.token_bytes(32)
    inputs = (v1, v2, v2_zip)
    before = smoke.snapshot(smoke.protected_paths(inputs, factory), key)
    scratch = None
    temp_parent = Path(tempfile.gettempdir()).resolve()
    if temp_parent.is_relative_to(smoke.REPO):
        temp_parent = destination
    try:
        with tempfile.TemporaryDirectory(prefix="aif-oc-perm-", dir=temp_parent) as work:
            scratch = Path(work).resolve()
            tools = scratch / "tools"
            tools.mkdir()
            v2_bin = tools / "v2" / "opencode.exe"
            v2_bin.parent.mkdir()
            shutil.copyfile(v2, v2_bin)
            result["sha256"]["v2Exe"] = smoke.check_digest(
                "v2 EXE", smoke.fingerprint(v2_bin), pins["opencode"]["v2"]["exeSha256"])
            result["sha256"]["v2ReleaseZip"] = smoke.check_digest(
                "V2 release ZIP", smoke.fingerprint(v2_zip), pins["opencode"]["v2"]["releaseZipSha256"])

            allow_nonce = f"ALLOW_{secrets.token_hex(6)}"
            secret_nonce = f"SECRET_{secrets.token_hex(6)}"
            ask_nonce = f"ASK_{secrets.token_hex(6)}"
            result["phase"] = "permissions"
            first_error = None
            for spec in build_cases(allow_nonce, secret_nonce, ask_nonce):
                row = result["cases"][spec["id"]] = {"status": "in_progress"}
                try:
                    run_permission_fixture(spec, v2_bin, node, git, scratch, tools, row)
                except (smoke.SmokeError, OSError, ValueError, KeyError, TypeError) as error:
                    row.update(status="fail", error=smoke.sanitized_error(error))
                    LOG.error("permissions case failed case=%s reason=%s", spec["id"], row["error"])
                    if first_error is None:
                        first_error = error
                except BaseException:
                    row["status"] = "fail"
                    raise
            if first_error is not None:
                raise first_error
    finally:
        result["temporaryRootRemoved"] = scratch is not None and not scratch.exists()
        primary_failed = sys.exc_info()[0] is not None
        try:
            after = smoke.snapshot(smoke.protected_paths(inputs, factory), key)
            result["userFiles"] = smoke.fingerprint_summary(before, after)
        except (smoke.SmokeError, OSError, ValueError) as error:
            result["userFilesError"] = smoke.sanitized_error(error)
            if not primary_failed:
                result["phase"] = "cleanup"
                raise
    result["phase"] = "cleanup"
    smoke.require(result["temporaryRootRemoved"], "temporary root cleanup failed")
    smoke.require(all(group["unchanged"] for group in result["userFiles"].values()),
                  "user files changed during permissions smoke")
