/**
 * Deterministic loopback OpenAI-compatible provider and transparent stdio MCP observer.
 */

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function sha256Text(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function sortKeysDeep(value) {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      out[key] = sortKeysDeep(value[key]);
    }
    return out;
  }
  return value;
}

export function canonicalJson(value) {
  return JSON.stringify(sortKeysDeep(value));
}

export function deepEqualJson(a, b) {
  return canonicalJson(a) === canonicalJson(b);
}

export function extractToolNames(payload) {
  const names = [];
  for (const tool of payload?.tools || []) {
    const fn = tool?.function || {};
    const name = fn.name || tool?.name;
    if (name) names.push(name);
  }
  return names;
}

export function splitMessageBuckets(payload) {
  const systemParts = [];
  const userParts = [];
  const toolParts = [];
  const historyParts = [];
  for (const message of payload?.messages || []) {
    const role = message?.role;
    const content = message?.content;
    const text = typeof content === 'string' ? content : JSON.stringify(content);
    if (role === 'system' || role === 'developer') {
      systemParts.push(text);
    } else if (role === 'user') {
      userParts.push(text);
    } else if (role === 'tool') {
      toolParts.push({
        toolCallId: message?.tool_call_id,
        text
      });
    } else {
      historyParts.push(text);
    }
  }
  if (typeof payload?.instructions === 'string') {
    systemParts.push(payload.instructions);
  }
  return {
    system: systemParts.join('\n'),
    user: userParts.join('\n'),
    tools_json: JSON.stringify(payload?.tools || []),
    tool_results: toolParts,
    history: historyParts.join('\n')
  };
}

export function extractMcpResultText(rpcResult) {
  if (!rpcResult || typeof rpcResult !== 'object') return null;
  const content = rpcResult.content;
  if (Array.isArray(content)) {
    for (const item of content) {
      if (item && typeof item === 'object' && item.type === 'text' && typeof item.text === 'string') {
        return item.text;
      }
    }
  }
  return null;
}

export function normalizeEmbeddedJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function verifyMcpRoundtrip(requestsLog, mcpEvents, expectedCallId, expectedToolName, expectedArgs) {
  if (!expectedCallId) throw new Error('missing expected_call_id');
  const matchingResults = [];
  for (let reqIndex = 0; reqIndex < requestsLog.length; reqIndex += 1) {
    const buckets = splitMessageBuckets(requestsLog[reqIndex].payload);
    for (const item of buckets.tool_results) {
      if (item.toolCallId === expectedCallId) {
        matchingResults.push([reqIndex, item.text]);
      }
    }
  }
  if (matchingResults.length === 0) {
    throw new Error('missing next provider request with matching tool_call_id');
  }
  const [reqIndex, toolResultText] = matchingResults[matchingResults.length - 1];
  if (reqIndex === 0) {
    throw new Error('tool result appeared before tool call request');
  }

  const reqEvent = mcpEvents.find(
    (ev) =>
      ev?.direction === 'client_to_server' &&
      ev?.method === 'tools/call' &&
      ev?.params?.name === expectedToolName
  );
  if (!reqEvent) {
    throw new Error('missing observed MCP tools/call request');
  }
  const actualArgs = reqEvent.params?.arguments || {};
  if (!deepEqualJson(actualArgs, expectedArgs)) {
    throw new Error('observed MCP tool arguments mismatch');
  }
  const rpcId = reqEvent.id;
  const respEvent = mcpEvents.find(
    (ev) =>
      ev?.direction === 'server_to_client' &&
      ev?.id === rpcId &&
      Object.prototype.hasOwnProperty.call(ev, 'result')
  );
  if (!respEvent) {
    throw new Error('missing observed MCP RPC response for tools/call');
  }

  const mcpText = extractMcpResultText(respEvent.result);
  if (!mcpText) throw new Error('MCP response missing text content');
  const mcpObj = normalizeEmbeddedJson(mcpText);
  if (mcpObj === null) throw new Error('MCP response text is not valid JSON');

  let resultMatches = false;
  const toolOuter = normalizeEmbeddedJson(toolResultText);
  if (toolOuter !== null) {
    if (deepEqualJson(toolOuter, mcpObj) || deepEqualJson(toolOuter, respEvent.result)) {
      resultMatches = true;
    } else if (toolOuter && typeof toolOuter === 'object' && !Array.isArray(toolOuter)) {
      for (const key of ['result', 'output', 'value', 'data']) {
        const candidate = toolOuter[key];
        if (
          deepEqualJson(candidate, mcpObj) ||
          candidate === mcpText ||
          deepEqualJson(candidate, respEvent.result)
        ) {
          resultMatches = true;
          break;
        }
      }
      if (
        !resultMatches &&
        Object.prototype.hasOwnProperty.call(toolOuter, 'content') &&
        deepEqualJson(toolOuter.content, respEvent.result?.content)
      ) {
        resultMatches = true;
      }
    }
  }
  if (!resultMatches) {
    const canonMcp = canonicalJson(mcpObj);
    if (toolResultText.includes(mcpText) || toolResultText.includes(canonMcp)) {
      resultMatches = true;
    }
  }
  if (!resultMatches) {
    throw new Error('provider tool result does not match observed MCP response');
  }

  return {
    matched: true,
    rpcId,
    toolCallId: expectedCallId,
    toolName: expectedToolName,
    argumentsSha256: sha256Text(canonicalJson(actualArgs)),
    mcpResponseSha256: sha256Text(mcpText),
    providerToolResultSha256: sha256Text(toolResultText),
    resultRequestIndex: reqIndex
  };
}

export function makeSseToolCall(callId, toolName, argumentsObj) {
  const argsJson = JSON.stringify(argumentsObj);
  const chunks = [
    {
      id: 'local-cmpl-call',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'local-test',
      choices: [{
        index: 0,
        delta: {
          role: 'assistant',
          tool_calls: [{
            index: 0,
            id: callId,
            type: 'function',
            function: { name: toolName, arguments: argsJson }
          }]
        },
        finish_reason: null
      }]
    },
    {
      id: 'local-cmpl-call',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'local-test',
      choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }]
    }
  ];
  return Buffer.from(
    chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n',
    'utf8'
  );
}

export function makeSseText(text) {
  const chunks = [
    {
      id: 'local-cmpl-done',
      object: 'chat.completion.chunk',
      created: 2,
      model: 'local-test',
      choices: [{
        index: 0,
        delta: { role: 'assistant', content: text },
        finish_reason: null
      }]
    },
    {
      id: 'local-cmpl-done',
      object: 'chat.completion.chunk',
      created: 2,
      model: 'local-test',
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }]
    }
  ];
  return Buffer.from(
    chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n',
    'utf8'
  );
}

export class LocalProviderServer {
  constructor(scriptFn) {
    this.requestsLog = [];
    this.scriptFn = scriptFn;
    this.port = 0;
    this.baseUrl = '';
    this.server = http.createServer((req, res) => {
      if (req.method !== 'POST') {
        res.writeHead(405);
        res.end();
        return;
      }
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        try {
          const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          const idx = this.requestsLog.length;
          this.requestsLog.push({ path: req.url, payload });
          const action = this.scriptFn(idx, payload);
          const body = action.kind === 'tool_call'
            ? makeSseToolCall(action.call_id, action.name, action.arguments)
            : makeSseText(action.text);
          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache'
          });
          res.end(body);
        } catch {
          res.writeHead(500);
          res.end();
        }
      });
    });
  }

  async start() {
    await new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', () => {
        const addr = this.server.address();
        this.port = addr.port;
        this.baseUrl = `http://127.0.0.1:${this.port}/v1`;
        resolve();
      });
    });
    return this;
  }

  async close() {
    await new Promise((resolve) => {
      this.server.close(() => resolve());
      this.server.closeAllConnections?.();
    });
  }
}

export function observeMcpStdio(logPath, command) {
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  const record = (direction, rawLine) => {
    let msg;
    try {
      msg = JSON.parse(rawLine.toString('utf8'));
    } catch {
      return;
    }
    const entry = {
      direction,
      id: msg.id ?? null,
      method: msg.method ?? null
    };
    if (Object.prototype.hasOwnProperty.call(msg, 'params')) entry.params = msg.params;
    if (Object.prototype.hasOwnProperty.call(msg, 'result')) entry.result = msg.result;
    if (Object.prototype.hasOwnProperty.call(msg, 'error')) entry.error = msg.error;
    fs.appendFileSync(logPath, `${JSON.stringify(entry)}\n`, 'utf8');
  };

  const makeLineObserver = (direction, dst) => {
    let pending = Buffer.alloc(0);
    return (chunk) => {
      dst.write(chunk);
      pending = Buffer.concat([pending, chunk]);
      while (true) {
        const nl = pending.indexOf(0x0a);
        if (nl === -1) break;
        const line = pending.subarray(0, nl + 1);
        pending = pending.subarray(nl + 1);
        record(direction, line);
      }
    };
  };

  return new Promise((resolve) => {
    const child = spawn(command[0], command.slice(1), {
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true
    });
    const onIn = makeLineObserver('client_to_server', child.stdin);
    const onOut = makeLineObserver('server_to_client', process.stdout);
    process.stdin.on('data', onIn);
    process.stdin.on('end', () => {
      try { child.stdin.end(); } catch { /* ignore */ }
    });
    child.stdout.on('data', onOut);
    child.on('error', () => resolve(127));
    child.on('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const sep = argv.indexOf('--');
  if (argv.length >= 4 && argv[0] === '--observe-mcp' && sep !== -1 && sep + 1 < argv.length) {
    process.exitCode = await observeMcpStdio(argv[1], argv.slice(sep + 1));
  } else {
    process.stderr.write('usage: node scripts/opencode-consumer/local-provider.mjs --observe-mcp <log-path> -- <cmd>...\n');
    process.exitCode = 2;
  }
}
