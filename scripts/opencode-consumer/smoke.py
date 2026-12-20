"""Reproduce the installed Windows x64 consumers from AIFHub #208."""

import argparse
from contextlib import contextmanager
import ctypes
from ctypes import wintypes
import hashlib
import hmac
import json
import logging
import os
from pathlib import Path
import re
import secrets
import shutil
import stat
import subprocess
import sys
import sysconfig
import tarfile
import tempfile
import time


HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
PIN_FILE = HERE / "pins.json"
LAUNCHER = Path("bin/ai-factory.js")
MAX_COMMAND_OUTPUT = 1024 * 1024
LOG_LEVELS = frozenset({"CRITICAL", "ERROR", "WARNING", "WARN", "INFO", "DEBUG"})
LOG = logging.getLogger("opencode-consumer")

# The gate waits on stdin until its process has joined the job. The real
# command and its descendants inherit the job, including on early CLI exit.
PROCESS_GATE = (
    "import json, subprocess, sys\n"
    "args = json.loads(sys.stdin.buffer.readline())\n"
    "sys.exit(subprocess.call(args, stdin=subprocess.DEVNULL))"
)


class SmokeError(Exception):
    pass


def require(condition, reason):
    if not condition:
        raise SmokeError(reason)


def sanitized_error(error):
    if isinstance(error, SmokeError):
        return str(error)
    # Exception messages can carry user paths, child output or JSON input.
    code = getattr(error, "winerror", None) or getattr(error, "errno", None)
    return f"{type(error).__name__} (code {code})" if code else type(error).__name__


def json_file(path):
    return json.loads(path.read_bytes())


def fingerprint(path, digest=None):
    digest = hashlib.sha256() if digest is None else digest
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def check_digest(label, actual, expected):
    require(isinstance(expected, str) and re.fullmatch(r"[a-f0-9]{64}", expected),
            f"{label}: missing or invalid SHA-256 pin")
    require(actual == expected, f"{label}: SHA-256 mismatch")
    LOG.debug("pin verified artifact=%s sha256=%s", label, actual)
    return actual


def required_path(variable, directory=False, default=None):
    value = os.environ.get(variable) or default
    require(value, f"missing input {variable}")
    path = Path(value).resolve()
    require(path.is_dir() if directory else path.is_file(), f"missing input {variable}")
    return path


def executable(name):
    found = shutil.which(name)
    require(found, f"missing {name} on PATH")
    return Path(found).resolve(strict=True)


def isolated_env(root, node, git, tools, opencode_bin=None):
    # Never inherit PATH, provider keys, proxy settings, Git config overrides
    # or runtime configuration/authorization overrides from the operator.
    env = {key: os.environ[key] for key in ("SystemRoot", "WINDIR", "ComSpec")
           if key in os.environ}
    home = root / "home"
    folders = {
        "HOME": home, "USERPROFILE": home, "OPENCODE_TEST_HOME": home,
        "APPDATA": root / "roaming", "LOCALAPPDATA": root / "local",
        "PROGRAMDATA": root / "programdata", "ALLUSERSPROFILE": root / "programdata",
        "XDG_CONFIG_HOME": root / "config", "XDG_DATA_HOME": root / "data",
        "XDG_CACHE_HOME": root / "cache", "XDG_STATE_HOME": root / "state",
        "XDG_RUNTIME_DIR": root / "runtime", "TMP": root / "tmp",
        "TEMP": root / "tmp", "TMPDIR": root / "tmp",
        "NPM_CONFIG_CACHE": root / "npm-cache",
    }
    for key, path in folders.items():
        path.mkdir(parents=True, exist_ok=True)
        env[key] = str(path)
    system32 = Path(env["SystemRoot"]) / "System32"
    tool_dirs = (tools,) if opencode_bin is None else (opencode_bin, tools)
    env.update(
        PATH=os.pathsep.join(map(str, (*tool_dirs, node.parent, git.parent, system32))),
        PATHEXT=".COM;.EXE;.BAT;.CMD",
        HOMEDRIVE=home.drive, HOMEPATH=str(home)[len(home.drive):],
        CI="1", NO_COLOR="1", DO_NOT_TRACK="1",
        GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull,
        GIT_TERMINAL_PROMPT="0", GIT_ATTR_NOSYSTEM="1",
        NPM_CONFIG_OFFLINE="true", NPM_CONFIG_IGNORE_SCRIPTS="true",
        OPENCODE_DISABLE_AUTOUPDATE="1", OPENCODE_DISABLE_AUTO_INSTALL="1",
        OPENCODE_DISABLE_DEFAULT_PLUGINS="1", OPENCODE_DISABLE_LSP_DOWNLOAD="1",
        OPENCODE_DISABLE_MODELS_FETCH="1", OPENCODE_DISABLE_SHARE="1",
        OPENCODE_AUTO_SHARE="0",
        OPENCODE_CONFIG_CONTENT=json.dumps({"share": "disabled", "autoupdate": False}),
    )
    return env


@contextmanager
def process_job():
    class BasicLimits(ctypes.Structure):
        _fields_ = [
            ("process_time", ctypes.c_longlong),
            ("job_time", ctypes.c_longlong),
            ("flags", wintypes.DWORD),
            ("min_working_set", ctypes.c_size_t),
            ("max_working_set", ctypes.c_size_t),
            ("active_process_limit", wintypes.DWORD),
            ("affinity", ctypes.c_size_t),
            ("priority", wintypes.DWORD),
            ("scheduling", wintypes.DWORD),
        ]

    class ExtendedLimits(ctypes.Structure):
        _fields_ = [
            ("basic", BasicLimits),
            ("io_counters", ctypes.c_ulonglong * 6),
            ("memory_limits_and_peaks", ctypes.c_size_t * 4),
        ]

    class Accounting(ctypes.Structure):
        _fields_ = [
            ("times", ctypes.c_longlong * 4),
            ("faults", wintypes.DWORD),
            ("total", wintypes.DWORD),
            ("active", wintypes.DWORD),
            ("terminated", wintypes.DWORD),
        ]

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateJobObjectW.argtypes = (wintypes.LPVOID, wintypes.LPCWSTR)
    kernel.CreateJobObjectW.restype = wintypes.HANDLE
    kernel.AssignProcessToJobObject.argtypes = (wintypes.HANDLE, wintypes.HANDLE)
    kernel.TerminateJobObject.argtypes = (wintypes.HANDLE, wintypes.UINT)
    kernel.SetInformationJobObject.argtypes = (
        wintypes.HANDLE, ctypes.c_int, wintypes.LPVOID, wintypes.DWORD,
    )
    kernel.QueryInformationJobObject.argtypes = (
        wintypes.HANDLE, ctypes.c_int, wintypes.LPVOID, wintypes.DWORD,
        ctypes.POINTER(wintypes.DWORD),
    )
    kernel.CloseHandle.argtypes = (wintypes.HANDLE,)
    job = kernel.CreateJobObjectW(None, None)
    if not job:
        raise ctypes.WinError(ctypes.get_last_error())
    assigned = False

    def assign(process):
        nonlocal assigned
        # The gate cannot start the real command until the parent writes its argv.
        kernel.OpenProcess.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
        kernel.OpenProcess.restype = wintypes.HANDLE
        handle = kernel.OpenProcess(0x0001 | 0x0100, False, process.pid)
        if not handle:
            raise ctypes.WinError(ctypes.get_last_error())
        try:
            if not kernel.AssignProcessToJobObject(job, handle):
                raise ctypes.WinError(ctypes.get_last_error())
            assigned = True
        finally:
            kernel.CloseHandle(handle)

    try:
        limits = ExtendedLimits()
        limits.basic.flags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        if not kernel.SetInformationJobObject(job, 9, ctypes.byref(limits), ctypes.sizeof(limits)):
            raise ctypes.WinError(ctypes.get_last_error())
        yield assign
    finally:
        try:
            if assigned:
                if not kernel.TerminateJobObject(job, 1):
                    raise ctypes.WinError(ctypes.get_last_error())
                info = Accounting()
                deadline = time.monotonic() + 5
                while True:
                    if not kernel.QueryInformationJobObject(
                        job, 1, ctypes.byref(info), ctypes.sizeof(info), None
                    ):
                        raise ctypes.WinError(ctypes.get_last_error())
                    if info.active == 0:
                        LOG.debug("process job closed active_processes=0")
                        break
                    require(time.monotonic() < deadline, "child process cleanup timed out")
                    time.sleep(0.05)
        finally:
            kernel.CloseHandle(job)


def run(label, argv, cwd, env, timeout=90):
    LOG.debug("command start step=%s timeout_seconds=%s", label, timeout)
    proc = None
    # A descendant can outlive the command and keep an inherited pipe open.
    # Wait for the command first, close the whole job, then read the output.
    with tempfile.TemporaryFile(dir=env["TMP"]) as output:
        try:
            with process_job() as assign:
                proc = subprocess.Popen(
                    [sys.executable, "-I", "-S", "-c", PROCESS_GATE],
                    cwd=cwd, env=env, stdin=subprocess.PIPE, stdout=output,
                    stderr=subprocess.DEVNULL, creationflags=subprocess.CREATE_NO_WINDOW,
                )
                assign(proc)
                payload = (json.dumps(list(map(str, argv))) + "\n").encode("ascii")
                proc.stdin.write(payload)
                proc.stdin.close()
                deadline = time.monotonic() + timeout
                while proc.poll() is None:
                    if os.fstat(output.fileno()).st_size > MAX_COMMAND_OUTPUT:
                        LOG.error("[FIX] command stdout exceeded cap step=%s limit_bytes=%d",
                                  label, MAX_COMMAND_OUTPUT)
                        raise SmokeError(f"{label}: command output exceeds capture limit")
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        LOG.error("[FIX] command timed out step=%s timeout_seconds=%s", label, timeout)
                        raise SmokeError(f"{label}: command timed out")
                    try:
                        proc.wait(timeout=min(0.05, remaining))
                    except subprocess.TimeoutExpired:
                        pass
                require(proc.returncode == 0, f"{label}: command exit {proc.returncode}")
        finally:
            if proc is not None:
                if proc.poll() is None:
                    proc.kill()
                    proc.wait(timeout=5)
                if proc.stdin and not proc.stdin.closed:
                    try:
                        proc.stdin.close()
                    except OSError:
                        pass
        output.seek(0)
        stdout = output.read(MAX_COMMAND_OUTPUT + 1)
        require(len(stdout) <= MAX_COMMAND_OUTPUT, f"{label}: command output exceeds capture limit")
    LOG.debug("command exit step=%s code=0 output_bytes=%d", label, len(stdout))
    return stdout


def raise_walk_error(error):
    raise error


def package_digest(root):
    rows = []
    for directory, children, names in os.walk(root, onerror=raise_walk_error):
        base = Path(directory)
        if base == root and "node_modules" in children:
            attributes = (base / "node_modules").lstat().st_file_attributes
            if attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
                LOG.error("[FIX] rejected root node_modules reparse point")
                raise SmokeError("AI Factory package contains a reparse point")
            children.remove("node_modules")
        for name in children + names:
            path = base / name
            attributes = path.lstat().st_file_attributes
            require(not attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT,
                    "AI Factory package contains a reparse point")
        for name in names:
            path = base / name
            rows.append((path.relative_to(root).as_posix(), fingerprint(path)))
    listing = "".join(f"{digest}  {name}\n" for name, digest in sorted(rows))
    return hashlib.sha256(listing.encode("utf-8")).hexdigest()


def dependencies_digest(node_modules_root):
    require(node_modules_root.is_dir(), "AI Factory node_modules directory missing")
    attributes = node_modules_root.lstat().st_file_attributes
    require(not attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT,
            "AI Factory dependencies contain a reparse point")
    rows = []
    for directory, children, names in os.walk(node_modules_root, onerror=raise_walk_error):
        base = Path(directory)
        for name in children + names:
            path = base / name
            attributes = path.lstat().st_file_attributes
            require(not attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT,
                    "AI Factory dependencies contain a reparse point")
        for name in names:
            path = base / name
            rows.append((path.relative_to(node_modules_root).as_posix(), fingerprint(path)))
    listing = "".join(f"{digest}  {name}\n" for name, digest in sorted(rows))
    return hashlib.sha256(listing.encode("utf-8")).hexdigest()


def reject_reparse_points(directory, names):
    for name in names:
        attributes = (Path(directory) / name).lstat().st_file_attributes
        require(not attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT,
                "AI Factory installation contains a reparse point")
    return ()


def unpack_source(archive, target):
    target.mkdir()
    with tarfile.open(archive, "r:") as source:
        members = source.getmembers()
        for member in members:
            path = (target / member.name).resolve()
            require((member.isfile() or member.isdir()) and path.is_relative_to(target),
                    "unsafe AIFHub archive member")
        extract_kwargs = {"filter": "data"} if hasattr(tarfile, "data_filter") else {}
        LOG.debug("[FIX] unpacking archive members=%d filter=%s",
                  len(members), extract_kwargs.get("filter", "legacy"))
        source.extractall(target, members=members, **extract_kwargs)


def protected_paths(inputs, factory):
    homes = {Path(os.environ[key]) for key in ("HOME", "USERPROFILE", "OPENCODE_TEST_HOME")
             if os.environ.get(key)} | {Path.home()}
    config = {home / suffix for home in homes for suffix in (".config/opencode", ".opencode")}
    data = {home / ".local/share/opencode" for home in homes}
    state = {home / ".local/state/opencode" for home in homes}
    cache = {home / ".cache/opencode" for home in homes}
    for variable, targets in (("XDG_CONFIG_HOME", config), ("XDG_DATA_HOME", data),
                              ("XDG_STATE_HOME", state), ("XDG_CACHE_HOME", cache),
                              ("APPDATA", config), ("LOCALAPPDATA", data)):
        if os.environ.get(variable):
            targets.add(Path(os.environ[variable]) / "opencode")
    if os.environ.get("OPENCODE_CONFIG_DIR"):
        config.add(Path(os.environ["OPENCODE_CONFIG_DIR"]))
    directories = set()
    for part in os.get_exec_path():
        cleaned = part.strip('"')
        if cleaned and Path(cleaned).is_absolute():
            directories.add(Path(cleaned))
    directories.update(home / suffix for home in homes for suffix in (".opencode/bin", ".local/bin"))
    directories.update(root / "bin" for root in cache | data)
    executables = {root / name for root in directories for name in
                   ("opencode", "opencode.exe", "opencode.cmd", "opencode.bat", "opencode.ps1",
                    "ai-factory", "ai-factory.exe", "ai-factory.cmd", "ai-factory.bat", "ai-factory.ps1")}
    if os.environ.get("LOCALAPPDATA"):
        desktop = Path(os.environ["LOCALAPPDATA"]) / "opencode"
        executables.update(desktop / name for name in ("opencode-cli.exe", "OpenCode.exe"))
    if os.environ.get("APPDATA"):
        npm = Path(os.environ["APPDATA"]) / "npm"
        for pattern in ("opencode*/node_modules/*/bin/opencode.exe",
                        "opencode*/bin/opencode*",
                        "@*/opencode*/node_modules/*/bin/opencode.exe",
                        "@*/opencode*/bin/opencode*"):
            executables.update((npm / "node_modules").glob(pattern))
    roots = config | data | state | {REPO, REPO / ".opencode", *homes}
    runtime = {root / name for root in roots for name in (
        "cli.json", "opencode.json", "opencode.jsonc", "config.json", "tui.json",
        "provider.json", "providers.json", "mcp.json", ".mcp.json",
        "auth.json", "mcp-auth.json", "provider-auth.json", ".env",
    )}
    runtime.update(Path(os.environ[key]) for key in ("OPENCODE_CONFIG", "OPENCODE_TUI_CONFIG")
                   if os.environ.get(key))
    # V2 can migrate legacy auth.json into the session database.
    databases = {root / "opencode.db" for root in data}
    if os.environ.get("OPENCODE_DB") and os.environ["OPENCODE_DB"] != ":memory:":
        override = Path(os.environ["OPENCODE_DB"])
        if override.name in ("", ".", ".."):
            LOG.error("[FIX] rejected invalid OPENCODE_DB override")
            raise SmokeError("invalid OPENCODE_DB path")
        databases.update(root / override for root in data)
    runtime.update(databases)
    runtime.update(path.with_name(path.name + suffix) for path in databases
                   for suffix in ("-wal", "-shm", "-journal"))
    return {"binary": executables | set(inputs) | {factory / LAUNCHER},
            "configuration": runtime}


def snapshot(groups, key):
    captured = {}
    for group, paths in groups.items():
        captured[group] = {}
        for path in paths:
            try:
                if not stat.S_ISREG(path.stat().st_mode):
                    captured[group][path] = "present_non_file"
                    continue
                captured[group][path] = fingerprint(path, hmac.new(key, digestmod="sha256"))
            except FileNotFoundError:
                captured[group][path] = "absent"
    return captured


def fingerprint_summary(before, after):
    summary = {}
    for name, old in before.items():
        new = after[name]
        paths = old.keys() | new.keys()
        summary[name] = {
            "checked": len(paths),
            "absentBefore": sum(old.get(path, "absent") == "absent" for path in paths),
            "absentAfter": sum(new.get(path, "absent") == "absent" for path in paths),
            "unchanged": all(old.get(path, "absent") == new.get(path, "absent") for path in paths),
        }
    return summary


def verify_runtime_paths(binary, project, env, root, *, expect_db):
    report = run("opencode debug paths", [binary, "debug", "paths"], project, env)
    # The pinned releases print one name and path per line. Keep paths with
    # spaces intact and report only their relative positions in the sandbox.
    rows = {}
    for raw in report.decode("utf-8").splitlines():
        if not raw.strip():
            continue
        parts = raw.split(maxsplit=1)
        if len(parts) != 2:
            LOG.error("[FIX] malformed debug paths line")
            raise SmokeError("OpenCode returned a malformed debug paths line")
        key, value = parts
        if key in rows:
            LOG.error("[FIX] duplicate debug paths key=%s", key)
            raise SmokeError(f"OpenCode returned a duplicate {key} path")
        rows[key] = value
    LOG.debug("[FIX] parsed debug paths keys=%d", len(rows))
    expected = {"home": Path(env["HOME"])}
    for name in ("config", "data", "cache", "state"):
        expected[name] = Path(env[f"XDG_{name.upper()}_HOME"]) / "opencode"
    if expect_db:
        expected["db"] = expected["data"] / "opencode.db"
    for name, path in expected.items():
        actual = Path(rows.get(name, ""))
        require(actual.is_absolute() and actual.resolve() == path.resolve(),
                f"OpenCode selected an unexpected {name} path")
    paths = {}
    for name, value in rows.items():
        actual = Path(value)
        require(actual.is_absolute() and actual.resolve().is_relative_to(root),
                "OpenCode reported a path outside the test profile")
        paths[name] = actual.resolve().relative_to(root).as_posix()
    return paths


def verify_no_auth(case, paths):
    for key in ("config", "data", "state"):
        for filename in ("auth.json", "mcp-auth.json", "provider-auth.json"):
            require(not os.path.lexists(case / paths[key] / filename),
                    "authorization file found in the OpenCode test profile")


def install_case(name, binary, node, git, launcher, source, root, tools, pins, row):
    LOG.info("scenario start case=%s", name)
    case = root / name
    project = case / "project"
    project.mkdir(parents=True)
    env = isolated_env(case / "profile", node, git, tools, binary.parent)
    found = shutil.which("opencode.exe", path=env["PATH"])
    require(found is not None and Path(found).resolve() == binary,
            "OpenCode on the test PATH does not match the pinned executable")
    version = run("opencode version", [binary, "--version"], project, env)
    version = version.decode("utf-8").strip().removeprefix("opencode v")
    require(version == pins["opencode"][name]["version"], "OpenCode version mismatch")
    run("git init", [git, "init", "--quiet", "--template="], project, env)
    git_root = run("git project root", [git, "rev-parse", "--show-toplevel"], project, env)
    require(Path(git_root.decode("utf-8").rstrip("\r\n")).resolve() == project,
            "fixture is not a standalone Git project")
    before_install = verify_runtime_paths(binary, project, env, case, expect_db=name == "v2")
    verify_no_auth(case, before_install)
    row.update(version=version, projectRoot=project.relative_to(root).as_posix())

    run("ai-factory init", [node, launcher, "init", "--agents", "opencode",
                            "--no-symlinks", "--config"], project, env)
    run("ai-factory extension add", [node, launcher, "extension", "add", source], project, env)
    listing = run("ai-factory extension list", [node, launcher, "extension", "list"], project, env)
    require("aifhub-extension" in listing.decode("utf-8"),
            "AIFHub missing from ai-factory extension list output")
    LOG.debug("[FIX] extension list confirmed aifhub-extension case=%s", name)
    registration = json_file(project / ".ai-factory.json")
    manifest_path = project / ".ai-factory/extensions/aifhub-extension/extension.json"
    manifest = json_file(manifest_path)
    entries = [entry for entry in registration["extensions"] if entry["name"] == "aifhub-extension"]
    require(registration["version"] == pins["aiFactory"]["version"]
            and len(entries) == 1 and entries[0]["version"] == manifest["version"]
            == pins["aifhub"]["version"], "installed version or registration mismatch")
    require(manifest_path.read_bytes() == (source / "extension.json").read_bytes(),
            "installed manifest differs from the verified AIFHub archive")
    opencode_config_path = project / "opencode.json"
    require(opencode_config_path.is_file(), "OpenCode config missing after install")
    opencode_config = json_file(opencode_config_path)
    require(isinstance(opencode_config, dict)
            and isinstance(opencode_config.get("mcp"), dict)
            and isinstance(opencode_config["mcp"].get("aifhub"), dict)
            and isinstance(opencode_config["mcp"]["aifhub"].get("command"), list),
            "OpenCode config missing valid mcp.aifhub entry")
    LOG.debug("[FIX] verified opencode.json mcp.aifhub case=%s", name)
    paths = verify_runtime_paths(binary, project, env, case, expect_db=name == "v2")
    require(paths == before_install, "OpenCode paths changed during install")
    verify_no_auth(case, paths)
    row.update(status="pass", runtimePaths=paths, authFilesAbsent=True,
               factoryVersion=registration["version"],
               extensionVersion=manifest["version"])
    LOG.info("scenario exit case=%s status=pass", name)


def install(pins, result, destination):
    result["phase"] = "validate_inputs"
    v1 = required_path("OPENCODE_V1_EXE")
    v2 = required_path("OPENCODE_V2_EXE")
    v2_zip = required_path("OPENCODE_V2_ZIP", default=v2.with_name("opencode-windows-x64.zip"))
    factory = required_path("AIF_FACTORY_ROOT", directory=True)
    require((factory / "node_modules").is_dir(), "missing AI Factory npm dependencies")
    node, git = executable("node.exe"), executable("git.exe")
    key = secrets.token_bytes(32)
    inputs = (v1, v2, v2_zip)
    before = snapshot(protected_paths(inputs, factory), key)
    scratch = None
    temp_parent = Path(tempfile.gettempdir()).resolve()
    if temp_parent.is_relative_to(REPO):
        temp_parent = destination
    try:
        with tempfile.TemporaryDirectory(prefix="aif-oc-", dir=temp_parent) as work:
            scratch = Path(work).resolve()
            tools = scratch / "tools"
            tools.mkdir()
            hashes = result["sha256"]
            binaries = {}
            for name, original in (("v1", v1), ("v2", v2)):
                binary = tools / name / "opencode.exe"
                binary.parent.mkdir()
                shutil.copyfile(original, binary)
                hashes[name + "Exe"] = check_digest(
                    name + " EXE", fingerprint(binary), pins["opencode"][name]["exeSha256"])
                binaries[name] = binary
            hashes["v2ReleaseZip"] = check_digest(
                "V2 release ZIP", fingerprint(v2_zip), pins["opencode"]["v2"]["releaseZipSha256"])
            hashes["factoryLauncher"] = check_digest(
                "AI Factory launcher", fingerprint(factory / LAUNCHER),
                pins["aiFactory"]["launcherSha256"])
            hashes["factoryPackage"] = check_digest(
                "AI Factory package", package_digest(factory), pins["aiFactory"]["packageTreeSha256"])
            hashes["factoryDependencies"] = check_digest(
                "AI Factory dependencies", dependencies_digest(factory / "node_modules"),
                pins["aiFactory"]["nodeModulesTreeSha256"])
            require(json_file(factory / "package.json")["version"] == pins["aiFactory"]["version"],
                    "AI Factory package version mismatch")

            env = isolated_env(scratch / "preflight", node, git, tools)
            archive = scratch / "aifhub.tar"
            revision = pins["aifhub"]["revision"]
            require(isinstance(revision, str) and re.fullmatch(r"[a-f0-9]{40}", revision),
                    "invalid AIFHub source revision pin")
            run("git archive AIFHub", [git, "-C", REPO, "-c", "core.attributesFile=NUL",
                                      "-c", "core.autocrlf=false", "-c", "tar.umask=0002",
                                      "archive", "--format=tar", "-o", archive, revision], scratch, env)
            hashes["extensionArchive"] = check_digest(
                "AIFHub archive", fingerprint(archive), pins["aifhub"]["gitArchiveTarSha256"])
            source = scratch / "source"
            unpack_source(archive, source)
            require(json_file(source / "extension.json")["version"] == pins["aifhub"]["version"],
                    "AIFHub archive version mismatch")
            result["extensionRevision"] = revision

            staged_factory = tools / "ai-factory"
            shutil.copytree(factory, staged_factory, symlinks=True, ignore=reject_reparse_points)
            check_digest("staged AI Factory package", package_digest(staged_factory),
                         pins["aiFactory"]["packageTreeSha256"])
            check_digest("staged AI Factory dependencies", dependencies_digest(staged_factory / "node_modules"),
                         pins["aiFactory"]["nodeModulesTreeSha256"])
            (tools / "ai-factory.cmd").write_text(
                '@"node.exe" "%~dp0ai-factory\\bin\\ai-factory.js" %*\n', encoding="ascii")
            # Exercise the same staged PATH entry that installed consumers use.
            cmd = Path(env["SystemRoot"]) / "System32" / "cmd.exe"
            version = run("ai-factory shim version", [cmd, "/d", "/v:off", "/c",
                                                     "ai-factory.cmd --version"], scratch, env)
            require(version.decode("utf-8").strip() == pins["aiFactory"]["version"],
                    "AI Factory CLI version mismatch")
            result["phase"] = "install"
            first_error = None
            for name, binary in binaries.items():
                row = result["cases"][name] = {"status": "in_progress"}
                try:
                    install_case(name, binary, node, git, staged_factory / LAUNCHER,
                                 source, scratch, tools, pins, row)
                except (SmokeError, OSError, ValueError, KeyError, TypeError,
                        shutil.Error, tarfile.TarError) as error:
                    row.update(status="fail", error=sanitized_error(error))
                    LOG.error("[FIX] scenario failed case=%s reason=%s", name, row["error"])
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
            after = snapshot(protected_paths(inputs, factory), key)
            result["userFiles"] = fingerprint_summary(before, after)
        except (SmokeError, OSError, ValueError) as error:
            result["userFilesError"] = sanitized_error(error)
            LOG.error("[FIX] post-run snapshot failed reason=%s", result["userFilesError"])
            if not primary_failed:
                result["phase"] = "cleanup"
                raise
        LOG.debug("cleanup temporary_root_removed=%s user_file_groups=%d",
                  result["temporaryRootRemoved"], len(result.get("userFiles", {})))
    result["phase"] = "cleanup"
    require(result["temporaryRootRemoved"], "temporary root cleanup failed")
    require(all(group["unchanged"] for group in result["userFiles"].values()),
            "user files changed during the smoke")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--case", required=True)
    args = parser.parse_args()
    valid_cases = {"install", "discovery", "session", "permissions", "lsp", "gates"}
    all_steps = ["install", "discovery", "session", "permissions", "lsp", "gates"]
    raw_requested = [part.strip() for part in args.case.split(",") if part.strip()]
    if raw_requested == ["all"]:
        requested = all_steps
    elif not raw_requested or any(part not in valid_cases for part in raw_requested):
        parser.error(f"invalid --case value: {args.case!r} (expected all or comma-separated: {', '.join(sorted(valid_cases))})")
    else:
        requested = raw_requested
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    result = {"case": args.case, "status": "fail", "phase": "preflight",
              "sha256": {}, "cases": {}}
    output = None
    try:
        require(sys.platform == "win32" and sysconfig.get_platform() == "win-amd64",
                "Windows and x64 Python are required")
        destination = os.environ.get("AIF_SMOKE_RESULTS")
        require(destination, "missing input AIF_SMOKE_RESULTS")
        destination = Path(destination).resolve()
        require(not destination.is_relative_to(REPO), "AIF_SMOKE_RESULTS must be outside the checkout")
        destination.mkdir(parents=True, exist_ok=True)
        output = Path(tempfile.mkdtemp(prefix="run-", dir=destination)) / "result.json"
        level_name = (os.environ.get("LOG_LEVEL") or "INFO").strip().upper()
        require(level_name in LOG_LEVELS, "invalid LOG_LEVEL")
        logging.getLogger().setLevel(level_name)
        LOG.debug("[FIX] log level configured level=%s", level_name)
        pins = json_file(PIN_FILE)
        require(pins["platform"] == "windows-x64", "pin platform mismatch")
        first_error = None
        all_temp_removed = None
        all_user_unchanged = None
        completed_steps = []
        for step_name in requested:
            step_temp_removed = None
            step_user_files = None
            step_failed = False
            try:
                if step_name == "install":
                    install(pins, result, destination)
                elif step_name == "discovery":
                    import discovery
                    discovery.run_discovery(pins, result, destination)
                elif step_name == "session":
                    import session
                    session.run_session(pins, result, destination)
                elif step_name == "permissions":
                    import permissions
                    permissions.run_permissions(pins, result, destination)
                elif step_name == "lsp":
                    import lsp
                    lsp.run_lsp(pins, result, destination)
                elif step_name == "gates":
                    import gates
                    gates.run_gates(pins, result, destination)
            except (SmokeError, OSError, ValueError, KeyError, TypeError, shutil.Error, tarfile.TarError) as error:
                step_failed = True
                if first_error is None:
                    first_error = error
            if not step_failed:
                completed_steps.append(step_name)
            if "temporaryRootRemoved" in result:
                step_temp_removed = result["temporaryRootRemoved"]
                all_temp_removed = step_temp_removed if all_temp_removed is None else (all_temp_removed and step_temp_removed)
            if "userFiles" in result:
                step_user_files = result["userFiles"]
                step_ok = all(group["unchanged"] for group in step_user_files.values())
                all_user_unchanged = step_ok if all_user_unchanged is None else (all_user_unchanged and step_ok)
        result["completedSteps"] = completed_steps
        if all_temp_removed is not None:
            result["temporaryRootRemoved"] = all_temp_removed
        if all_user_unchanged is not None and not all_user_unchanged:
            result["userFilesChangedInEarlierStep"] = True
        if first_error is not None:
            raise first_error
        require(all_temp_removed is True, "temporary root cleanup failed")
        require(all_user_unchanged is True, "user files changed during smoke run")
        result.update(status="pass", phase="complete")
    except (SmokeError, OSError, ValueError, KeyError, TypeError, shutil.Error, tarfile.TarError) as error:
        result["error"] = sanitized_error(error)
    except KeyboardInterrupt:
        result["error"] = "interrupted"
    if output is not None:
        try:
            output.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
        except OSError:
            LOG.error("could not write result.json")
            return 1
        LOG.info("result=%s/result.json", output.parent.name)
    if result["status"] != "pass":
        LOG.error("phase=%s reason=%s", result["phase"], result["error"])
        return 1
    return 0


if __name__ == "__main__":
    import smoke as _smoke
    sys.exit(_smoke.main())
