"""Unit tests for scripts/opencode-consumer/smoke.py without OpenCode binaries."""

import contextlib
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import unittest
from unittest import mock
import warnings

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import smoke  # noqa: E402


@contextlib.contextmanager
def managed_tempdir(prefix="aif-smoke-test-"):
    """Remove a temp dir with a short bounded retry for transient Windows locks."""
    path = Path(tempfile.mkdtemp(prefix=prefix)).resolve()
    try:
        yield path
    finally:
        deadline = time.monotonic() + 2.0
        while path.exists():
            try:
                shutil.rmtree(path)
                break
            except PermissionError:
                if time.monotonic() >= deadline:
                    raise
                time.sleep(0.05)


def make_minimal_install_fixture(root):
    v1 = root / "v1.exe"
    v2 = root / "v2.exe"
    v2_zip = root / "opencode-windows-x64.zip"
    v1.write_bytes(b"v1-binary")
    v2.write_bytes(b"v2-binary")
    v2_zip.write_bytes(b"v2-zip")
    factory = root / "ai-factory"
    (factory / "bin").mkdir(parents=True)
    (factory / "node_modules").mkdir()
    launcher = factory / "bin" / "ai-factory.js"
    launcher.write_text("", encoding="utf-8")
    (factory / "package.json").write_text(json.dumps({"version": "2.23.0"}), encoding="utf-8")
    commander_dir = factory / "node_modules" / "commander"
    commander_dir.mkdir(parents=True)
    (commander_dir / "index.js").write_text("export default {};\n", encoding="utf-8")
    pins = json.loads((HERE / "pins.json").read_text(encoding="utf-8"))
    node = smoke.executable("node.exe")
    git = smoke.executable("git.exe")
    env = smoke.isolated_env(root / "preflight", node, git, root)
    archive = root / "aifhub.tar"
    smoke.run(
        "fixture git archive",
        [
            git, "-C", smoke.REPO,
            "-c", "core.attributesFile=NUL",
            "-c", "core.autocrlf=false",
            "-c", "tar.umask=0002",
            "archive", "--format=tar", "-o", archive, pins["aifhub"]["revision"],
        ],
        root, env,
    )
    test_pins = json.loads(json.dumps(pins))
    test_pins["opencode"]["v1"]["exeSha256"] = hashlib.sha256(v1.read_bytes()).hexdigest()
    test_pins["opencode"]["v2"]["exeSha256"] = hashlib.sha256(v2.read_bytes()).hexdigest()
    test_pins["opencode"]["v2"]["releaseZipSha256"] = hashlib.sha256(v2_zip.read_bytes()).hexdigest()
    test_pins["aiFactory"]["launcherSha256"] = hashlib.sha256(launcher.read_bytes()).hexdigest()
    test_pins["aiFactory"]["packageTreeSha256"] = smoke.package_digest(factory)
    test_pins["aiFactory"]["nodeModulesTreeSha256"] = smoke.dependencies_digest(factory / "node_modules")
    test_pins["aifhub"]["gitArchiveTarSha256"] = hashlib.sha256(archive.read_bytes()).hexdigest()
    env_vars = {
        "OPENCODE_V1_EXE": str(v1),
        "OPENCODE_V2_EXE": str(v2),
        "OPENCODE_V2_ZIP": str(v2_zip),
        "AIF_FACTORY_ROOT": str(factory),
    }
    return test_pins, env_vars


class SmokeHelpersTest(unittest.TestCase):
    def test_sanitized_error_hides_raw_non_smoke_message(self):
        # Defect: raw exception messages could leak user paths or secrets into result.json.
        self.assertEqual(smoke.sanitized_error(smoke.SmokeError("safe reason")), "safe reason")
        self.assertEqual(smoke.sanitized_error(PermissionError(13, r"C:\secret\file")), "PermissionError (code 13)")
        self.assertEqual(smoke.sanitized_error(ValueError("raw json payload")), "ValueError")

    def test_fingerprint_summary_tracks_absent_and_modified_entries(self):
        before = {"configuration": {Path("a"): "h1", Path("b"): "absent", Path("c"): "h3"}}
        after = {"configuration": {Path("a"): "h1", Path("b"): "h2", Path("c"): "absent"}}
        summary = smoke.fingerprint_summary(before, after)["configuration"]
        self.assertEqual(summary["checked"], 3)
        self.assertEqual(summary["absentBefore"], 1)
        self.assertEqual(summary["absentAfter"], 1)
        self.assertFalse(summary["unchanged"])

    def test_log_level_validation_writes_result_json_without_traceback(self):
        # Defect: empty/whitespace/invalid LOG_LEVEL crashed outside try: with no result.json.
        with managed_tempdir() as root:
            for raw_level, expect_log_error in (("", False), ("   ", True), ("BOGUS", True)):
                with self.subTest(log_level=raw_level):
                    dest = root / f"case_{abs(hash(raw_level))}"
                    env = dict(os.environ, LOG_LEVEL=raw_level, AIF_SMOKE_RESULTS=str(dest))
                    proc = subprocess.run(
                        [sys.executable, "-B", str(HERE / "smoke.py"), "--case", "install"],
                        env=env, capture_output=True, text=True, check=False,
                    )
                    self.assertEqual(proc.returncode, 1)
                    self.assertNotIn("Traceback", proc.stderr)
                    results = list(dest.glob("run-*/result.json"))
                    self.assertEqual(len(results), 1)
                    payload = json.loads(results[0].read_text(encoding="utf-8"))
                    self.assertEqual(payload["status"], "fail")
                    if expect_log_error:
                        self.assertEqual(payload["error"], "invalid LOG_LEVEL")
                    else:
                        self.assertNotIn("LOG_LEVEL", payload["error"])

    def test_protected_paths_rejects_root_and_dot_opencode_db(self):
        # Defect: OPENCODE_DB=C:\ or . caused raw ValueError inside with_name().
        with managed_tempdir() as root:
            for bad_db in ("C:\\", ".", ".."):
                with self.subTest(opencode_db=bad_db):
                    with mock.patch.dict(os.environ, {"OPENCODE_DB": bad_db}):
                        with self.assertRaisesRegex(smoke.SmokeError, "invalid OPENCODE_DB path"):
                            smoke.protected_paths([], root)
            with mock.patch.dict(os.environ, {"OPENCODE_DB": ":memory:"}):
                groups = smoke.protected_paths([], root)
                self.assertIn("configuration", groups)

    def test_protected_paths_covers_quoted_path_bat_and_scoped_npm(self):
        # Defect: quoted PATH entries, .bat shims, and @scope/opencode* packages were skipped.
        with managed_tempdir() as root:
            quoted_dir = root / "quoted bin"
            quoted_dir.mkdir()
            appdata = root / "roaming"
            scoped_exe = appdata / "npm" / "node_modules" / "@acme" / "opencode-cli" / "bin" / "opencode.exe"
            scoped_exe.parent.mkdir(parents=True)
            scoped_exe.write_bytes(b"exe")
            with mock.patch.dict(os.environ, {"PATH": f'"{quoted_dir}";{os.environ.get("PATH", "")}', "APPDATA": str(appdata)}):
                binaries = smoke.protected_paths([], root)["binary"]
            self.assertIn(quoted_dir / "opencode.exe", binaries)
            self.assertIn(quoted_dir / "opencode.bat", binaries)
            self.assertIn(quoted_dir / "ai-factory.bat", binaries)
            self.assertIn(scoped_exe, binaries)

    def test_verify_runtime_paths_accepts_spaces_and_rejects_duplicates_or_malformed(self):
        # Defect: dict() overwrote duplicate keys and silently dropped single-token lines.
        with managed_tempdir() as root:
            spaced = root / "profile dir"
            env = {
                "HOME": str(spaced / "home"),
                "XDG_CONFIG_HOME": str(spaced / "cfg"),
                "XDG_DATA_HOME": str(spaced / "data"),
                "XDG_CACHE_HOME": str(spaced / "cache"),
                "XDG_STATE_HOME": str(spaced / "state"),
            }
            valid_output = "\r\n".join([
                f"home   {env['HOME']}",
                f"config {env['XDG_CONFIG_HOME']}/opencode",
                f"data   {env['XDG_DATA_HOME']}/opencode",
                f"cache  {env['XDG_CACHE_HOME']}/opencode",
                f"state  {env['XDG_STATE_HOME']}/opencode",
                f"db     {env['XDG_DATA_HOME']}/opencode/opencode.db",
            ]).encode("utf-8")
            with mock.patch.object(smoke, "run", return_value=valid_output):
                parsed = smoke.verify_runtime_paths(root / "opencode.exe", root, env, root, expect_db=True)
            self.assertEqual(parsed["home"], "profile dir/home")
            self.assertEqual(parsed["db"], "profile dir/data/opencode/opencode.db")

            dup_output = (f"home C:\\outside\\evil\r\n" + valid_output.decode("utf-8")).encode("utf-8")
            with mock.patch.object(smoke, "run", return_value=dup_output):
                with self.assertRaisesRegex(smoke.SmokeError, "duplicate home"):
                    smoke.verify_runtime_paths(root / "opencode.exe", root, env, root, expect_db=True)

            bad_line = (b"WARNING\r\n" + valid_output)
            with mock.patch.object(smoke, "run", return_value=bad_line):
                with self.assertRaisesRegex(smoke.SmokeError, "malformed debug paths line"):
                    smoke.verify_runtime_paths(root / "opencode.exe", root, env, root, expect_db=True)

    def test_verify_no_auth_uses_lexists(self):
        # Defect: Path.exists() returns False for broken symlinks at auth locations.
        def fake_lexists(path):
            return str(path).endswith("auth.json")

        with mock.patch.object(smoke.os.path, "lexists", side_effect=fake_lexists) as patched:
            with self.assertRaisesRegex(smoke.SmokeError, "authorization file"):
                smoke.verify_no_auth(Path("C:/sandbox"), {"config": "c", "data": "d", "state": "s"})
        self.assertTrue(patched.called)

    def test_unpack_source_extracts_cleanly_without_deprecation_and_blocks_traversal(self):
        # Defect: extractall() without filter emits DeprecationWarning on Python 3.13+.
        with managed_tempdir() as root:
            buf = io.BytesIO()
            with tarfile.open(fileobj=buf, mode="w") as tf:
                info = tarfile.TarInfo(name="pkg/file.txt")
                info.size = 5
                tf.addfile(info, io.BytesIO(b"hello"))
            archive = root / "ok.tar"
            archive.write_bytes(buf.getvalue())
            with warnings.catch_warnings(record=True) as caught:
                warnings.simplefilter("always")
                smoke.unpack_source(archive, root / "out")
            deprecations = [str(w.message) for w in caught if issubclass(w.category, DeprecationWarning)]
            self.assertEqual(deprecations, [])
            self.assertEqual((root / "out" / "pkg" / "file.txt").read_bytes(), b"hello")

            for bad_name in ("sub\\..\\..\\evil.txt", "a/../../evil.txt", "/abs.txt"):
                with self.subTest(member=bad_name):
                    bad_buf = io.BytesIO()
                    with tarfile.open(fileobj=bad_buf, mode="w") as tf:
                        info = tarfile.TarInfo(name=bad_name)
                        info.size = 1
                        tf.addfile(info, io.BytesIO(b"x"))
                    bad_archive = root / "bad.tar"
                    bad_archive.write_bytes(bad_buf.getvalue())
                    with self.assertRaisesRegex(smoke.SmokeError, "unsafe AIFHub archive member"):
                        smoke.unpack_source(bad_archive, root / f"bad_{abs(hash(bad_name))}")

    def test_package_digest_matches_independent_hash_and_rejects_root_node_modules_junction(self):
        # Defect: root node_modules was removed before checking FILE_ATTRIBUTE_REPARSE_POINT.
        with managed_tempdir() as root:
            pkg = root / "pkg"
            pkg.mkdir()
            (pkg / "a.txt").write_bytes(b"ok")
            file_sha = hashlib.sha256(b"ok").hexdigest()
            expected = hashlib.sha256(f"{file_sha}  a.txt\n".encode("utf-8")).hexdigest()
            self.assertEqual(smoke.package_digest(pkg), expected)

            if sys.platform == "win32":
                ext = root / "ext"
                ext.mkdir()
                nm = pkg / "node_modules"
                subprocess.run(
                    [os.environ["ComSpec"], "/c", "mklink", "/J", str(nm), str(ext)],
                    check=True, capture_output=True,
                )
                try:
                    with self.assertRaisesRegex(smoke.SmokeError, "reparse point"):
                        smoke.package_digest(pkg)
                finally:
                    os.rmdir(nm)

    def test_dependencies_digest_verifies_tree_and_rejects_reparse_point(self):
        with managed_tempdir() as root:
            nm = root / "node_modules"
            dep = nm / "commander"
            dep.mkdir(parents=True)
            (dep / "index.js").write_bytes(b"module.exports = {};")
            file_sha = hashlib.sha256(b"module.exports = {};").hexdigest()
            expected = hashlib.sha256(f"{file_sha}  commander/index.js\n".encode("utf-8")).hexdigest()
            self.assertEqual(smoke.dependencies_digest(nm), expected)

            with self.assertRaisesRegex(smoke.SmokeError, "node_modules directory missing"):
                smoke.dependencies_digest(root / "missing")

            if sys.platform == "win32":
                ext = root / "ext"
                ext.mkdir()
                link = nm / "evil-link"
                subprocess.run(
                    [os.environ["ComSpec"], "/c", "mklink", "/J", str(link), str(ext)],
                    check=True, capture_output=True,
                )
                try:
                    with self.assertRaisesRegex(smoke.SmokeError, "reparse point"):
                        smoke.dependencies_digest(nm)
                finally:
                    os.rmdir(link)

    def test_install_rejects_tampered_node_modules_dependency(self):
        with managed_tempdir() as root:
            test_pins, env_vars = make_minimal_install_fixture(root)
            dep_file = Path(env_vars["AIF_FACTORY_ROOT"]) / "node_modules" / "commander" / "index.js"
            dep_file.write_text("export default { compromised: true };\n", encoding="utf-8")
            res = {"phase": "preflight", "sha256": {}, "cases": {}}
            with mock.patch.dict(os.environ, env_vars):
                with self.assertRaisesRegex(smoke.SmokeError, "AI Factory dependencies: SHA-256 mismatch"):
                    smoke.install(test_pins, res, root)
            self.assertEqual(res["cases"], {})

    @unittest.skipUnless(sys.platform == "win32", "Windows Job Object test")
    def test_run_enforces_stdout_cap_timeout_and_orphan_cleanup(self):
        # Defect: stdout cap was checked only after exit, allowing unbounded temp file growth.
        with managed_tempdir() as root:
            node = smoke.executable("node.exe")
            git = smoke.executable("git.exe")
            env = smoke.isolated_env(root / "profile", node, git, root)

            t0 = time.monotonic()
            with self.assertRaisesRegex(smoke.SmokeError, "exceeds capture limit"):
                smoke.run(
                    "big-stdout",
                    [node, "-e", "process.stdout.write(Buffer.alloc(2*1024*1024, 65), () => setTimeout(() => {}, 10000));"],
                    root, env, timeout=15,
                )
            self.assertLess(time.monotonic() - t0, 3.0)

            orphan_js = (
                "const cp=require('child_process');"
                "const p=cp.spawn(process.execPath,['-e','setInterval(()=>{},1000)'],"
                "{detached:true,stdio:['ignore','inherit','ignore']});"
                "p.unref();console.log(p.pid);"
            )
            t1 = time.monotonic()
            out = smoke.run("orphan", [node, "-e", orphan_js], root, env, timeout=10)
            self.assertLess(time.monotonic() - t1, 5.0)
            bg_pid = int(out.decode("utf-8").strip())
            chk = subprocess.run(["tasklist", "/FI", f"PID eq {bg_pid}", "/NH"], capture_output=True, text=True, check=True)
            self.assertNotIn(str(bg_pid), chk.stdout)

            t2 = time.monotonic()
            with self.assertRaisesRegex(smoke.SmokeError, "timed out"):
                smoke.run("timeout", [node, "-e", "setTimeout(()=>{}, 10000)"], root, env, timeout=0.4)
            self.assertLess(time.monotonic() - t2, 3.0)

    def test_install_case_validates_extension_list_and_opencode_json(self):
        # Defect: extension list stdout was discarded and opencode.json was not parsed as JSON.
        cases = (
            ("bad_list", b"no extensions\n", '{"mcp":{"aifhub":{"type":"local","command":["ai-factory","aifhub-mcp"]}}}', "extension list"),
            ("bad_json", b"aifhub-extension 1.8.3\n", "not json", None),
            ("missing_mcp", b"aifhub-extension 1.8.3\n", '{"mcp":{}}', "mcp.aifhub"),
            ("valid", b"aifhub-extension 1.8.3\n", '{"mcp":{"aifhub":{"type":"local","command":["ai-factory","aifhub-mcp"]}}}', None),
        )
        pins = {
            "opencode": {"v1": {"version": "1.19.6"}},
            "aiFactory": {"version": "2.23.0"},
            "aifhub": {"version": "1.8.3"},
        }
        node = smoke.executable("node.exe")
        git = smoke.executable("git.exe")
        for label, list_out, oc_config, expected_error in cases:
            with self.subTest(case=label):
                with managed_tempdir() as root:
                    bin_dir = root / "tools" / "v1"
                    bin_dir.mkdir(parents=True)
                    binary = bin_dir / "opencode.exe"
                    binary.write_bytes(b"exe")
                    source = root / "source"
                    source.mkdir()
                    (source / "extension.json").write_text('{"version":"1.8.3"}', encoding="utf-8")

                    def fake_run(step, argv, cwd, env, timeout=90):
                        if step == "opencode version":
                            return b"opencode v1.19.6\n"
                        if step == "git project root":
                            return str(cwd).encode("utf-8")
                        if step == "opencode debug paths":
                            return "\n".join([
                                f"home {env['HOME']}",
                                f"config {env['XDG_CONFIG_HOME']}/opencode",
                                f"data {env['XDG_DATA_HOME']}/opencode",
                                f"cache {env['XDG_CACHE_HOME']}/opencode",
                                f"state {env['XDG_STATE_HOME']}/opencode",
                            ]).encode("utf-8")
                        if step == "ai-factory extension add":
                            (cwd / ".ai-factory.json").write_text(
                                json.dumps({"version": "2.23.0", "extensions": [{"name": "aifhub-extension", "version": "1.8.3"}]}),
                                encoding="utf-8",
                            )
                            manifest = cwd / ".ai-factory/extensions/aifhub-extension/extension.json"
                            manifest.parent.mkdir(parents=True)
                            manifest.write_bytes((source / "extension.json").read_bytes())
                            (cwd / "opencode.json").write_text(oc_config, encoding="utf-8")
                        if step == "ai-factory extension list":
                            return list_out
                        return b""

                    row = {}
                    with mock.patch.object(smoke, "run", side_effect=fake_run):
                        if label == "valid":
                            smoke.install_case("v1", binary, node, git, root / "launcher", source, root, root / "tools", pins, row)
                            self.assertEqual(row["status"], "pass")
                        elif label == "bad_json":
                            with self.assertRaises(ValueError):
                                smoke.install_case("v1", binary, node, git, root / "launcher", source, root, root / "tools", pins, row)
                        else:
                            with self.assertRaisesRegex(smoke.SmokeError, expected_error):
                                smoke.install_case("v1", binary, node, git, root / "launcher", source, root, root / "tools", pins, row)

    def test_install_runs_v2_after_v1_failure_and_sets_cleanup_phase(self):
        # Defect: v1 failure skipped v2, and post-install failure kept phase="install".
        with managed_tempdir() as root:
            test_pins, env_vars = make_minimal_install_fixture(root)
            orig_run = smoke.run
            seen = []

            def fake_case(name, *args, **kwargs):
                seen.append(name)
                row = args[-1]
                if name == "v1":
                    raise smoke.SmokeError("simulated v1 failure")
                row["status"] = "pass"

            def fake_run(label, *args, **kwargs):
                if label == "ai-factory shim version":
                    return b"2.23.0\n"
                return orig_run(label, *args, **kwargs)

            res = {"phase": "preflight", "sha256": {}, "cases": {}}
            with mock.patch.dict(os.environ, env_vars), \
                 mock.patch.object(smoke, "install_case", side_effect=fake_case), \
                 mock.patch.object(smoke, "run", side_effect=fake_run):
                with self.assertRaisesRegex(smoke.SmokeError, "simulated v1 failure"):
                    smoke.install(test_pins, res, root)
            self.assertEqual(seen, ["v1", "v2"])
            self.assertEqual(res["cases"]["v1"]["status"], "fail")
            self.assertEqual(res["cases"]["v1"]["error"], "simulated v1 failure")
            self.assertEqual(res["cases"]["v2"]["status"], "pass")

            snap_calls = {"count": 0}

            def changed_snap(*args, **kwargs):
                snap_calls["count"] += 1
                return {"binary": {"file": "before" if snap_calls["count"] == 1 else "after"}}

            res_cleanup = {"phase": "preflight", "sha256": {}, "cases": {}}
            with mock.patch.dict(os.environ, env_vars), \
                 mock.patch.object(smoke, "install_case", side_effect=lambda *a, **kw: a[-1].update(status="pass")), \
                 mock.patch.object(smoke, "run", side_effect=fake_run), \
                 mock.patch.object(smoke, "snapshot", side_effect=changed_snap):
                with self.assertRaisesRegex(smoke.SmokeError, "user files changed"):
                    smoke.install(test_pins, res_cleanup, root)
            self.assertEqual(res_cleanup["phase"], "cleanup")

    def test_install_snapshot_error_does_not_mask_primary_error(self):
        # Defect: post-run snapshot PermissionError replaced the real primary SmokeError.
        with managed_tempdir() as root:
            test_pins, env_vars = make_minimal_install_fixture(root)
            test_pins["opencode"]["v1"]["exeSha256"] = "0" * 64
            orig_snapshot = smoke.snapshot
            calls = {"count": 0}

            def flaky_snapshot(*args, **kwargs):
                calls["count"] += 1
                if calls["count"] == 2:
                    raise PermissionError(13, r"C:\locked\opencode.db")
                return orig_snapshot(*args, **kwargs)

            res = {"phase": "preflight", "sha256": {}, "cases": {}}
            with mock.patch.dict(os.environ, env_vars), \
                 mock.patch.object(smoke, "snapshot", side_effect=flaky_snapshot):
                with self.assertRaisesRegex(smoke.SmokeError, "SHA-256 mismatch"):
                    smoke.install(test_pins, res, root)
            self.assertEqual(res["userFilesError"], "PermissionError (code 13)")


if __name__ == "__main__":
    unittest.main()
