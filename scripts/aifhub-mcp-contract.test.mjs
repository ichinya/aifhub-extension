// aifhub-mcp-contract.test.mjs - tests for the AIFHub MCP manifest and runtime guidance contract
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, open, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

async function removeMcpFixture(root) {
  const debug = process.env.LOG_LEVEL === 'debug';
  // A Windows session directory may still be non-empty just after its entries are removed.
  const options = { recursive: true, force: true, maxRetries: 5, retryDelay: 20 };
  if (debug) console.error('[FIX:326] MCP cleanup start', { maxRetries: options.maxRetries });
  try {
    await rm(root, options);
    if (debug) console.error('[FIX:326] MCP cleanup complete');
  } catch (error) {
    if (debug) console.error('[FIX:326] MCP cleanup failed', { code: error.code });
    throw error;
  }
}

async function readRepoFile(relPath) {
  return readFile(path.join(REPO_ROOT, relPath), 'utf8');
}

async function readJson(relPath) {
  return JSON.parse(await readRepoFile(relPath));
}

describe('AIFHub MCP extension contract', () => {
  it('publishes aifhub as an extension MCP server through ai-factory command dispatch', async () => {
    const manifest = await readJson('extension.json');
    const mcpServers = manifest.mcpServers || [];
    const aifhubServer = mcpServers.find((server) => server.key === 'aifhub');

    assert.ok(aifhubServer, 'extension.json must declare mcpServers entry with key "aifhub"');
    assert.deepEqual(aifhubServer.template, {
      command: 'ai-factory',
      args: ['aifhub-mcp']
    });
    assert.match(aifhubServer.instruction, /runtime-specific/i);
    assert.match(aifhubServer.instruction, /Universal \/ Other/, 'MCP instruction must name the Universal / Other runtime');
    assert.match(aifhubServer.instruction, /\.mcp\.json/, 'MCP instruction must name the Universal / Other .mcp.json path');
    assert.match(aifhubServer.instruction, /mcpServers/, 'MCP instruction must name the standard mcpServers key');
    assert.match(aifhubServer.instruction, /AI Factory 2\.16\+/, 'MCP instruction must gate Universal rendering at AI Factory 2.16+');
    assert.match(aifhubServer.instruction, /OpenCode/);
    assert.match(aifhubServer.instruction, /GitHub Copilot/);

    const command = (manifest.commands || []).find((entry) => entry.name === 'aifhub-mcp');
    assert.ok(command, 'extension.json must declare the aifhub-mcp command used by the MCP template');
    assert.equal(command.module, './commands/aifhub-mcp.mjs');
  });

  it('exposes the expected MCP tools from the server module', async () => {
    const { handleMcpMessage } = await import('../scripts/aifhub-mcp-server.mjs');

    const response = await handleMcpMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list'
    });

    const toolNames = response.result.tools.map((tool) => tool.name).sort();
    assert.deepEqual(toolNames, [
      'context_dedup_purge',
      'context_dedup_status',
      'install_skill',
      'propose_skill_improvement',
      'providers_status',
      'read_file_deduplicated',
      'run_skill_tests',
      'search_skills'
    ]);
  });

  it('resolves and threads an explicit project root for the stdio server loop', async () => {
    const { startMcpServer } = await import('../scripts/aifhub-mcp-server.mjs');
    const rootDir = await mkdtemp(path.join(os.tmpdir(), 'aifhub-mcp-root-'));

    try {
      await mkdir(path.join(rootDir, '.ai-factory'), { recursive: true });
      await writeFile(
        path.join(rootDir, '.ai-factory', 'config.yaml'),
        'aifhub:\n  contextDedup:\n    mode: aifhub\n    minBytes: 16\n',
        'utf8'
      );
      const content = `${'project-root context\n'.repeat(20)}`;
      await writeFile(path.join(rootDir, 'notes.md'), content, 'utf8');

      const request = JSON.stringify({
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: {
          name: 'read_file_deduplicated',
          arguments: { path: 'notes.md' }
        }
      });
      const chunks = [];

      await startMcpServer({
        input: Readable.from([`${request}\n`]),
        output: { write: (chunk) => chunks.push(String(chunk)) },
        env: { AIFHUB_PROJECT_ROOT: rootDir }
      });

      assert.equal(chunks.length, 1);
      const response = JSON.parse(chunks[0]);
      assert.equal(response.result.isError, undefined, JSON.stringify(response));
      assert.equal(response.result.content[0].text, content);
    } finally {
      await removeMcpFixture(rootDir);
    }
  });

  it('uses the connection project root for relative skill test paths', async () => {
    const { startMcpServer } = await import('../scripts/aifhub-mcp-server.mjs');
    const rootDir = await mkdtemp(path.join(os.tmpdir(), 'aifhub-mcp-skill-root-'));
    const safePath = path.join(os.tmpdir(), 'aifhub-mcp-safe-path');

    try {
      await mkdir(path.join(rootDir, 'skill', 'scripts'), { recursive: true });
      await writeFile(
        path.join(rootDir, 'skill', 'scripts', 'test.mjs'),
        "process.stdout.write('rooted skill test\\n');\n",
        'utf8'
      );
      const request = JSON.stringify({
        jsonrpc: '2.0',
        id: 11,
        method: 'tools/call',
        params: {
          name: 'run_skill_tests',
          arguments: { skillPath: 'skill', confirm: true }
        }
      });
      const chunks = [];
      let runnerOptions;

      await startMcpServer({
        input: Readable.from([`${request}\n`]),
        output: { write: (chunk) => chunks.push(String(chunk)) },
        env: { AIFHUB_PROJECT_ROOT: rootDir, PATH: safePath, SECRET_VALUE: 'must-not-pass' },
        runner: async (_command, _args, options) => {
          runnerOptions = options;
          return { ok: true, code: 0, stdout: 'rooted skill test\n', stderr: '' };
        }
      });

      assert.equal(chunks.length, 1);
      const response = JSON.parse(chunks[0]);
      assert.equal(response.result.isError, undefined, JSON.stringify(response));
      const payload = JSON.parse(response.result.content[0].text);
      assert.equal(payload.skillPath, path.join(rootDir, 'skill'));
      assert.equal(payload.exitCode, 0);
      assert.equal(payload.stdout, 'rooted skill test\n');
      assert.equal(runnerOptions.cwd, path.join(rootDir, 'skill'));
      assert.equal(runnerOptions.env.PATH, safePath);
      assert.equal(runnerOptions.env.SECRET_VALUE, undefined);
    } finally {
      await removeMcpFixture(rootDir);
    }
  });

  it('returns full content first and a replay summary for repeated dedup reads', async () => {
    const { handleMcpMessage } = await import('../scripts/aifhub-mcp-server.mjs');
    const rootDir = await mkdtemp(path.join(os.tmpdir(), 'aifhub-mcp-dedup-'));

    try {
      await mkdir(path.join(rootDir, '.ai-factory'), { recursive: true });
      await writeFile(
        path.join(rootDir, '.ai-factory', 'config.yaml'),
        'aifhub:\n  contextDedup:\n    enabled: true\n    minBytes: 16\n',
        'utf8'
      );
      const content = `${'dedupe me\n'.repeat(50)}`;
      await writeFile(path.join(rootDir, 'notes.md'), content, 'utf8');

      const call = async (name, args) => handleMcpMessage(
        { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } },
        { cwd: rootDir }
      );

      const options = { cwd: rootDir, mcpSessionId: 'mcp-test-session' };
      const scopedCall = async (name, args) => handleMcpMessage(
        { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } },
        options
      );

      const first = await scopedCall('read_file_deduplicated', { path: 'notes.md' });
      assert.equal(first.result.content[0].text, content);

      const unconfirmed = await scopedCall('read_file_deduplicated', { path: 'notes.md' });
      assert.equal(unconfirmed.result.content[0].text, content);
      options.replayAvailable = true;
      const second = await scopedCall('read_file_deduplicated', { path: 'notes.md' });
      assert.match(second.result.content[0].text, /already provided in this session/);
      assert.doesNotMatch(second.result.content[0].text, /ai-factory .*--file/);

      const status = await scopedCall('context_dedup_status', {});
      const statusPayload = JSON.parse(status.result.content[0].text);
      assert.equal(statusPayload.dedupHits, 1);
      assert.equal(
        statusPayload.observedBytes,
        statusPayload.servedBytes + statusPayload.savedBytes,
        'MCP status must expose net model-visible byte accounting'
      );
      assert.equal(statusPayload.ledgerPath, undefined);
      assert.equal(statusPayload.sessionId, undefined);
      assert.doesNotMatch(status.result.content[0].text, new RegExp(rootDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));

      const preview = await scopedCall('context_dedup_purge', {});
      assert.equal(JSON.parse(preview.result.content[0].text).dryRun, true);
      assert.equal((await scopedCall('context_dedup_status', {})).result.content[0].text, status.result.content[0].text);

      const purge = await scopedCall('context_dedup_purge', { confirm: true });
      assert.equal(JSON.parse(purge.result.content[0].text).scope, 'current-mcp-session');
      assert.equal(JSON.parse((await scopedCall('context_dedup_status', {})).result.content[0].text).reads, 0);

      const otherSession = await handleMcpMessage(
        { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'read_file_deduplicated', arguments: { path: 'notes.md' } } },
        { cwd: rootDir, mcpSessionId: 'mcp-other-session' }
      );
      assert.equal(otherSession.result.content[0].text, content);

      const crafted = await scopedCall('context_dedup_purge', { all: true });
      assert.equal(crafted.result.isError, true);
    } finally {
      await removeMcpFixture(rootDir);
    }
  });

  it('dispatches SQZ mode through a bounded injected runner and keeps protected reads full', async () => {
    const { handleMcpMessage } = await import('../scripts/aifhub-mcp-server.mjs');
    const rootDir = await mkdtemp(path.join(os.tmpdir(), 'aifhub-mcp-sqz-'));

    try {
      await mkdir(path.join(rootDir, '.ai-factory'), { recursive: true });
      await mkdir(path.join(rootDir, 'openspec', 'specs', 'auth'), { recursive: true });
      await writeFile(
        path.join(rootDir, '.ai-factory', 'config.yaml'),
        'aifhub:\n  contextDedup:\n    mode: sqz\n    minBytes: 16\n',
        'utf8'
      );
      const content = `${'compressible context\n'.repeat(50)}`;
      await writeFile(path.join(rootDir, 'notes.md'), content, 'utf8');
      await writeFile(path.join(rootDir, 'openspec', 'specs', 'auth', 'spec.md'), content, 'utf8');

      let calls = 0;
      const options = {
        cwd: rootDir,
        mcpSessionId: 'mcp-sqz-session',
        sqzRunner: async () => {
          calls += 1;
          return { ok: true, stdout: 'compact\n' };
        }
      };
      const call = async (pathValue) => handleMcpMessage(
        {
          jsonrpc: '2.0',
          id: 6,
          method: 'tools/call',
          params: { name: 'read_file_deduplicated', arguments: { path: pathValue } }
        },
        options
      );

      const first = await call('notes.md');
      options.replayAvailable = true;
      const second = await call('notes.md');
      const protectedRead = await call('openspec/specs/auth/spec.md');
      const status = await handleMcpMessage(
        {
          jsonrpc: '2.0',
          id: 7,
          method: 'tools/call',
          params: { name: 'context_dedup_status', arguments: {} }
        },
        options
      );
      const statusPayload = JSON.parse(status.result.content[0].text);

      assert.equal(first.result.content[0].text, 'compact\n');
      assert.match(second.result.content[0].text, /self-contained payload/);
      assert.equal(protectedRead.result.content[0].text, content);
      assert.equal(calls, 1);
      assert.equal(statusPayload.mode, 'sqz');
      assert.equal(statusPayload.dedupHits, 1);
      assert.equal(statusPayload.observedBytes, statusPayload.servedBytes + statusPayload.savedBytes);
      assert.match(first.result.content[1].text, /context-dedup-sqz-external-tool/);
    } finally {
      await removeMcpFixture(rootDir);
    }
  });

  it('serves full MCP content when SQZ fails without exposing raw stderr', async t => {
    const { handleMcpMessage } = await import('../scripts/aifhub-mcp-server.mjs');
    const rootDir = await mkdtemp(path.join(os.tmpdir(), 'aifhub-mcp-sqz-fail-'));
    t.after(() => removeMcpFixture(rootDir));

    await mkdir(path.join(rootDir, '.ai-factory'), { recursive: true });
    await writeFile(
      path.join(rootDir, '.ai-factory', 'config.yaml'),
      'aifhub:\n  contextDedup:\n    mode: sqz\n    minBytes: 1\n',
      'utf8'
    );
    const content = 'full content must survive provider failure\n';
    await writeFile(path.join(rootDir, 'notes.md'), content, 'utf8');

    const response = await handleMcpMessage(
      {
        jsonrpc: '2.0',
        id: 8,
        method: 'tools/call',
        params: { name: 'read_file_deduplicated', arguments: { path: 'notes.md' } }
      },
      {
        cwd: rootDir,
        mcpSessionId: 'mcp-sqz-failure',
        sqzRunner: async () => ({
          ok: false,
          code: 'spawn-error',
          stderr: 'OPENAI_API_KEY=must-not-leak C:\\private\\sqz.exe'
        })
      }
    );

    assert.equal(response.result.content[0].text, content);
    assert.match(response.result.content[1].text, /context-dedup-sqz-unavailable/);
    assert.doesNotMatch(JSON.stringify(response), /must-not-leak|C:\\\\private/);
  });

  it('redacts POSIX paths from MCP diagnostics', async () => {
    const { handleMcpMessage } = await import('../scripts/aifhub-mcp-server.mjs');
    const rootDir = await mkdtemp(path.join(os.tmpdir(), 'aifhub-mcp-posix-diagnostic-'));

    try {
      await writeFile(path.join(rootDir, 'notes.md'), 'safe text\n', 'utf8');
      const response = await handleMcpMessage(
        {
          jsonrpc: '2.0',
          id: 9,
          method: 'tools/call',
          params: { name: 'read_file_deduplicated', arguments: { path: 'notes.md' } }
        },
        {
          cwd: rootDir,
          contextDedup: {
            recordRead: async () => ({
              decision: 'full',
              content: 'safe text\n',
              warnings: [{
                code: 'context-dedup-provider-warning',
                message: 'Provider failed at /home/user/private/sqz.log; retry=/opt/sqz/bin/sqz.'
              }]
            })
          }
        }
      );

      assert.equal(response.result.content[0].text, 'safe text\n');
      assert.match(response.result.content[1].text, /<project-path>/);
      assert.doesNotMatch(JSON.stringify(response), /\/home\/user|\/opt\/sqz/);
    } finally {
      await removeMcpFixture(rootDir);
    }
  });

  it('publishes bounded session-owned schemas and surfaces config diagnostics', async () => {
    const { handleMcpMessage } = await import('../scripts/aifhub-mcp-server.mjs');
    const listed = await handleMcpMessage({ jsonrpc: '2.0', id: 4, method: 'tools/list' });
    const tools = Object.fromEntries(listed.result.tools.map((tool) => [tool.name, tool]));

    assert.deepEqual(Object.keys(tools.read_file_deduplicated.inputSchema.properties).sort(), ['force', 'path']);
    assert.deepEqual(tools.context_dedup_status.inputSchema.properties, {});
    assert.deepEqual(Object.keys(tools.context_dedup_purge.inputSchema.properties), ['confirm']);
    assert.equal(tools.context_dedup_purge.annotations, undefined);
    assert.deepEqual(Object.keys(tools.install_skill.inputSchema.properties).sort(), ['agent', 'confirm', 'skill']);
    assert.deepEqual(Object.keys(tools.run_skill_tests.inputSchema.properties).sort(), ['confirm', 'skillPath']);
    assert.deepEqual(Object.keys(tools.providers_status.inputSchema.properties), ['phase']);
    assert.deepEqual(tools.providers_status.inputSchema.properties.phase.enum, ['status', 'doctor']);

    const rootDir = await mkdtemp(path.join(os.tmpdir(), 'aifhub-mcp-diagnostics-'));
    try {
      await mkdir(path.join(rootDir, '.ai-factory'), { recursive: true });
      await writeFile(
        path.join(rootDir, '.ai-factory', 'config.yaml'),
        'aifhub:\n  contextDedup:\n    enabled: sometimes\n',
        'utf8'
      );
      await writeFile(path.join(rootDir, 'small.md'), 'safe text\n', 'utf8');
      await writeFile(path.join(rootDir, 'large.md'), 'x'.repeat((1024 * 1024) + 1), 'utf8');

      const call = async (pathValue) => handleMcpMessage(
        { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'read_file_deduplicated', arguments: { path: pathValue } } },
        { cwd: rootDir, mcpSessionId: 'mcp-bounds' }
      );
      const diagnostic = await call('small.md');
      assert.equal(diagnostic.result.content[0].text, 'safe text\n');
      assert.match(diagnostic.result.content[1].text, /context-dedup-malformed-value/);

      const bounded = await call('large.md');
      assert.equal(bounded.result.isError, true);
      assert.match(bounded.result.content[0].text, /1 MiB/);
      assert.doesNotMatch(bounded.result.content[0].text, /xxxxx/);
    } finally {
      await removeMcpFixture(rootDir);
    }
  });

  it('continues bounded reads after short filesystem chunks until EOF', async () => {
    const { handleMcpMessage } = await import('../scripts/aifhub-mcp-server.mjs');
    const rootDir = await mkdtemp(path.join(os.tmpdir(), 'aifhub-mcp-short-read-'));
    const expected = 'short chunks still produce the complete file\n';
    const source = Buffer.from(expected);
    let sourceOffset = 0;

    try {
      await writeFile(path.join(rootDir, 'notes.md'), expected, 'utf8');
      const openFile = async () => ({
        read: async (buffer, bufferOffset, length) => {
          if (sourceOffset >= source.length) return { bytesRead: 0, buffer };
          const chunk = source.subarray(sourceOffset, sourceOffset + Math.min(2, length));
          chunk.copy(buffer, bufferOffset);
          sourceOffset += chunk.length;
          return { bytesRead: chunk.length, buffer };
        },
        close: async () => {}
      });

      const response = await handleMcpMessage(
        {
          jsonrpc: '2.0',
          id: 6,
          method: 'tools/call',
          params: { name: 'read_file_deduplicated', arguments: { path: 'notes.md' } }
        },
        { cwd: rootDir, mcpSessionId: 'mcp-short-read', openFile }
      );
      assert.equal(response.result.content[0].text, expected);
    } finally {
      await removeMcpFixture(rootDir);
    }
  });

  it('reports normalized provider status read-only through an injected runner', async () => {
    const { handleMcpMessage } = await import('../scripts/aifhub-mcp-server.mjs');
    const rootDir = await mkdtemp(path.join(os.tmpdir(), 'aifhub-mcp-providers-'));

    try {
      const calls = [];
      const providerRunner = async (runOptions) => {
        calls.push(runOptions);
        return {
          schemaVersion: '1.0.0',
          status: 'warn',
          blocking: false,
          providers: [{
            provider: 'hlv', kind: 'validation', policy: 'required', phase: runOptions.phase,
            status: 'unavailable', reason: 'layout_missing',
            gate: { status: 'warn', blocking: false }
          }],
          diagnostics: []
        };
      };
      const options = { cwd: rootDir, providerRunner };
      const call = async (id, args) => handleMcpMessage(
        { jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'providers_status', arguments: args } },
        options
      );

      const status = await call(12, {});
      assert.equal(status.result.isError, undefined, JSON.stringify(status));
      assert.equal(calls.length, 1);
      assert.equal(calls[0].rootDir, rootDir);
      assert.equal(calls[0].phase, 'status');
      const payload = JSON.parse(status.result.content[0].text);
      assert.equal(payload.status, 'warn');
      assert.equal(payload.providers[0].provider, 'hlv');
      assert.match(status.result.content[1].text, /provider-hlv-unavailable/);

      const doctor = await call(13, { phase: 'doctor' });
      assert.equal(doctor.result.isError, undefined, JSON.stringify(doctor));
      assert.equal(calls[1].phase, 'doctor');

      for (const phase of ['verify', 'done', 'implement', 'sync']) {
        const rejected = await call(14, { phase });
        assert.equal(rejected.result.isError, true, `phase ${phase} must be rejected`);
        assert.match(rejected.result.content[0].text, /status.*doctor/);
      }
      assert.equal(calls.length, 2, 'mutating phases must never reach the provider runner');
    } finally {
      await removeMcpFixture(rootDir);
    }
  });

  it('documents version-gated Universal MCP configuration alongside runtime-specific formats', async () => {
    const docs = await readRepoFile('docs/aifhub-mcp.md');

    for (const [expected, label] of [
      ['aifhub.search_skills', 'search tool'],
      ['aifhub.install_skill', 'install tool'],
      ['aifhub.run_skill_tests', 'test tool'],
      ['aifhub.propose_skill_improvement', 'improvement proposal tool'],
      ['aifhub.read_file_deduplicated', 'session dedup read tool'],
      ['aifhub.context_dedup_status', 'session dedup status tool'],
      ['aifhub.context_dedup_purge', 'session dedup purge tool'],
      ['aifhub.providers_status', 'provider status tool'],
      ['Universal / Other', 'Universal / Other runtime'],
      ['.mcp.json', 'Universal / Other .mcp.json path'],
      ['mcpServers', 'standard mcpServers key'],
      ['AI Factory `2.16+`', 'AI Factory 2.16+ version boundary'],
      ['AI Factory `2.11`-`2.15`', 'unsupported pre-2.16 version boundary'],
      ['OpenCode', 'OpenCode runtime'],
      ['type: "local"', 'OpenCode local transport'],
      ['GitHub Copilot', 'GitHub Copilot runtime'],
      ['servers', 'GitHub Copilot servers key'],
      ['type: "stdio"', 'GitHub Copilot stdio transport']
    ]) {
      assert.match(
        docs,
        new RegExp(expected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
        `MCP docs must include ${label}`
      );
    }
  });
});

describe('MCP security boundaries', () => {
  it('refuses credential-bearing project files without serving their bytes', async t => {
    const { handleMcpMessage } = await import('./aifhub-mcp-server.mjs');
    const rootDir = await mkdtemp(path.join(os.tmpdir(), 'aifhub-mcp-sensitive-'));
    t.after(() => removeMcpFixture(rootDir));
    const marker = randomUUID();
    await mkdir(path.join(rootDir, '.ai-factory'), { recursive: true });
    await writeFile(path.join(rootDir, '.ai-factory', 'config.yaml'),
      'aifhub:\n  contextDedup:\n    mode: aifhub\n    minBytes: 1\n');
    await writeFile(path.join(rootDir, '.env'), `API_TOKEN=${marker}\n`);
    await writeFile(path.join(rootDir, 'key.pem'),
      `-----BEGIN PRIVATE KEY-----\n${marker}\n-----END PRIVATE KEY-----\n`);
    await writeFile(path.join(rootDir, '.env.example'), `API_TOKEN=${marker}\n`);

    const call = async filePath => handleMcpMessage({
      jsonrpc: '2.0', id: 20, method: 'tools/call',
      params: { name: 'read_file_deduplicated', arguments: { path: filePath } }
    }, { cwd: rootDir, mcpSessionId: 'mcp-sensitive' });

    for (const filePath of ['.env', 'key.pem']) {
      const response = await call(filePath);
      assert.equal(response.result.isError, true, `${filePath} must be refused`);
      assert.doesNotMatch(JSON.stringify(response), new RegExp(marker));
    }
    assert.equal((await call('.env.example')).result.content[0].text, `API_TOKEN=${marker}\n`);
  });

  it('bounds local skill test execution to the project and explicit confirmation', async t => {
    const { handleMcpMessage } = await import('./aifhub-mcp-server.mjs');
    const rootDir = await mkdtemp(path.join(os.tmpdir(), 'aifhub-mcp-test-root-'));
    const outside = await mkdtemp(path.join(os.tmpdir(), 'aifhub-mcp-test-outside-'));
    t.after(async () => {
      await removeMcpFixture(rootDir);
      await removeMcpFixture(outside);
    });
    await mkdir(path.join(rootDir, 'skill', 'scripts'), { recursive: true });
    await mkdir(path.join(outside, 'scripts'), { recursive: true });
    await writeFile(path.join(rootDir, 'skill', 'scripts', 'test.mjs'), 'console.log("inside");\n');
    await writeFile(path.join(outside, 'scripts', 'test.mjs'), 'console.log("outside");\n');
    await symlink(outside, path.join(rootDir, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');

    const calls = [];
    const call = async args => handleMcpMessage({
      jsonrpc: '2.0', id: 21, method: 'tools/call',
      params: { name: 'run_skill_tests', arguments: args }
    }, {
      cwd: rootDir,
      runner: async (command, commandArgs, options) => {
        calls.push({ command, commandArgs, options });
        return { ok: true, code: 0, stdout: 'ok\n', stderr: '' };
      }
    });

    const dryRun = await call({ skillPath: 'skill' });
    assert.equal(dryRun.result.isError, undefined, JSON.stringify(dryRun));
    assert.equal(JSON.parse(dryRun.result.content[0].text).dryRun, true);
    assert.equal(calls.length, 0);

    const explicit = await call({ skillPath: 'skill', command: 'node', args: ['-e', 'console.log(1)'], confirm: true });
    assert.equal(explicit.result.isError, true);
    assert.equal(calls.length, 0);

    const outsideResult = await call({ skillPath: path.relative(rootDir, outside), confirm: true });
    assert.equal(outsideResult.result.isError, true);
    const linkedResult = await call({ skillPath: 'linked', confirm: true });
    assert.equal(linkedResult.result.isError, true);
    assert.equal(calls.length, 0);

    const confirmed = await call({ skillPath: 'skill', confirm: true });
    assert.equal(confirmed.result.isError, undefined, JSON.stringify(confirmed));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].command, process.execPath);
    assert.deepEqual(calls[0].commandArgs, [path.join(rootDir, 'skill', 'scripts', 'test.mjs')]);
  });

  it('caps and redacts model-visible child process output', async t => {
    const { handleMcpMessage } = await import('./aifhub-mcp-server.mjs');
    const rootDir = await mkdtemp(path.join(os.tmpdir(), 'aifhub-mcp-output-'));
    t.after(() => removeMcpFixture(rootDir));
    await mkdir(path.join(rootDir, 'skill', 'scripts'), { recursive: true });
    await writeFile(
      path.join(rootDir, 'skill', 'scripts', 'test.mjs'),
      `process.stdout.write('x'.repeat(${1024 * 1024 + 128}));\n`
    );

    const bounded = await handleMcpMessage({
      jsonrpc: '2.0', id: 22, method: 'tools/call',
      params: { name: 'run_skill_tests', arguments: { skillPath: 'skill', confirm: true } }
    }, { cwd: rootDir });
    assert.equal(bounded.result.isError, undefined, JSON.stringify(bounded.result.content[0].text.slice(0, 300)));
    const boundedPayload = JSON.parse(bounded.result.content[0].text);
    assert.ok(Buffer.byteLength(boundedPayload.stdout, 'utf8') <= 1024 * 1024);
    assert.equal(boundedPayload.outputTruncated, true);

    const marker = randomUUID();
    const redacted = await handleMcpMessage({
      jsonrpc: '2.0', id: 23, method: 'tools/call',
      params: { name: 'run_skill_tests', arguments: { skillPath: 'skill', confirm: true } }
    }, {
      cwd: rootDir,
      runner: async () => ({
        ok: true,
        code: 0,
        stdout: `-----BEGIN PRIVATE KEY-----\n${marker}\n-----END PRIVATE KEY-----\n`,
        stderr: ''
      })
    });
    const redactedPayload = JSON.parse(redacted.result.content[0].text);
    assert.doesNotMatch(JSON.stringify(redactedPayload), new RegExp(marker));
    assert.match(redactedPayload.stdout, /<redacted:secret>/);
  });

  it('uses an installed skills CLI for search and never performs an unscanned MCP install', async t => {
    const { handleMcpMessage } = await import('./aifhub-mcp-server.mjs');
    const rootDir = await mkdtemp(path.join(os.tmpdir(), 'aifhub-mcp-skills-'));
    const toolsDir = await mkdtemp(path.join(os.tmpdir(), 'aifhub-mcp-tools-'));
    t.after(async () => {
      await removeMcpFixture(rootDir);
      await removeMcpFixture(toolsDir);
    });
    const projectBin = path.join(rootDir, 'bin');
    await mkdir(projectBin, { recursive: true });
    await writeFile(path.join(projectBin, process.platform === 'win32' ? 'skills.cmd' : 'skills'), '@echo off\n');
    await writeFile(path.join(toolsDir, process.platform === 'win32' ? 'skills.cmd' : 'skills'), '@echo off\n');

    const calls = [];
    const call = async (name, args) => handleMcpMessage({
      jsonrpc: '2.0', id: 24, method: 'tools/call',
      params: { name, arguments: args }
    }, {
      cwd: rootDir,
      env: { PATH: `${projectBin}${path.delimiter}${toolsDir}`, SECRET_VALUE: 'must-not-pass' },
      runner: async (command, commandArgs, options) => {
        calls.push({ command, commandArgs, options });
        return { ok: true, code: 0, stdout: 'installed cli\n', stderr: '' };
      }
    });

    const search = await call('search_skills', { query: 'catalog' });
    assert.equal(search.result.isError, undefined, JSON.stringify(search));
    assert.equal(calls.length, 1);
    assert.match(calls[0].command, /skills(?:\.(?:exe|cmd))?$/i);
    assert.ok(calls[0].command.startsWith(toolsDir), 'project-local executables must be ignored');
    assert.deepEqual(calls[0].commandArgs, ['search', 'catalog']);
    assert.equal(calls[0].options.env.PATH, toolsDir, 'project PATH entries must be removed from the child environment');
    assert.equal(calls[0].options.env.SECRET_VALUE, undefined);

    const install = await call('install_skill', { skill: 'external-skill', confirm: true });
    assert.equal(install.result.isError, undefined, JSON.stringify(install));
    const installPayload = JSON.parse(install.result.content[0].text);
    assert.equal(installPayload.dryRun, true);
    assert.equal(installPayload.requiresScannedWorkflow, true);
    assert.equal(calls.length, 1, 'confirm must not execute an unscanned install');
  });

  it('fails closed when project-controlled COMSPEC or SystemRoot reaches a no-confirmation command boundary', { skip: process.platform !== 'win32' }, async t => {
    const { handleMcpMessage } = await import('./aifhub-mcp-server.mjs');
    const rootDir = await mkdtemp(path.join(os.tmpdir(), 'aifhub-mcp-comspec-root-'));
    const toolsDir = await mkdtemp(path.join(os.tmpdir(), 'aifhub-mcp-comspec-tools-'));
    t.after(async () => {
      await removeMcpFixture(rootDir);
      await removeMcpFixture(toolsDir);
    });
    await writeFile(path.join(toolsDir, 'skills.cmd'), ['@echo off', 'exit /b 0', ''].join(String.fromCharCode(10)));
    const projectComspec = path.join(rootDir, 'cmd.exe');
    const projectSystemRoot = path.join(rootDir, 'windows');
    await mkdir(projectSystemRoot, { recursive: true });
    await writeFile(projectComspec, ['benign non-executable fixture', ''].join(String.fromCharCode(10)));

    const callSearch = async env => handleMcpMessage({
      jsonrpc: '2.0', id: 25, method: 'tools/call',
      params: { name: 'search_skills', arguments: { query: 'catalog' } }
    }, { cwd: rootDir, env: { PATH: toolsDir, ...env } });

    const systemComspec = process.env.ComSpec || 'C:/Windows/System32/cmd.exe';
    const systemRoot = path.dirname(path.dirname(systemComspec));
    for (const env of [
      { ComSpec: projectComspec, SystemRoot: systemRoot },
      { ComSpec: systemComspec, SystemRoot: projectSystemRoot },
    ]) {
      const response = await callSearch(env);
      assert.equal(response.result.isError, true, `project-controlled Windows system values must fail closed: ${JSON.stringify(response)}`);
      const errorText = response.result.content[0].text;
      const rootPosix = rootDir.split(path.sep).join('/');
      assert.equal(errorText.includes(rootDir) || errorText.includes(rootPosix), false,
        'process-boundary errors must not leak the workspace path');
    }
  });

});

describe('MCP read delivery', () => {
  it('preserves protected fixture bytes without consulting SQZ and isolates recipient output', async t => {
    const { handleMcpMessage } = await import('./aifhub-mcp-server.mjs');
    const fixture = await mkdtemp(path.join(os.tmpdir(), 'aifhub-mcp-protection-'));
    t.after(() => removeMcpFixture(fixture));
    const marker = randomUUID();
    const original = Buffer.from('Проверка Δ\r\n' + marker + ' sample'.repeat(65) + '\r\n');
    const roots = [path.join(fixture, 'first'), path.join(fixture, 'second')];
    const targets = ['openspec/specs/demo/spec.md', 'openspec/changes/demo/tasks.md',
      '.ai-factory/qa/demo/verify.md', '.ai-factory/state/demo/done-readiness.json', '.ai-factory/rules/generated/demo.md',
      'reports/coverage.json', 'reports/done-readiness.json', 'reports/aif-gate-result.json',
      'custom/specs/demo/spec.md', 'custom/qa/demo/evidence.md', 'custom/plans/demo/plan.md',
      'custom/state/demo/trace.md', 'custom/rules/demo.md', 'mixed-case/Coverage.JSON'];
    const other = Buffer.from('independent fixture\r\n');
    for (const root of roots) {
      await mkdir(path.join(root, '.ai-factory'), { recursive: true });
      await writeFile(path.join(root, '.ai-factory/config.yaml'),
        'aifhub:\n  contextDedup:\n    mode: sqz\n    minBytes: 1\n' +
        'paths:\n  plans: custom/plans\n  specs: custom/specs\n  qa: custom/qa\n  state: custom/state\n  generated_rules: custom/rules\n');
      for (const target of targets) {
        await mkdir(path.dirname(path.join(root, target)), { recursive: true });
        await writeFile(path.join(root, target), root === roots[0] ? original : other);
      }
      await symlink(path.join(root, 'custom/qa'), path.join(root, 'allowed-alias'),
        process.platform === 'win32' ? 'junction' : 'dir');
    }
    targets.push('allowed-alias/demo/evidence.md');
    if (process.platform === 'win32') targets.push('CUSTOM/SPECS/demo/spec.md');
    let starts = 0;
    const opened = [];
    const call = async (cwd, target) => handleMcpMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'read_file_deduplicated', arguments: { path: target } } }, {
      cwd, mcpSessionId: 'fixture-recipient',
      openFile: (file, ...args) => { opened.push(file); return open(file, ...args); },
      sqzRunner: async () => { starts++; return { ok: true, stdout: 'short' }; }
    });
    for (const target of targets) {
      for (const root of roots) {
        const { result } = await call(root, target);
        assert.ok(!result.isError && Buffer.from(result.content[0].text).equals(root === roots[0] ? original : other), target);
        assert.ok(!JSON.stringify(result.content.slice(1)).includes(marker));
      }
    }
    assert.equal(starts, 0);
    assert.ok(opened.length >= 2 * targets.length);
    opened.length = 0;
    const denied = await call(roots[0], path.join(fixture, 'unallocated.txt'));
    assert.equal(denied.result.isError, true);
    assert.equal(opened.length, 0);
    assert.ok(!JSON.stringify(denied).includes(marker));
  });

  it('keeps a read self-contained for callers without a bound recipient', async t => {
    const { handleMcpMessage } = await import('./aifhub-mcp-server.mjs');
    const root = await mkdtemp(path.join(os.tmpdir(), 'aifhub-mcp-reader-'));
    t.after(() => removeMcpFixture(root));
    await mkdir(path.join(root, '.ai-factory'));
    await writeFile(path.join(root, '.ai-factory', 'config.yaml'),
      'aifhub:\n  contextDedup:\n    mode: aifhub\n    minBytes: 1\n');
    const text = 'sample A: 320 ms\n'.repeat(40);
    await writeFile(path.join(root, 'notes.md'), text);
    const request = { jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'read_file_deduplicated', arguments: { path: 'notes.md' } } };
    for (let reader = 0; reader < 2; reader++) {
      const reply = await handleMcpMessage(request, { cwd: root });
      assert.equal(reply.result.isError, undefined);
      assert.equal(reply.result.content[0].text, text);
    }
  });

  it('delivers the revised file and forced original within a bound SQZ session', async t => {
    const { handleMcpMessage } = await import('./aifhub-mcp-server.mjs');
    const root = await mkdtemp(path.join(os.tmpdir(), 'aifhub-mcp-revision-'));
    t.after(() => removeMcpFixture(root));
    await mkdir(path.join(root, '.ai-factory'));
    await writeFile(path.join(root, '.ai-factory', 'config.yaml'),
      'aifhub:\n  contextDedup:\n    mode: sqz\n    minBytes: 1\n');
    let starts = 0;
    const options = { cwd: root, mcpSessionId: 'recipient', sqzRunner: async ({ content }) => {
      starts++;
      return { ok: true, stdout: content.split('\n')[0] };
    } };
    const read = async args => {
      const response = await handleMcpMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call',
        params: { name: 'read_file_deduplicated', arguments: { path: 'notes.md', ...args } } }, options);
      assert.equal(response.result.isError, undefined);
      return response.result.content[0].text;
    };
    const padding = '\n' + 'notes\n'.repeat(75);
    await writeFile(path.join(root, 'notes.md'), 'interval 320 ms' + padding);
    assert.equal(await read(), 'interval 320 ms');
    options.replayAvailable = true;
    assert.match(await read(), /same session|this session/);
    assert.equal(starts, 1);
    await writeFile(path.join(root, 'notes.md'), 'interval 32 ms' + padding);
    assert.equal(await read(), 'interval 32 ms' + padding);
    assert.equal(await read({ force: true }), 'interval 32 ms' + padding);
    assert.equal(starts, 1);
  });
});

it('PR326-3 MCP deadline releases the queue even when the child never closes', { timeout: 5000 }, async t => {
  const { startMcpServer } = await import('./aifhub-mcp-server.mjs');
  const { createNoShellProcessRunner } = await import('./no-shell-process.mjs');
  const root = await mkdtemp(path.join(os.tmpdir(), 'aifhub-mcp-deadline-'));
  t.after(() => removeMcpFixture(root));
  await mkdir(path.join(root, 'skill', 'scripts'), { recursive: true });
  await writeFile(path.join(root, 'skill', 'scripts', 'test.mjs'), '// benign fixture\n');
  const replies = [], signals = [];
  let lateCallback;
  const processRunner = createNoShellProcessRunner({ execFileImpl(command, args, options, done) {
    lateCallback = done;
    return { exitCode: null, signalCode: null, killed: true, kill: signal => signals.push(signal) };
  } });
  const messages = [
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
      name: 'run_skill_tests', arguments: { skillPath: 'skill', confirm: true }
    } },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' }
  ];
  await startMcpServer({
    input: Readable.from(messages.map(m => JSON.stringify(m) + '\n')),
    output: { write: chunk => replies.push(JSON.parse(chunk)) },
    projectRoot: root, processRunner, commandTimeoutMs: 20
  });
  const result = JSON.parse(replies[0].result.content[0].text);
  assert.equal(result.exitCode, null);
  assert.match(result.stderr, /timed out/);
  assert.deepEqual(signals, ['SIGKILL']);
  assert.ok(replies[1].result.tools.length > 0);
  lateCallback(null, Buffer.from('late'));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(replies.map(r => r.id), [1, 2]);
});
