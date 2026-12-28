// aifhub-mcp-server.mjs - dependency-free stdio MCP server for AIFHub skill workflows
import { randomUUID } from 'node:crypto';
import { access, open, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import readline from 'node:readline';

import {
  purgeSession,
  readContextDedupPolicy,
  recordRead,
  resolveCanonicalTarget,
  summarizeSession
} from './context-dedup.mjs';
import { providerDiagnostics, runProviders } from './aifhub-providers.mjs';
import { createNoShellProcessRunner, processEnvironment } from './no-shell-process.mjs';

const SERVER_VERSION = '0.1.0';
const PROTOCOL_VERSION = '2024-11-05';
const DEFAULT_TIMEOUT_MS = 120000;
const MCP_READ_LIMIT_BYTES = 1024 * 1024;
const MCP_PROCESS_OUTPUT_LIMIT_BYTES = 1024 * 1024;
const PACKAGE_MANIFEST_LIMIT_BYTES = 64 * 1024;
const DEFAULT_MCP_SESSION_ID = `mcp-${randomUUID()}`;

const TOOL_DEFINITIONS = [
  {
    name: 'search_skills',
    description: 'Search the skills catalog through the installed skills CLI.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['query'],
      properties: {
        query: { type: 'string', description: 'Search query.' },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum results requested from the caller.' }
      }
    }
  },
  {
    name: 'install_skill',
    description: 'Prepare a scanned external-skill install handoff. MCP never executes installation.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['skill'],
      properties: {
        skill: { type: 'string', description: 'Skill name or source accepted by the skills CLI.' },
        agent: { type: 'string', description: 'Target skills CLI agent flag value.' },
        confirm: { type: 'boolean', description: 'Records an install request; execution still requires the scanned AIF workflow.' }
      }
    }
  },
  {
    name: 'run_skill_tests',
    description: 'Dry-run or execute a fixed test entrypoint inside the project root. Requires confirm: true.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        skillPath: { type: 'string', description: 'Project-relative skill directory. Defaults to the project root.' },
        confirm: { type: 'boolean', description: 'When true, execute the detected local test entrypoint.' }
      }
    }
  },
  {
    name: 'propose_skill_improvement',
    description: 'Return a structured improvement proposal for a skill without editing files.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['skillPath', 'issue', 'proposal'],
      properties: {
        skillPath: { type: 'string', description: 'Skill path or identifier.' },
        issue: { type: 'string', description: 'Problem or gap to address.' },
        proposal: { type: 'string', description: 'Proposed improvement.' },
        evidence: { type: 'string', description: 'Optional supporting evidence.' }
      }
    }
  },
  {
    name: 'read_file_deduplicated',
    description: 'Read a project file through the configured off, AIFHub, or user-owned SQZ context mode. Protected validation artifacts are always returned in full.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['path'],
      properties: {
        path: { type: 'string', description: 'Project-relative file path.' },
        force: { type: 'boolean', description: 'When true, return full content even if the digest is unchanged.' }
      }
    }
  },
  {
    name: 'context_dedup_status',
    description: 'Report effective mode and session totals: reads, dedup hits, observed/served/saved bytes and estimated saved tokens.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {}
    }
  },
  {
    name: 'context_dedup_purge',
    description: 'Preview deletion of this MCP connection ledger. Set confirm to true to delete it.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        confirm: { type: 'boolean', description: 'Omitted or false previews; true deletes only this MCP session ledger.' }
      }
    }
  },
  {
    name: 'providers_status',
    description: 'Report the normalized status of configured AIFHub validation and semantic model providers. Read-only: never runs validation gates, initialization, or evidence writes.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        phase: {
          type: 'string',
          enum: ['status', 'doctor'],
          description: 'Read-only provider phase. Defaults to status; doctor adds provider environment diagnostics.'
        }
      }
    }
  }
];

const PRIVATE_KEY_PATTERN = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/gi;
const SECRET_VALUE_PATTERNS = [
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bASIA[0-9A-Z]{16}\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bAIza[0-9A-Za-z_-]{20,}\b/g,
  /\bsk-[A-Za-z0-9_-]{20,}\b/g
];
const ANSI_ESCAPE_PATTERN = /\x1B\[[0-?]*[ -/]*[@-~]/g;
const CONTROL_CHARACTER_PATTERN = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;

function normalizedRelativePath(value) {
  return String(value ?? '').replace(/\\/g, '/').normalize('NFKC').toLowerCase();
}

function sensitiveFileReason(relativePath) {
  const normalized = normalizedRelativePath(relativePath).replace(/^\/+/, '');
  const parts = normalized.split('/').filter(Boolean);
  const base = parts.at(-1) ?? '';
  const credentialConfig = new Set(['.npmrc', '.pypirc', '.netrc', '.git-credentials']);
  const privateKeyNames = /^(id_rsa|id_dsa|id_ecdsa|id_ed25519)(?:\.|$)|\.(pem|key|p12|pfx|jks|keystore|ppk)$/i;

  if ((base === '.env' || base === '.envrc' || base.startsWith('.env.'))
    && !/^\.env\.(example|sample|template)(?:\.|$)/.test(base)) return 'environment-file';
  if (privateKeyNames.test(base)) return 'private-key-material';
  if (credentialConfig.has(base) || base === 'credentials') return 'credential-file';
  if (parts.includes('.ssh') || parts.includes('.aws') || parts.includes('.azure') || parts.includes('.kube')
    || parts.includes('.gnupg')) return 'credential-store';
  if (normalized.includes('/.docker/config.json') || normalized === '.docker/config.json'
    || normalized.includes('/.config/gh/hosts.yml') || normalized === '.config/gh/hosts.yml'
    || normalized.includes('/.config/gcloud/')) return 'credential-store';
  return null;
}

function containsSensitiveMaterial(text) {
  const value = String(text ?? '');
  PRIVATE_KEY_PATTERN.lastIndex = 0;
  if (PRIVATE_KEY_PATTERN.test(value)) return true;
  return SECRET_VALUE_PATTERNS.some((pattern) => {
    pattern.lastIndex = 0;
    return pattern.test(value);
  });
}

function redactSensitiveMaterial(text) {
  let result = String(text ?? '').replace(ANSI_ESCAPE_PATTERN, '');
  PRIVATE_KEY_PATTERN.lastIndex = 0;
  result = result.replace(PRIVATE_KEY_PATTERN, '<redacted:secret>');
  for (const pattern of SECRET_VALUE_PATTERNS) {
    pattern.lastIndex = 0;
    result = result.replace(pattern, '<redacted:secret>');
  }
  return result.replace(CONTROL_CHARACTER_PATTERN, '');
}

function capUtf8Text(text, limitBytes) {
  const buffer = Buffer.from(String(text ?? ''), 'utf8');
  if (buffer.length <= limitBytes) return { text: buffer.toString('utf8'), truncated: false };
  return { text: buffer.subarray(0, limitBytes).toString('utf8'), truncated: true };
}

function debugMcpFix(options, event, fields = {}) {
  const environment = options.env ?? process.env;
  if (options.logFix !== true && environment.AIFHUB_MCP_DEBUG !== '1') return;
  const logger = options.logger ?? console.error;
  logger(`[FIX:sec-mcp-boundary] ${event} ${JSON.stringify(fields)}`);
}

function isInsideDirectory(candidate, root) {
  const normalize = value => {
    const resolved = path.resolve(value);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  const relative = path.relative(normalize(root), normalize(candidate));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function canonicalizeEnvironmentKey(env, canonicalKey) {
  let found = false;
  let value;
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() !== canonicalKey.toUpperCase()) continue;
    if (!found) value = env[key];
    found = true;
    delete env[key];
  }
  if (found) env[canonicalKey] = value;
  return { found, value };
}

async function resolveTrustedOutsideProject(value, projectRoot, label) {
  if (typeof value !== 'string' || value.trim().length === 0 || !path.isAbsolute(value)) {
    throw new Error(`${label} must be a trusted absolute path outside the project root.`);
  }
  const resolvedValue = await realpath(value).catch(() => path.resolve(value));
  const resolvedRoot = await realpath(projectRoot).catch(() => path.resolve(projectRoot));
  if (isInsideDirectory(resolvedValue, resolvedRoot)) {
    throw new Error(`${label} must resolve outside the project root.`);
  }
  return resolvedValue;
}

async function validateWindowsSystemEnvironment(env, projectRoot) {
  if (process.platform !== 'win32') return;

  const comspec = canonicalizeEnvironmentKey(env, 'ComSpec');
  const comspecCandidate = comspec.found ? comspec.value : process.env.ComSpec;
  const resolvedComspec = await resolveTrustedOutsideProject(comspecCandidate, projectRoot, 'COMSPEC');
  if (path.win32.basename(resolvedComspec).toLowerCase() !== 'cmd.exe') {
    throw new Error('COMSPEC must resolve to the trusted Windows cmd.exe outside the project root.');
  }
  if (!await stat(resolvedComspec).then(info => info.isFile()).catch(() => false)) {
    throw new Error('COMSPEC must resolve to an existing trusted cmd.exe file.');
  }
  env.ComSpec = resolvedComspec;

  for (const canonicalKey of ['SystemRoot', 'WINDIR']) {
    const entry = canonicalizeEnvironmentKey(env, canonicalKey);
    if (!entry.found) continue;
    const resolvedDirectory = await resolveTrustedOutsideProject(entry.value, projectRoot, canonicalKey);
    if (!await stat(resolvedDirectory).then(info => info.isDirectory()).catch(() => false)) {
      throw new Error(`${canonicalKey} must resolve to an existing directory outside the project root.`);
    }
    env[canonicalKey] = resolvedDirectory;
  }
}

async function resolveInstalledCommand(name, { cwd, env, projectRoot }) {
  if (!/^[a-z0-9_.-]+$/i.test(name)) return null;
  const environment = env ?? process.env;
  const pathKey = Object.keys(environment).find((key) => key.toLowerCase() === 'path');
  const root = path.resolve(projectRoot ?? cwd ?? process.cwd());
  const launchCwd = path.resolve(cwd ?? root);
  for (const directory of String(environment[pathKey] ?? '').split(path.delimiter)) {
    if (!directory || !path.isAbsolute(directory)) continue;
    const resolvedDirectory = await realpath(directory).catch(() => path.resolve(directory));
    if (isInsideDirectory(resolvedDirectory, root) || isInsideDirectory(resolvedDirectory, launchCwd)) continue;
    const candidates = process.platform === 'win32'
      ? [`${name}.exe`, `${name}.cmd`, name]
      : [name];
    for (const candidateName of candidates) {
      const candidate = path.join(resolvedDirectory, candidateName);
      try {
        if ((await stat(candidate)).isFile()) return candidate;
      } catch { /* Continue through the explicit PATH. */ }
    }
  }
  return null;
}

function processResultForModel(result) {
  const code = result?.code ?? result?.exitCode ?? null;
  const outputTruncated = result?.outputTruncated === true
    || result?.stdoutTruncated === true
    || result?.stderrTruncated === true;
  const stderrParts = [String(result?.stderr ?? '')];
  if (result?.timedOut === true) stderrParts.push('Process timed out.');
  if (typeof result?.processCode === 'string' && result.processCode) stderrParts.push(`process-error:${result.processCode}`);
  if (outputTruncated) stderrParts.push('Process output exceeded the 1 MiB model-visible limit.');
  const stdout = capUtf8Text(redactSensitiveMaterial(result?.stdout), MCP_PROCESS_OUTPUT_LIMIT_BYTES);
  const stderr = capUtf8Text(redactSensitiveMaterial(stderrParts.filter(Boolean).join('\n')), MCP_PROCESS_OUTPUT_LIMIT_BYTES);
  return {
    ok: result?.ok === true || (code === 0 && result?.processCode == null && result?.timedOut !== true),
    code,
    stdout: stdout.text,
    stderr: stderr.text,
    outputTruncated: outputTruncated || stdout.truncated || stderr.truncated
  };
}

async function filteredProcessEnvironment(options, { cwd, projectRoot } = {}) {
  const env = processEnvironment(options.env ?? process.env);
  const root = path.resolve(projectRoot ?? cwd ?? options.cwd ?? process.cwd());
  if (process.platform === 'win32') {
    canonicalizeEnvironmentKey(env, 'PATH');
    canonicalizeEnvironmentKey(env, 'PATHEXT');
    try {
      await validateWindowsSystemEnvironment(env, root);
    } catch (error) {
      debugMcpFix(options, 'process-boundary-error', { input: 'windows-system-environment', error: 'untrusted-system-root-or-comspec' });
      throw error;
    }
  }

  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path');
  if (!pathKey) return env;
  const launchCwd = path.resolve(cwd ?? root);
  const safeDirectories = [];
  for (const directory of String(env[pathKey]).split(path.delimiter)) {
    if (!directory || !path.isAbsolute(directory)) continue;
    const resolvedDirectory = await realpath(directory).catch(() => path.resolve(directory));
    if (isInsideDirectory(resolvedDirectory, root) || isInsideDirectory(resolvedDirectory, launchCwd)) continue;
    safeDirectories.push(directory);
  }
  env[pathKey] = safeDirectories.join(path.delimiter);
  debugMcpFix(options, 'process-environment-filtered', {
    input: 'process-environment',
    pathEntries: safeDirectories.length,
    windowsSystemEnvironmentValidated: process.platform === 'win32'
  });
  return env;
}

function assertString(value, name) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${name} must be a non-empty string`);
  }
  return value.trim();
}

function textResult(text) {
  return {
    content: [{ type: 'text', text }]
  };
}

function textResultWithDiagnostics(text, diagnostics) {
  const result = textResult(text);
  if (diagnostics.length > 0) {
    result.content.push({
      type: 'text',
      text: diagnostics.map((entry) => `[${entry.code}] ${entry.message}`).join('\n')
    });
  }
  return result;
}

function sanitizeDiagnostics(diagnostics) {
  return diagnostics
    .filter((entry) => entry && typeof entry.code === 'string' && typeof entry.message === 'string')
    .map((entry) => {
      if (entry.code === 'context-dedup-config-unreadable') {
        return { code: entry.code, message: 'Context dedup config could not be read; defaults were used.' };
      }
      if (entry.code === 'context-dedup-ledger-unreadable' || entry.code === 'context-dedup-ledger-unwritable') {
        return { code: entry.code, message: 'Context dedup ledger was unavailable; full content was served.' };
      }
      return {
        code: entry.code,
        message: entry.message
          .replace(/[A-Za-z]:[\\/][^\s]*/g, '<project-path>')
          .replace(/\\\\[^\s]+/g, '<project-path>')
          .replace(/(^|[\s"'(=:])\/(?!\/)[^\s"'`)]+/g, '$1<project-path>')
      };
    });
}

function assertAllowedKeys(args, allowed) {
  const unknown = Object.keys(args ?? {}).filter((key) => !allowed.includes(key));
  if (unknown.length > 0) {
    throw new Error(`Unknown argument${unknown.length === 1 ? '' : 's'}: ${unknown.join(', ')}`);
  }
}

async function readCappedText(absolutePath, limitBytes, openFile) {
  const handle = await openFile(absolutePath, 'r');
  try {
    const buffer = Buffer.alloc(limitBytes + 1);
    let totalBytes = 0;
    while (totalBytes < buffer.length) {
      const { bytesRead } = await handle.read(
        buffer,
        totalBytes,
        buffer.length - totalBytes,
        totalBytes
      );
      if (bytesRead === 0) break;
      totalBytes += bytesRead;
    }
    if (totalBytes > limitBytes) {
      throw new Error('read_file_deduplicated is limited to 1 MiB; use a bounded or native file reader for larger files.');
    }
    return buffer.subarray(0, totalBytes).toString('utf8');
  } finally {
    await handle.close();
  }
}

function jsonText(value) {
  return JSON.stringify(value, null, 2);
}

async function runCommand(command, args, options = {}) {
  const timeoutMs = options.timeoutMs || DEFAULT_TIMEOUT_MS;
  const cwd = options.cwd || process.cwd();
  const env = await filteredProcessEnvironment(options, { cwd, projectRoot: options.projectRoot });
  const runner = options.processRunner ?? createNoShellProcessRunner({
    environment: env,
    comSpec: env.ComSpec
  });
  let child, timer;
  // execFile's timeout sends a signal but its callback still waits for close.
  // Keep the sequential MCP loop independent of that callback.
  const deadline = new Promise(resolve => {
    timer = setTimeout(() => {
      resolve({ exitCode: null, timedOut: true, processCode: 'ETIMEDOUT' });
      if (child && child.exitCode == null && child.signalCode == null) {
        try { child.kill('SIGKILL'); } catch { /* The process may already have exited. */ }
      }
    }, timeoutMs);
  });
  try {
    const running = runner({
      command, args, cwd, timeoutMs, maxBuffer: MCP_PROCESS_OUTPUT_LIMIT_BYTES,
      onChild: process => { child = process; }
    });
    return processResultForModel(await Promise.race([running, deadline]));
  } finally {
    clearTimeout(timer);
  }
}

async function hasFile(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function installedCommand(name, options, cwd, projectRoot) {
  const resolver = options.commandResolver
    ?? ((value) => resolveInstalledCommand(value, { cwd, env: options.env, projectRoot }));
  const resolved = await resolver(name, { cwd, env: options.env, projectRoot });
  if (!resolved) {
    debugMcpFix(options, 'process-boundary-error', { input: name, error: 'installed-cli-unavailable' });
    throw new Error(`${name} is unavailable; MCP uses an installed executable and never downloads one.`);
  }
  return resolved;
}

async function searchSkills(args, options = {}) {
  assertAllowedKeys(args, ['query', 'limit']);
  const query = assertString(args.query, 'query');
  const limit = Number.isInteger(args.limit) ? args.limit : 10;
  if (limit < 1 || limit > 50) throw new Error('limit must be an integer from 1 through 50');
  const rootDir = path.resolve(options.cwd ?? process.cwd());
  const command = await installedCommand('skills', options, rootDir, rootDir);
  const runner = options.runner || runCommand;
  const result = processResultForModel(await runner(command, ['search', query], {
    cwd: rootDir,
    timeoutMs: options.commandTimeoutMs ?? DEFAULT_TIMEOUT_MS,
    processRunner: options.processRunner,
    env: await filteredProcessEnvironment(options, { cwd: rootDir, projectRoot: rootDir }),
    projectRoot: rootDir
  }));
  debugMcpFix(options, 'process-boundary', {
    input: 'search_skills',
    exitCode: result.code,
    outputTruncated: result.outputTruncated
  });

  return textResult(jsonText({
    query,
    requestedLimit: limit,
    command: 'skills search <query>',
    exitCode: result.code,
    stdout: result.stdout,
    stderr: result.stderr,
    outputTruncated: result.outputTruncated
  }));
}

async function installSkill(args, options = {}) {
  assertAllowedKeys(args, ['skill', 'agent', 'confirm']);
  const skill = assertString(args.skill, 'skill');
  const agent = typeof args.agent === 'string' && args.agent.trim() ? args.agent.trim() : null;
  const commandArgs = ['install'];
  if (agent) commandArgs.push('--agent', agent);
  commandArgs.push(skill);
  debugMcpFix(options, 'skill-acquisition', {
    input: 'install_skill',
    confirmRequested: args.confirm === true,
    outcome: 'scanned-workflow-required'
  });

  return textResult(jsonText({
    dryRun: true,
    requiresScannedWorkflow: true,
    confirmRequested: args.confirm === true,
    reason: 'MCP never executes external skill installs. Run this command through the AIF workflow so security-scan.py can evaluate the installed path and cleanup-blocked-skill.py can remove a blocked result.',
    command: ['skills', ...commandArgs].join(' ')
  }));
}

async function resolveTestCommand(skillPath, options = {}) {
  const projectRoot = options.projectRoot ?? skillPath;
  const packageJsonPath = path.join(skillPath, 'package.json');
  if (await hasFile(packageJsonPath)) {
    const packageTarget = await resolveCanonicalTarget(projectRoot, packageJsonPath);
    const packageJson = JSON.parse(await readCappedText(packageTarget.absolutePath, PACKAGE_MANIFEST_LIMIT_BYTES, open));
    if (packageJson.scripts && typeof packageJson.scripts.test === 'string') {
      const npm = await installedCommand('npm', options, skillPath, projectRoot);
      return { command: npm, args: ['test'] };
    }
  }

  const testScript = path.join(skillPath, 'scripts', 'test.mjs');
  if (await hasFile(testScript)) {
    const scriptTarget = await resolveCanonicalTarget(projectRoot, testScript);
    if (!(await stat(scriptTarget.absolutePath)).isFile()) throw new Error('scripts/test.mjs must resolve to a file inside the project root');
    return { command: process.execPath, args: [scriptTarget.absolutePath] };
  }

  throw new Error('No supported test entrypoint detected. Use package.json scripts.test or scripts/test.mjs inside the project.');
}

async function runSkillTests(args, options = {}) {
  assertAllowedKeys(args, ['skillPath', 'confirm']);
  const rootDir = path.resolve(options.cwd ?? process.cwd());
  const target = await resolveCanonicalTarget(rootDir, typeof args.skillPath === 'string' && args.skillPath ? args.skillPath : '.');
  const metadata = await stat(target.absolutePath);
  if (!metadata.isDirectory()) throw new Error('skillPath must resolve to a directory inside the project root');
  const testCommand = await resolveTestCommand(target.absolutePath, { ...options, projectRoot: rootDir });

  if (args.confirm !== true) {
    debugMcpFix(options, 'process-boundary', { input: 'run_skill_tests', outcome: 'dry-run' });
    return textResult(jsonText({
      dryRun: true,
      requiresConfirmation: true,
      skillPath: target.absolutePath,
      command: [testCommand.command, ...testCommand.args].join(' ')
    }));
  }

  const runner = options.runner || runCommand;
  const result = processResultForModel(await runner(testCommand.command, testCommand.args, {
    cwd: target.absolutePath,
    timeoutMs: options.commandTimeoutMs ?? DEFAULT_TIMEOUT_MS,
    processRunner: options.processRunner,
    env: await filteredProcessEnvironment(options, { cwd: target.absolutePath, projectRoot: rootDir }),
    projectRoot: rootDir
  }));
  debugMcpFix(options, 'process-boundary', {
    input: 'run_skill_tests',
    exitCode: result.code,
    outputTruncated: result.outputTruncated
  });

  return textResult(jsonText({
    dryRun: false,
    skillPath: target.absolutePath,
    command: [testCommand.command, ...testCommand.args].join(' '),
    exitCode: result.code,
    stdout: result.stdout,
    stderr: result.stderr,
    outputTruncated: result.outputTruncated
  }));
}

async function proposeSkillImprovement(args) {
  const skillPath = assertString(args.skillPath, 'skillPath');
  const issue = assertString(args.issue, 'issue');
  const proposal = assertString(args.proposal, 'proposal');
  const evidence = typeof args.evidence === 'string' && args.evidence.trim() ? args.evidence.trim() : 'Not provided.';

  return textResult(`## Skill Improvement Proposal

Skill: ${skillPath}

Problem:
${issue}

Proposal:
${proposal}

Evidence:
${evidence}

Next step:
Review the proposal, then apply it through the normal repository workflow with tests.`);
}

async function readFileDeduplicated(args, options = {}) {
  assertAllowedKeys(args, ['path', 'force']);
  const filePath = assertString(args.path, 'path');
  const dedup = options.contextDedup ?? { recordRead, summarizeSession, purgeSession };
  const rootDir = path.resolve(options.cwd ?? process.cwd());
  const policy = await readContextDedupPolicy({ rootDir });
  const target = await resolveCanonicalTarget(rootDir, filePath);
  const sensitiveReason = sensitiveFileReason(target.relativePath);
  if (sensitiveReason) {
    debugMcpFix(options, 'sensitive-read-refused', { input: 'read_file_deduplicated', reason: sensitiveReason });
    throw new Error('read_file_deduplicated refuses credential-bearing or private-key files; use a secret store or an explicit local viewer.');
  }
  const content = await readCappedText(target.absolutePath, MCP_READ_LIMIT_BYTES, options.openFile ?? open);
  if (containsSensitiveMaterial(content)) {
    debugMcpFix(options, 'sensitive-read-refused', { input: 'read_file_deduplicated', reason: 'credential-pattern' });
    throw new Error('read_file_deduplicated refuses files containing private-key or credential material.');
  }
  const result = await dedup.recordRead({
    filePath,
    content,
    policy,
    sessionId: options.mcpSessionId ?? DEFAULT_MCP_SESSION_ID,
    replayAvailable: Boolean(options.mcpSessionId) && options.replayAvailable === true,
    force: args.force === true,
    rootDir,
    sqzRunner: options.sqzRunner,
    sqzTimeoutMs: options.sqzTimeoutMs,
    sqzMaxOutputBytes: options.sqzMaxOutputBytes,
    env: options.env
  });

  const diagnostics = sanitizeDiagnostics([...(policy.diagnostics ?? []), ...(result.warnings ?? [])]);
  if (result.decision === 'deduplicated') {
    return textResultWithDiagnostics(result.replay?.text ?? result.content ?? '', diagnostics);
  }

  return textResultWithDiagnostics(result.content ?? '', diagnostics);
}

async function contextDedupStatus(args, options = {}) {
  assertAllowedKeys(args, []);
  const dedup = options.contextDedup ?? { recordRead, summarizeSession, purgeSession };
  const rootDir = options.cwd ?? process.cwd();
  const policy = await readContextDedupPolicy({ rootDir });
  const summary = await dedup.summarizeSession({
    sessionId: options.mcpSessionId ?? DEFAULT_MCP_SESSION_ID,
    policy,
    rootDir
  });

  const { sessionId, ledgerPath, warnings, ...publicSummary } = summary;
  return textResultWithDiagnostics(
    jsonText(publicSummary),
    sanitizeDiagnostics([...(policy.diagnostics ?? []), ...(warnings ?? [])])
  );
}

async function contextDedupPurge(args, options = {}) {
  assertAllowedKeys(args, ['confirm']);
  if (args.confirm !== true) {
    return textResult(jsonText({
      dryRun: true,
      scope: 'current-mcp-session',
      requiresConfirmation: true
    }));
  }

  const dedup = options.contextDedup ?? { recordRead, summarizeSession, purgeSession };
  const rootDir = options.cwd ?? process.cwd();
  const policy = await readContextDedupPolicy({ rootDir });
  await dedup.purgeSession({
    sessionId: options.mcpSessionId ?? DEFAULT_MCP_SESSION_ID,
    policy,
    rootDir
  });

  return textResult(jsonText({ dryRun: false, scope: 'current-mcp-session', removed: true }));
}

async function providersStatus(args, options = {}) {
  assertAllowedKeys(args, ['phase']);
  const phase = args.phase === undefined ? 'status' : args.phase;
  if (!['status', 'doctor'].includes(phase)) {
    throw new Error('phase must be "status" or "doctor"');
  }
  const rootDir = options.cwd ?? process.cwd();
  const runner = options.providerRunner ?? runProviders;
  const result = await runner({ rootDir, phase });
  const text = jsonText(result);
  if (Buffer.byteLength(text, 'utf8') > MCP_READ_LIMIT_BYTES) {
    throw new Error('providers_status output exceeded the 1 MiB limit.');
  }
  return textResultWithDiagnostics(text, sanitizeDiagnostics(providerDiagnostics(result)));
}

const TOOL_HANDLERS = {
  search_skills: searchSkills,
  install_skill: installSkill,
  run_skill_tests: runSkillTests,
  propose_skill_improvement: proposeSkillImprovement,
  read_file_deduplicated: readFileDeduplicated,
  context_dedup_status: contextDedupStatus,
  context_dedup_purge: contextDedupPurge,
  providers_status: providersStatus
};

function success(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function failure(id, code, message, data) {
  const error = { code, message };
  if (data !== undefined) error.data = data;
  return { jsonrpc: '2.0', id: id ?? null, error };
}

export async function handleMcpMessage(message, options = {}) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) {
    return failure(null, -32600, 'Invalid Request');
  }

  const { id, method, params } = message;
  if (typeof method !== 'string') {
    return failure(id, -32600, 'Invalid Request');
  }

  if (id === undefined && method.startsWith('notifications/')) {
    return null;
  }

  if (method === 'initialize') {
    return success(id, {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: { tools: {} },
      serverInfo: { name: 'aifhub-mcp', version: SERVER_VERSION }
    });
  }

  if (method === 'tools/list') {
    return success(id, { tools: TOOL_DEFINITIONS });
  }

  if (method === 'tools/call') {
    const name = params && params.name;
    const toolArgs = params && params.arguments ? params.arguments : {};
    const handler = TOOL_HANDLERS[name];
    if (!handler) {
      return failure(id, -32602, `Unknown tool: ${name}`);
    }

    try {
      const result = await handler(toolArgs, options);
      return success(id, result);
    } catch (err) {
      return success(id, {
        isError: true,
        content: [{ type: 'text', text: err.message }]
      });
    }
  }

  return failure(id, -32601, `Method not found: ${method}`);
}

export async function startMcpServer({
  input = process.stdin,
  output = process.stdout,
  projectRoot,
  cwd,
  env = process.env,
  runner,
  processRunner,
  commandTimeoutMs
} = {}) {
  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  const mcpSessionId = `mcp-${randomUUID()}`;
  const configuredRoot = typeof env?.AIFHUB_PROJECT_ROOT === 'string'
    ? env.AIFHUB_PROJECT_ROOT.trim()
    : '';
  const resolvedProjectRoot = path.resolve(projectRoot ?? cwd ?? (configuredRoot || process.cwd()));
  for await (const line of rl) {
    if (!line.trim()) continue;
    let message;
    try {
      message = JSON.parse(line);
    } catch (err) {
      output.write(`${JSON.stringify(failure(null, -32700, 'Parse error', err.message))}\n`);
      continue;
    }

    const response = await handleMcpMessage(message, {
      mcpSessionId,
      // The stdio connection owns its ledger but cannot observe client context resets.
      replayAvailable: false,
      cwd: resolvedProjectRoot,
      env,
      runner,
      processRunner,
      commandTimeoutMs
    });
    if (response) {
      output.write(`${JSON.stringify(response)}\n`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await startMcpServer({
    projectRoot: process.env.AIFHUB_PROJECT_ROOT?.trim() || process.cwd()
  });
}
