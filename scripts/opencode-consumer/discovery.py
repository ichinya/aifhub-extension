"""Verify installed AIFHub surfaces and config preservation in OpenCode V1 and V2."""

import base64
import hashlib
import json
import logging
from pathlib import Path
import re
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from urllib.parse import quote
import urllib.request

import smoke


LOG = logging.getLogger("opencode-consumer.discovery")
FIXTURE_CHANGE_DIR = smoke.REPO / "test" / "fixtures" / "openspec-valid-change"
LEGACY_RULES = {"read": "allow", "edit": "deny", "bash": "deny"}
NATIVE_RULES = [
    {"action": "read", "resource": "*", "effect": "allow"},
    {"action": "edit", "resource": "*", "effect": "deny"},
    {"action": "shell", "resource": "*", "effect": "deny"},
]
PERMISSION_ACTION_MAP = {"read": "read", "edit": "edit", "bash": "shell"}
SUPPORTED_GENERATED_KEYS = frozenset({"mcp"})
SUPPORTED_LEGACY_KEYS = frozenset({"mcp", "permission"})
SUPPORTED_NATIVE_KEYS = frozenset({"mcp", "permissions"})


def free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def http_get_text(url, auth_header=None, timeout=10):
    headers = {"Authorization": auth_header} if auth_header else {}
    request = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(request, timeout=timeout) as response:
        body = response.read(16 * 1024 * 1024 + 1)
        smoke.require(len(body) <= 16 * 1024 * 1024, "OpenCode API response exceeds capture limit")
        return response.status, body.decode("utf-8")


def http_get_json(url, auth_header=None, timeout=10):
    _, text = http_get_text(url, auth_header=auth_header, timeout=timeout)
    return json.loads(text)


def normalize_text(text):
    return text.replace("\r\n", "\n").replace("\r", "\n").strip()


def expected_skills_from_delivery(staged_factory, source_dir):
    expected = set()
    factory_skills = staged_factory / "skills"
    if factory_skills.is_dir():
        for entry in factory_skills.iterdir():
            if entry.is_dir() and (entry / "SKILL.md").is_file():
                expected.add(entry.name)
    manifest = smoke.json_file(source_dir / "extension.json")
    for rel in manifest.get("skills", []):
        skill_dir = source_dir / rel
        smoke.require((skill_dir / "SKILL.md").is_file(), f"missing skill in extension source: {rel}")
        expected.add(skill_dir.name)
    smoke.require(bool(expected), "expected skills list is empty")
    return sorted(expected)


def verify_command_modules(project, manifest):
    ext_dir = project / ".ai-factory" / "extensions" / "aifhub-extension"
    commands = manifest.get("commands", [])
    smoke.require(isinstance(commands, list) and len(commands) > 0, "extension manifest commands missing")
    missing = []
    for entry in commands:
        name = entry.get("name")
        rel = entry.get("file") or entry.get("entry") or entry.get("module")
        if not name or not rel:
            missing.append(name or "unnamed")
            continue
        target = (ext_dir / rel).resolve()
        if not target.is_relative_to(ext_dir.resolve()) or not target.is_file():
            missing.append(name)
    smoke.require(not missing, f"missing installed command modules: {', '.join(missing[:5])}")
    return {"expected": len(commands), "present": len(commands) - len(missing), "missing": missing}


def verify_plan_context_task(project, node, launcher, env):
    shutil.copytree(FIXTURE_CHANGE_DIR / "openspec", project / "openspec", dirs_exist_ok=True)
    shutil.copyfile(FIXTURE_CHANGE_DIR / ".ai-factory" / "config.yaml", project / ".ai-factory" / "config.yaml")
    raw = smoke.run(
        "aifhub-plan-context task",
        [node, launcher, "aifhub-plan-context", "task", "--change", "fixture-change", "--task", "1.1", "--json"],
        project, env,
    )
    payload = json.loads(raw.decode("utf-8"))
    smoke.require(payload.get("schema") == "aifhub.task_context.v1" and payload.get("ok") is True,
                  "aifhub-plan-context task returned invalid payload")
    smoke.require(payload.get("change_id") == "fixture-change" and payload.get("task_id") == "1.1",
                  "aifhub-plan-context task identity mismatch")
    refs = payload.get("context", {}).get("refs", [])
    smoke.require(isinstance(refs, list) and len(refs) > 0, "aifhub-plan-context task returned no refs")
    verified_refs = []
    for ref in refs:
        rel = ref["path"]
        target = (project / rel).resolve()
        smoke.require(target.is_relative_to(project.resolve()) and target.is_file(),
                      f"plan-context ref missing: {rel}")
        actual_sha = smoke.fingerprint(target)
        smoke.require(actual_sha == ref["sha256"], f"plan-context ref SHA-256 mismatch: {rel}")
        verified_refs.append({"path": rel, "sha256": actual_sha})
    source_rev = payload.get("source_revision")
    smoke.require(isinstance(source_rev, str) and re.fullmatch(r"[a-f0-9]{64}", source_rev),
                  "aifhub-plan-context task returned invalid source_revision")
    return {
        "schema": payload["schema"],
        "changeId": payload["change_id"],
        "taskId": payload["task_id"],
        "sourceRevision": source_rev,
        "refsVerified": len(verified_refs),
        "refs": verified_refs,
    }


def extract_injection_fragment(skill_text, target, position):
    start_marker = f"<!-- aif-ext:aifhub-extension:{target}:{position}:start -->"
    end_marker = f"<!-- aif-ext:aifhub-extension:{target}:{position}:end -->"
    normalized = skill_text.replace("\r\n", "\n").replace("\r", "\n")
    start_idx = normalized.find(start_marker)
    if start_idx == -1:
        return None
    end_idx = normalized.find(end_marker, start_idx + len(start_marker))
    if end_idx == -1:
        return None
    return normalized[start_idx + len(start_marker):end_idx].strip()


def verify_skills_and_injections(version_key, project, expected_skills, manifest, catalog, fetch_skill_text):
    by_name = {}
    for entry in catalog:
        key = entry.get("name") if version_key == "v1" else (entry.get("id") or entry.get("name"))
        if key:
            by_name.setdefault(key, []).append(entry)

    missing = []
    shadowed = []
    resolved = {}
    for skill_name in expected_skills:
        entries = by_name.get(skill_name, [])
        if not entries:
            missing.append(skill_name)
            continue
        expected_path = (project / ".opencode" / "skills" / skill_name / "SKILL.md").resolve()
        matched_entry = None
        for entry in entries:
            raw_path = entry.get("location") if version_key == "v1" else entry.get("path")
            if raw_path and Path(raw_path).resolve() == expected_path:
                matched_entry = entry
                break
        if matched_entry is None or len(entries) > 1:
            shadowed.append(skill_name)
            continue
        resolved[skill_name] = matched_entry

    smoke.require(not missing, f"missing skills in OpenCode catalog: {', '.join(missing[:5])}")
    smoke.require(not shadowed, f"shadowed or wrong-path skills in OpenCode catalog: {', '.join(shadowed[:5])}")

    ext_dir = project / ".ai-factory" / "extensions" / "aifhub-extension"
    injections = manifest.get("injections", [])
    smoke.require(isinstance(injections, list) and len(injections) > 0, "extension manifest injections missing")
    verified_injections = []
    for inj in injections:
        target = inj["target"]
        position = inj["position"]
        inj_file = (ext_dir / inj["file"]).resolve()
        smoke.require(inj_file.is_relative_to(ext_dir.resolve()) and inj_file.is_file(),
                      f"missing installed injection file for {target}")
        expected_body = normalize_text(inj_file.read_text(encoding="utf-8"))
        smoke.require(target in resolved, f"injection target skill missing from catalog: {target}")
        skill_text = fetch_skill_text(target, resolved[target])
        actual_fragment = extract_injection_fragment(skill_text, target, position)
        smoke.require(actual_fragment is not None, f"injection markers missing in OpenCode skill {target}")
        smoke.require(actual_fragment == expected_body, f"injection body mismatch in OpenCode skill {target}")
        frag_sha = hashlib.sha256(actual_fragment.encode("utf-8")).hexdigest()
        verified_injections.append({
            "skill": target,
            "path": f".opencode/skills/{target}/SKILL.md",
            "position": position,
            "sha256": frag_sha,
            "matched": True,
        })
    return {
        "expectedCount": len(expected_skills),
        "catalogCount": len(catalog),
        "matchedCount": len(resolved),
        "missingSkills": missing,
        "shadowedSkills": shadowed,
        "injectionsVerified": len(verified_injections),
        "injections": verified_injections,
    }


def extract_v2_project_doc(config_sources, project_config_path):
    target = project_config_path.resolve()
    matches = []
    for item in config_sources:
        if item.get("type") == "document" and item.get("path"):
            if Path(item["path"]).resolve() == target:
                matches.append(item.get("info") or {})
    smoke.require(len(matches) == 1, f"expected 1 project config document in V2 /api/config, got {len(matches)}")
    return matches[0]


def canonical_permissions(rules):
    if not isinstance(rules, list):
        return []
    return sorted(rules, key=lambda r: (r.get("action", ""), r.get("resource", ""), r.get("effect", "")))


def map_source_config(source_cfg, variant):
    allowed = {
        "v2_generated": SUPPORTED_GENERATED_KEYS,
        "v2_legacy_rules": SUPPORTED_LEGACY_KEYS,
        "v2_native_equivalent": SUPPORTED_NATIVE_KEYS,
    }[variant]
    unmapped = sorted(set(source_cfg.keys()) - allowed)
    smoke.require(not unmapped, f"unmapped active config keys in {variant}: {', '.join(unmapped)}")
    mapping = []
    expected_native = {}
    if "mcp" in source_cfg:
        mcp_obj = source_cfg["mcp"]
        servers = mcp_obj.get("servers") if variant == "v2_native_equivalent" else mcp_obj
        smoke.require(isinstance(servers, dict) and "aifhub" in servers, f"missing aifhub MCP config in {variant}")
        expected_native["mcp"] = {"servers": servers}
        mapping.append({
            "sourceField": "mcp.servers.aifhub" if variant == "v2_native_equivalent" else "mcp.aifhub",
            "nativeField": "mcp.servers.aifhub",
            "expected": servers["aifhub"],
        })
    if variant == "v2_legacy_rules":
        perms = []
        for action, effect in source_cfg["permission"].items():
            smoke.require(action in PERMISSION_ACTION_MAP, f"unmapped legacy permission action: {action}")
            native_action = PERMISSION_ACTION_MAP[action]
            perms.append({"action": native_action, "resource": "*", "effect": effect})
            mapping.append({
                "sourceField": f"permission.{action}",
                "nativeField": f"permissions[action={native_action}]",
                "expected": {"action": native_action, "resource": "*", "effect": effect},
            })
        expected_native["permissions"] = canonical_permissions(perms)
    elif variant == "v2_native_equivalent":
        expected_native["permissions"] = canonical_permissions(source_cfg["permissions"])
        for rule in expected_native["permissions"]:
            mapping.append({
                "sourceField": f"permissions[action={rule['action']}]",
                "nativeField": f"permissions[action={rule['action']}]",
                "expected": rule,
            })
    return mapping, expected_native, unmapped


def detect_cli_json(case_root, project):
    candidates = (
        case_root / "profile" / "config" / "opencode" / "cli.json",
        case_root / "profile" / "data" / "opencode" / "cli.json",
        case_root / "profile" / "state" / "opencode" / "cli.json",
        project / ".opencode" / "cli.json",
        project / "cli.json",
    )
    present = [str(p.relative_to(case_root).as_posix()) for p in candidates if p.exists()]
    return {"present": bool(present), "paths": present}


def agent_files_inventory(manifest):
    counts = {}
    for entry in manifest.get("agentFiles", []):
        runtime = entry.get("runtime", "unknown")
        counts[runtime] = counts.get(runtime, 0) + 1
    return counts


def run_single_discovery_case(case_name, version_key, variant, binary, node, git, launcher,
                              source_dir, scratch, tools, pins, row):
    LOG.info("discovery case start case=%s version=%s variant=%s", case_name, version_key, variant)
    case_root = scratch / case_name
    project = case_root / "project"
    project.mkdir(parents=True)
    env = smoke.isolated_env(case_root / "profile", node, git, tools, binary.parent)
    auth_header = None
    if version_key == "v2":
        # Generate an ephemeral per-case password; never persist it in logs or result.json.
        password = secrets.token_urlsafe(24)
        env["OPENCODE_SERVER_PASSWORD"] = password
        env["OPENCODE_PASSWORD"] = password
        auth_header = "Basic " + base64.b64encode(f"opencode:{password}".encode("utf-8")).decode("ascii")

    version = smoke.run("opencode version", [binary, "--version"], project, env)
    version = version.decode("utf-8").strip().removeprefix("opencode v")
    smoke.require(version == pins["opencode"][version_key]["version"], "OpenCode version mismatch")
    smoke.run("git init", [git, "init", "--quiet", "--template="], project, env)
    smoke.run("ai-factory init", [node, launcher, "init", "--agents", "opencode",
                                  "--no-symlinks", "--config"], project, env)
    smoke.run("ai-factory extension add", [node, launcher, "extension", "add", source_dir], project, env)
    before_paths = smoke.verify_runtime_paths(binary, project, env, case_root, expect_db=version_key == "v2")
    smoke.verify_no_auth(case_root, before_paths)

    config_path = project / "opencode.json"
    generated_cfg = smoke.json_file(config_path)
    if variant == "v2_legacy_rules":
        active_cfg = {
            "mcp": generated_cfg["mcp"],
            "permission": dict(LEGACY_RULES),
        }
        config_path.write_text(json.dumps(active_cfg, indent=2) + "\n", encoding="utf-8")
    elif variant == "v2_native_equivalent":
        active_cfg = {
            "mcp": {"servers": generated_cfg["mcp"]},
            "permissions": list(NATIVE_RULES),
        }
        config_path.write_text(json.dumps(active_cfg, indent=2) + "\n", encoding="utf-8")
    else:
        active_cfg = generated_cfg

    before_bytes = config_path.read_bytes()
    before_sha = hashlib.sha256(before_bytes).hexdigest()

    manifest = smoke.json_file(project / ".ai-factory" / "extensions" / "aifhub-extension" / "extension.json")
    expected_skills = expected_skills_from_delivery(tools / "ai-factory", source_dir)
    command_modules = verify_command_modules(project, manifest)
    plan_context = verify_plan_context_task(project, node, launcher, env)

    nonce = f"AIF_CTRL_{secrets.token_hex(12)}"
    (project / "control.txt").write_text(nonce + "\n", encoding="utf-8")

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
        deadline = time.monotonic() + 30.0
        catalog = None
        mcp_connected = False
        last_mcp_state = None
        while time.monotonic() < deadline:
            try:
                if version_key == "v1":
                    health = http_get_json(f"{base}/global/health", timeout=3)
                    if not health.get("healthy"):
                        time.sleep(0.3)
                        continue
                    sk = http_get_json(f"{base}/skill", timeout=5)
                    mc = http_get_json(f"{base}/mcp", timeout=5)
                    last_mcp_state = mc.get("aifhub", {}).get("status")
                    names = {entry.get("name") for entry in sk}
                    if set(expected_skills).issubset(names) and last_mcp_state == "connected":
                        catalog = sk
                        mcp_connected = True
                        break
                else:
                    sk_payload = http_get_json(f"{base}/api/skill?directory={dir_q}", auth_header, timeout=5)
                    mc_payload = http_get_json(f"{base}/api/mcp?directory={dir_q}", auth_header, timeout=5)
                    sk = sk_payload.get("data", [])
                    mc_items = mc_payload.get("data", [])
                    aif_item = next((i for i in mc_items if i.get("name") == "aifhub"), None)
                    last_mcp_state = aif_item.get("status", {}).get("status") if aif_item else None
                    names = {entry.get("id") or entry.get("name") for entry in sk}
                    if set(expected_skills).issubset(names) and last_mcp_state == "connected":
                        catalog = sk
                        mcp_connected = True
                        break
            except OSError:
                pass
            except ValueError:
                pass
            time.sleep(0.4)

        smoke.require(catalog is not None and mcp_connected,
                      f"catalog/MCP readiness timed out (last_mcp={last_mcp_state})")

        if version_key == "v1":
            skills_report = verify_skills_and_injections(
                "v1", project, expected_skills, manifest, catalog,
                lambda _name, entry: entry.get("content", ""),
            )
            ctrl_payload = http_get_json(f"{base}/file/content?path=control.txt", timeout=10)
            ctrl_ok = normalize_text(ctrl_payload.get("content", "")) == nonce
            smoke.require(ctrl_ok, "OpenCode V1 control file read mismatch")
            resolved_cfg = http_get_json(f"{base}/config", timeout=10)
            commands_count = len(http_get_json(f"{base}/command", timeout=10))
            agents = sorted(a.get("name", "") for a in http_get_json(f"{base}/agent", timeout=10))
            api_doc = http_get_json(f"{base}/doc", timeout=10)
            api_info = {
                "endpoint": "/doc",
                "openapi": api_doc.get("openapi"),
                "pathCount": len(api_doc.get("paths", {})),
            }
            plugins_info = {
                "source": "config.plugin",
                "entries": resolved_cfg.get("plugin", []),
            }
            config_check = {
                "schemaAdded": "$schema" not in json.loads(before_bytes) and "$schema" in resolved_cfg,
                "unmappedKeys": [],
                "mapping": [
                    {
                        "sourceField": "mcp.aifhub",
                        "nativeField": "mcp.aifhub",
                        "expected": active_cfg["mcp"]["aifhub"],
                    }
                ],
                "normalizedDoc": {"mcp": resolved_cfg.get("mcp")},
            }
        else:
            def fetch_v2_skill(name, _entry):
                _, text = http_get_text(
                    f"{base}/api/experimental/skill/{quote(name, safe='')}/file/SKILL.md?directory={dir_q}",
                    auth_header, timeout=10,
                )
                return text

            skills_report = verify_skills_and_injections(
                "v2", project, expected_skills, manifest, catalog, fetch_v2_skill,
            )
            _, ctrl_text = http_get_text(f"{base}/api/fs/read/control.txt?directory={dir_q}", auth_header, timeout=10)
            ctrl_ok = normalize_text(ctrl_text) == nonce
            smoke.require(ctrl_ok, "OpenCode V2 control file read mismatch")
            cfg_sources = http_get_json(f"{base}/api/config?directory={dir_q}", auth_header, timeout=10)
            actual_doc = extract_v2_project_doc(cfg_sources, config_path)
            mapping, expected_native, unmapped = map_source_config(active_cfg, variant)
            normalized_actual = {"mcp": actual_doc.get("mcp")}
            if "permissions" in actual_doc:
                normalized_actual["permissions"] = canonical_permissions(actual_doc["permissions"])
            smoke.require(normalized_actual == expected_native,
                          f"V2 resolved config mismatch for {variant}")
            commands_count = len(http_get_json(f"{base}/api/command?directory={dir_q}", auth_header, timeout=10).get("data", []))
            agents = sorted(a.get("id", "") for a in http_get_json(f"{base}/api/agent?directory={dir_q}", auth_header, timeout=10).get("data", []))
            api_doc = http_get_json(f"{base}/openapi.json", auth_header, timeout=10)
            api_info = {
                "endpoint": "/openapi.json",
                "openapi": api_doc.get("openapi"),
                "pathCount": len(api_doc.get("paths", {})),
            }
            plugin_items = http_get_json(f"{base}/api/plugin?directory={dir_q}", auth_header, timeout=10).get("data", [])
            plugins_info = {
                "source": "/api/plugin",
                "count": len(plugin_items),
                "entries": [
                    {
                        "id": p.get("id"),
                        "sourceType": (p.get("source") or {}).get("type"),
                        "server": bool((p.get("features") or {}).get("server")),
                        "status": (p.get("state") or {}).get("status"),
                    }
                    for p in plugin_items
                ],
            }
            config_check = {
                "schemaAdded": False,
                "unmappedKeys": unmapped,
                "mapping": mapping,
                "normalizedDoc": normalized_actual,
            }

    after_bytes = config_path.read_bytes()
    after_sha = hashlib.sha256(after_bytes).hexdigest()
    bytes_unchanged = before_bytes == after_bytes
    if version_key == "v1":
        config_check["schemaAdded"] = (
            "$schema" not in json.loads(before_bytes) and "$schema" in json.loads(after_bytes)
        )
    else:
        smoke.require(bytes_unchanged, f"V2 opencode.json bytes changed during {variant}")

    after_paths = smoke.verify_runtime_paths(binary, project, env, case_root, expect_db=version_key == "v2")
    smoke.require(after_paths == before_paths, "OpenCode paths changed during discovery")
    smoke.verify_no_auth(case_root, after_paths)

    row.update(
        status="pass",
        version=version,
        variant=variant,
        runtimePaths=after_paths,
        authFilesAbsent=True,
        mcp={"name": "aifhub", "status": "connected"},
        skills=skills_report,
        commandModules=command_modules,
        opencodeCommandsCount=commands_count,
        planContext=plan_context,
        controlRead={"matched": ctrl_ok, "sha256": hashlib.sha256(nonce.encode("utf-8")).hexdigest()},
        opencodeConfig={
            "beforeSha256": before_sha,
            "afterSha256": after_sha,
            "bytesUnchanged": bytes_unchanged,
            **config_check,
        },
        inventory={
            "agentFiles": agent_files_inventory(manifest),
            "delegation": {
                "mode": "agent_catalog_present" if "general" in agents or "explore" in agents else "serial_fallback",
                "agents": agents,
            },
            "plugins": plugins_info,
            "api": api_info,
            "cliJson": detect_cli_json(case_root, project),
        },
    )
    LOG.info("discovery case exit case=%s status=pass skills=%d injections=%d",
             case_name, skills_report["matchedCount"], skills_report["injectionsVerified"])


def run_discovery(pins, result, destination):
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
        with tempfile.TemporaryDirectory(prefix="aif-oc-disc-", dir=temp_parent) as work:
            scratch = Path(work).resolve()
            tools = scratch / "tools"
            tools.mkdir()
            hashes = result["sha256"]
            binaries = {}
            for name, original in (("v1", v1), ("v2", v2)):
                binary = tools / name / "opencode.exe"
                binary.parent.mkdir()
                shutil.copyfile(original, binary)
                hashes[name + "Exe"] = smoke.check_digest(
                    name + " EXE", smoke.fingerprint(binary), pins["opencode"][name]["exeSha256"])
                binaries[name] = binary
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
            smoke.require(isinstance(revision, str) and re.fullmatch(r"[a-f0-9]{40}", revision),
                          "invalid AIFHub source revision pin")
            smoke.run("git archive AIFHub", [git, "-C", smoke.REPO, "-c", "core.attributesFile=NUL",
                                             "-c", "core.autocrlf=false", "-c", "tar.umask=0002",
                                             "archive", "--format=tar", "-o", archive, revision], scratch, env)
            hashes["extensionArchive"] = smoke.check_digest(
                "AIFHub archive", smoke.fingerprint(archive), pins["aifhub"]["gitArchiveTarSha256"])
            source = scratch / "source"
            smoke.unpack_source(archive, source)
            smoke.require(smoke.json_file(source / "extension.json")["version"] == pins["aifhub"]["version"],
                          "AIFHub archive version mismatch")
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
            cmd = Path(env["SystemRoot"]) / "System32" / "cmd.exe"
            version = smoke.run("ai-factory shim version", [cmd, "/d", "/v:off", "/c",
                                                            "ai-factory.cmd --version"], scratch, env)
            smoke.require(version.decode("utf-8").strip() == pins["aiFactory"]["version"],
                          "AI Factory CLI version mismatch")

            result["phase"] = "discovery"
            plan = (
                ("v1_generated", "v1", "v1_generated"),
                ("v2_generated", "v2", "v2_generated"),
                ("v2_legacy_rules", "v2", "v2_legacy_rules"),
                ("v2_native_equivalent", "v2", "v2_native_equivalent"),
            )
            first_error = None
            for case_name, version_key, variant in plan:
                row = result["cases"][case_name] = {"status": "in_progress"}
                try:
                    run_single_discovery_case(
                        case_name, version_key, variant, binaries[version_key],
                        node, git, staged_factory / smoke.LAUNCHER, source, scratch, tools, pins, row,
                    )
                except (smoke.SmokeError, OSError, ValueError, KeyError, TypeError, shutil.Error) as error:
                    row.update(status="fail", error=smoke.sanitized_error(error))
                    LOG.error("discovery case failed case=%s reason=%s", case_name, row["error"])
                    if first_error is None:
                        first_error = error
                except BaseException:
                    row["status"] = "fail"
                    raise

            legacy_row = result["cases"].get("v2_legacy_rules", {})
            native_row = result["cases"].get("v2_native_equivalent", {})
            if legacy_row.get("status") == "pass" and native_row.get("status") == "pass":
                legacy_doc = legacy_row["opencodeConfig"]["normalizedDoc"]
                native_doc = native_row["opencodeConfig"]["normalizedDoc"]
                equivalent = legacy_doc == native_doc
                result["configEquivalence"] = {
                    "legacyCase": "v2_legacy_rules",
                    "nativeCase": "v2_native_equivalent",
                    "equivalent": equivalent,
                    "unmappedKeys": legacy_row["opencodeConfig"]["unmappedKeys"]
                                    + native_row["opencodeConfig"]["unmappedKeys"],
                }
                smoke.require(equivalent, "V2 legacy and native equivalent configs normalized differently")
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
                  "user files changed during discovery smoke")
