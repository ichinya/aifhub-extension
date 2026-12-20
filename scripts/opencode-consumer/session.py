"""Prove AGENTS.md instruction origin and transparent MCP roundtrip in OpenCode V2."""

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


LOG = logging.getLogger("opencode-consumer.session")
OBSERVER_SCRIPT = Path(__file__).resolve().parent / "local_provider.py"
MCP_TOOL_NAME = "providers_status"
MCP_TOOL_ARGS = {"phase": "status"}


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
        smoke.require(len(raw) <= 8 * 1024 * 1024, "OpenCode session API response exceeds limit")
        return response.status, (json.loads(raw.decode("utf-8")) if raw.strip() else {})


def read_mcp_events(log_path):
    if not log_path.is_file():
        return []
    events = []
    for line in log_path.read_text(encoding="utf-8").splitlines():
        if line.strip():
            events.append(json.loads(line))
    return events


def write_v2_session_config(project, provider_url, mcp_command):
    cfg = {
        "providers": {
            "localprobe": {
                "name": "Local Probe",
                "package": "aisdk:@ai-sdk/openai-compatible",
                "settings": {
                    "baseURL": provider_url,
                    "apiKey": "local-test-key",
                },
                "models": {
                    "local-test": {
                        "name": "Local Test",
                        "capabilities": {"tools": True},
                    }
                },
            }
        },
        "model": {"providerID": "localprobe", "id": "local-test"},
        "mcp": {
            "servers": {
                "aifhub": {
                    "type": "local",
                    "command": mcp_command,
                }
            }
        },
    }
    (project / "opencode.json").write_text(json.dumps(cfg, indent=2) + "\n", encoding="utf-8")


def wait_for_mcp_connected(base, dir_q, auth_header, timeout=30.0):
    deadline = time.monotonic() + timeout
    last_state = None
    while time.monotonic() < deadline:
        try:
            st, payload = http_json("GET", f"{base}/api/mcp?directory={dir_q}", auth_header, timeout=3)
            if st == 200:
                items = payload.get("data", [])
                entry = next((i for i in items if i.get("name") == "aifhub"), None)
                last_state = (entry.get("status") or {}).get("status") if entry else None
                if last_state == "connected":
                    return
        except OSError:
            pass
        except ValueError:
            pass
        time.sleep(0.4)
    raise smoke.SmokeError(f"OpenCode V2 MCP readiness timed out (last_state={last_state})")


def check_nonce_buckets(payload, nonce):
    buckets = local_provider.split_message_buckets(payload)
    return {
        "system": nonce in buckets["system"],
        "user": nonce in buckets["user"],
        "tools": nonce in buckets["tools_json"],
        "history": nonce in buckets["history"],
    }


def run_negative_roundtrip_checks(requests_log, mcp_events, call_id):
    checks = {}
    # 1. Foreign call ID must fail.
    try:
        local_provider.verify_mcp_roundtrip(requests_log, mcp_events, "call_foreign_999", MCP_TOOL_NAME, MCP_TOOL_ARGS)
    except ValueError:
        checks["foreignCallIdRejected"] = True
    else:
        raise smoke.SmokeError("verifier accepted a foreign tool_call_id")

    # 2. Missing second request must fail.
    try:
        local_provider.verify_mcp_roundtrip(requests_log[:1], mcp_events, call_id, MCP_TOOL_NAME, MCP_TOOL_ARGS)
    except ValueError:
        checks["missingSecondRequestRejected"] = True
    else:
        raise smoke.SmokeError("verifier accepted a trace missing the second request")

    # 3. Substituted MCP response in tool result must fail.
    tampered = json.loads(json.dumps(requests_log))
    for message in tampered[-1]["payload"].get("messages", []):
        if message.get("role") == "tool" and message.get("tool_call_id") == call_id:
            message["content"] = json.dumps({"substituted": True, "fake": "override"})
    try:
        local_provider.verify_mcp_roundtrip(tampered, mcp_events, call_id, MCP_TOOL_NAME, MCP_TOOL_ARGS)
    except ValueError:
        checks["substitutedResponseRejected"] = True
    else:
        raise smoke.SmokeError("verifier accepted a substituted MCP response")
    return checks


def run_session_case(case_name, mode, nonce_agents, nonce_claude, binary, node, git, launcher,
                     source_dir, scratch, tools, pins, row):
    LOG.info("session case start case=%s mode=%s", case_name, mode)
    case_root = scratch / case_name
    project = case_root / "project"
    project.mkdir(parents=True)
    mcp_log = case_root / "mcp-events.jsonl"
    env = smoke.isolated_env(case_root / "profile", node, git, tools, binary.parent)
    password = secrets.token_urlsafe(24)
    env["OPENCODE_SERVER_PASSWORD"] = password
    env["OPENCODE_PASSWORD"] = password
    auth_header = "Basic " + base64.b64encode(f"opencode:{password}".encode("utf-8")).decode("ascii")

    version = smoke.run("opencode version", [binary, "--version"], project, env)
    version = version.decode("utf-8").strip().removeprefix("opencode v")
    smoke.require(version == pins["opencode"]["v2"]["version"], "OpenCode V2 version mismatch")
    smoke.run("git init", [git, "init", "--quiet", "--template="], project, env)
    smoke.run("ai-factory init", [node, launcher, "init", "--agents", "opencode",
                                  "--no-symlinks", "--config"], project, env)
    smoke.run("ai-factory extension add", [node, launcher, "extension", "add", source_dir], project, env)
    before_paths = smoke.verify_runtime_paths(binary, project, env, case_root, expect_db=True)
    smoke.verify_no_auth(case_root, before_paths)

    if mode == "agents_md":
        (project / "AGENTS.md").write_text(f"# Project Instructions\n\nMarker: {nonce_agents}\n", encoding="utf-8")
    elif mode == "claude_md":
        (project / "CLAUDE.md").write_text(f"# Claude Instructions\n\nMarker: {nonce_claude}\n", encoding="utf-8")

    call_id = f"call_aifhub_{secrets.token_hex(6)}"
    search_call_id = f"call_search_{secrets.token_hex(6)}"
    mcp_command = [
        sys.executable, "-B", str(OBSERVER_SCRIPT),
        "--observe-mcp", str(mcp_log),
        "--", str(node), str(launcher), "aifhub-mcp",
    ]

    def script_fn(idx, payload):
        tool_names = local_provider.extract_tool_names(payload)
        if mode == "agents_md" and "execute" in tool_names:
            if idx == 0:
                return {
                    "kind": "tool_call",
                    "call_id": search_call_id,
                    "name": "execute",
                    "arguments": {"code": 'return await search({ query: "providers_status" });'},
                }
            if idx == 1:
                return {
                    "kind": "tool_call",
                    "call_id": call_id,
                    "name": "execute",
                    "arguments": {"code": f'return await tools.aifhub.{MCP_TOOL_NAME}({json.dumps(MCP_TOOL_ARGS)});'},
                }
        return {"kind": "text", "text": "SESSION_DONE"}

    provider = local_provider.LocalProviderServer(script_fn).start()
    try:
        write_v2_session_config(project, provider.base_url, mcp_command)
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
            wait_for_mcp_connected(base, dir_q, auth_header, timeout=30.0)
            st_s, sess = http_json(
                "POST", f"{base}/api/session?directory={dir_q}", auth_header,
                {"title": f"session-{mode}", "model": {"providerID": "localprobe", "id": "local-test"}},
            )
            smoke.require(st_s == 200, f"failed to create V2 session: {st_s}")
            session_id = (sess.get("data") or sess)["id"]
            st_p, _ = http_json(
                "POST", f"{base}/api/session/{session_id}/prompt?directory={dir_q}", auth_header,
                {"text": "Report the configured provider status."},
            )
            smoke.require(st_p == 200, f"failed to send prompt: {st_p}")
            http_json("POST", f"{base}/api/experimental/session/{session_id}/wait?directory={dir_q}",
                      auth_header, timeout=30)
    finally:
        provider.close()

    after_paths = smoke.verify_runtime_paths(binary, project, env, case_root, expect_db=True)
    smoke.require(after_paths == before_paths, "OpenCode V2 paths changed during session")
    smoke.verify_no_auth(case_root, after_paths)

    reqs = provider.requests_log
    smoke.require(len(reqs) >= 1, "local provider received no requests")
    first = reqs[0]["payload"]
    agents_buckets = check_nonce_buckets(first, nonce_agents)
    claude_buckets = check_nonce_buckets(first, nonce_claude)

    if mode == "agents_md":
        smoke.require(agents_buckets["system"], "AGENTS.md nonce missing from system instructions")
        smoke.require(not agents_buckets["user"] and not agents_buckets["tools"] and not agents_buckets["history"],
                      "AGENTS.md nonce leaked outside system instructions")
        smoke.require(not any(claude_buckets.values()), "CLAUDE.md nonce leaked into AGENTS.md project")
        mcp_events = read_mcp_events(mcp_log)
        smoke.require(len(reqs) >= 3, f"expected >=3 provider requests (search, call, result), got {len(reqs)}")
        roundtrip = local_provider.verify_mcp_roundtrip(reqs, mcp_events, call_id, MCP_TOOL_NAME, MCP_TOOL_ARGS)
        negative_checks = run_negative_roundtrip_checks(reqs, mcp_events, call_id)
        mcp_summary = {
            "eventsObserved": len(mcp_events),
            "roundtrip": roundtrip,
            "negativeChecks": negative_checks,
        }
        instruction_observation = "loaded_in_system"
    elif mode == "claude_md":
        smoke.require(not any(agents_buckets.values()), "AGENTS.md nonce leaked into CLAUDE.md project")
        smoke.require(not claude_buckets["user"] and not claude_buckets["tools"] and not claude_buckets["history"],
                      "CLAUDE.md nonce leaked outside system instructions")
        instruction_observation = "loaded_in_system" if claude_buckets["system"] else "not_loaded"
        mcp_summary = None
    else:
        smoke.require(not any(agents_buckets.values()), "AGENTS.md nonce leaked into control project")
        smoke.require(not any(claude_buckets.values()), "CLAUDE.md nonce leaked into control project")
        instruction_observation = "none_loaded"
        mcp_summary = None

    row.update(
        status="pass",
        version=version,
        mode=mode,
        sessionIdSha256=local_provider.sha256_text(session_id),
        providerRequests=len(reqs),
        instructionObservation=instruction_observation,
        markerChecks={
            "agents": agents_buckets,
            "claude": claude_buckets,
        },
        systemInstructionsSha256=local_provider.sha256_text(local_provider.split_message_buckets(first)["system"]),
        toolsCount=len(local_provider.extract_tool_names(first)),
        runtimePaths=after_paths,
        authFilesAbsent=True,
    )
    if mcp_summary is not None:
        row["mcp"] = mcp_summary
    LOG.info("session case exit case=%s status=pass observation=%s requests=%d",
             case_name, instruction_observation, len(reqs))


def run_session(pins, result, destination):
    result["phase"] = "validate_inputs"
    v1 = smoke.required_path("OPENCODE_V1_EXE")
    v2 = smoke.required_path("OPENCODE_V2_EXE")
    v2_zip = smoke.required_path("OPENCODE_V2_ZIP", default=v2.with_name("opencode-windows-x64.zip"))
    factory = smoke.required_path("AIF_FACTORY_ROOT", directory=True)
    smoke.require((factory / "node_modules").is_dir(), "missing AI Factory npm dependencies")
    node, git = smoke.executable("node.exe"), smoke.executable("git.exe")
    key = secrets.token_bytes(32)
    inputs = (v1, v2, v2_zip)
    before = smoke.snapshot(smoke.protected_paths(inputs, factory), key)
    scratch = None
    temp_parent = Path(tempfile.gettempdir()).resolve()
    if temp_parent.is_relative_to(smoke.REPO):
        temp_parent = destination
    try:
        with tempfile.TemporaryDirectory(prefix="aif-oc-sess-", dir=temp_parent) as work:
            scratch = Path(work).resolve()
            tools = scratch / "tools"
            tools.mkdir()
            hashes = result["sha256"]
            v2_bin = tools / "v2" / "opencode.exe"
            v2_bin.parent.mkdir()
            shutil.copyfile(v2, v2_bin)
            hashes["v2Exe"] = smoke.check_digest(
                "v2 EXE", smoke.fingerprint(v2_bin), pins["opencode"]["v2"]["exeSha256"])
            hashes["v2ReleaseZip"] = smoke.check_digest(
                "V2 release ZIP", smoke.fingerprint(v2_zip), pins["opencode"]["v2"]["releaseZipSha256"])
            hashes["factoryLauncher"] = smoke.check_digest(
                "AI Factory launcher", smoke.fingerprint(factory / smoke.LAUNCHER),
                pins["aiFactory"]["launcherSha256"])
            hashes["factoryPackage"] = smoke.check_digest(
                "AI Factory package", smoke.package_digest(factory), pins["aiFactory"]["packageTreeSha256"])
            hashes["factoryDependencies"] = smoke.check_digest(
                "AI Factory dependencies", smoke.dependencies_digest(factory / "node_modules"),
                pins["aiFactory"]["nodeModulesTreeSha256"])
            smoke.require(smoke.json_file(factory / "package.json")["version"] == pins["aiFactory"]["version"],
                          "AI Factory package version mismatch")

            env = smoke.isolated_env(scratch / "preflight", node, git, tools)
            archive = scratch / "aifhub.tar"
            revision = pins["aifhub"]["revision"]
            smoke.run("git archive AIFHub", [git, "-C", smoke.REPO, "-c", "core.attributesFile=NUL",
                                             "-c", "core.autocrlf=false", "-c", "tar.umask=0002",
                                             "archive", "--format=tar", "-o", archive, revision], scratch, env)
            hashes["extensionArchive"] = smoke.check_digest(
                "AIFHub archive", smoke.fingerprint(archive), pins["aifhub"]["gitArchiveTarSha256"])
            source = scratch / "source"
            smoke.unpack_source(archive, source)
            result["extensionRevision"] = revision

            staged_factory = tools / "ai-factory"
            shutil.copytree(factory, staged_factory, symlinks=True, ignore=smoke.reject_reparse_points)
            smoke.check_digest("staged AI Factory package", smoke.package_digest(staged_factory),
                               pins["aiFactory"]["packageTreeSha256"])
            smoke.check_digest("staged AI Factory dependencies",
                               smoke.dependencies_digest(staged_factory / "node_modules"),
                               pins["aiFactory"]["nodeModulesTreeSha256"])
            (tools / "ai-factory.cmd").write_text(
                '@"node.exe" "%~dp0ai-factory\\bin\\ai-factory.js" %*\n', encoding="ascii")

            nonce_agents = f"AIF_AGENTS_NONCE_{secrets.token_hex(8)}"
            nonce_claude = f"AIF_CLAUDE_NONCE_{secrets.token_hex(8)}"
            result["phase"] = "session"
            first_error = None
            for case_name, mode in (
                ("v2_agents_md", "agents_md"),
                ("v2_claude_md", "claude_md"),
                ("v2_control_none", "control_none"),
            ):
                row = result["cases"][case_name] = {"status": "in_progress"}
                try:
                    run_session_case(
                        case_name, mode, nonce_agents, nonce_claude, v2_bin, node, git,
                        staged_factory / smoke.LAUNCHER, source, scratch, tools, pins, row,
                    )
                except (smoke.SmokeError, OSError, ValueError, KeyError, TypeError, shutil.Error) as error:
                    row.update(status="fail", error=smoke.sanitized_error(error))
                    LOG.error("session case failed case=%s reason=%s", case_name, row["error"])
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
            LOG.error("post-run snapshot failed reason=%s", result["userFilesError"])
            if not primary_failed:
                result["phase"] = "cleanup"
                raise
    result["phase"] = "cleanup"
    smoke.require(result["temporaryRootRemoved"], "temporary root cleanup failed")
    smoke.require(all(group["unchanged"] for group in result["userFiles"].values()),
                  "user files changed during session smoke")
