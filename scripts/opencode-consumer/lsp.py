"""Probe deterministic local LSP server and OpenCode V2 LSP capability."""

import base64
import hashlib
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


LOG = logging.getLogger("opencode-consumer.lsp")
FAKE_LSP_VERSION = "1.0.0"
FAKE_LSP_CODE = "AIF_FAKE_LSP_DIAG"
FAKE_LSP_SOURCE = """import fs from 'node:fs';
const marker = process.env.AIF_FAKE_LSP_MARKER;
if (marker) fs.writeFileSync(marker, 'started\\n', 'utf8');
let buffer = Buffer.alloc(0);
function send(msg) {
  const body = Buffer.from(JSON.stringify(msg), 'utf8');
  process.stdout.write(`Content-Length: ${body.length}\\r\\n\\r\\n`);
  process.stdout.write(body);
}
function handle(msg) {
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { capabilities: { textDocumentSync: 1 } } });
  } else if (msg.method === 'textDocument/didOpen') {
    const uri = msg.params?.textDocument?.uri;
    send({
      jsonrpc: '2.0',
      method: 'textDocument/publishDiagnostics',
      params: {
        uri,
        diagnostics: [{
          range: { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } },
          severity: 1,
          code: 'AIF_FAKE_LSP_DIAG',
          source: 'aif-fake-lsp',
          message: 'deterministic fixture diagnostic'
        }]
      }
    });
  } else if (msg.method === 'shutdown') {
    send({ jsonrpc: '2.0', id: msg.id, result: null });
  } else if (msg.method === 'exit') {
    process.exit(0);
  }
}
process.stdin.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  while (true) {
    const sep = buffer.indexOf('\\r\\n\\r\\n');
    if (sep === -1) break;
    const header = buffer.slice(0, sep).toString('ascii');
    const match = /Content-Length:\\s*(\\d+)/i.exec(header);
    if (!match) break;
    const length = Number(match[1]);
    const end = sep + 4 + length;
    if (buffer.length < end) break;
    const body = buffer.slice(sep + 4, end).toString('utf8');
    buffer = buffer.slice(end);
    handle(JSON.parse(body));
  }
});
"""
FAKE_LSP_SHA256 = hashlib.sha256(FAKE_LSP_SOURCE.encode("utf-8")).hexdigest()


def free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def http_json(method, url, auth_header, data=None, timeout=20):
    headers = {"Authorization": auth_header}
    body = None
    if data is not None:
        body = json.dumps(data).encode("utf-8")
        headers["Content-Type"] = "application/json"
    request = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            raw = response.read(4 * 1024 * 1024 + 1)
            smoke.require(len(raw) <= 4 * 1024 * 1024, "OpenCode LSP API response exceeds limit")
            return response.status, (json.loads(raw.decode("utf-8")) if raw.strip() else {})
    except urllib.error.HTTPError as error:
        return error.code, {}


def send_lsp(stream, message):
    body = json.dumps(message).encode("utf-8")
    stream.write(f"Content-Length: {len(body)}\r\n\r\n".encode("ascii") + body)
    stream.flush()


def recv_lsp(stream):
    headers = {}
    while True:
        line = stream.readline()
        if not line:
            return None
        if line in (b"\r\n", b"\n"):
            break
        key, value = line.decode("ascii").split(":", 1)
        headers[key.strip().lower()] = value.strip()
    length = int(headers["content-length"])
    return json.loads(stream.read(length).decode("utf-8"))


def run_control_lsp(node, server_path, sample_path, env):
    with smoke.process_job() as assign:
        proc = subprocess.Popen(
            [str(node), str(server_path)],
            cwd=sample_path.parent, env=env,
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
        assign(proc)
        send_lsp(proc.stdin, {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"processId": None, "rootUri": None, "capabilities": {}}})
        init_resp = recv_lsp(proc.stdout)
        smoke.require(init_resp and "result" in init_resp, "fake LSP initialize failed")
        send_lsp(proc.stdin, {"jsonrpc": "2.0", "method": "initialized", "params": {}})
        send_lsp(proc.stdin, {
            "jsonrpc": "2.0",
            "method": "textDocument/didOpen",
            "params": {
                "textDocument": {
                    "uri": sample_path.as_uri(),
                    "languageId": "fakelsp",
                    "version": 1,
                    "text": sample_path.read_text(encoding="utf-8"),
                }
            },
        })
        diag_msg = recv_lsp(proc.stdout)
        send_lsp(proc.stdin, {"jsonrpc": "2.0", "id": 2, "method": "shutdown", "params": None})
        recv_lsp(proc.stdout)
        send_lsp(proc.stdin, {"jsonrpc": "2.0", "method": "exit", "params": None})
        proc.wait(timeout=5)
    diagnostics = ((diag_msg or {}).get("params") or {}).get("diagnostics") or []
    matched = any(d.get("code") == FAKE_LSP_CODE for d in diagnostics)
    smoke.require(matched, "control fake LSP did not emit expected diagnostic")
    return {"status": "pass", "diagnosticCode": FAKE_LSP_CODE, "count": len(diagnostics)}


def run_lsp_case(binary, node, git, scratch, tools, row):
    LOG.info("lsp case start version=%s sha256=%s", FAKE_LSP_VERSION, FAKE_LSP_SHA256)
    case_root = scratch / "v2_lsp"
    project = case_root / "project"
    project.mkdir(parents=True)
    server_path = project / "fake-lsp.mjs"
    server_path.write_bytes(FAKE_LSP_SOURCE.encode("utf-8"))
    smoke.check_digest("fake LSP fixture", smoke.fingerprint(server_path), FAKE_LSP_SHA256)
    sample_path = project / "sample.fakelsp"
    sample_path.write_text("hello diagnostic\n", encoding="utf-8")
    marker_path = case_root / "lsp-started.marker"

    env = smoke.isolated_env(case_root / "profile", node, git, tools, binary.parent)
    password = secrets.token_urlsafe(24)
    env["OPENCODE_SERVER_PASSWORD"] = password
    env["OPENCODE_PASSWORD"] = password
    env["AIF_FAKE_LSP_MARKER"] = str(marker_path)
    auth_header = "Basic " + base64.b64encode(f"opencode:{password}".encode("utf-8")).decode("ascii")
    smoke.run("git init", [git, "init", "--quiet", "--template="], project, env)

    # 1. Control run directly against pinned local fake LSP server (no auto-install).
    try:
        control = run_control_lsp(node, server_path, sample_path, env)
    except (smoke.SmokeError, OSError, ValueError, KeyError) as error:
        row.update(
            status="blocked",
            fakeLsp={"version": FAKE_LSP_VERSION, "sha256": FAKE_LSP_SHA256, "launch": "node fake-lsp.mjs"},
            controlServer={"status": "blocked", "error": smoke.sanitized_error(error)},
            diagnosticViaOpenCode="blocked_stand",
        )
        return

    # Remove marker from control run so OpenCode launch detection is clean.
    if marker_path.exists():
        marker_path.unlink()

    # 2. Check OpenCode V2 LSP config acceptance, OpenAPI routes, tool catalog, and Code Mode search.
    lsp_config = {"fake": {"command": [str(node), str(server_path)], "extensions": [".fakelsp"]}}

    def script_fn(idx, payload):
        names = local_provider.extract_tool_names(payload)
        if idx == 0 and "execute" in names:
            return {
                "kind": "tool_call",
                "call_id": "call_lsp_search",
                "name": "execute",
                "arguments": {"code": 'return await search({ query: "lsp" });'},
            }
        if idx == 1 and "execute" in names:
            return {
                "kind": "tool_call",
                "call_id": "call_diag_search",
                "name": "execute",
                "arguments": {"code": 'return await search({ query: "diag" });'},
            }
        if idx == 2 and "read" in names:
            return {
                "kind": "tool_call",
                "call_id": "call_lsp_read_sample",
                "name": "read",
                "arguments": {"path": "sample.fakelsp"},
            }
        return {"kind": "text", "text": "LSP_PROBE_DONE"}

    provider = local_provider.LocalProviderServer(script_fn).start()
    try:
        cfg = {
            "lsp": lsp_config,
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
        debug_raw = smoke.run("v2 debug config lsp", [binary, "debug", "config"], project, env)
        debug_docs = json.loads(debug_raw.decode("utf-8"))
        config_accepted = any(
            doc.get("type") == "document" and "lsp" in (doc.get("info") or {})
            for doc in debug_docs
        )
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
                st, _ = http_json("GET", f"{base}/api/info", auth_header, timeout=2)
                if st == 200:
                    break
                time.sleep(0.25)
            _, openapi = http_json("GET", f"{base}/openapi.json", auth_header, timeout=10)
            lsp_openapi_paths = sorted(p for p in (openapi.get("paths") or {}) if "lsp" in p.lower() or "diag" in p.lower())
            lsp_http_status, _ = http_json("GET", f"{base}/api/lsp?directory={dir_q}", auth_header, timeout=5)
            _, sess = http_json(
                "POST", f"{base}/api/session?directory={dir_q}", auth_header,
                {"title": "lsp-probe", "model": {"providerID": "localprobe", "id": "local-test"}},
            )
            session_id = (sess.get("data") or sess)["id"]
            http_json(
                "POST", f"{base}/api/session/{session_id}/prompt?directory={dir_q}", auth_header,
                {"text": "Check LSP diagnostics."},
            )
            http_json(
                "POST", f"{base}/api/experimental/session/{session_id}/wait?directory={dir_q}",
                auth_header, timeout=25,
            )
    finally:
        provider.close()

    tool_names = local_provider.extract_tool_names(provider.requests_log[0]["payload"]) if provider.requests_log else []
    lsp_tool_in_catalog = any("lsp" in name.lower() or "diag" in name.lower() for name in tool_names)
    code_mode_lsp_hits = 0
    code_mode_search_summary = {}
    sample_read_observed = False
    for req in provider.requests_log[1:]:
        buckets = local_provider.split_message_buckets(req["payload"])
        for tr in buckets["tool_results"]:
            if tr["toolCallId"] in ("call_lsp_search", "call_diag_search"):
                text = tr["text"]
                outer = json.loads(text)
                smoke.require(isinstance(outer, dict) and isinstance(outer.get("items"), list),
                              f"unexpected Code Mode search payload for {tr['toolCallId']}")
                items = outer["items"]
                matched_items = [
                    item for item in items
                    if "lsp" in json.dumps(item).lower() or "diag" in json.dumps(item).lower()
                ]
                if tr["toolCallId"] not in code_mode_search_summary:
                    code_mode_search_summary[tr["toolCallId"]] = {
                        "bytes": len(text.encode("utf-8")),
                        "sha256": hashlib.sha256(text.encode("utf-8")).hexdigest(),
                        "itemCount": len(items),
                        "hitCount": len(matched_items),
                    }
                    code_mode_lsp_hits += len(matched_items)
            elif tr["toolCallId"] == "call_lsp_read_sample" and "hello diagnostic" in tr["text"]:
                sample_read_observed = True
    smoke.require("call_lsp_search" in code_mode_search_summary and "call_diag_search" in code_mode_search_summary,
                  "Code Mode lsp/diag search results missing")
    smoke.require(sample_read_observed, "sample.fakelsp read not observed in LSP probe")
    opencode_launched = marker_path.exists()
    if lsp_tool_in_catalog or code_mode_lsp_hits > 0:
        diag_state = "available" if opencode_launched else "unavailable_no_diagnostic"
    else:
        diag_state = "unavailable_no_tool"

    row.update(
        status="pass",
        fakeLsp={
            "version": FAKE_LSP_VERSION,
            "sha256": FAKE_LSP_SHA256,
            "launch": "node fake-lsp.mjs (no auto-install)",
        },
        controlServer=control,
        configAccepted=config_accepted,
        lspOpenApiPaths=lsp_openapi_paths,
        lspHttpStatus=lsp_http_status,
        lspToolInCatalog=lsp_tool_in_catalog,
        codeModeLspHits=code_mode_lsp_hits,
        codeModeSearchSummary=code_mode_search_summary,
        sampleReadObserved=sample_read_observed,
        opencodeLaunchedServer=opencode_launched,
        diagnosticViaOpenCode=diag_state,
        classificationNote=(
            "tool_absent_in_v2_2_4_5"
            if diag_state == "unavailable_no_tool"
            else diag_state
        ),
    )
    LOG.info("lsp case exit config_accepted=%s tool_in_catalog=%s diag_state=%s",
             config_accepted, lsp_tool_in_catalog, diag_state)


def run_lsp(pins, result, destination):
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
        with tempfile.TemporaryDirectory(prefix="aif-oc-lsp-", dir=temp_parent) as work:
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
            result["phase"] = "lsp"
            row = result["cases"]["v2_lsp"] = {"status": "in_progress"}
            try:
                run_lsp_case(v2_bin, node, git, scratch, tools, row)
            except (smoke.SmokeError, OSError, ValueError, KeyError, TypeError) as error:
                row.update(status="fail", error=smoke.sanitized_error(error))
                raise
            except BaseException:
                row["status"] = "fail"
                raise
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
                  "user files changed during lsp smoke")
