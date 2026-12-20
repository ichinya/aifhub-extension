/**
 * Probe deterministic local LSP server and OpenCode V2 LSP capability.
 */

import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  LocalProviderServer,
  extractToolNames,
  splitMessageBuckets
} from './local-provider.mjs';
import {
  assertCond,
  checkDigest,
  fingerprint,
  freePort,
  httpRequest,
  isolatedEnv,
  log,
  run,
  runWithIsolatedCleanup,
  sanitizedError,
  sleep,
  spawnInJob,
  withProcessJob
} from './smoke.mjs';

const FAKE_LSP_VERSION = '1.0.0';
const FAKE_LSP_CODE = 'AIF_FAKE_LSP_DIAG';
const FAKE_LSP_SOURCE = `import fs from 'node:fs';
const marker = process.env.AIF_FAKE_LSP_MARKER;
if (marker) fs.writeFileSync(marker, 'started\\n', 'utf8');
let buffer = Buffer.alloc(0);
function send(msg) {
  const body = Buffer.from(JSON.stringify(msg), 'utf8');
  process.stdout.write(\`Content-Length: \${body.length}\\r\\n\\r\\n\`);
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
`;
const FAKE_LSP_SHA256 = createHash('sha256').update(FAKE_LSP_SOURCE, 'utf8').digest('hex');

async function httpJsonAllowStatus(method, url, authHeader, data = null, timeoutMs = 20000) {
  const headers = { Authorization: authHeader };
  let body = null;
  if (data !== null) {
    body = Buffer.from(JSON.stringify(data), 'utf8');
    headers['Content-Type'] = 'application/json';
    headers['Content-Length'] = String(body.length);
  }
  const resp = await httpRequest(method, url, { headers, body, timeoutMs, maxBytes: 4 * 1024 * 1024 });
  if (resp.status >= 400) {
    return { status: resp.status, json: {} };
  }
  return { status: resp.status, json: resp.body.trim() ? JSON.parse(resp.body) : {} };
}

function createLspClient(proc) {
  let buffer = Buffer.alloc(0);
  const waiters = [];
  const queue = [];

  proc.stdout.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (true) {
      const sep = buffer.indexOf('\r\n\r\n');
      if (sep === -1) break;
      const header = buffer.subarray(0, sep).toString('ascii');
      const match = /Content-Length:\s*(\d+)/i.exec(header);
      if (!match) break;
      const length = Number(match[1]);
      const end = sep + 4 + length;
      if (buffer.length < end) break;
      const msg = JSON.parse(buffer.subarray(sep + 4, end).toString('utf8'));
      buffer = buffer.subarray(end);
      if (waiters.length > 0) {
        waiters.shift().resolve(msg);
      } else {
        queue.push(msg);
      }
    }
  });

  return {
    send(msg) {
      const body = Buffer.from(JSON.stringify(msg), 'utf8');
      proc.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
      proc.stdin.write(body);
    },
    recv(timeoutMs = 5000) {
      if (queue.length > 0) return Promise.resolve(queue.shift());
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const idx = waiters.indexOf(entry);
          if (idx !== -1) waiters.splice(idx, 1);
          reject(new Error('LSP response timeout'));
        }, timeoutMs);
        const entry = {
          resolve: (msg) => {
            clearTimeout(timer);
            resolve(msg);
          }
        };
        waiters.push(entry);
      });
    }
  };
}

async function runControlLsp(nodeExe, serverPath, samplePath, env) {
  let diagMsg = null;
  await withProcessJob(async (assign) => {
    const proc = spawn(nodeExe, [serverPath], {
      cwd: path.dirname(samplePath),
      env,
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true
    });
    await assign(proc);
    const client = createLspClient(proc);
    client.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { processId: null, rootUri: null, capabilities: {} } });
    const initResp = await client.recv();
    assertCond(Boolean(initResp?.result), 'fake LSP initialize failed');
    client.send({ jsonrpc: '2.0', method: 'initialized', params: {} });
    client.send({
      jsonrpc: '2.0',
      method: 'textDocument/didOpen',
      params: {
        textDocument: {
          uri: pathToFileURL(samplePath).href,
          languageId: 'fakelsp',
          version: 1,
          text: fs.readFileSync(samplePath, 'utf8')
        }
      }
    });
    diagMsg = await client.recv();
    client.send({ jsonrpc: '2.0', id: 2, method: 'shutdown', params: null });
    await client.recv();
    client.send({ jsonrpc: '2.0', method: 'exit', params: null });
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 5000);
      proc.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  });
  const diagnostics = diagMsg?.params?.diagnostics || [];
  const matched = diagnostics.some((d) => d.code === FAKE_LSP_CODE);
  assertCond(matched, 'control fake LSP did not emit expected diagnostic');
  return { status: 'pass', diagnosticCode: FAKE_LSP_CODE, count: diagnostics.length };
}

async function runLspCase(binary, nodeExe, gitExe, scratch, tools, row) {
  log.info(`lsp case start version=${FAKE_LSP_VERSION} sha256=${FAKE_LSP_SHA256}`);
  const caseRoot = path.join(scratch, 'v2_lsp');
  const project = path.join(caseRoot, 'project');
  fs.mkdirSync(project, { recursive: true });
  const serverPath = path.join(project, 'fake-lsp.mjs');
  fs.writeFileSync(serverPath, Buffer.from(FAKE_LSP_SOURCE, 'utf8'));
  checkDigest('fake LSP fixture', fingerprint(serverPath), FAKE_LSP_SHA256);
  const samplePath = path.join(project, 'sample.fakelsp');
  fs.writeFileSync(samplePath, 'hello diagnostic\n', 'utf8');
  const markerPath = path.join(caseRoot, 'lsp-started.marker');

  const env = isolatedEnv(path.join(caseRoot, 'profile'), nodeExe, gitExe, tools, path.dirname(binary));
  const password = randomBytes(24).toString('base64url');
  env.OPENCODE_SERVER_PASSWORD = password;
  env.OPENCODE_PASSWORD = password;
  env.AIF_FAKE_LSP_MARKER = markerPath;
  const authHeader = `Basic ${Buffer.from(`opencode:${password}`, 'utf8').toString('base64')}`;
  await run('git init', [gitExe, 'init', '--quiet', '--template='], project, env);

  let control;
  try {
    control = await runControlLsp(nodeExe, serverPath, samplePath, env);
  } catch (error) {
    Object.assign(row, {
      status: 'blocked',
      fakeLsp: { version: FAKE_LSP_VERSION, sha256: FAKE_LSP_SHA256, launch: 'node fake-lsp.mjs' },
      controlServer: { status: 'blocked', error: sanitizedError(error) },
      diagnosticViaOpenCode: 'blocked_stand'
    });
    return;
  }

  if (fs.existsSync(markerPath)) fs.unlinkSync(markerPath);

  const lspConfig = { fake: { command: [nodeExe, serverPath], extensions: ['.fakelsp'] } };
  const provider = new LocalProviderServer((idx, payload) => {
    const names = extractToolNames(payload);
    if (idx === 0 && names.includes('execute')) {
      return {
        kind: 'tool_call',
        call_id: 'call_lsp_search',
        name: 'execute',
        arguments: { code: 'return await search({ query: "lsp" });' }
      };
    }
    if (idx === 1 && names.includes('execute')) {
      return {
        kind: 'tool_call',
        call_id: 'call_diag_search',
        name: 'execute',
        arguments: { code: 'return await search({ query: "diag" });' }
      };
    }
    if (idx === 2 && names.includes('read')) {
      return {
        kind: 'tool_call',
        call_id: 'call_lsp_read_sample',
        name: 'read',
        arguments: { path: 'sample.fakelsp' }
      };
    }
    return { kind: 'text', text: 'LSP_PROBE_DONE' };
  });
  await provider.start();

  let configAccepted = false;
  let lspOpenApiPaths = [];
  let lspHttpStatus = 0;
  try {
    const cfg = {
      lsp: lspConfig,
      providers: {
        localprobe: {
          name: 'Local Probe',
          package: 'aisdk:@ai-sdk/openai-compatible',
          settings: { baseURL: provider.baseUrl, apiKey: 'local-test-key' },
          models: { 'local-test': { name: 'Local Test', capabilities: { tools: true } } }
        }
      },
      model: { providerID: 'localprobe', id: 'local-test' }
    };
    fs.writeFileSync(path.join(project, 'opencode.json'), `${JSON.stringify(cfg, null, 2)}\n`, 'utf8');
    const debugRaw = await run('v2 debug config lsp', [binary, 'debug', 'config'], project, env);
    const debugDocs = JSON.parse(debugRaw.toString('utf8'));
    configAccepted = debugDocs.some((doc) => doc.type === 'document' && Object.prototype.hasOwnProperty.call(doc.info || {}, 'lsp'));
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    const dirQ = encodeURIComponent(project);
    await withProcessJob(async (assign) => {
      await spawnInJob([binary, 'serve', '--hostname', '127.0.0.1', '--port', String(port)], {
        cwd: project,
        env,
        assign
      });
      const dl = Date.now() + 20000;
      while (Date.now() < dl) {
        try {
          const info = await httpJsonAllowStatus('GET', `${base}/api/info`, authHeader, null, 2000);
          if (info.status === 200) break;
        } catch {
          // retry
        }
        await sleep(250);
      }
      const openapi = (await httpJsonAllowStatus('GET', `${base}/openapi.json`, authHeader, null, 10000)).json;
      lspOpenApiPaths = Object.keys(openapi.paths || {})
        .filter((p) => p.toLowerCase().includes('lsp') || p.toLowerCase().includes('diag'))
        .sort();
      lspHttpStatus = (await httpJsonAllowStatus('GET', `${base}/api/lsp?directory=${dirQ}`, authHeader, null, 5000)).status;
      const sess = (await httpJsonAllowStatus('POST', `${base}/api/session?directory=${dirQ}`, authHeader, {
        title: 'lsp-probe',
        model: { providerID: 'localprobe', id: 'local-test' }
      })).json;
      const sessionId = (sess.data || sess).id;
      await httpJsonAllowStatus('POST', `${base}/api/session/${sessionId}/prompt?directory=${dirQ}`, authHeader, {
        text: 'Check LSP diagnostics.'
      });
      await httpJsonAllowStatus('POST', `${base}/api/experimental/session/${sessionId}/wait?directory=${dirQ}`, authHeader, null, 25000);
    });
  } finally {
    await provider.close();
  }

  const toolNames = provider.requestsLog.length > 0 ? extractToolNames(provider.requestsLog[0].payload) : [];
  const lspToolInCatalog = toolNames.some((name) => name.toLowerCase().includes('lsp') || name.toLowerCase().includes('diag'));
  let codeModeLspHits = 0;
  const codeModeSearchSummary = {};
  let sampleReadObserved = false;
  for (const req of provider.requestsLog.slice(1)) {
    const buckets = splitMessageBuckets(req.payload);
    for (const tr of buckets.tool_results) {
      if (tr.toolCallId === 'call_lsp_search' || tr.toolCallId === 'call_diag_search') {
        const text = tr.text;
        const outer = JSON.parse(text);
        assertCond(outer && typeof outer === 'object' && Array.isArray(outer.items), `unexpected Code Mode search payload for ${tr.toolCallId}`);
        const items = outer.items;
        const matchedItems = items.filter((item) => {
          const s = JSON.stringify(item).toLowerCase();
          return s.includes('lsp') || s.includes('diag');
        });
        if (!Object.prototype.hasOwnProperty.call(codeModeSearchSummary, tr.toolCallId)) {
          codeModeSearchSummary[tr.toolCallId] = {
            bytes: Buffer.byteLength(text, 'utf8'),
            sha256: createHash('sha256').update(text, 'utf8').digest('hex'),
            itemCount: items.length,
            hitCount: matchedItems.length
          };
          codeModeLspHits += matchedItems.length;
        }
      } else if (tr.toolCallId === 'call_lsp_read_sample' && tr.text.includes('hello diagnostic')) {
        sampleReadObserved = true;
      }
    }
  }
  assertCond(
    Object.prototype.hasOwnProperty.call(codeModeSearchSummary, 'call_lsp_search') &&
      Object.prototype.hasOwnProperty.call(codeModeSearchSummary, 'call_diag_search'),
    'Code Mode lsp/diag search results missing'
  );
  assertCond(sampleReadObserved, 'sample.fakelsp read not observed in LSP probe');
  const opencodeLaunched = fs.existsSync(markerPath);
  let diagState;
  if (lspToolInCatalog || codeModeLspHits > 0) {
    diagState = opencodeLaunched ? 'available' : 'unavailable_no_diagnostic';
  } else {
    diagState = 'unavailable_no_tool';
  }

  Object.assign(row, {
    status: 'pass',
    fakeLsp: {
      version: FAKE_LSP_VERSION,
      sha256: FAKE_LSP_SHA256,
      launch: 'node fake-lsp.mjs (no auto-install)'
    },
    controlServer: control,
    configAccepted,
    lspOpenApiPaths,
    lspHttpStatus,
    lspToolInCatalog,
    codeModeLspHits,
    codeModeSearchSummary,
    sampleReadObserved,
    opencodeLaunchedServer: opencodeLaunched,
    diagnosticViaOpenCode: diagState,
    classificationNote: diagState === 'unavailable_no_tool' ? 'tool_absent_in_v2_2_4_5' : diagState
  });
  log.info(`lsp case exit config_accepted=${configAccepted} tool_in_catalog=${lspToolInCatalog} diag_state=${diagState}`);
}

export async function runLsp(pins, result, destination) {
  await runWithIsolatedCleanup({
    prefix: 'aif-oc-lsp-',
    pins,
    result,
    destination,
    runBody: async ({ v2, v2Zip, nodeExe, gitExe, scratch }) => {
      const tools = path.join(scratch, 'tools');
      fs.mkdirSync(tools);
      const v2Bin = path.join(tools, 'v2', 'opencode.exe');
      fs.mkdirSync(path.dirname(v2Bin));
      fs.copyFileSync(v2, v2Bin);
      result.sha256.v2Exe = checkDigest('v2 EXE', fingerprint(v2Bin), pins.opencode.v2.exeSha256);
      result.sha256.v2ReleaseZip = checkDigest('V2 release ZIP', fingerprint(v2Zip), pins.opencode.v2.releaseZipSha256);

      result.phase = 'lsp';
      const row = { status: 'in_progress' };
      result.cases.v2_lsp = row;
      try {
        await runLspCase(v2Bin, nodeExe, gitExe, scratch, tools, row);
      } catch (error) {
        row.status = 'fail';
        row.error = sanitizedError(error);
        throw error;
      }
    }
  });
}
