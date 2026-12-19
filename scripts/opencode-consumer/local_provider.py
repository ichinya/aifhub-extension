"""Deterministic loopback OpenAI-compatible provider and transparent stdio MCP observer."""

import hashlib
import http.server
import json
from pathlib import Path
import subprocess
import sys
import threading


def sha256_text(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def canonical_json(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def extract_tool_names(payload):
    names = []
    for tool in payload.get("tools") or []:
        fn = tool.get("function") or {}
        name = fn.get("name") or tool.get("name")
        if name:
            names.append(name)
    return names


def split_message_buckets(payload):
    system_parts = []
    user_parts = []
    tool_parts = []
    history_parts = []
    for message in payload.get("messages") or []:
        role = message.get("role")
        content = message.get("content")
        text = content if isinstance(content, str) else json.dumps(content, ensure_ascii=False)
        if role in ("system", "developer"):
            system_parts.append(text)
        elif role == "user":
            user_parts.append(text)
        elif role == "tool":
            tool_parts.append({
                "toolCallId": message.get("tool_call_id"),
                "text": text,
            })
        else:
            history_parts.append(text)
    if isinstance(payload.get("instructions"), str):
        system_parts.append(payload["instructions"])
    return {
        "system": "\n".join(system_parts),
        "user": "\n".join(user_parts),
        "tools_json": json.dumps(payload.get("tools") or [], ensure_ascii=False),
        "tool_results": tool_parts,
        "history": "\n".join(history_parts),
    }


def extract_mcp_result_text(rpc_result):
    if not isinstance(rpc_result, dict):
        return None
    content = rpc_result.get("content")
    if isinstance(content, list):
        for item in content:
            if isinstance(item, dict) and item.get("type") == "text" and isinstance(item.get("text"), str):
                return item["text"]
    return None


def normalize_embedded_json(text):
    try:
        return json.loads(text)
    except ValueError:
        return None


def verify_mcp_roundtrip(requests_log, mcp_events, expected_call_id, expected_tool_name, expected_args):
    """Validate provider tool call -> stdio MCP RPC -> next provider request tool result."""
    if not expected_call_id:
        raise ValueError("missing expected_call_id")
    # Locate the provider request that follows the tool call and carries its tool result.
    matching_results = []
    for req_index, req in enumerate(requests_log):
        buckets = split_message_buckets(req["payload"])
        for item in buckets["tool_results"]:
            if item["toolCallId"] == expected_call_id:
                matching_results.append((req_index, item["text"]))
    if len(matching_results) == 0:
        raise ValueError("missing next provider request with matching tool_call_id")
    req_index, tool_result_text = matching_results[-1]
    if req_index == 0:
        raise ValueError("tool result appeared before tool call request")

    req_event = next(
        (
            ev for ev in mcp_events
            if ev.get("direction") == "client_to_server"
            and ev.get("method") == "tools/call"
            and (ev.get("params") or {}).get("name") == expected_tool_name
        ),
        None,
    )
    if req_event is None:
        raise ValueError("missing observed MCP tools/call request")
    actual_args = (req_event.get("params") or {}).get("arguments") or {}
    if actual_args != expected_args:
        raise ValueError("observed MCP tool arguments mismatch")
    rpc_id = req_event.get("id")
    resp_event = next(
        (
            ev for ev in mcp_events
            if ev.get("direction") == "server_to_client"
            and ev.get("id") == rpc_id
            and "result" in ev
        ),
        None,
    )
    if resp_event is None:
        raise ValueError("missing observed MCP RPC response for tools/call")

    mcp_text = extract_mcp_result_text(resp_event.get("result"))
    if not mcp_text:
        raise ValueError("MCP response missing text content")
    mcp_obj = normalize_embedded_json(mcp_text)
    if mcp_obj is None:
        raise ValueError("MCP response text is not valid JSON")

    # OpenCode V2 Code Mode wraps the returned object as JSON (or JSON inside a string/envelope).
    result_matches = False
    tool_outer = normalize_embedded_json(tool_result_text)
    if tool_outer is not None:
        if tool_outer == mcp_obj or tool_outer == resp_event.get("result"):
            result_matches = True
        elif isinstance(tool_outer, dict):
            for key in ("result", "output", "value", "data"):
                candidate = tool_outer.get(key)
                if candidate == mcp_obj or candidate == mcp_text or candidate == resp_event.get("result"):
                    result_matches = True
                    break
            if not result_matches and tool_outer.get("content") == resp_event.get("result", {}).get("content"):
                result_matches = True
    if not result_matches:
        canon_mcp = canonical_json(mcp_obj)
        canon_text = tool_result_text
        if mcp_text in canon_text or canon_mcp in canon_text:
            result_matches = True
    if not result_matches:
        raise ValueError("provider tool result does not match observed MCP response")

    return {
        "matched": True,
        "rpcId": rpc_id,
        "toolCallId": expected_call_id,
        "toolName": expected_tool_name,
        "argumentsSha256": sha256_text(canonical_json(actual_args)),
        "mcpResponseSha256": sha256_text(mcp_text),
        "providerToolResultSha256": sha256_text(tool_result_text),
        "resultRequestIndex": req_index,
    }


def make_sse_tool_call(call_id, tool_name, arguments_obj):
    args_json = json.dumps(arguments_obj, separators=(",", ":"))
    chunks = [
        {
            "id": "local-cmpl-call",
            "object": "chat.completion.chunk",
            "created": 1,
            "model": "local-test",
            "choices": [{
                "index": 0,
                "delta": {
                    "role": "assistant",
                    "tool_calls": [{
                        "index": 0,
                        "id": call_id,
                        "type": "function",
                        "function": {"name": tool_name, "arguments": args_json},
                    }],
                },
                "finish_reason": None,
            }],
        },
        {
            "id": "local-cmpl-call",
            "object": "chat.completion.chunk",
            "created": 1,
            "model": "local-test",
            "choices": [{"index": 0, "delta": {}, "finish_reason": "tool_calls"}],
        },
    ]
    return "".join(f"data: {json.dumps(chunk)}\n\n" for chunk in chunks).encode("utf-8") + b"data: [DONE]\n\n"


def make_sse_text(text):
    chunks = [
        {
            "id": "local-cmpl-done",
            "object": "chat.completion.chunk",
            "created": 2,
            "model": "local-test",
            "choices": [{
                "index": 0,
                "delta": {"role": "assistant", "content": text},
                "finish_reason": None,
            }],
        },
        {
            "id": "local-cmpl-done",
            "object": "chat.completion.chunk",
            "created": 2,
            "model": "local-test",
            "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
        },
    ]
    return "".join(f"data: {json.dumps(chunk)}\n\n" for chunk in chunks).encode("utf-8") + b"data: [DONE]\n\n"


class LocalProviderServer:
    """Loopback provider that deterministically scripts one session turn."""

    def __init__(self, script_fn):
        self.requests_log = []
        self._lock = threading.Lock()
        self._script_fn = script_fn
        outer = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *_args):
                return

            def do_POST(self):
                length = int(self.headers.get("Content-Length", "0"))
                raw = self.rfile.read(length).decode("utf-8")
                payload = json.loads(raw)
                with outer._lock:
                    idx = len(outer.requests_log)
                    outer.requests_log.append({"path": self.path, "payload": payload})
                action = outer._script_fn(idx, payload)
                if action["kind"] == "tool_call":
                    body = make_sse_tool_call(action["call_id"], action["name"], action["arguments"])
                else:
                    body = make_sse_text(action["text"])
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Cache-Control", "no-cache")
                self.end_headers()
                self.wfile.write(body)
                self.wfile.flush()

        self._httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.port = self._httpd.server_address[1]
        self.base_url = f"http://127.0.0.1:{self.port}/v1"
        self._thread = threading.Thread(target=self._httpd.serve_forever, daemon=True)

    def start(self):
        self._thread.start()
        return self

    def close(self):
        self._httpd.shutdown()
        self._httpd.server_close()
        self._thread.join(timeout=5)


def observe_mcp_stdio(log_path, command):
    """Transparently proxy stdio JSON-RPC to the real aifhub-mcp process."""
    lock = threading.Lock()
    log_file = Path(log_path)
    log_file.parent.mkdir(parents=True, exist_ok=True)

    def record(direction, raw_line):
        try:
            msg = json.loads(raw_line.decode("utf-8"))
        except ValueError:
            return
        entry = {
            "direction": direction,
            "id": msg.get("id"),
            "method": msg.get("method"),
        }
        if "params" in msg:
            entry["params"] = msg["params"]
        if "result" in msg:
            entry["result"] = msg["result"]
        if "error" in msg:
            entry["error"] = msg["error"]
        line = json.dumps(entry, ensure_ascii=False) + "\n"
        with lock:
            with log_file.open("a", encoding="utf-8") as stream:
                stream.write(line)

    child = subprocess.Popen(
        command,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
    )

    def pump(src, dst, direction, close_dst):
        try:
            for raw_line in iter(src.readline, b""):
                record(direction, raw_line)
                dst.write(raw_line)
                dst.flush()
        except OSError:
            pass
        finally:
            if close_dst:
                try:
                    dst.close()
                except OSError:
                    pass

    t_in = threading.Thread(target=pump, args=(sys.stdin.buffer, child.stdin, "client_to_server", True), daemon=True)
    t_out = threading.Thread(target=pump, args=(child.stdout, sys.stdout.buffer, "server_to_client", False), daemon=True)
    t_in.start()
    t_out.start()
    code = child.wait()
    t_out.join(timeout=5)
    t_in.join(timeout=1)
    return code


def main():
    if len(sys.argv) >= 5 and sys.argv[1] == "--observe-mcp" and "--" in sys.argv:
        sep = sys.argv.index("--")
        log_path = sys.argv[2]
        command = sys.argv[sep + 1:]
        return observe_mcp_stdio(log_path, command)
    sys.stderr.write("usage: local_provider.py --observe-mcp <log-path> -- <cmd>...\n")
    return 2


if __name__ == "__main__":
    sys.exit(main())
