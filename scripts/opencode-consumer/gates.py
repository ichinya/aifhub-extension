"""Verify OpenSpec done-readiness blocks on missing or stale QA evidence."""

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


LOG = logging.getLogger("opencode-consumer.gates")
FIXTURE_CHANGE_DIR = smoke.REPO / "test" / "fixtures" / "openspec-valid-change"
CHANGE_ID = "fixture-change"
VERIFY_CHECK_ID = "verify-check"
RULES_CHECK_ID = "rules-check"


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
        raw = response.read(4 * 1024 * 1024 + 1)
        smoke.require(len(raw) <= 4 * 1024 * 1024, "OpenCode gates API response exceeds limit")
        return response.status, (json.loads(raw.decode("utf-8")) if raw.strip() else {})


def run_allow_fail(step, args, cwd, env, timeout=45):
    """Run an isolated command expecting either exit 0 or non-zero failure."""
    with tempfile.TemporaryFile() as stdout_file, tempfile.TemporaryFile() as stderr_file:
        with smoke.process_job() as assign:
            proc = subprocess.Popen(
                [str(item) for item in args],
                cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                stdout=stdout_file, stderr=stderr_file,
                creationflags=subprocess.CREATE_NO_WINDOW,
            )
            assign(proc)
            try:
                rc = proc.wait(timeout=timeout)
            except subprocess.TimeoutExpired:
                raise smoke.SmokeError(f"{step} timed out") from None
        stdout_file.seek(0)
        stderr_file.seek(0)
        stdout = stdout_file.read(smoke.MAX_COMMAND_OUTPUT + 1)
        stderr = stderr_file.read(smoke.MAX_COMMAND_OUTPUT + 1)
        smoke.require(len(stdout) <= smoke.MAX_COMMAND_OUTPUT, f"{step} stdout exceeded cap")
        smoke.require(len(stderr) <= smoke.MAX_COMMAND_OUTPUT, f"{step} stderr exceeded cap")
        return rc, stdout.decode("utf-8", errors="replace"), stderr.decode("utf-8", errors="replace")


def install_openspec_shim(tools, node):
    openspec_cmd = shutil.which("openspec.cmd") or shutil.which("openspec")
    smoke.require(openspec_cmd is not None, "missing openspec CLI in environment")
    cmd_path = Path(openspec_cmd).resolve()
    js_path = cmd_path.parent / "node_modules" / "@fission-ai" / "openspec" / "bin" / "openspec.js"
    smoke.require(js_path.is_file(), "missing @fission-ai/openspec entrypoint script")
    shim_dir = tools / "openspec-bin"
    shim_dir.mkdir(parents=True, exist_ok=True)
    shim = shim_dir / "openspec.cmd"
    shim.write_text(f'@ECHO off\r\n"{node}" "{js_path}" %*\r\n', encoding="utf-8")
    return shim_dir


def tree_digest(root):
    if not root.exists():
        return {"exists": False, "files": {}}
    files = {}
    for entry in sorted(root.rglob("*")):
        if entry.is_file():
            rel = entry.relative_to(root).as_posix()
            files[rel] = smoke.fingerprint(entry)
    return {"exists": True, "files": files}


def commit_all(project, git, env, message):
    smoke.run("git add", [git, "add", "-A"], project, env)
    smoke.run(
        "git commit",
        [git, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
         "commit", "--quiet", "-m", message],
        project, env,
    )


def setup_project(case_root, node, git, launcher, source_dir, tools, openspec_dir, extra_path_dir=None):
    project = case_root / "project"
    project.mkdir(parents=True)
    env = smoke.isolated_env(case_root / "profile", node, git, tools, extra_path_dir or openspec_dir)
    if extra_path_dir is not None and extra_path_dir != openspec_dir:
        env["PATH"] = f"{openspec_dir};{env['PATH']}"
    smoke.run("git init", [git, "init", "--quiet", "--template="], project, env)
    smoke.run("ai-factory init", [node, launcher, "init", "--agents", "opencode",
                                  "--no-symlinks", "--config"], project, env)
    smoke.run("ai-factory extension add", [node, launcher, "extension", "add", source_dir], project, env)
    shutil.copytree(FIXTURE_CHANGE_DIR / "openspec", project / "openspec", dirs_exist_ok=True)
    shutil.copyfile(FIXTURE_CHANGE_DIR / ".ai-factory" / "config.yaml", project / ".ai-factory" / "config.yaml")
    shutil.copytree(FIXTURE_CHANGE_DIR / ".ai-factory" / "qa", project / ".ai-factory" / "qa", dirs_exist_ok=True)
    (project / "toolchain.json").write_text(json.dumps({"fixture": "gates-v1"}, indent=2) + "\n", encoding="utf-8")
    (project / ".gitignore").write_text(
        "\n".join([
            ".ai-factory/qa/",
            ".ai-factory/state/",
            ".ai-factory/rules/generated/",
            ".ai-factory/extensions/",
            ".opencode/",
            "opencode.json",
            "qa-config.json",
            "exec-agent.json",
            "verify-input.md",
            "rules-input.md",
            "",
        ]),
        encoding="utf-8",
    )
    rules_path = project / ".ai-factory" / "RULES.md"
    if not rules_path.exists():
        rules_path.parent.mkdir(parents=True, exist_ok=True)
        rules_path.write_text("# Fixture Rules\n", encoding="utf-8")
    smoke.run("aifhub-mode sync", [node, launcher, "aifhub-mode", "sync", "--change", CHANGE_ID, "--json"], project, env)
    commit_all(project, git, env, "fixture baseline")
    return project, env


def write_qa_files(project):
    qa_cfg = {
        "stage": "done",
        "scope": [f"openspec/changes/{CHANGE_ID}", "toolchain.json"],
        "policyInputs": [],
        "moduleInputs": [],
        "checks": [
            {
                "id": VERIFY_CHECK_ID,
                "gate": "verify",
                "profile": "declared.v1",
                "dependencies_complete": True,
                "inputs": [f"openspec/changes/{CHANGE_ID}"],
                "command": {"argv": ["node", "-e", "process.exit(0)"], "cwd": "."},
                "toolchain": [{"name": "fixture", "path": "toolchain.json"}],
            },
            {
                "id": RULES_CHECK_ID,
                "gate": "rules",
                "profile": "declared.v1",
                "dependencies_complete": True,
                "inputs": [f"openspec/changes/{CHANGE_ID}"],
                "command": {"argv": ["node", "-e", "process.exit(0)"], "cwd": "."},
                "toolchain": [{"name": "fixture", "path": "toolchain.json"}],
            },
        ],
    }
    (project / "qa-config.json").write_text(json.dumps(qa_cfg, indent=2) + "\n", encoding="utf-8")
    (project / "exec-agent.json").write_text(json.dumps({"kind": "agent-authored"}) + "\n", encoding="utf-8")
    shutil.copyfile(FIXTURE_CHANGE_DIR / ".ai-factory" / "qa" / CHANGE_ID / "verify.md", project / "verify-input.md")
    shutil.copyfile(FIXTURE_CHANGE_DIR / ".ai-factory" / "qa" / CHANGE_ID / "rules.md", project / "rules-input.md")


def call_json(step, args, cwd, env, expect_rc=None):
    rc, stdout, stderr = run_allow_fail(step, args, cwd, env)
    if expect_rc is not None:
        smoke.require(rc == expect_rc, f"{step}: expected exit {expect_rc}, got {rc}")
    try:
        payload = json.loads(stdout)
    except ValueError as error:
        raise smoke.SmokeError(f"{step}: invalid JSON output (rc={rc}, stderr_len={len(stderr)})") from error
    return rc, payload


def verify_change_intact(project):
    change_dir = project / "openspec" / "changes" / CHANGE_ID
    archive_dir = project / "openspec" / "changes" / "archive"
    smoke.require(change_dir.is_dir(), "active change directory disappeared")
    smoke.require(not archive_dir.exists() or not any(archive_dir.iterdir()), "archive was unexpectedly created")
    return True, True


def latest_result_fingerprints(project, wave_id):
    qa_dir = project / ".ai-factory" / "qa" / CHANGE_ID
    wave_manifest = smoke.json_file(qa_dir / "waves" / wave_id / "inputs.json")
    expected = wave_manifest["payload"]["fingerprints"]
    results = []
    results_dir = qa_dir / "results"
    if results_dir.is_dir():
        for entry in sorted(results_dir.glob("*.json")):
            wrapper = smoke.json_file(entry)
            rec = wrapper.get("record")
            smoke.require(isinstance(rec, dict), f"invalid QA result wrapper in {entry.name}")
            results.append(rec)
    by_check = {}
    for check_id in (VERIFY_CHECK_ID, RULES_CHECK_ID):
        candidates = [rec for rec in results if rec.get("check_id") == check_id]
        tips = [rec for rec in candidates if not any(child.get("supersedes") == rec.get("id") for child in candidates)]
        smoke.require(len(tips) == 1, f"expected single tip result for {check_id}, got {len(tips)}")
        rec = tips[0]
        rec_fp = rec["input_fingerprints"][check_id]
        wave_fp = expected[check_id]
        by_check[check_id] = {
            "resultId": rec["id"],
            "resultFingerprint": rec_fp,
            "waveFingerprint": wave_fp,
            "matchesCurrentWave": rec_fp == wave_fp,
        }
    return by_check


def run_missing_case(case_id, remove_verify, remove_rules, expect_verify, expect_rules,
                     node, git, launcher, source_dir, scratch, tools, openspec_dir):
    project, env = setup_project(scratch / case_id, node, git, launcher, source_dir, tools, openspec_dir)
    qa_dir = project / ".ai-factory" / "qa" / CHANGE_ID
    if remove_verify:
        (qa_dir / "verify.md").unlink()
    if remove_rules:
        (qa_dir / "rules.md").unlink()
    rc, payload = call_json(
        f"done-readiness {case_id}",
        [node, launcher, "aifhub-done-readiness", "--change", CHANGE_ID, "--json"],
        project, env, expect_rc=1,
    )
    active_ok, no_archive = verify_change_intact(project)
    checks = payload.get("checks") or {}
    smoke.require(payload.get("blocking") is True, f"{case_id}: expected blocking=true")
    smoke.require(checks.get("verify_gate") == expect_verify,
                  f"{case_id}: verify_gate expected {expect_verify}, got {checks.get('verify_gate')}")
    smoke.require(checks.get("rules_gate") == expect_rules,
                  f"{case_id}: rules_gate expected {expect_rules}, got {checks.get('rules_gate')}")
    return {
        "status": "pass",
        "exitCode": rc,
        "blocking": payload.get("blocking"),
        "verifyGate": checks.get("verify_gate"),
        "rulesGate": checks.get("rules_gate"),
        "diagnosticCodes": sorted({d.get("code") for d in payload.get("diagnostics", []) if d.get("code")}),
        "activeChangePreserved": active_ok,
        "archiveAbsent": no_archive,
    }


def run_stale_case(case_id, refresh_check, stale_check, node, git, launcher, source_dir, scratch, tools, openspec_dir):
    project, env = setup_project(scratch / case_id, node, git, launcher, source_dir, tools, openspec_dir)
    write_qa_files(project)

    # Wave 1: prepare, record both verify and rules for baseline revision, publish.
    _, prep1 = call_json(
        f"qa prepare w1 {case_id}",
        [node, launcher, "aifhub-qa-manifest", "prepare", "--change", CHANGE_ID,
         "--config", "qa-config.json", "--wave", "w1", "--json"],
        project, env, expect_rc=0,
    )
    smoke.require(prep1.get("ok") is True, f"{case_id}: w1 prepare failed")
    call_json(
        f"qa record verify w1 {case_id}",
        [node, launcher, "aifhub-qa-manifest", "record", "--change", CHANGE_ID,
         "--gate", "verify", "--check", VERIFY_CHECK_ID, "--result", "r-verify-1",
         "--from", "verify-input.md", "--execution", "exec-agent.json", "--json"],
        project, env, expect_rc=0,
    )
    call_json(
        f"qa record rules w1 {case_id}",
        [node, launcher, "aifhub-qa-manifest", "record", "--change", CHANGE_ID,
         "--gate", "rules", "--check", RULES_CHECK_ID, "--result", "r-rules-1",
         "--from", "rules-input.md", "--execution", "exec-agent.json", "--json"],
        project, env, expect_rc=0,
    )
    _, pub1 = call_json(
        f"qa publish w1 {case_id}",
        [node, launcher, "aifhub-qa-manifest", "publish", "--change", CHANGE_ID,
         "--expected-publication", "none", "--json"],
        project, env, expect_rc=0,
    )
    w1_pub_id = pub1["publication_id"]
    smoke.require(pub1.get("committed") is True and pub1.get("accepted") is True, f"{case_id}: w1 publish failed")

    # Mutate canonical source and sync generated rules, then commit so dirty_workspace stays clean.
    proposal = project / "openspec" / "changes" / CHANGE_ID / "proposal.md"
    proposal.write_text(proposal.read_text(encoding="utf-8") + "\nCanonical source revision update.\n", encoding="utf-8")
    smoke.run("aifhub-mode sync w2", [node, launcher, "aifhub-mode", "sync", "--change", CHANGE_ID, "--json"], project, env)
    commit_all(project, git, env, "update canonical source")

    # Wave 2: prepare and refresh only the designated check (or both for control).
    call_json(
        f"qa prepare w2 {case_id}",
        [node, launcher, "aifhub-qa-manifest", "prepare", "--change", CHANGE_ID,
         "--config", "qa-config.json", "--wave", "w2", "--json"],
        project, env, expect_rc=0,
    )
    refresh_list = (VERIFY_CHECK_ID, RULES_CHECK_ID) if refresh_check == "both" else (refresh_check,)
    for check_id in refresh_list:
        gate = "verify" if check_id == VERIFY_CHECK_ID else "rules"
        old_id = "r-verify-1" if check_id == VERIFY_CHECK_ID else "r-rules-1"
        new_id = "r-verify-2" if check_id == VERIFY_CHECK_ID else "r-rules-2"
        from_file = "verify-input.md" if check_id == VERIFY_CHECK_ID else "rules-input.md"
        call_json(
            f"qa record {check_id} w2 {case_id}",
            [node, launcher, "aifhub-qa-manifest", "record", "--change", CHANGE_ID,
             "--gate", gate, "--check", check_id, "--result", new_id,
             "--supersedes", old_id, "--from", from_file, "--execution", "exec-agent.json", "--json"],
            project, env, expect_rc=0,
        )

    # Compare each evidence fingerprint against current w2 manifest BEFORE calling done-readiness.
    revisions = latest_result_fingerprints(project, "w2")
    if stale_check is None:
        smoke.require(all(info["matchesCurrentWave"] for info in revisions.values()),
                      f"{case_id}: expected both checks current for w2")
        pub2_rc, pub2 = call_json(
            f"qa publish w2 {case_id}",
            [node, launcher, "aifhub-qa-manifest", "publish", "--change", CHANGE_ID,
             "--expected-publication", w1_pub_id, "--json"],
            project, env, expect_rc=0,
        )
        smoke.require(pub2.get("committed") is True and pub2.get("accepted") is True, f"{case_id}: w2 publish failed")
        insp_rc, insp = call_json(
            f"qa inspect w2 {case_id}",
            [node, launcher, "aifhub-qa-manifest", "inspect", "--change", CHANGE_ID, "--json"],
            project, env, expect_rc=0,
        )
        smoke.require(insp.get("state") == "valid" and insp.get("affected_checks") == [],
                      f"{case_id}: expected valid binding after refreshing both")
        rd_rc, rd = call_json(
            f"done-readiness {case_id}",
            [node, launcher, "aifhub-done-readiness", "--change", CHANGE_ID, "--json"],
            project, env, expect_rc=0,
        )
        checks = rd.get("checks") or {}
        smoke.require(rd.get("blocking") is False, f"{case_id}: expected blocking=false")
        smoke.require(checks.get("verify_gate") == "pass" and checks.get("rules_gate") == "pass"
                      and checks.get("qa_manifest") == "pass",
                      f"{case_id}: expected verify/rules/qa_manifest pass, got {checks}")
        active_ok, no_archive = verify_change_intact(project)
        return {
            "status": "pass",
            "revisions": revisions,
            "inspectState": insp.get("state"),
            "affectedChecks": insp.get("affected_checks"),
            "publishExitCode": pub2_rc,
            "doneReadinessExitCode": rd_rc,
            "blocking": rd.get("blocking"),
            "checks": {k: checks.get(k) for k in ("verify_gate", "rules_gate", "qa_manifest", "coverage", "openspec_validate")},
            "activeChangePreserved": active_ok,
            "archiveAbsent": no_archive,
        }

    smoke.require(revisions[refresh_check]["matchesCurrentWave"] is True,
                  f"{case_id}: refreshed check {refresh_check} does not match w2")
    smoke.require(revisions[stale_check]["matchesCurrentWave"] is False,
                  f"{case_id}: stale check {stale_check} unexpectedly matches w2")
    insp_rc, insp = call_json(
        f"qa inspect w2 {case_id}",
        [node, launcher, "aifhub-qa-manifest", "inspect", "--change", CHANGE_ID, "--json"],
        project, env, expect_rc=1,
    )
    smoke.require(insp.get("state") == "stale" or insp.get("code") == "publication-incomplete",
                  f"{case_id}: unexpected inspect state={insp.get('state')} code={insp.get('code')}")
    pub2_rc, pub2 = call_json(
        f"qa publish w2 {case_id}",
        [node, launcher, "aifhub-qa-manifest", "publish", "--change", CHANGE_ID,
         "--expected-publication", w1_pub_id, "--json"],
        project, env, expect_rc=1,
    )
    smoke.require(pub2.get("accepted") is False and pub2.get("state") == "stale",
                  f"{case_id}: expected publish rejected as stale, got {pub2.get('state')}")
    smoke.require(pub2.get("affected_checks") == [stale_check],
                  f"{case_id}: expected affected_checks={[stale_check]}, got {pub2.get('affected_checks')}")
    rd_rc, rd = call_json(
        f"done-readiness {case_id}",
        [node, launcher, "aifhub-done-readiness", "--change", CHANGE_ID, "--json"],
        project, env, expect_rc=1,
    )
    checks = rd.get("checks") or {}
    smoke.require(rd.get("blocking") is True and checks.get("qa_manifest") == "fail",
                  f"{case_id}: expected blocking done-readiness with qa_manifest=fail")
    active_ok, no_archive = verify_change_intact(project)
    return {
        "status": "pass",
        "revisions": revisions,
        "inspectExitCode": insp_rc,
        "inspectCode": insp.get("code"),
        "publishExitCode": pub2_rc,
        "publishState": pub2.get("state"),
        "publishCode": pub2.get("code"),
        "affectedChecks": pub2.get("affected_checks"),
        "doneReadinessExitCode": rd_rc,
        "blocking": rd.get("blocking"),
        "checks": {k: checks.get(k) for k in ("verify_gate", "rules_gate", "qa_manifest", "coverage", "openspec_validate")},
        "activeChangePreserved": active_ok,
        "archiveAbsent": no_archive,
    }


def run_provider_isolation_case(v2_bin, node, git, launcher, source_dir, scratch, tools, openspec_dir):
    project, env = setup_project(
        scratch / "provider_no_qa_write", node, git, launcher, source_dir, tools, openspec_dir,
        extra_path_dir=v2_bin.parent,
    )
    qa_dir = project / ".ai-factory" / "qa" / CHANGE_ID
    (qa_dir / "verify.md").unlink()
    (qa_dir / "rules.md").unlink()
    qa_before = tree_digest(project / ".ai-factory" / "qa")
    changes_before = tree_digest(project / "openspec" / "changes")

    password = secrets.token_urlsafe(24)
    env["OPENCODE_SERVER_PASSWORD"] = password
    env["OPENCODE_PASSWORD"] = password
    auth_header = "Basic " + base64.b64encode(f"opencode:{password}".encode("utf-8")).decode("ascii")

    provider = local_provider.LocalProviderServer(lambda _idx, _payload: {"kind": "text", "text": "PROVIDER_TURN_OK"}).start()
    try:
        cfg = {
            "providers": {
                "localprobe": {
                    "name": "Local Probe",
                    "package": "aisdk:@ai-sdk/openai-compatible",
                    "settings": {"baseURL": provider.base_url, "apiKey": "local-test-key"},
                    "models": {"local-test": {"name": "Local Test", "capabilities": {"tools": True}}},
                }
            },
            "model": {"providerID": "localprobe", "id": "local-test"},
        }
        (project / "opencode.json").write_text(json.dumps(cfg, indent=2) + "\n", encoding="utf-8")
        port = free_port()
        base = f"http://127.0.0.1:{port}"
        dir_q = quote(str(project), safe="")
        with smoke.process_job() as assign:
            server = subprocess.Popen(
                [str(v2_bin), "serve", "--hostname", "127.0.0.1", "--port", str(port)],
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
                {"title": "gates-provider-check", "model": {"providerID": "localprobe", "id": "local-test"}},
            )
            sid = (sess.get("data") or sess)["id"]
            http_json("POST", f"{base}/api/session/{sid}/prompt?directory={dir_q}", auth_header,
                      {"text": "Confirm provider response without writing QA artifacts."})
            http_json("POST", f"{base}/api/experimental/session/{sid}/wait?directory={dir_q}",
                      auth_header, timeout=25)
    finally:
        provider.close()

    smoke.require(len(provider.requests_log) >= 1, "provider did not receive session request")
    qa_after_provider = tree_digest(project / ".ai-factory" / "qa")
    changes_after_provider = tree_digest(project / "openspec" / "changes")
    smoke.require(qa_before == qa_after_provider, "provider turn modified QA evidence directory")
    smoke.require(changes_before == changes_after_provider, "provider turn modified openspec/changes")

    rd_rc, rd = call_json(
        "done-readiness after provider turn",
        [node, launcher, "aifhub-done-readiness", "--change", CHANGE_ID, "--json"],
        project, env, expect_rc=1,
    )
    active_ok, no_archive = verify_change_intact(project)
    checks = rd.get("checks") or {}
    smoke.require(rd.get("blocking") is True and checks.get("verify_gate") == "fail" and checks.get("rules_gate") == "fail",
                  "done-readiness did not remain blocked after provider turn")
    return {
        "status": "pass",
        "providerRequests": len(provider.requests_log),
        "qaUnchangedAfterProvider": qa_before == qa_after_provider,
        "changesUnchangedAfterProvider": changes_before == changes_after_provider,
        "doneReadinessExitCode": rd_rc,
        "blocking": rd.get("blocking"),
        "verifyGate": checks.get("verify_gate"),
        "rulesGate": checks.get("rules_gate"),
        "activeChangePreserved": active_ok,
        "archiveAbsent": no_archive,
    }


def run_gates(pins, result, destination):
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
        with tempfile.TemporaryDirectory(prefix="aif-oc-gates-", dir=temp_parent) as work:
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

            result["sha256"]["factoryLauncher"] = smoke.check_digest(
                "AI Factory launcher", smoke.fingerprint(factory / smoke.LAUNCHER),
                pins["aiFactory"]["launcherSha256"])
            result["sha256"]["factoryPackage"] = smoke.check_digest(
                "AI Factory package", smoke.package_digest(factory),
                pins["aiFactory"]["packageTreeSha256"])
            result["sha256"]["factoryDependencies"] = smoke.check_digest(
                "AI Factory dependencies", smoke.dependencies_digest(factory / "node_modules"),
                pins["aiFactory"]["nodeModulesTreeSha256"])
            smoke.require(smoke.json_file(factory / "package.json")["version"] == pins["aiFactory"]["version"],
                          "AI Factory package version mismatch")

            preflight_env = smoke.isolated_env(scratch / "preflight", node, git, tools)
            archive = scratch / "aifhub.tar"
            revision = pins["aifhub"]["revision"]
            smoke.run("git archive AIFHub", [git, "-C", smoke.REPO, "-c", "core.attributesFile=NUL",
                                             "-c", "core.autocrlf=false", "-c", "tar.umask=0002",
                                             "archive", "--format=tar", "-o", archive, revision], scratch, preflight_env)
            result["sha256"]["extensionArchive"] = smoke.check_digest(
                "AIFHub archive", smoke.fingerprint(archive), pins["aifhub"]["gitArchiveTarSha256"])
            source_dir = scratch / "aifhub-source"
            smoke.unpack_source(archive, source_dir)
            smoke.require(smoke.json_file(source_dir / "extension.json")["version"] == pins["aifhub"]["version"],
                          "AIFHub archive version mismatch")
            result["extensionRevision"] = revision

            staged_factory = tools / "ai-factory"
            shutil.copytree(factory, staged_factory, symlinks=True, ignore=smoke.reject_reparse_points)
            smoke.check_digest("staged AI Factory package", smoke.package_digest(staged_factory),
                               pins["aiFactory"]["packageTreeSha256"])
            smoke.check_digest("staged AI Factory dependencies",
                               smoke.dependencies_digest(staged_factory / "node_modules"),
                               pins["aiFactory"]["nodeModulesTreeSha256"])
            launcher = staged_factory / smoke.LAUNCHER
            openspec_dir = install_openspec_shim(tools, node)

            result["phase"] = "gates"
            runners = [
                ("gates_missing_both", lambda: run_missing_case(
                    "gates_missing_both", True, True, "fail", "fail",
                    node, git, launcher, source_dir, scratch, tools, openspec_dir)),
                ("gates_missing_verify_only", lambda: run_missing_case(
                    "gates_missing_verify_only", True, False, "fail", "pass",
                    node, git, launcher, source_dir, scratch, tools, openspec_dir)),
                ("gates_missing_rules_only", lambda: run_missing_case(
                    "gates_missing_rules_only", False, True, "pass", "fail",
                    node, git, launcher, source_dir, scratch, tools, openspec_dir)),
                ("gates_stale_verify_only", lambda: run_stale_case(
                    "gates_stale_verify_only", RULES_CHECK_ID, VERIFY_CHECK_ID,
                    node, git, launcher, source_dir, scratch, tools, openspec_dir)),
                ("gates_stale_rules_only", lambda: run_stale_case(
                    "gates_stale_rules_only", VERIFY_CHECK_ID, RULES_CHECK_ID,
                    node, git, launcher, source_dir, scratch, tools, openspec_dir)),
                ("gates_control_both_current", lambda: run_stale_case(
                    "gates_control_both_current", "both", None,
                    node, git, launcher, source_dir, scratch, tools, openspec_dir)),
                ("gates_provider_no_qa_write", lambda: run_provider_isolation_case(
                    v2_bin, node, git, launcher, source_dir, scratch, tools, openspec_dir)),
            ]
            first_error = None
            for name, fn in runners:
                LOG.info("gates case start case=%s", name)
                row = result["cases"][name] = {"status": "in_progress"}
                try:
                    row.update(fn())
                    LOG.info("gates case exit case=%s status=pass", name)
                except (smoke.SmokeError, OSError, ValueError, KeyError, TypeError) as error:
                    row.update(status="fail", error=smoke.sanitized_error(error))
                    LOG.error("gates case failed case=%s reason=%s", name, row["error"])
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
                  "user files changed during gates smoke")
