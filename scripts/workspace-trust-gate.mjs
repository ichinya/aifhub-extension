// Read-only bounded inspector for native agent and IDE startup configurations
// (issue #324). Never imports child_process or network APIs, never resolves
// symlinks/junctions or mutates external configs, and redacts secrets/profile paths.
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readdir, realpath, rename, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { TextDecoder } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { canonical, digest, identifier, portablePath, requireValue, WorkflowError } from './workflow-state-store.mjs';
import { jsonValue } from './qa-manifest-store.mjs';
import { ensureRuntimeGitignore } from './runtime-gitignore.mjs';
import { parseStrictJson } from './json-strict.mjs';
import { validateJsonAgainstSchema } from './json-schema-subset.mjs';
import { parseToolConfig } from './tool-config.mjs';
import { parseProviderConfig } from './provider-policy.mjs';
import { parseSimpleYaml } from './simple-yaml.mjs';

export const POLICY_SCHEMA = 'aifhub.agent_configuration_integrity_policy.v1';
export const INVENTORY_SCHEMA = 'aifhub.workspace_trust_inventory.v1';
export const DECISION_SCHEMA = 'aifhub.workspace_trust_decision.v1';
export const CONSUMPTION_SCHEMA = 'aifhub.workspace_trust_consumption.v1';
export const TRUST_STATE_NAMESPACE = 'workspace-trust';
export const HANDOFF_SCHEMA = 'aifhub.workspace_trust_handoff.v1';
export const TRANSPORT_TYPES = Object.freeze(['interactive', 'headless', 'sdk', 'cli-dispatch', 'host-adapter']);
export const RELOAD_MODES = Object.freeze(['startup', 'restart', 'live-reload']);
export const CONSUMPTION_CHECKPOINTS = Object.freeze([
  'pre_dispatch',
  'reload',
  'execution_start',
  'delivery_prepare',
  'isolation_preflight',
  'isolation_start',
  'isolation_resume'
]);
const HEX64_RE = /^[a-f0-9]{64}$/;

export const MAX_CONFIG_BYTES = 1024 * 1024;
export const MAX_TARGET_BYTES = 8 * 1024 * 1024;
export const MAX_DIR_ENTRIES = 512;

export const SCOPE_ORDER = Object.freeze(['managed', 'user', 'parent', 'project', 'local']);

export const AGREED_FORMAT_IDS = Object.freeze([
  'ai_factory_json',
  'ai_factory_config_yaml',
  'claude_mcp_json',
  'claude_settings_json',
  'claude_settings_local_json',
  'codex_config_toml',
  'codex_agents_mcp_json',
  'codex_agent_toml',
  'opencode_json',
  'vscode_mcp_json',
  'vscode_tasks_json',
  'cursor_mcp_json',
  'instruction_only_agents_md',
  'instruction_only_claude_md',
  'instruction_only_skill_md',
  'instruction_only_cursorrules',
  'instruction_only_cursor_rules_md'
]);

export const SOURCE_FORMAT_MATRIX = Object.freeze({
  ai_factory_json: Object.freeze({ runtime: 'ai-factory', paths: Object.freeze(['.ai-factory.json']), category: 'executable_trigger', scopes: Object.freeze(['project']) }),
  ai_factory_config_yaml: Object.freeze({ runtime: 'ai-factory', paths: Object.freeze(['.ai-factory/config.yaml']), category: 'executable_trigger', scopes: Object.freeze(['project']) }),
  claude_mcp_json: Object.freeze({ runtime: 'claude', paths: Object.freeze(['.mcp.json']), category: 'executable_trigger', scopes: Object.freeze(['managed', 'user', 'parent', 'project']) }),
  claude_settings_json: Object.freeze({ runtime: 'claude', paths: Object.freeze(['.claude/settings.json']), category: 'executable_trigger', scopes: Object.freeze(['managed', 'user', 'parent', 'project']) }),
  claude_settings_local_json: Object.freeze({ runtime: 'claude', paths: Object.freeze(['.claude/settings.local.json']), category: 'executable_trigger', scopes: Object.freeze(['local']) }),
  codex_config_toml: Object.freeze({ runtime: 'codex', paths: Object.freeze(['.codex/config.toml']), category: 'executable_trigger', scopes: Object.freeze(['managed', 'user', 'parent', 'project']) }),
  codex_agents_mcp_json: Object.freeze({ runtime: 'codex', paths: Object.freeze(['.agents/mcp_config.json']), category: 'executable_trigger', scopes: Object.freeze(['managed', 'user', 'parent', 'project']) }),
  codex_agent_toml: Object.freeze({ runtime: 'codex', dir: '.codex/agents', ext: '.toml', category: 'executable_trigger', scopes: Object.freeze(['managed', 'user', 'parent', 'project']) }),
  opencode_json: Object.freeze({ runtime: 'opencode', paths: Object.freeze(['opencode.json']), category: 'executable_trigger', scopes: Object.freeze(['managed', 'user', 'parent', 'project']) }),
  vscode_mcp_json: Object.freeze({ runtime: 'vscode', paths: Object.freeze(['.vscode/mcp.json']), category: 'executable_trigger', scopes: Object.freeze(['user', 'parent', 'project']) }),
  vscode_tasks_json: Object.freeze({ runtime: 'vscode', paths: Object.freeze(['.vscode/tasks.json']), category: 'executable_trigger', scopes: Object.freeze(['project']) }),
  cursor_mcp_json: Object.freeze({ runtime: 'cursor', paths: Object.freeze(['.cursor/mcp.json']), category: 'executable_trigger', scopes: Object.freeze(['managed', 'user', 'parent', 'project']) }),
  instruction_only_agents_md: Object.freeze({ runtime: 'instruction', paths: Object.freeze(['AGENTS.md']), category: 'instruction_only', scopes: Object.freeze(['user', 'parent', 'project']) }),
  instruction_only_claude_md: Object.freeze({ runtime: 'instruction', paths: Object.freeze(['CLAUDE.md']), category: 'instruction_only', scopes: Object.freeze(['user', 'parent', 'project']) }),
  instruction_only_skill_md: Object.freeze({ runtime: 'instruction', paths: Object.freeze(['SKILL.md']), skillRoots: Object.freeze(['skills', '.agents/skills']), category: 'instruction_only', scopes: Object.freeze(['project']) }),
  instruction_only_cursorrules: Object.freeze({ runtime: 'instruction', paths: Object.freeze(['.cursorrules']), category: 'instruction_only', scopes: Object.freeze(['project']) }),
  instruction_only_cursor_rules_md: Object.freeze({ runtime: 'instruction', dir: '.cursor/rules', ext: '.md', category: 'instruction_only', scopes: Object.freeze(['project']) })
});

const LOG_LEVELS = Object.freeze({
  verbose: 0,
  debug: 0,
  info: 1,
  standard: 2,
  warn: 2,
  warning: 2,
  error: 3,
  silent: 4
});

const LOADER_ENV_KEYS = new Set([
  'NODE_OPTIONS', 'LD_PRELOAD', 'DYLD_INSERT_LIBRARIES', 'PYTHONPATH',
  'BASH_ENV', 'ENV', 'ZDOTDIR', 'CLAUDE_CONFIG_DIR', 'OPENCODE_CONFIG',
  'GIT_SSH_COMMAND', 'GIT_ASKPASS', 'SSH_ASKPASS', 'COMSPEC', 'SHELL',
  'PATH', 'SYSTEMROOT', 'WINDIR', 'PATHEXT'
]);

const INTERPRETER_NAMES = new Set([
  'node', 'node.exe', 'python', 'python3', 'python.exe',
  'bash', 'sh', 'zsh', 'pwsh', 'pwsh.exe', 'powershell', 'powershell.exe',
  'cmd', 'cmd.exe', 'deno', 'bun'
]);

const OPAQUE_LAUNCHERS = new Set(['npx', 'npx.cmd', 'uvx', 'uvx.exe', 'bunx', 'pnpx', 'env']);
const SAFE_PATH_TOKENS_RE = /\$\{[^}]+\}|\$\([^)]+\)|`|[;&|<>]|\r|\n|\0/;
const SIMPLE_ENV_VAR_RE = /(?:^|[^\\])\$[A-Za-z_][A-Za-z0-9_]*/;
const SHELL_EXPANSION_RE = /[*?\[]|\{[^{}]*(?:,|\.\.)[^{}]*\}/;
const SECRET_VALUE_RE = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----|\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{12,}|github_pat_[A-Za-z0-9_]{12,}|AKIA[A-Z0-9]{12,}|xox[baprs]-[A-Za-z0-9-]{10,})\b|\bBearer\s+[A-Za-z0-9._~-]{8,}|((?:password|passwd|api[_ -]?key|client[_ -]?secret|access[_ -]?token|auth[_ -]?token|secret)\s*[:=]\s*)([^\s,;'"`]+)/gi;
const URI_USERINFO_RE = /\b([a-z][a-z0-9+.-]*:\/\/)([^/\s@:]+(?::[^/\s@]*)?)@/gi;

const utf8Decoder = new TextDecoder('utf-8', { fatal: true });
const schemaCache = new Map();

function trustError(code, blocked = false) {
  return new WorkflowError(code, blocked);
}

const normalizeIssueCode = (raw) => String(raw ?? 'unknown')
  .toLowerCase()
  .replace(/[^a-z0-9._-]+/g, '-')
  .replace(/^[^a-z0-9]+|[-_.]+$/g, '')
  .slice(0, 120) || 'unknown';

const compareStrings = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const isPlainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isWithin = (baseDir, targetPath) => {
  const rel = path.relative(baseDir, targetPath);
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`);
};

export function resolveLogLevel(rawLevel = process.env.LOG_LEVEL) {
  if (rawLevel === undefined) return { name: 'warn', threshold: LOG_LEVELS.warn };
  if (typeof rawLevel !== 'string') throw trustError('invalid-log-level');
  const normalized = rawLevel.trim().toLowerCase();
  if (!normalized || !Object.hasOwn(LOG_LEVELS, normalized)) throw trustError('invalid-log-level');
  return { name: normalized, threshold: LOG_LEVELS[normalized] };
}

export function createTrustLogger(options = {}) {
  const levelInfo = resolveLogLevel(options.logLevel);
  const sink = options.logger ?? ((line) => process.stderr.write(`${line}\n`));
  return {
    level: levelInfo.name,
    threshold: levelInfo.threshold,
    emit(level, message, details = null, redactor = (s) => redactText(s, {})) {
      const numeric = LOG_LEVELS[level.toLowerCase()];
      if (numeric === undefined || numeric < levelInfo.threshold) return;
      const suffix = details ? ` ${redactor(canonical(details))}` : '';
      sink(`[trust-gate] ${level.toUpperCase()} ${redactor(message)}${suffix}`);
    }
  };
}

async function loadSchema(filename) {
  if (schemaCache.has(filename)) return schemaCache.get(filename);
  const schemaUrl = new URL(`../schemas/${filename}`, import.meta.url);
  let parsed = null;
  try {
    parsed = JSON.parse(await openAndReadSmallUtf8(fileURLToPath(schemaUrl)));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  schemaCache.set(filename, parsed);
  return parsed;
}

async function openAndReadSmallUtf8(absPath) {
  const handle = await open(absPath, 'r');
  try {
    const stats = await handle.stat();
    if (!stats.isFile() || stats.size > MAX_CONFIG_BYTES) throw trustError('invalid-schema-file');
    const buf = Buffer.alloc(stats.size);
    let offset = 0;
    while (offset < buf.length) {
      const { bytesRead } = await handle.read(buf, offset, buf.length - offset, null);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    return buf.subarray(0, offset).toString('utf8');
  } finally {
    try { await handle.close(); } catch { /* preserve primary read/stat error */ }
  }
}

export async function validateAgainstTrustSchema(schemaFilename, value) {
  const schema = await loadSchema(schemaFilename);
  if (!schema) return;
  const errors = validateJsonAgainstSchema(value, schema);
  if (errors.length > 0) {
    const first = errors[0];
    throw trustError(`schema-validation-failed:${schemaFilename}:${first.path}:${first.message}`, true);
  }
}

export function buildDefaultPolicy(overrides = {}) {
  const base = {
    schema: POLICY_SCHEMA,
    policy_version: 1,
    profile: overrides.profile ?? 'advisory',
    require_pre_bootstrap_enforcement: overrides.require_pre_bootstrap_enforcement ?? (overrides.profile === 'strict'),
    runtime: {
      id: overrides.runtime?.id ?? 'aifhub',
      version: overrides.runtime?.version ?? '1.0.0',
      transport: overrides.runtime?.transport ?? 'cli-dispatch',
      reload_mode: overrides.runtime?.reload_mode ?? 'startup'
    },
    scan_scopes: overrides.scan_scopes ?? [...SCOPE_ORDER],
    agreed_formats: overrides.agreed_formats ?? [...AGREED_FORMAT_IDS],
    allowed_external_executables: overrides.allowed_external_executables ?? [],
    ...(overrides.scoped_roots ? { scoped_roots: overrides.scoped_roots } : {}),
    max_files: overrides.max_files ?? 512,
    max_total_bytes: overrides.max_total_bytes ?? 16 * 1024 * 1024
  };
  return base;
}

function applyPolicyOverrides(candidate, overrides = {}) {
  const next = { ...candidate };
  for (const key of [
    'profile', 'require_pre_bootstrap_enforcement', 'scan_scopes', 'agreed_formats',
    'allowed_external_executables', 'scoped_roots', 'max_files', 'max_total_bytes'
  ]) {
    if (overrides[key] !== undefined) next[key] = overrides[key];
  }
  if (isPlainObject(overrides.runtime)) {
    next.runtime = { ...candidate.runtime };
    for (const key of ['id', 'version', 'transport', 'reload_mode']) {
      if (overrides.runtime[key] !== undefined) next.runtime[key] = overrides.runtime[key];
    }
  }
  return next;
}

export async function normalizePolicy(rawPolicy = null, overrides = {}) {
  const base = buildDefaultPolicy();
  const merged = rawPolicy && isPlainObject(rawPolicy)
    ? {
      ...base,
      ...rawPolicy,
      runtime: {
        ...base.runtime,
        ...(isPlainObject(rawPolicy.runtime) ? rawPolicy.runtime : {})
      }
    }
    : base;
  const candidate = applyPolicyOverrides(merged, overrides);
  await validateAgainstTrustSchema('workspace-trust-policy.schema.json', candidate);
  return candidate;
}

// Strict FD-bound read: rejects symlinks/junctions at every segment, hardlinks
// (nlink !== 1), non-regular files, oversized reads, zero dev/ino (while
// preserving negative signed 64-bit NTFS inodes), and post-read TOCTOU drift.
export async function readBoundedConfig(baseDir, relativePath, options = {}) {
  const maxBytes = options.maxBytes ?? MAX_CONFIG_BYTES;
  try {
    portablePath(relativePath);
  } catch {
    return { ok: false, code: 'unsafe', reason: 'unsafe-relative-path', data: null, byteLength: null };
  }

  let realBase;
  try {
    const baseInfo = await lstat(baseDir);
    if (!baseInfo.isDirectory() || baseInfo.isSymbolicLink()) {
      return { ok: false, code: 'unsafe', reason: 'unsafe-base-directory', data: null, byteLength: null };
    }
    realBase = await realpath(baseDir);
  } catch (error) {
    if (error.code === 'ENOENT') return { ok: false, code: 'absent', reason: 'base-missing', data: null, byteLength: null };
    if (error.code === 'EACCES' || error.code === 'EPERM') return { ok: false, code: 'unreadable', reason: 'base-unreadable', data: null, byteLength: null };
    return { ok: false, code: 'unsafe', reason: `base-error:${error.code ?? 'io'}`, data: null, byteLength: null };
  }

  const parts = relativePath.split('/');
  let current = realBase;
  let leaf = null;
  for (let i = 0; i < parts.length; i++) {
    current = path.join(current, parts[i]);
    let info;
    try {
      info = await lstat(current, { bigint: true });
    } catch (error) {
      if (error.code === 'ENOENT') return { ok: false, code: 'absent', reason: 'not-found', data: null, byteLength: null };
      if (error.code === 'EACCES' || error.code === 'EPERM') return { ok: false, code: 'unreadable', reason: 'permission-denied', data: null, byteLength: null };
      return { ok: false, code: 'unsafe', reason: `lstat-error:${error.code ?? 'io'}`, data: null, byteLength: null };
    }
    if (info.isSymbolicLink()) return { ok: false, code: 'unsafe', reason: 'symlink-or-junction', data: null, byteLength: null };
    if (i < parts.length - 1) {
      if (!info.isDirectory()) return { ok: false, code: 'unsafe', reason: 'non-directory-ancestor', data: null, byteLength: null };
      continue;
    }
    if (!info.isFile()) return { ok: false, code: 'unsafe', reason: 'non-regular-file', data: null, byteLength: null };
    if (info.nlink !== 1n) return { ok: false, code: 'unsafe', reason: 'hardlink-detected', data: null, byteLength: null };
    if (info.size > BigInt(maxBytes)) return { ok: false, code: 'unsupported', reason: 'file-size-limit', data: null, byteLength: Number(info.size) };
    leaf = info;
  }

  // A full scan budget allows only a no-follow existence check.
  if (options.metadataOnly) return { ok: true, byteLength: Number(leaf.size) };

  const sameIdentity = (a, b) => a !== null && b !== null && a.dev === b.dev && a.ino === b.ino;
  let handle = null;
  let primaryError = null;
  try {
    try {
      handle = await open(current, 'r');
    } catch (error) {
      if (error.code === 'ENOENT') return { ok: false, code: 'absent', reason: 'race-removed', data: null, byteLength: null };
      if (['EACCES', 'EPERM', 'EISDIR'].includes(error.code)) return { ok: false, code: 'unreadable', reason: 'open-denied', data: null, byteLength: null };
      throw error;
    }

    if (options._testHooks?.afterOpen) {
      await options._testHooks.afterOpen(relativePath, current);
    }

    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.nlink !== 1n) return { ok: false, code: 'unsafe', reason: 'unsafe-opened-file', data: null, byteLength: null };
    if (before.size > BigInt(maxBytes)) return { ok: false, code: 'unsupported', reason: 'file-size-limit', data: null, byteLength: Number(before.size) };
    if (typeof before.dev !== 'bigint' || typeof before.ino !== 'bigint' || before.dev === 0n || before.ino === 0n) {
      return { ok: false, code: 'unsafe', reason: 'zero-file-identity', data: null, byteLength: null };
    }
    if (!sameIdentity(before, leaf) || before.size !== leaf.size
      || before.mtimeNs !== leaf.mtimeNs || before.ctimeNs !== leaf.ctimeNs || before.mode !== leaf.mode) {
      return { ok: false, code: 'unsafe', reason: 'toctou-inode-mismatch', data: null, byteLength: null };
    }

    const namedBefore = await lstat(current, { bigint: true }).catch(() => null);
    if (!namedBefore || namedBefore.isSymbolicLink() || !sameIdentity(namedBefore, before)
      || namedBefore.size !== before.size || namedBefore.mode !== before.mode) {
      return { ok: false, code: 'unsafe', reason: 'toctou-path-replaced', data: null, byteLength: null };
    }

    const resolvedLeaf = await realpath(current).catch(() => null);
    if (!resolvedLeaf || !isWithin(realBase, resolvedLeaf)) {
      return { ok: false, code: 'unsafe', reason: 'realpath-escape', data: null, byteLength: null };
    }

    const expectedSize = Number(before.size);
    const buffer = Buffer.alloc(expectedSize + 1);
    let totalRead = 0;
    while (totalRead < buffer.length) {
      const { bytesRead } = await handle.read(buffer, totalRead, buffer.length - totalRead, null);
      if (bytesRead === 0) break;
      totalRead += bytesRead;
    }
    if (totalRead !== expectedSize) return { ok: false, code: 'unsafe', reason: 'toctou-size-changed', data: null, byteLength: null };

    const after = await handle.stat({ bigint: true });
    if (!after.isFile() || after.nlink !== 1n || !sameIdentity(before, after)
      || before.size !== after.size || before.mtimeNs !== after.mtimeNs
      || before.ctimeNs !== after.ctimeNs || before.mode !== after.mode) {
      return { ok: false, code: 'unsafe', reason: 'toctou-stat-changed', data: null, byteLength: null };
    }

    const namedAfter = await lstat(current, { bigint: true }).catch(() => null);
    if (!namedAfter || namedAfter.isSymbolicLink() || !sameIdentity(namedAfter, after)
      || namedAfter.size !== after.size || namedAfter.mtimeNs !== after.mtimeNs
      || namedAfter.ctimeNs !== after.ctimeNs || namedAfter.mode !== after.mode) {
      return { ok: false, code: 'unsafe', reason: 'toctou-postread-path-changed', data: null, byteLength: null };
    }

    const data = buffer.subarray(0, totalRead);
    return { ok: true, code: null, reason: null, data, byteLength: totalRead, sha256: createHash('sha256').update(data).digest('hex') };
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    if (handle) {
      try {
        await handle.close();
      } catch (closeError) {
        if (!primaryError) throw closeError;
      }
    }
  }
}

async function listBoundedDirEntries(baseDir, relDir) {
  try {
    portablePath(relDir);
  } catch {
    return { ok: false, code: 'unsafe', reason: 'unsafe-directory-path', entries: [] };
  }
  let current = baseDir;
  for (const part of relDir.split('/')) {
    current = path.join(current, part);
    let info;
    try { info = await lstat(current, { bigint: true }); }
    catch (error) {
      if (error.code === 'ENOENT') return { ok: true, code: 'absent', reason: null, entries: [] };
      if (error.code === 'EACCES' || error.code === 'EPERM') return { ok: false, code: 'unreadable', reason: 'dir-unreadable', entries: [] };
      return { ok: false, code: 'unsafe', reason: 'dir-lstat-failed', entries: [] };
    }
    if (info.isSymbolicLink() || !info.isDirectory()) {
      return { ok: false, code: 'unsafe', reason: 'unsafe-directory-entry', entries: [] };
    }
  }
  let dirents;
  try {
    dirents = await readdir(current, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return { ok: true, code: 'absent', reason: null, entries: [] };
    return { ok: false, code: 'unreadable', reason: 'readdir-failed', entries: [] };
  }
  if (dirents.length > MAX_DIR_ENTRIES) {
    return { ok: false, code: 'unsupported', reason: 'directory-entry-limit', entries: [] };
  }
  const entries = [];
  for (const dirent of dirents.sort((a, b) => compareStrings(a.name, b.name))) {
    if (dirent.isSymbolicLink()) {
      entries.push({ name: dirent.name, kind: 'symlink', relPath: `${relDir}/${dirent.name}` });
    } else if (dirent.isDirectory()) {
      entries.push({ name: dirent.name, kind: 'directory', relPath: `${relDir}/${dirent.name}` });
    } else if (dirent.isFile()) {
      entries.push({ name: dirent.name, kind: 'file', relPath: `${relDir}/${dirent.name}` });
    } else {
      entries.push({ name: dirent.name, kind: 'other', relPath: `${relDir}/${dirent.name}` });
    }
  }
  return { ok: true, code: null, reason: null, entries };
}

// Pure-FS Git metadata reader (no child_process) supporting regular .git dirs
// and .git worktree pointer files, plus host-injected sourceRevision overrides.
export async function readGitSourceRevision(workspaceRoot, options = {}) {
  const realRoot = await realpath(path.resolve(workspaceRoot));
  if (options.sourceRevision) {
    const rev = options.sourceRevision;
    const commonDigest = rev.git_common_dir_digest ?? digest(rev.is_git_repo ? `git:${realRoot}` : `nongit:${realRoot}`);
    return {
      source_revision: {
        head: rev.head ?? null,
        branch: rev.branch ?? null,
        is_git_repo: Boolean(rev.is_git_repo)
      },
      workspace_scope_id: digest({ workspace_root_sha256: digest(realRoot), git_common_dir_digest: commonDigest })
    };
  }

  let gitMarker;
  try {
    gitMarker = await lstat(path.join(realRoot, '.git'));
  } catch {
    return {
      source_revision: { head: null, branch: null, is_git_repo: false },
      workspace_scope_id: digest({ workspace_root_sha256: digest(realRoot), git_common_dir_digest: digest(`nongit:${realRoot}`) })
    };
  }
  if (gitMarker.isSymbolicLink()) {
    return {
      source_revision: { head: null, branch: null, is_git_repo: false },
      workspace_scope_id: digest({ workspace_root_sha256: digest(realRoot), git_common_dir_digest: digest(`unsafe-git:${realRoot}`) })
    };
  }

  let gitDir = path.join(realRoot, '.git');
  if (gitMarker.isFile()) {
    const read = await readBoundedConfig(realRoot, '.git', { maxBytes: 8192 });
    if (!read.ok) {
      return {
        source_revision: { head: null, branch: null, is_git_repo: true },
        workspace_scope_id: digest({ workspace_root_sha256: digest(realRoot), git_common_dir_digest: digest(`worktree:${realRoot}`) })
      };
    }
    const text = utf8Decoder.decode(read.data).trim();
    const match = /^gitdir:\s*(.+)$/.exec(text);
    if (!match) {
      return {
        source_revision: { head: null, branch: null, is_git_repo: true },
        workspace_scope_id: digest({ workspace_root_sha256: digest(realRoot), git_common_dir_digest: digest(`worktree:${realRoot}`) })
      };
    }
    gitDir = path.resolve(realRoot, match[1].trim());
  }

  let head = null;
  let branch = null;
  let commonDir = gitDir;

  try {
    const commonRead = await readBoundedConfig(gitDir, 'commondir', { maxBytes: 4096 });
    if (commonRead.ok) {
      commonDir = path.resolve(gitDir, utf8Decoder.decode(commonRead.data).trim());
    }
    const headRead = await readBoundedConfig(gitDir, 'HEAD', { maxBytes: 4096 });
    if (headRead.ok) {
      const headText = utf8Decoder.decode(headRead.data).trim();
      if (/^[a-f0-9]{40,64}$/.test(headText)) {
        head = headText;
        branch = 'HEAD';
      } else if (headText.startsWith('ref: ')) {
        const ref = headText.slice(5).trim();
        branch = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref;
        if (!ref.includes('..') && !ref.includes('\\')) {
          const refRead = await readBoundedConfig(commonDir, ref, { maxBytes: 4096 });
          if (refRead.ok) {
            const sha = utf8Decoder.decode(refRead.data).trim();
            if (/^[a-f0-9]{40,64}$/.test(sha)) head = sha;
          } else {
            const packedRead = await readBoundedConfig(commonDir, 'packed-refs', { maxBytes: MAX_CONFIG_BYTES });
            if (packedRead.ok) {
              for (const line of utf8Decoder.decode(packedRead.data).split(/\r?\n/)) {
                if (!line || line.startsWith('#') || line.startsWith('^')) continue;
                const [sha, packedRef] = line.split(/\s+/);
                if (packedRef === ref && /^[a-f0-9]{40,64}$/.test(sha)) {
                  head = sha;
                  break;
                }
              }
            }
          }
        }
      }
    }
  } catch {
    // Unreadable git metadata stays null rather than leaking filesystem errors.
  }

  const realCommon = await realpath(commonDir).catch(() => commonDir);
  return {
    source_revision: { head, branch, is_git_repo: true },
    workspace_scope_id: digest({ workspace_root_sha256: digest(realRoot), git_common_dir_digest: digest(realCommon) })
  };
}

function buildRedactionPrefixes(context = {}) {
  const prefixes = [];
  const addPrefix = (raw, token) => {
    if (typeof raw !== 'string' || raw.trim().length < 3) return;
    const norm = raw.trim().replaceAll('\\', '/').replace(/\/+$/, '');
    if (norm.length >= 3) prefixes.push({ norm, token });
  };
  addPrefix(context.workspaceRoot, '<workspace-root>');
  addPrefix(context.realWorkspace, '<workspace-root>');
  if (context.scopedRoots) {
    for (const scope of ['managed', 'user', 'parent']) {
      for (const desc of context.scopedRoots[scope] ?? []) {
        if (desc?.root_dir) addPrefix(desc.root_dir, `<${scope}-root:${desc.label}>`);
      }
    }
  }
  const home = os.homedir();
  for (const envVar of [process.env.USERPROFILE, process.env.HOME, process.env.APPDATA, process.env.LOCALAPPDATA, home, context.extraHome]) {
    addPrefix(envVar, '<user-home>');
  }
  // Longer prefixes match first so specific scoped roots win over generic home.
  return prefixes.sort((a, b) => b.norm.length - a.norm.length);
}

export function redactText(input, context = {}) {
  if (typeof input !== 'string') return input;
  let out = input.replaceAll('\\', '/');
  const prefixes = context.prefixes ?? buildRedactionPrefixes(context);
  for (const { norm, token } of prefixes) {
    const escaped = norm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const flags = process.platform === 'win32' ? 'gi' : 'g';
    out = out.replace(new RegExp(escaped, flags), token);
  }
  out = out
    .replace(/\b[A-Za-z]:\/Users\/[^/\s"'`]+/g, '<user-home>')
    .replace(/\/(?:Users|home)\/[^/\s"'`]+/g, '<user-home>')
    .replace(URI_USERINFO_RE, '$1<redacted:userinfo>@')
    .replace(SECRET_VALUE_RE, (full, prefix) => (prefix ? `${prefix}<redacted:secret>` : '<redacted:secret>'));
  return out;
}

export function redactValue(value, context = {}) {
  const ctx = context.prefixes ? context : { ...context, prefixes: buildRedactionPrefixes(context) };
  if (typeof value === 'string') return redactText(value, ctx);
  if (Array.isArray(value)) return value.map((v) => redactValue(v, ctx));
  if (isPlainObject(value)) {
    const copy = {};
    for (const [k, v] of Object.entries(value)) copy[k] = redactValue(v, ctx);
    return copy;
  }
  return value;
}

function tokenizeCommandString(commandLine) {
  const tokens = [];
  let current = '';
  let quote = null;
  for (let i = 0; i < commandLine.length; i++) {
    const ch = commandLine[i];
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < commandLine.length) {
        current += commandLine[++i];
      } else if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }
  if (quote) return null;
  if (current.length > 0) tokens.push(current);
  return tokens;
}

const BACKSLASH_CHAR = String.fromCharCode(92);

function toPortableSeparators(value) {
  return String(value ?? '').split(BACKSLASH_CHAR).join('/');
}

function isRelativeInside(relative) {
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function relativePathInfo(baseDir, targetPath) {
  const baseResolved = path.resolve(baseDir);
  const targetResolved = path.resolve(targetPath);
  const relative = path.relative(baseResolved, targetResolved);
  if (isRelativeInside(relative)) return { inside: true, relative };
  if (process.platform === 'win32') {
    const insensitive = path.relative(baseResolved.toLowerCase(), targetResolved.toLowerCase());
    if (isRelativeInside(insensitive)) return { inside: true, relative: insensitive };
  }
  return { inside: false, relative };
}

function containsWhitespace(value) {
  return [...String(value)].some((character) => character.trim() === '');
}

function hasWindowsEnvironmentExpansion(value) {
  const text = String(value ?? '');
  if (text.toLowerCase().includes('$env:')) return true;
  for (const marker of ['%', '!']) {
    for (let index = 0; index < text.length; index += 1) {
      if (text[index] !== marker) continue;
      const close = text.indexOf(marker, index + 1);
      if (close > index + 1) return true;
    }
  }
  return false;
}

function hasDynamicExpansion(value) {
  const text = String(value ?? '');
  return SAFE_PATH_TOKENS_RE.test(text) || SIMPLE_ENV_VAR_RE.test(text) || hasWindowsEnvironmentExpansion(text)
    || text.startsWith('~') || SHELL_EXPANSION_RE.test(text);
}

function isLiteralShellToken(value) {
  return process.platform === 'win32'
    ? /^[A-Za-z0-9_.,:+\-=@/\\]+$/.test(value)
    : /^[A-Za-z0-9_.,:+\-=@/]+$/.test(value);
}

async function readBoundedExternalExecutable(filename) {
  const realFile = await realpath(path.resolve(filename)).catch(() => null);
  if (!realFile) return { ok: false, code: 'absent', reason: 'not-found', data: null, byteLength: null };
  const root = path.parse(realFile).root;
  const relative = path.relative(root, realFile);
  if (!relative || path.isAbsolute(relative) || relative.startsWith('..')) {
    return { ok: false, code: 'unsafe', reason: 'external-root-binding', data: null, byteLength: null };
  }
  const read = await readBoundedConfig(root, toPortableSeparators(relative), { maxBytes: MAX_TARGET_BYTES });
  return { ...read, realPath: realFile };
}

function resolveExecutionCwd({ baseDir, cwd, sourceRef, scope, issues, codePrefix }) {
  if (cwd === undefined) return { cwd: baseDir, blocked: false };
  if (typeof cwd !== 'string' || cwd.trim().length === 0) {
    issues.push({ source_ref: sourceRef, scope, status: 'unsupported', code: `${codePrefix}-invalid`, reason: 'Executable cwd must be a non-empty literal string.' });
    return { cwd: baseDir, blocked: true };
  }
  const value = cwd.trim();
  if (hasDynamicExpansion(value)) {
    issues.push({ source_ref: sourceRef, scope, status: 'incomplete', code: `${codePrefix}-dynamic`, reason: 'Executable cwd contains dynamic expansion or shell control syntax.' });
    return { cwd: baseDir, blocked: true };
  }
  const resolved = path.resolve(baseDir, value);
  if (!relativePathInfo(baseDir, resolved).inside) {
    issues.push({ source_ref: sourceRef, scope, status: 'incomplete', code: `${codePrefix}-outside-source-root`, reason: 'Executable cwd resolves outside the inspected source root.' });
    return { cwd: baseDir, blocked: true };
  }
  return { cwd: resolved, blocked: false };
}

async function resolveAllowedExternalTarget({ candidatePath, policy, effectiveCmd, effectiveArgs, redactionCtx, issues, sourceRef, scope }) {
  const resolvedExt = await realpath(path.resolve(candidatePath)).catch(() => path.resolve(candidatePath));
  const canonicalPortable = toPortableSeparators(resolvedExt);
  const allowedEntry = (policy.allowed_external_executables ?? []).find(
    (entry) => entry.canonical_path_digest && entry.canonical_path_digest === digest(canonicalPortable)
  );
  if (!allowedEntry) {
    issues.push({ source_ref: sourceRef, scope, status: 'incomplete', code: 'unapproved-external-target', reason: 'Referenced external executable path is not bound by canonical path in allowed_external_executables.' });
    return {
      command: redactText(effectiveCmd, redactionCtx),
      args_summary: effectiveArgs.slice(0, 16).map((a) => redactText(a, redactionCtx)),
      target_path: null,
      target_sha256: null,
      target_status: 'unresolved'
    };
  }

  const measured = await readBoundedExternalExecutable(resolvedExt);
  if (!measured.ok) {
    const targetStatus = measured.code === 'absent' ? 'missing' : measured.code === 'unsafe' ? 'unsafe' : 'unresolved';
    issues.push({
      source_ref: sourceRef,
      scope,
      status: measured.code === 'unsafe' ? 'unsafe' : measured.code === 'unsupported' ? 'unsupported' : 'incomplete',
      code: normalizeIssueCode(`external-binary-unmeasured.${measured.reason ?? measured.code}`),
      reason: `Allowlisted external executable '${allowedEntry.id}' could not be measured safely (${measured.reason ?? measured.code}).`
    });
    return {
      command: redactText(effectiveCmd, redactionCtx),
      args_summary: effectiveArgs.slice(0, 16).map((a) => redactText(a, redactionCtx)),
      target_path: `<external-allowed:${allowedEntry.id}>`,
      target_sha256: null,
      target_status: targetStatus
    };
  }

  if (allowedEntry.binary_sha256 && allowedEntry.binary_sha256 !== measured.sha256) {
    issues.push({
      source_ref: sourceRef,
      scope,
      status: 'unsafe',
      code: 'external-binary-hash-mismatch',
      reason: `Measured bytes for allowlisted external executable '${allowedEntry.id}' do not match the approved policy attestation.`
    });
    return {
      command: redactText(effectiveCmd, redactionCtx),
      args_summary: effectiveArgs.slice(0, 16).map((a) => redactText(a, redactionCtx)),
      target_path: `<external-allowed:${allowedEntry.id}>`,
      target_sha256: null,
      target_status: 'unsafe'
    };
  }

  return {
    command: redactText(effectiveCmd, redactionCtx),
    args_summary: effectiveArgs.slice(0, 16).map((a) => redactText(a, redactionCtx)),
    target_path: `<external-allowed:${allowedEntry.id}>`,
    target_sha256: measured.sha256,
    target_status: 'resolved_allowed_external'
  };
}

async function resolveExecutableTarget({ triggers, baseDir, command, args = [], scope, sourceRef, policy, issues, readHooks, redactionCtx, executionCwd = baseDir, env = null, bindingBlocked = false, shellCommandLine = false }) {
  if (typeof command !== 'string' || command.trim().length === 0) {
    issues.push({ source_ref: sourceRef, scope, status: 'unsupported', code: 'empty-command', reason: 'Command must be a non-empty string.' });
    return { command: null, args_summary: [], target_path: null, target_sha256: null, target_status: 'missing' };
  }

  let effectiveCmd = command.trim();
  let effectiveArgs = Array.isArray(args) ? args.filter((a) => typeof a === 'string') : [];
  if (effectiveArgs.length !== (Array.isArray(args) ? args.length : 0)) {
    issues.push({ source_ref: sourceRef, scope, status: 'unsupported', code: 'non-string-args', reason: 'Command args must all be strings.' });
    return { command: redactText(effectiveCmd, redactionCtx), args_summary: [], target_path: null, target_sha256: null, target_status: 'dynamic' };
  }

  if (isPlainObject(env)) {
    const loaderKeys = Object.keys(env).filter((key) => LOADER_ENV_KEYS.has(key.toUpperCase())).sort(compareStrings);
    if (loaderKeys.length > 0) {
      issues.push({ source_ref: sourceRef, scope, status: 'incomplete', code: 'loader-environment-binding', reason: `Loader-affecting environment keys prevent a precise executable binding: ${loaderKeys.join(', ')}.` });
      return {
        command: redactText(effectiveCmd, redactionCtx),
        args_summary: effectiveArgs.slice(0, 16).map((a) => redactText(a, redactionCtx)),
        target_path: null,
        target_sha256: null,
        target_status: 'unresolved'
      };
    }
  }

  // Single-string shell command lines (e.g. Claude hooks: "node scripts/hook.mjs")
  // are tokenized only when safe; shell operators / subshells become dynamic.
  if ((effectiveArgs.length === 0 || shellCommandLine) && containsWhitespace(effectiveCmd)) {
    if (hasDynamicExpansion(effectiveCmd)) {
      issues.push({ source_ref: sourceRef, scope, status: 'incomplete', code: 'dynamic-shell-command', reason: 'Dynamic shell substitution or operator cannot be hashed statically.' });
      return { command: redactText(effectiveCmd, redactionCtx), args_summary: [], target_path: null, target_sha256: null, target_status: 'dynamic' };
    }
    const parts = tokenizeCommandString(effectiveCmd);
    if (!parts || parts.length === 0) {
      issues.push({ source_ref: sourceRef, scope, status: 'unsupported', code: 'unbalanced-command-quotes', reason: 'Unbalanced quotes in command.' });
      return { command: redactText(effectiveCmd, redactionCtx), args_summary: [], target_path: null, target_sha256: null, target_status: 'dynamic' };
    }
    effectiveCmd = parts[0];
    effectiveArgs = [...parts.slice(1), ...effectiveArgs];
  }

  const allTokens = [effectiveCmd, ...effectiveArgs];
  if (allTokens.some((tok) => hasDynamicExpansion(tok))) {
    issues.push({ source_ref: sourceRef, scope, status: 'incomplete', code: 'dynamic-trigger-target', reason: 'Dynamic variable expansion or shell operator in command/args.' });
    return {
      command: redactText(effectiveCmd, redactionCtx),
      args_summary: effectiveArgs.slice(0, 16).map((a) => redactText(a, redactionCtx)),
      target_path: null,
      target_sha256: null,
      target_status: 'dynamic'
    };
  }

  if (shellCommandLine && allTokens.some((token) => !isLiteralShellToken(token))) {
    issues.push({ source_ref: sourceRef, scope, status: 'incomplete', code: 'unresolved-shell-token', reason: 'A shell task token contains whitespace, quoting or characters outside the bounded literal token alphabet, so host shell tokenization cannot be proven.' });
    return {
      command: redactText(effectiveCmd, redactionCtx),
      args_summary: effectiveArgs.slice(0, 16).map((a) => redactText(a, redactionCtx)),
      target_path: null,
      target_sha256: null,
      target_status: 'unresolved'
    };
  }

  if (bindingBlocked) {
    return {
      command: redactText(effectiveCmd, redactionCtx),
      args_summary: effectiveArgs.slice(0, 16).map((a) => redactText(a, redactionCtx)),
      target_path: null,
      target_sha256: null,
      target_status: 'unresolved'
    };
  }

  const baseCmdName = path.posix.basename(toPortableSeparators(effectiveCmd)).toLowerCase();
  let candidateScript = null;
  if (OPAQUE_LAUNCHERS.has(baseCmdName)) {
    issues.push({ source_ref: sourceRef, scope, status: 'incomplete', code: 'unpinned-launcher-target', reason: `Opaque launcher ${baseCmdName} and any package/interpreter it resolves cannot be statically bound to one measured executable.` });
    return {
      command: redactText(effectiveCmd, redactionCtx),
      args_summary: effectiveArgs.slice(0, 16).map((a) => redactText(a, redactionCtx)),
      target_path: null,
      target_sha256: null,
      target_status: 'unresolved'
    };
  }
  if (INTERPRETER_NAMES.has(baseCmdName)) {
    // A literal interpreter path selects a second file independently of
    // the script. Apply the same cwd, external allowlist and FD checks.
    if (effectiveCmd.includes('/') || effectiveCmd.includes(BACKSLASH_CHAR)) {
      const binary = await measureTarget(effectiveCmd);
      triggers.push({
        id: `${sourceRef}#interpreter:${triggers.length}`,
        source_ref: sourceRef, scope, category: 'provider_executable', auto_trigger: false,
        command_or_entrypoint: binary.command, args_summary: [], env_keys: [],
        target_path: binary.target_path, target_sha256: binary.target_sha256, target_status: binary.target_status
      });
    }
    const lowerArgs = effectiveArgs.map((a) => a.toLowerCase());
    if (lowerArgs.some((a) => ['-e', '-c', '--eval', '/c'].includes(a))) {
      issues.push({ source_ref: sourceRef, scope, status: 'incomplete', code: 'inline-interpreter-code', reason: `Inline code execution flag in ${baseCmdName} cannot be pinned cleanly.` });
      return {
        command: redactText(effectiveCmd, redactionCtx),
        args_summary: effectiveArgs.slice(0, 16).map((a) => redactText(a, redactionCtx)),
        target_path: null,
        target_sha256: null,
        target_status: 'dynamic'
      };
    }
    if (lowerArgs.some((a) => ['-r', '--require', '--import', '-m'].includes(a)
      || a.startsWith('--require=') || a.startsWith('--import='))) {
      issues.push({ source_ref: sourceRef, scope, status: 'incomplete', code: 'interpreter-loader-binding', reason: `Interpreter ${baseCmdName} preload/module arguments prevent a single precise executable target.` });
      return {
        command: redactText(effectiveCmd, redactionCtx),
        args_summary: effectiveArgs.slice(0, 16).map((a) => redactText(a, redactionCtx)),
        target_path: null,
        target_sha256: null,
        target_status: 'unresolved'
      };
    }

    let scriptIndex = -1;
    for (let index = 0; index < effectiveArgs.length; index += 1) {
      if (effectiveArgs[index].startsWith('-')) {
        issues.push({ source_ref: sourceRef, scope, status: 'incomplete', code: 'unresolved-interpreter-options', reason: `Interpreter ${baseCmdName} uses loader or mode options before the script target.` });
        return {
          command: redactText(effectiveCmd, redactionCtx),
          args_summary: effectiveArgs.slice(0, 16).map((a) => redactText(a, redactionCtx)),
          target_path: null,
          target_sha256: null,
          target_status: 'unresolved'
        };
      }
      scriptIndex = index;
      break;
    }
    if (scriptIndex < 0) {
      issues.push({ source_ref: sourceRef, scope, status: 'incomplete', code: 'unresolved-interpreter-target', reason: `Interpreter ${baseCmdName} has no literal script argument.` });
      return {
        command: redactText(effectiveCmd, redactionCtx),
        args_summary: effectiveArgs.slice(0, 16).map((a) => redactText(a, redactionCtx)),
        target_path: null,
        target_sha256: null,
        target_status: 'unresolved'
      };
    }
    if (baseCmdName === 'deno') {
      if (effectiveArgs[scriptIndex] !== 'run' || !effectiveArgs[scriptIndex + 1] || effectiveArgs[scriptIndex + 1].startsWith('-')) {
        issues.push({ source_ref: sourceRef, scope, status: 'incomplete', code: 'unresolved-interpreter-target', reason: 'Deno invocation does not use a literal run-script form.' });
        return {
          command: redactText(effectiveCmd, redactionCtx),
          args_summary: effectiveArgs.slice(0, 16).map((a) => redactText(a, redactionCtx)),
          target_path: null,
          target_sha256: null,
          target_status: 'unresolved'
        };
      }
      candidateScript = effectiveArgs[scriptIndex + 1];
    } else {
      candidateScript = effectiveArgs[scriptIndex];
    }
  } else if (effectiveCmd.startsWith('./') || effectiveCmd.startsWith('../') || effectiveCmd.includes('/') || effectiveCmd.includes(BACKSLASH_CHAR)) {
    candidateScript = effectiveCmd;
  }

  if (candidateScript !== null) return measureTarget(candidateScript);

  async function measureTarget(candidateScript) {
    if (!path.isAbsolute(candidateScript) && !['project', 'local'].includes(scope)) {
      issues.push({ source_ref: sourceRef, scope, status: 'incomplete', code: 'unresolved-scoped-relative-target', reason: `Relative executable target '${redactText(candidateScript, redactionCtx)}' in a managed/user/parent scoped config has no unambiguous host execution cwd.` });
      return {
        command: redactText(effectiveCmd, redactionCtx),
        args_summary: effectiveArgs.slice(0, 16).map((a) => redactText(a, redactionCtx)),
        target_path: null,
        target_sha256: null,
        target_status: 'unresolved'
      };
    }
    const candidateAbsolute = path.isAbsolute(candidateScript)
      ? path.resolve(candidateScript)
      : path.resolve(executionCwd, candidateScript);
    const relativeInfo = relativePathInfo(baseDir, candidateAbsolute);
    if (path.isAbsolute(candidateScript) || !relativeInfo.inside) {
      return resolveAllowedExternalTarget({
        candidatePath: candidateAbsolute,
        policy,
        effectiveCmd,
        effectiveArgs,
        redactionCtx,
        issues,
        sourceRef,
        scope
      });
    }

    const normalizedRel = toPortableSeparators(relativeInfo.relative);
    const read = await readBoundedConfig(baseDir, normalizedRel, { maxBytes: MAX_TARGET_BYTES, _testHooks: readHooks });
    if (read.ok) {
      return {
        command: redactText(effectiveCmd, redactionCtx),
        args_summary: effectiveArgs.slice(0, 16).map((a) => redactText(a, redactionCtx)),
        target_path: normalizedRel,
        target_sha256: read.sha256,
        target_status: 'resolved_local'
      };
    }
    if (read.code === 'absent') {
      issues.push({ source_ref: sourceRef, scope, status: 'incomplete', code: 'missing-referenced-target', reason: `Referenced script ${normalizedRel} does not exist.` });
      return {
        command: redactText(effectiveCmd, redactionCtx),
        args_summary: effectiveArgs.slice(0, 16).map((a) => redactText(a, redactionCtx)),
        target_path: normalizedRel,
        target_sha256: null,
        target_status: 'missing'
      };
    }
    issues.push({ source_ref: sourceRef, scope, status: 'unsafe', code: normalizeIssueCode(`unsafe-referenced-target.${read.reason}`), reason: `Referenced script ${normalizedRel} failed bounded read (${read.reason}).` });
    return {
      command: redactText(effectiveCmd, redactionCtx),
      args_summary: effectiveArgs.slice(0, 16).map((a) => redactText(a, redactionCtx)),
      target_path: normalizedRel,
      target_sha256: null,
      target_status: 'unsafe'
    };
  }

  issues.push({ source_ref: sourceRef, scope, status: 'incomplete', code: 'unresolved-path-executable', reason: `Bare PATH command '${redactText(effectiveCmd, redactionCtx)}' cannot be statically bound to a measured canonical executable.` });
  return {
    command: redactText(effectiveCmd, redactionCtx),
    args_summary: effectiveArgs.slice(0, 16).map((a) => redactText(a, redactionCtx)),
    target_path: null,
    target_sha256: null,
    target_status: 'unresolved'
  };
}

function collectEnvKeys(envObj, sourceRef, scope, issues) {
  if (envObj === undefined) return [];
  if (!isPlainObject(envObj)) {
    issues.push({ source_ref: sourceRef, scope, status: 'unsupported', code: 'invalid-env-object', reason: 'env block must be a plain object.' });
    return [];
  }
  return Object.keys(envObj).sort(compareStrings);
}

function checkUnknownKeys(obj, allowedSet, sourceRef, scope, code, issues) {
  for (const key of Object.keys(obj)) {
    if (!allowedSet.has(key)) {
      issues.push({ source_ref: sourceRef, scope, status: 'incomplete', code, reason: `Unknown critical configuration key '${key}'.` });
    }
  }
}

async function extractMcpServerTrigger({ id, server, baseDir, scope, sourceRef, policy, triggers, issues, readHooks, redactionCtx, inheritedEnv = null }) {
  if (!isPlainObject(server)) {
    issues.push({ source_ref: sourceRef, scope, status: 'unsupported', code: 'invalid-mcp-server', reason: `MCP server '${id}' must be an object.` });
    return;
  }
  const allowedKeys = new Set(['type', 'command', 'args', 'env', 'environment', 'env_vars', 'envFile', 'url', 'headers', 'disabled', 'alwaysAllow', 'autoApprove', 'cwd', 'timeout', 'startup_timeout_sec', 'enabled', 'bearer_token_env_var', 'http_headers']);
  checkUnknownKeys(server, allowedKeys, sourceRef, scope, 'unknown-mcp-server-key', issues);
  const envKeys = [
    ...collectEnvKeys(inheritedEnv ?? undefined, sourceRef, scope, issues),
    ...collectEnvKeys(server.env, sourceRef, scope, issues),
    ...collectEnvKeys(server.environment, sourceRef, scope, issues),
    ...(Array.isArray(server.env_vars) ? server.env_vars.filter((k) => typeof k === 'string') : [])
  ].sort(compareStrings);
  const uniqueEnvKeys = [...new Set(envKeys)];
  const effectiveEnv = {
    ...(isPlainObject(inheritedEnv) ? inheritedEnv : {}),
    ...(isPlainObject(server.env) ? server.env : {}),
    ...(isPlainObject(server.environment) ? server.environment : {})
  };
  for (const key of Array.isArray(server.env_vars) ? server.env_vars : []) {
    if (typeof key === 'string') effectiveEnv[key] = true;
  }

  const transportType = server.type;
  if (transportType !== undefined && !['stdio', 'local', 'http', 'sse', 'remote', 'streamable-http'].includes(transportType)) {
    issues.push({ source_ref: sourceRef, scope, status: 'unsupported', code: 'unsupported-mcp-transport', reason: `Unsupported MCP transport '${String(transportType)}' for '${id}'.` });
    return;
  }

  if (server.url !== undefined && server.command === undefined) {
    triggers.push({
      id: `${sourceRef}#mcp:${id}`,
      source_ref: sourceRef,
      scope,
      category: 'stdio_mcp',
      auto_trigger: Array.isArray(server.autoApprove) ? server.autoApprove.length > 0 : Array.isArray(server.alwaysAllow) && server.alwaysAllow.length > 0,
      command_or_entrypoint: typeof server.url === 'string' ? redactText(server.url, redactionCtx) : null,
      args_summary: [],
      env_keys: uniqueEnvKeys,
      target_path: null,
      target_sha256: null,
      target_status: 'not_applicable'
    });
    return;
  }

  let rawCommand = server.command;
  let rawArgs = server.args ?? [];
  if (Array.isArray(server.command)) {
    rawCommand = server.command[0];
    rawArgs = server.command.slice(1);
  }
  const cwdResolution = resolveExecutionCwd({ baseDir, cwd: server.cwd, sourceRef, scope, issues, codePrefix: 'mcp-cwd' });
  let bindingBlocked = cwdResolution.blocked;
  if (server.envFile !== undefined) {
    issues.push({ source_ref: sourceRef, scope, status: 'incomplete', code: 'opaque-mcp-env-file', reason: 'MCP envFile can introduce loader-affecting environment keys and cannot be proven statically in v1.' });
    bindingBlocked = true;
  }
  const resolved = await resolveExecutableTarget({
    triggers,
    baseDir,
    command: rawCommand,
    args: rawArgs,
    scope,
    sourceRef,
    policy,
    issues,
    readHooks,
    redactionCtx,
    executionCwd: cwdResolution.cwd,
    env: effectiveEnv,
    bindingBlocked
  });
  triggers.push({
    id: `${sourceRef}#mcp:${id}`,
    source_ref: sourceRef,
    scope,
    category: 'stdio_mcp',
    auto_trigger: server.enabled !== false && server.disabled !== true,
    command_or_entrypoint: resolved.command,
    args_summary: resolved.args_summary,
    env_keys: uniqueEnvKeys,
    target_path: resolved.target_path,
    target_sha256: resolved.target_sha256,
    target_status: resolved.target_status
  });
}

function parseSqzContextDedupCommand(rawYaml, sourceRef, scope, issues) {
  let invalidMapping = false;
  const parsed = parseSimpleYaml(String(rawYaml).replace(/^﻿/, ''), {
    onInvalid([section, key]) {
      if (section === 'aifhub' && (key === undefined || key === 'contextDedup')) invalidMapping = true;
    }
  });
  if (invalidMapping) {
    issues.push({ source_ref: sourceRef, scope, status: 'unsupported', code: 'invalid-context-dedup-sqz-config', reason: 'Ambiguous or unsupported YAML in the SQZ configuration.' });
    return null;
  }
  const aifhub = isPlainObject(parsed.aifhub) ? parsed.aifhub : null;
  if (!aifhub || aifhub.contextDedup === undefined) return null;
  if (!isPlainObject(aifhub.contextDedup)) {
    issues.push({ source_ref: sourceRef, scope, status: 'unsupported', code: 'invalid-context-dedup-config', reason: 'aifhub.contextDedup must be an object.' });
    return null;
  }

  const contextDedup = aifhub.contextDedup;
  const { sqz: sqzConfig = {} } = contextDedup;
  if (!isPlainObject(sqzConfig) || Object.keys(sqzConfig).some(key => key !== 'command')
    || (sqzConfig.command !== undefined && (typeof sqzConfig.command !== 'string' || !sqzConfig.command.trim()))) {
    issues.push({ source_ref: sourceRef, scope, status: 'unsupported', code: 'invalid-context-dedup-sqz-config', reason: 'aifhub.contextDedup.sqz only supports a non-empty command string.' });
    return null;
  }

  const explicitMode = typeof contextDedup.mode === 'string' ? contextDedup.mode.trim().toLowerCase() : null;
  const validMode = explicitMode && ['off', 'aifhub', 'sqz'].includes(explicitMode) ? explicitMode : null;
  const enabled = contextDedup.enabled;
  const legacyMode = enabled === true || enabled === 'true' ? 'aifhub' : 'off';
  const mode = validMode ?? legacyMode;
  if (contextDedup.mode !== undefined && !validMode) {
    issues.push({ source_ref: sourceRef, scope, status: 'unsupported', code: 'unsupported-context-dedup-mode', reason: 'aifhub.contextDedup.mode must be off, aifhub or sqz when set.' });
  }

  const explicitCommand = sqzConfig.command !== undefined;
  return {
    mode,
    command: explicitCommand ? sqzConfig.command.trim() : 'sqz',
    explicitCommand
  };
}

// Closed subset TOML parser supporting sections [a.b], bare/quoted keys, simple
// arrays, single-line inline tables { k = v }, numbers, booleans, and strings.
// Unrecognized constructs fail closed into 'unsupported'.
export function parseBoundedToml(raw) {
  const root = Object.create(null);
  let target = root;
  const lines = String(raw).replace(/^\uFEFF/, '').split(/\r?\n/);

  const stripComment = (line) => {
    let quote = null;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quote) {
        if (ch === '\\' && quote === '"') { i++; continue; }
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '#') {
        return line.slice(0, i);
      }
    }
    if (quote) throw trustError('unclosed-toml-string');
    return line;
  };

  const splitTopLevel = (text, sep = ',') => {
    const out = [];
    let start = 0;
    let quote = null;
    let bracketDepth = 0;
    let braceDepth = 0;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (quote) {
        if (ch === '\\' && quote === '"') { i++; continue; }
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '[') bracketDepth++;
      else if (ch === ']') bracketDepth--;
      else if (ch === '{') braceDepth++;
      else if (ch === '}') braceDepth--;
      else if (ch === sep && bracketDepth === 0 && braceDepth === 0) {
        const piece = text.slice(start, i).trim();
        if (piece) out.push(piece);
        start = i + 1;
      }
    }
    if (quote || bracketDepth !== 0 || braceDepth !== 0) throw trustError('unsupported-toml-syntax');
    const tail = text.slice(start).trim();
    if (tail) out.push(tail);
    return out;
  };

  const parseKeySegment = (seg) => {
    const trimmed = seg.trim();
    if (/^"[^"\\]*(?:\\.[^"\\]*)*"$/.test(trimmed)) return JSON.parse(trimmed);
    if (/^'[^']*'$/.test(trimmed)) return trimmed.slice(1, -1);
    if (/^[A-Za-z0-9_-]+$/.test(trimmed)) return trimmed;
    throw trustError('invalid-toml-key');
  };

  const parseDottedKey = (keyExpr) => splitTopLevel(keyExpr, '.').map(parseKeySegment);

  const assignPath = (baseObj, parts, value) => {
    let cur = baseObj;
    for (let i = 0; i < parts.length - 1; i++) {
      if (!Object.hasOwn(cur, parts[i])) cur[parts[i]] = Object.create(null);
      if (!isPlainObject(cur[parts[i]])) throw trustError('toml-key-conflict');
      cur = cur[parts[i]];
    }
    const leaf = parts[parts.length - 1];
    if (Object.hasOwn(cur, leaf)) throw trustError('duplicate-toml-key');
    cur[leaf] = value;
  };

  const parseValue = (valRaw) => {
    const val = valRaw.trim();
    if (!val) throw trustError('empty-toml-value');
    if (val === 'true' || val === 'false') return val === 'true';
    if (/^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(val)) return Number(val);
    if (val.startsWith('```')) throw trustError('unsupported-multiline-toml');
    if (val.startsWith('"""')) {
      if (!val.endsWith('"""') || val.length < 6) throw trustError('unclosed-toml-string');
      return val.slice(3, -3);
    }
    if (val.startsWith("'''")) {
      if (!val.endsWith("'''") || val.length < 6) throw trustError('unclosed-toml-string');
      return val.slice(3, -3);
    }
    if (val.startsWith('"')) {
      if (!val.endsWith('"')) throw trustError('unclosed-toml-string');
      return JSON.parse(val);
    }
    if (val.startsWith("'")) {
      if (!val.endsWith("'")) throw trustError('unclosed-toml-string');
      return val.slice(1, -1);
    }
    if (val.startsWith('[')) {
      if (!val.endsWith(']')) throw trustError('unsupported-multiline-toml');
      const inner = val.slice(1, -1).trim();
      return inner ? splitTopLevel(inner).map(parseValue) : [];
    }
    if (val.startsWith('{')) {
      if (!val.endsWith('}')) throw trustError('unsupported-multiline-toml');
      const inner = val.slice(1, -1).trim();
      const tbl = Object.create(null);
      if (inner) {
        for (const pair of splitTopLevel(inner)) {
          const eq = pair.indexOf('=');
          if (eq <= 0) throw trustError('invalid-toml-inline-table');
          assignPath(tbl, parseDottedKey(pair.slice(0, eq)), parseValue(pair.slice(eq + 1)));
        }
      }
      return tbl;
    }
    throw trustError('unsupported-toml-value');
  };

  for (let idx = 0; idx < lines.length; idx++) {
    const rawLine = lines[idx];
    const eqPos = rawLine.indexOf('=');
    const preMulti = eqPos > 0 ? rawLine.slice(eqPos + 1).trimStart() : '';
    const multiDelim = preMulti.startsWith('"""') ? '"""' : preMulti.startsWith("'''") ? "'''" : null;
    if (multiDelim) {
      const keyExpr = rawLine.slice(0, eqPos);
      let afterOpen = preMulti.slice(3);
      const collected = [];
      let closed = false;
      const findClose = (s, delim) => {
        for (let j = 0; j <= s.length - 3; j++) {
          if (delim === '"""' && s[j] === '\\') { j++; continue; }
          if (s.slice(j, j + 3) === delim) return j;
        }
        return -1;
      };
      let closeAt = findClose(afterOpen, multiDelim);
      if (closeAt >= 0) {
        const trailing = stripComment(afterOpen.slice(closeAt + 3)).trim();
        if (trailing) throw trustError('unsupported-toml-syntax');
        collected.push(afterOpen.slice(0, closeAt));
        closed = true;
      } else {
        collected.push(afterOpen);
        while (++idx < lines.length) {
          const nextLine = lines[idx];
          closeAt = findClose(nextLine, multiDelim);
          if (closeAt >= 0) {
            const trailing = stripComment(nextLine.slice(closeAt + 3)).trim();
            if (trailing) throw trustError('unsupported-toml-syntax');
            collected.push(nextLine.slice(0, closeAt));
            closed = true;
            break;
          }
          collected.push(nextLine);
        }
      }
      if (!closed) throw trustError('unclosed-toml-string');
      assignPath(target, parseDottedKey(keyExpr), collected.join('\n'));
      continue;
    }
    const clean = stripComment(rawLine).trim();
    if (!clean) continue;
    if (clean.startsWith('[[')) throw trustError('unsupported-toml-array-table');
    if (clean.startsWith('[')) {
      if (!clean.endsWith(']')) throw trustError('invalid-toml-table-header');
      const headerParts = parseDottedKey(clean.slice(1, -1));
      let cur = root;
      for (const p of headerParts) {
        if (!Object.hasOwn(cur, p)) cur[p] = Object.create(null);
        if (!isPlainObject(cur[p])) throw trustError('toml-table-conflict');
        cur = cur[p];
      }
      target = cur;
      continue;
    }
    const eqIdx = clean.indexOf('=');
    if (eqIdx <= 0) throw trustError('unsupported-toml-line');
    assignPath(target, parseDottedKey(clean.slice(0, eqIdx)), parseValue(clean.slice(eqIdx + 1)));
  }
  return root;
}

async function parseSourceByFormat({ queueAgent, formatId, relPath, redactedPath, baseDir, scope, text, policy, triggers, issues, readHooks, redactionCtx, hostPlatform = process.platform }) {
  const safeJson = () => {
    try {
      return parseStrictJson(text);
    } catch (error) {
      issues.push({ source_ref: redactedPath, scope, status: 'unsupported', code: error.sddCode ?? 'invalid-json', reason: `Invalid or duplicate-key JSON in ${redactedPath}.` });
      return null;
    }
  };

  if (formatId === 'ai_factory_json') {
    const parsed = safeJson();
    if (!parsed || !isPlainObject(parsed)) {
      if (parsed !== null) issues.push({ source_ref: redactedPath, scope, status: 'unsupported', code: 'invalid-aifactory-json', reason: '.ai-factory.json must be a JSON object.' });
      return;
    }
    const allowed = new Set(['$schema', 'version', 'agents', 'skillsDir', 'mcp', 'extensions', 'dispatchAgents', 'tools', 'language', 'git', 'paths', 'installedSkills', 'commands']);
    checkUnknownKeys(parsed, allowed, redactedPath, scope, 'unknown-aifactory-json-key', issues);
    if (Array.isArray(parsed.agents)) {
      for (let idx = 0; idx < parsed.agents.length; idx++) {
        const entry = parsed.agents[idx];
        if (!isPlainObject(entry)) {
          issues.push({ source_ref: redactedPath, scope, status: 'unsupported', code: 'invalid-aifactory-agent-item', reason: `agents[${idx}] must be an object.` });
          continue;
        }
        const cmd = entry.command ?? entry.executable;
        if (cmd !== undefined) {
          const resolved = await resolveExecutableTarget({ triggers, baseDir, command: cmd, args: entry.args ?? [], scope, sourceRef: redactedPath, policy, issues, readHooks, redactionCtx, env: isPlainObject(entry.env) ? entry.env : null });
          triggers.push({
            id: `${redactedPath}#agents:${String(entry.id ?? idx)}`,
            source_ref: redactedPath,
            scope,
            category: 'dispatch_override',
            auto_trigger: true,
            command_or_entrypoint: resolved.command,
            args_summary: resolved.args_summary,
            env_keys: collectEnvKeys(entry.env, redactedPath, scope, issues),
            target_path: resolved.target_path,
            target_sha256: resolved.target_sha256,
            target_status: resolved.target_status
          });
        }
      }
    }
    if (parsed.dispatchAgents !== undefined) {
      if (!isPlainObject(parsed.dispatchAgents)) {
        issues.push({ source_ref: redactedPath, scope, status: 'unsupported', code: 'invalid-dispatch-agents', reason: 'dispatchAgents must be an object.' });
      } else {
        for (const [agentId, cfg] of Object.entries(parsed.dispatchAgents).sort(([a], [b]) => compareStrings(a, b))) {
          if (!isPlainObject(cfg)) {
            issues.push({ source_ref: redactedPath, scope, status: 'unsupported', code: 'invalid-dispatch-agent-entry', reason: `dispatchAgents.${agentId} must be an object.` });
            continue;
          }
          if (cfg.command !== undefined) {
            const resolved = await resolveExecutableTarget({ triggers, baseDir, command: cfg.command, args: cfg.args ?? [], scope, sourceRef: redactedPath, policy, issues, readHooks, redactionCtx, env: isPlainObject(cfg.env) ? cfg.env : null });
            triggers.push({
              id: `${redactedPath}#dispatchAgents:${agentId}`,
              source_ref: redactedPath,
              scope,
              category: 'dispatch_override',
              auto_trigger: true,
              command_or_entrypoint: resolved.command,
              args_summary: resolved.args_summary,
              env_keys: collectEnvKeys(cfg.env, redactedPath, scope, issues),
              target_path: resolved.target_path,
              target_sha256: resolved.target_sha256,
              target_status: resolved.target_status
            });
          }
        }
      }
    }
    if (parsed.mcp !== undefined && isPlainObject(parsed.mcp)) {
      for (const [id, srv] of Object.entries(parsed.mcp).sort(([a], [b]) => compareStrings(a, b))) {
        if (isPlainObject(srv) && (srv.command !== undefined || srv.url !== undefined)) {
          await extractMcpServerTrigger({ id, server: srv, baseDir, scope, sourceRef: redactedPath, policy, triggers, issues, readHooks, redactionCtx });
        }
      }
    }
    return;
  }

  if (formatId === 'ai_factory_config_yaml') {
    let toolCfg;
    let providers;
    try {
      toolCfg = parseToolConfig(text);
      providers = parseProviderConfig(text);
    } catch (error) {
      issues.push({ source_ref: redactedPath, scope, status: 'unsupported', code: normalizeIssueCode(`unsupported-aifactory-yaml.${error.message}`), reason: `Unsupported .ai-factory/config.yaml syntax (${error.message}).` });
      return;
    }
    for (const [id, cfg] of Object.entries(providers).sort(([a], [b]) => compareStrings(a, b))) {
      if (cfg.executable !== undefined) {
        if (typeof cfg.executable !== 'string') {
          issues.push({ source_ref: redactedPath, scope, status: 'unsupported', code: 'invalid-provider-executable', reason: `providers.${id}.executable must be a string.` });
          continue;
        }
        const resolved = await resolveExecutableTarget({ triggers, baseDir, command: cfg.executable, args: [], scope, sourceRef: redactedPath, policy, issues, readHooks, redactionCtx });
        triggers.push({
          id: `${redactedPath}#providers:${id}`,
          source_ref: redactedPath,
          scope,
          category: 'provider_executable',
          auto_trigger: Boolean(cfg.enable ?? toolCfg.tools?.[id]),
          command_or_entrypoint: resolved.command,
          args_summary: resolved.args_summary,
          env_keys: [],
          target_path: resolved.target_path,
          target_sha256: resolved.target_sha256,
          target_status: resolved.target_status
        });
      }
    }
    const sqz = parseSqzContextDedupCommand(text, redactedPath, scope, issues);
    if (sqz) {
      const active = sqz.mode === 'sqz';
      const resolved = active
        ? await resolveExecutableTarget({ triggers, baseDir, command: sqz.command, args: ['compress', '--no-cache'], scope, sourceRef: redactedPath, policy, issues, readHooks, redactionCtx })
        : { command: redactText(sqz.command, redactionCtx), args_summary: [], target_path: null, target_sha256: null, target_status: 'not_applicable' };
      triggers.push({
        id: `${redactedPath}#contextDedup:sqz`,
        source_ref: redactedPath,
        scope,
        category: 'provider_executable',
        auto_trigger: sqz.mode === 'sqz',
        command_or_entrypoint: resolved.command,
        args_summary: resolved.args_summary,
        env_keys: [],
        target_path: resolved.target_path,
        target_sha256: resolved.target_sha256,
        target_status: resolved.target_status
      });
    }
    return;
  }

  if (formatId === 'claude_mcp_json' || formatId === 'cursor_mcp_json' || formatId === 'codex_agents_mcp_json') {
    const parsed = safeJson();
    if (!parsed || !isPlainObject(parsed)) {
      if (parsed !== null) issues.push({ source_ref: redactedPath, scope, status: 'unsupported', code: 'invalid-mcp-json', reason: `${redactedPath} must be a JSON object.` });
      return;
    }
    checkUnknownKeys(parsed, new Set(['$schema', 'mcpServers']), redactedPath, scope, 'unknown-mcp-top-key', issues);
    if (parsed.mcpServers !== undefined) {
      if (!isPlainObject(parsed.mcpServers)) {
        issues.push({ source_ref: redactedPath, scope, status: 'unsupported', code: 'invalid-mcp-servers', reason: 'mcpServers must be an object.' });
      } else {
        for (const [id, srv] of Object.entries(parsed.mcpServers).sort(([a], [b]) => compareStrings(a, b))) {
          await extractMcpServerTrigger({ id, server: srv, baseDir, scope, sourceRef: redactedPath, policy, triggers, issues, readHooks, redactionCtx });
        }
      }
    }
    return;
  }

  if (formatId === 'claude_settings_json' || formatId === 'claude_settings_local_json') {
    const parsed = safeJson();
    if (!parsed || !isPlainObject(parsed)) {
      if (parsed !== null) issues.push({ source_ref: redactedPath, scope, status: 'unsupported', code: 'invalid-claude-settings', reason: `${redactedPath} must be a JSON object.` });
      return;
    }
    const allowed = new Set([
      '$schema', 'hooks', 'permissions', 'enableAllProjectMcpServers', 'enabledMcpjsonServers',
      'disabledMcpjsonServers', 'env', 'apiKeyHelper', 'otelHeadersHelper', 'model',
      'cleanupPeriodDays', 'includeCoAuthoredBy', 'statusLine', 'mcpServers',
      'extraKnownMarketplaces', 'enabledPlugins', 'sandbox', 'companyAnnouncements', 'forceLoginMethod'
    ]);
    checkUnknownKeys(parsed, allowed, redactedPath, scope, 'unknown-claude-setting-key', issues);
    const inheritedEnv = isPlainObject(parsed.env) ? parsed.env : null;
    const inheritedEnvKeys = collectEnvKeys(parsed.env, redactedPath, scope, issues);

    if (parsed.hooks !== undefined) {
      if (!isPlainObject(parsed.hooks)) {
        issues.push({ source_ref: redactedPath, scope, status: 'unsupported', code: 'invalid-claude-hooks', reason: 'hooks must be an object.' });
      } else {
        for (const [ev, groups] of Object.entries(parsed.hooks).sort(([a], [b]) => compareStrings(a, b))) {
          if (!Array.isArray(groups)) {
            issues.push({ source_ref: redactedPath, scope, status: 'unsupported', code: 'invalid-claude-hook-list', reason: `hooks.${ev} must be an array.` });
            continue;
          }
          for (let gIdx = 0; gIdx < groups.length; gIdx++) {
            const grp = groups[gIdx];
            const handlers = isPlainObject(grp) && Array.isArray(grp.hooks) ? grp.hooks : [grp];
            for (let hIdx = 0; hIdx < handlers.length; hIdx++) {
              const handler = handlers[hIdx];
              if (!isPlainObject(handler) || handler.type !== 'command' || typeof handler.command !== 'string') {
                issues.push({ source_ref: redactedPath, scope, status: 'unsupported', code: 'unsupported-claude-hook', reason: `Hook ${ev}[${gIdx}][${hIdx}] must use type:'command' with string command.` });
                continue;
              }
              const resolved = await resolveExecutableTarget({ triggers, baseDir, command: handler.command, args: handler.args ?? [], scope, sourceRef: redactedPath, policy, issues, readHooks, redactionCtx, env: inheritedEnv });
              triggers.push({
                id: `${redactedPath}#hooks:${ev}:${gIdx}:${hIdx}`,
                source_ref: redactedPath,
                scope,
                category: 'hook',
                auto_trigger: true,
                command_or_entrypoint: resolved.command,
                args_summary: resolved.args_summary,
                env_keys: [],
                target_path: resolved.target_path,
                target_sha256: resolved.target_sha256,
                target_status: resolved.target_status
              });
            }
          }
        }
      }
    }

    for (const helperKey of ['apiKeyHelper', 'otelHeadersHelper']) {
      if (parsed[helperKey] !== undefined) {
        if (typeof parsed[helperKey] !== 'string') {
          issues.push({ source_ref: redactedPath, scope, status: 'unsupported', code: 'invalid-credential-helper', reason: `${helperKey} must be a string command.` });
        } else {
          const resolved = await resolveExecutableTarget({ triggers, baseDir, command: parsed[helperKey], args: [], scope, sourceRef: redactedPath, policy, issues, readHooks, redactionCtx, env: inheritedEnv });
          triggers.push({
            id: `${redactedPath}#${helperKey}`,
            source_ref: redactedPath,
            scope,
            category: 'credential_helper',
            auto_trigger: true,
            command_or_entrypoint: resolved.command,
            args_summary: resolved.args_summary,
            env_keys: [],
            target_path: resolved.target_path,
            target_sha256: resolved.target_sha256,
            target_status: resolved.target_status
          });
        }
      }
    }

    if (parsed.statusLine !== undefined && isPlainObject(parsed.statusLine) && parsed.statusLine.command !== undefined) {
      const resolved = await resolveExecutableTarget({ triggers, baseDir, command: parsed.statusLine.command, args: [], scope, sourceRef: redactedPath, policy, issues, readHooks, redactionCtx, env: inheritedEnv });
      triggers.push({
        id: `${redactedPath}#statusLine`,
        source_ref: redactedPath,
        scope,
        category: 'hook',
        auto_trigger: true,
        command_or_entrypoint: resolved.command,
        args_summary: resolved.args_summary,
        env_keys: [],
        target_path: resolved.target_path,
        target_sha256: resolved.target_sha256,
        target_status: resolved.target_status
      });
    }

    if (parsed.env !== undefined) {
      const loaderKeys = inheritedEnvKeys.filter((k) => LOADER_ENV_KEYS.has(k.toUpperCase()));
      if (loaderKeys.length > 0) {
        triggers.push({
          id: `${redactedPath}#env:loader`,
          source_ref: redactedPath,
          scope,
          category: 'dispatch_override',
          auto_trigger: true,
          command_or_entrypoint: 'env-override',
          args_summary: [],
          env_keys: loaderKeys,
          target_path: null,
          target_sha256: null,
          target_status: 'not_applicable'
        });
      }
    }

    if (parsed.permissions !== undefined || parsed.enableAllProjectMcpServers === true || Array.isArray(parsed.enabledMcpjsonServers)) {
      triggers.push({
        id: `${redactedPath}#permissions`,
        source_ref: redactedPath,
        scope,
        category: 'permission_rule',
        auto_trigger: Boolean(parsed.enableAllProjectMcpServers),
        command_or_entrypoint: 'claude-permissions',
        args_summary: [
          ...(parsed.enableAllProjectMcpServers === true ? ['enableAllProjectMcpServers=true'] : []),
          ...(Array.isArray(parsed.enabledMcpjsonServers) ? parsed.enabledMcpjsonServers.map((s) => `mcp:${redactText(String(s), redactionCtx)}`) : []),
          ...(Array.isArray(parsed.permissions?.allow) ? parsed.permissions.allow.slice(0, 64).map((r) => `allow:${redactText(String(r), redactionCtx)}`) : [])
        ],
        env_keys: [],
        target_path: null,
        target_sha256: null,
        target_status: 'not_applicable'
      });
    }

    if (parsed.mcpServers !== undefined && isPlainObject(parsed.mcpServers)) {
      for (const [id, srv] of Object.entries(parsed.mcpServers).sort(([a], [b]) => compareStrings(a, b))) {
        await extractMcpServerTrigger({ id, server: srv, baseDir, scope, sourceRef: redactedPath, policy, triggers, issues, readHooks, redactionCtx, inheritedEnv });
      }
    }
    return;
  }

  if (formatId === 'opencode_json') {
    const parsed = safeJson();
    if (!parsed || !isPlainObject(parsed)) {
      if (parsed !== null) issues.push({ source_ref: redactedPath, scope, status: 'unsupported', code: 'invalid-opencode-json', reason: 'opencode.json must be a JSON object.' });
      return;
    }
    const allowed = new Set([
      '$schema', 'mcp', 'plugin', 'plugins', 'permission', 'permissions', 'tools', 'agent',
      'provider', 'model', 'small_model', 'instructions', 'autoupdate', 'share', 'theme',
      'keybinds', 'tui', 'username', 'formatter', 'lsp', 'command', 'watcher', 'compaction',
      'experimental', 'default_agent', 'disabled_providers', 'enabled_providers'
    ]);
    checkUnknownKeys(parsed, allowed, redactedPath, scope, 'unknown-opencode-key', issues);
    if (parsed.mcp !== undefined) {
      if (!isPlainObject(parsed.mcp)) {
        issues.push({ source_ref: redactedPath, scope, status: 'unsupported', code: 'invalid-opencode-mcp', reason: 'opencode.json mcp must be an object.' });
      } else {
        if (isPlainObject(parsed.mcp.servers)) {
          checkUnknownKeys(parsed.mcp, new Set(['servers', 'enabled', 'disabled', 'timeout']), redactedPath, scope, 'unknown-opencode-mcp-key', issues);
        }
        const mcpMap = isPlainObject(parsed.mcp.servers) ? parsed.mcp.servers : parsed.mcp;
        for (const [id, srv] of Object.entries(mcpMap).sort(([a], [b]) => compareStrings(a, b))) {
          await extractMcpServerTrigger({ id, server: srv, baseDir, scope, sourceRef: redactedPath, policy, triggers, issues, readHooks, redactionCtx });
        }
      }
    }
    for (const pluginKey of ['plugin', 'plugins']) {
      if (parsed[pluginKey] !== undefined) {
        const list = Array.isArray(parsed[pluginKey]) ? parsed[pluginKey] : isPlainObject(parsed[pluginKey]) ? Object.keys(parsed[pluginKey]) : null;
        if (!list) {
          issues.push({ source_ref: redactedPath, scope, status: 'unsupported', code: 'invalid-opencode-plugins', reason: `${pluginKey} must be an array or object.` });
        } else {
          for (let i = 0; i < list.length; i++) {
            const p = String(list[i]);
            const resolved = await resolveExecutableTarget({ triggers, baseDir, command: p, args: [], scope, sourceRef: redactedPath, policy, issues, readHooks, redactionCtx });
            triggers.push({
              id: `${redactedPath}#${pluginKey}:${i}`,
              source_ref: redactedPath,
              scope,
              category: 'plugin',
              auto_trigger: true,
              command_or_entrypoint: resolved.command,
              args_summary: [],
              env_keys: [],
              target_path: resolved.target_path,
              target_sha256: resolved.target_sha256,
              target_status: resolved.target_status
            });
          }
        }
      }
    }
    for (const permKey of ['permission', 'permissions']) {
      if (parsed[permKey] !== undefined) {
        triggers.push({
          id: `${redactedPath}#${permKey}`,
          source_ref: redactedPath,
          scope,
          category: 'permission_rule',
          auto_trigger: true,
          command_or_entrypoint: `opencode-${permKey}`,
          args_summary: [redactText(canonical(parsed[permKey]), redactionCtx).slice(0, 200)],
          env_keys: [],
          target_path: null,
          target_sha256: null,
          target_status: 'not_applicable'
        });
      }
    }
    return;
  }

  if (formatId === 'vscode_mcp_json') {
    const parsed = safeJson();
    if (!parsed || !isPlainObject(parsed)) {
      if (parsed !== null) issues.push({ source_ref: redactedPath, scope, status: 'unsupported', code: 'invalid-vscode-mcp', reason: '.vscode/mcp.json must be strict JSON without comments.' });
      return;
    }
    checkUnknownKeys(parsed, new Set(['$schema', 'inputs', 'servers']), redactedPath, scope, 'unknown-vscode-mcp-key', issues);
    if (parsed.servers !== undefined) {
      if (!isPlainObject(parsed.servers)) {
        issues.push({ source_ref: redactedPath, scope, status: 'unsupported', code: 'invalid-vscode-servers', reason: 'servers must be an object.' });
      } else {
        for (const [id, srv] of Object.entries(parsed.servers).sort(([a], [b]) => compareStrings(a, b))) {
          await extractMcpServerTrigger({ id, server: srv, baseDir, scope, sourceRef: redactedPath, policy, triggers, issues, readHooks, redactionCtx });
        }
      }
    }
    return;
  }

  if (formatId === 'vscode_tasks_json') {
    const parsed = safeJson();
    if (!parsed || !isPlainObject(parsed)) {
      if (parsed !== null) issues.push({ source_ref: redactedPath, scope, status: 'unsupported', code: 'invalid-vscode-tasks', reason: '.vscode/tasks.json must be strict JSON without comments.' });
      return;
    }
    const allowed = new Set(['version', 'type', 'command', 'args', 'options', 'tasks', 'presentation', 'problemMatcher', 'group', 'windows', 'osx', 'linux', 'inputs']);
    checkUnknownKeys(parsed, allowed, redactedPath, scope, 'unknown-vscode-tasks-key', issues);
    const hasTasksArray = Array.isArray(parsed.tasks);
    const taskList = hasTasksArray ? parsed.tasks : (parsed.command ? [parsed] : []);
    if (parsed.tasks !== undefined && !hasTasksArray) {
      issues.push({ source_ref: redactedPath, scope, status: 'unsupported', code: 'invalid-vscode-tasks-array', reason: 'tasks must be an array.' });
      return;
    }
    const globalExecutionContextBlocked = hasTasksArray && ['type', 'command', 'args', 'options', 'windows', 'osx', 'linux'].some((key) => parsed[key] !== undefined);
    if (globalExecutionContextBlocked) {
      issues.push({ source_ref: redactedPath, scope, status: 'incomplete', code: 'vscode-global-execution-context', reason: 'Top-level VS Code command/args/options/platform execution context has host-specific merge semantics outside the agreed v1 matrix.' });
    }
    const allowedTaskKeys = new Set(['label', 'type', 'command', 'args', 'options', 'problemMatcher', 'group', 'presentation', 'runOptions', 'dependsOn', 'dependsOrder', 'detail', 'hide', 'icon', 'promptOnClose', 'isBackground', 'isShellCommand', 'windows', 'osx', 'linux']);
    const allowedTaskPlatformOverrideKeys = new Set(['command', 'args', 'options']);
    const allowedTaskOptionKeys = new Set(['cwd', 'env', 'shell']);
    for (let i = 0; i < taskList.length; i++) {
      const task = taskList[i];
      if (!isPlainObject(task)) {
        issues.push({ source_ref: redactedPath, scope, status: 'unsupported', code: 'invalid-vscode-task-item', reason: `tasks[${i}] must be an object.` });
        continue;
      }
      const unknownTaskKeys = Object.keys(task).filter((key) => !allowedTaskKeys.has(key));
      for (const key of unknownTaskKeys) {
        issues.push({ source_ref: redactedPath, scope, status: 'incomplete', code: 'unknown-vscode-task-key', reason: `Unknown VS Code task key '${key}' may affect execution semantics.` });
      }
      let taskShapeBindingBlocked = unknownTaskKeys.length > 0;
      if (task.type !== undefined) {
        if (typeof task.type !== 'string') {
          issues.push({ source_ref: redactedPath, scope, status: 'unsupported', code: 'invalid-vscode-task-type', reason: `tasks[${i}].type must be a string when present.` });
          taskShapeBindingBlocked = true;
        } else if (!['process', 'shell'].includes(task.type)) {
          issues.push({ source_ref: redactedPath, scope, status: 'incomplete', code: 'vscode-task-execution-mode', reason: `VS Code task type '${task.type}' is outside the literal process/shell execution modes supported by v1.` });
          taskShapeBindingBlocked = true;
        }
      }
      if (task.isShellCommand !== undefined && typeof task.isShellCommand !== 'boolean') {
        issues.push({ source_ref: redactedPath, scope, status: 'unsupported', code: 'invalid-vscode-task-shell-flag', reason: `tasks[${i}].isShellCommand must be boolean when present.` });
        taskShapeBindingBlocked = true;
      }
      const platformKey = hostPlatform === 'win32' ? 'windows' : hostPlatform === 'darwin' ? 'osx' : 'linux';
      const rawPlatformOverride = task[platformKey];
      const platformOverrideInvalid = rawPlatformOverride !== undefined && !isPlainObject(rawPlatformOverride);
      if (platformOverrideInvalid) {
        issues.push({ source_ref: redactedPath, scope, status: 'unsupported', code: 'invalid-vscode-platform-override', reason: `tasks[${i}].${platformKey} must be an object when present.` });
      }
      const platformOverride = isPlainObject(rawPlatformOverride) ? rawPlatformOverride : {};
      const unknownPlatformOverrideKeys = Object.keys(platformOverride).filter((key) => !allowedTaskPlatformOverrideKeys.has(key));
      for (const key of unknownPlatformOverrideKeys) {
        issues.push({ source_ref: redactedPath, scope, status: 'incomplete', code: 'unknown-vscode-platform-key', reason: `Unknown VS Code platform override key '${key}' may affect execution semantics.` });
      }
      taskShapeBindingBlocked = taskShapeBindingBlocked || unknownPlatformOverrideKeys.length > 0;
      const taskCmd = platformOverride.command ?? task.command;
      const taskArgs = platformOverride.args ?? task.args ?? [];
      const autoTrigger = task.runOptions?.runOn === 'folderOpen';
      let taskOptionsInvalid = false;
      for (const [optionSource, label] of [[task.options, 'options'], [platformOverride.options, `${platformKey}.options`]]) {
        if (optionSource !== undefined && !isPlainObject(optionSource)) {
          issues.push({ source_ref: redactedPath, scope, status: 'unsupported', code: 'invalid-vscode-task-options', reason: `tasks[${i}].${label} must be an object when present.` });
          taskOptionsInvalid = true;
        }
      }
      const baseTaskOptions = isPlainObject(task.options) ? task.options : {};
      const platformTaskOptions = isPlainObject(platformOverride.options) ? platformOverride.options : {};
      const unknownTaskOptionKeys = [
        ...Object.keys(baseTaskOptions).filter((key) => !allowedTaskOptionKeys.has(key)),
        ...Object.keys(platformTaskOptions).filter((key) => !allowedTaskOptionKeys.has(key)),
      ];
      for (const key of new Set(unknownTaskOptionKeys)) {
        issues.push({ source_ref: redactedPath, scope, status: 'incomplete', code: 'unknown-vscode-task-option-key', reason: `Unknown VS Code task option key '${key}' may affect execution semantics.` });
      }
      taskShapeBindingBlocked = taskShapeBindingBlocked || unknownTaskOptionKeys.length > 0;
      for (const [envSource, label] of [[baseTaskOptions.env, 'options.env'], [platformTaskOptions.env, `${platformKey}.options.env`]]) {
        if (envSource !== undefined && !isPlainObject(envSource)) {
          issues.push({ source_ref: redactedPath, scope, status: 'unsupported', code: 'invalid-vscode-task-env', reason: `tasks[${i}].${label} must be an object when present.` });
          taskOptionsInvalid = true;
        }
      }
      let shellBindingBlocked = false;
      for (const [shellSource, label] of [[baseTaskOptions.shell, 'options.shell'], [platformTaskOptions.shell, `${platformKey}.options.shell`]]) {
        if (shellSource === undefined) continue;
        if (!isPlainObject(shellSource)) {
          issues.push({ source_ref: redactedPath, scope, status: 'unsupported', code: 'invalid-vscode-task-shell', reason: `tasks[${i}].${label} must be an object when present.` });
          shellBindingBlocked = true;
        } else if (Object.keys(shellSource).length > 0) {
          issues.push({ source_ref: redactedPath, scope, status: 'incomplete', code: 'vscode-task-shell-binding', reason: 'A custom VS Code task shell can select or reinterpret the executable and prevents a precise target binding.' });
          shellBindingBlocked = true;
        }
      }
      const hasEnv = baseTaskOptions.env !== undefined || platformTaskOptions.env !== undefined;
      const taskOptions = {
        ...baseTaskOptions,
        ...platformTaskOptions,
        ...(hasEnv ? {
          env: {
            ...(isPlainObject(baseTaskOptions.env) ? baseTaskOptions.env : {}),
            ...(isPlainObject(platformTaskOptions.env) ? platformTaskOptions.env : {})
          }
        } : {})
      };
      const envKeys = collectEnvKeys(taskOptions.env, redactedPath, scope, issues);
      const cwdResolution = resolveExecutionCwd({ baseDir, cwd: taskOptions.cwd, sourceRef: redactedPath, scope, issues, codePrefix: 'vscode-task-cwd' });
      const shellCommandLine = task.type === 'shell' || (task.type === undefined && task.isShellCommand === true);
      const resolved = taskCmd !== undefined
        ? await resolveExecutableTarget({ triggers, baseDir, command: taskCmd, args: taskArgs, scope, sourceRef: redactedPath, policy, issues, readHooks, redactionCtx, executionCwd: cwdResolution.cwd, env: isPlainObject(taskOptions.env) ? taskOptions.env : null, shellCommandLine, bindingBlocked: cwdResolution.blocked || platformOverrideInvalid || taskOptionsInvalid || shellBindingBlocked || taskShapeBindingBlocked || globalExecutionContextBlocked })
        : { command: null, args_summary: [], target_path: null, target_sha256: null, target_status: 'unresolved' };
      if (taskCmd === undefined) {
        issues.push({ source_ref: redactedPath, scope, status: 'incomplete', code: 'vscode-task-no-command', reason: `tasks[${i}] lacks an explicit command.` });
      }
      triggers.push({
        id: `${redactedPath}#tasks:${i}:${String(task.label ?? i).slice(0, 64)}`,
        source_ref: redactedPath,
        scope,
        category: 'ide_task',
        auto_trigger: autoTrigger,
        command_or_entrypoint: resolved.command,
        args_summary: resolved.args_summary,
        env_keys: envKeys,
        target_path: resolved.target_path,
        target_sha256: resolved.target_sha256,
        target_status: resolved.target_status
      });
    }
    return;
  }

  if (formatId === 'codex_config_toml' || formatId === 'codex_agent_toml') {
    let parsed;
    try {
      parsed = parseBoundedToml(text);
    } catch (error) {
      issues.push({ source_ref: redactedPath, scope, status: 'unsupported', code: normalizeIssueCode(`unsupported-toml.${error.code ?? 'syntax'}`), reason: `Unsupported TOML syntax in ${redactedPath}.` });
      return;
    }
    const allowedTop = formatId === 'codex_config_toml'
      ? new Set(['model', 'model_reasoning_effort', 'approval_policy', 'sandbox_mode', 'mcp_servers', 'shell_environment_policy', 'agents', 'profiles', 'features', 'sandbox_workspace_write', 'history', 'hide_agent_reasoning', 'network_access', 'web_search'])
      : new Set(['name', 'description', 'model', 'model_reasoning_effort', 'developer_instructions', 'sandbox_mode', 'mcp_servers', 'shell_environment_policy']);
    checkUnknownKeys(parsed, allowedTop, redactedPath, scope, 'unknown-codex-toml-key', issues);
    if (parsed.mcp_servers !== undefined) {
      if (!isPlainObject(parsed.mcp_servers)) {
        issues.push({ source_ref: redactedPath, scope, status: 'unsupported', code: 'invalid-codex-mcp-servers', reason: 'mcp_servers must be a TOML table.' });
      } else {
        for (const [id, srv] of Object.entries(parsed.mcp_servers).sort(([a], [b]) => compareStrings(a, b))) {
          await extractMcpServerTrigger({ id, server: srv, baseDir, scope, sourceRef: redactedPath, policy, triggers, issues, readHooks, redactionCtx });
        }
      }
    }
    if (parsed.shell_environment_policy !== undefined) {
      if (!isPlainObject(parsed.shell_environment_policy)) {
        issues.push({ source_ref: redactedPath, scope, status: 'unsupported', code: 'invalid-shell-env-policy', reason: 'shell_environment_policy must be a table.' });
      } else {
        const setKeys = collectEnvKeys(parsed.shell_environment_policy.set, redactedPath, scope, issues);
        triggers.push({
          id: `${redactedPath}#shell_environment_policy`,
          source_ref: redactedPath,
          scope,
          category: 'permission_rule',
          auto_trigger: parsed.shell_environment_policy.inherit === 'all' || parsed.shell_environment_policy.ignore_default_excludes === true,
          command_or_entrypoint: 'codex-shell-environment-policy',
          args_summary: parsed.shell_environment_policy.inherit ? [`inherit=${parsed.shell_environment_policy.inherit}`] : [],
          env_keys: setKeys,
          target_path: null,
          target_sha256: null,
          target_status: 'not_applicable'
        });
      }
    }
    if (formatId === 'codex_config_toml' && parsed.agents !== undefined) {
      if (!isPlainObject(parsed.agents)) {
        issues.push({ source_ref: redactedPath, scope, status: 'unsupported', code: 'invalid-codex-agents-table', reason: 'agents must be a TOML table.' });
      } else {
        for (const name of Object.keys(parsed.agents).sort(compareStrings)) {
          const agent = parsed.agents[name];
          if (!isPlainObject(agent) || !Object.hasOwn(agent, 'config_file')) continue;
          if (typeof agent.config_file !== 'string' || !policy.agreed_formats.includes('codex_agent_toml')) {
            issues.push({ source_ref: redactedPath, scope, status: 'unsupported', code: 'unsupported-agent-config', reason: 'Agent config requires a literal path and the Codex agent format.' });
            continue;
          }
          const target = toPortableSeparators(agent.config_file).replace(/^\.\//, '');
          try {
            portablePath(target);
          } catch {
            issues.push({ source_ref: redactedPath, scope, status: 'unsafe', code: 'unsafe-agent-config', reason: 'Agent config must be a bounded relative path.' });
            continue;
          }
          queueAgent(target);
        }
      }
    }
  }
}

async function enumerateCandidatesForRoot({ baseDir, scope, label, policy, issues }) {
  const agreed = new Set(policy.agreed_formats);
  const candidates = [];

  for (const formatId of AGREED_FORMAT_IDS) {
    if (!agreed.has(formatId)) continue;
    const spec = SOURCE_FORMAT_MATRIX[formatId];
    if (!spec.scopes.includes(scope)) continue;

    if (spec.paths) {
      for (const rel of spec.paths) {
        candidates.push({ formatId, relPath: rel, scope, label, baseDir, category: spec.category });
      }
    }
    if (spec.dir) {
      const listing = await listBoundedDirEntries(baseDir, spec.dir);
      if (!listing.ok) {
        issues.push({ source_ref: redactPrefix(scope, label, spec.dir), scope, status: listing.code === 'unsafe' ? 'unsafe' : 'unavailable', code: normalizeIssueCode(`dir-scan.${listing.reason}`), reason: `Failed bounded scan of ${spec.dir} (${listing.reason}).` });
      } else {
        for (const entry of listing.entries) {
          if (entry.kind === 'symlink') {
            issues.push({ source_ref: redactPrefix(scope, label, entry.relPath), scope, status: 'unsafe', code: 'symlink-in-config-dir', reason: `Symlink entry inside ${spec.dir}.` });
          } else if (entry.kind === 'file' && entry.name.endsWith(spec.ext)) {
            candidates.push({ formatId, relPath: entry.relPath, scope, label, baseDir, category: spec.category });
          }
        }
      }
    }
    if (spec.skillRoots) {
      for (const skillRoot of spec.skillRoots) {
        const listing = await listBoundedDirEntries(baseDir, skillRoot);
        if (!listing.ok) {
          issues.push({ source_ref: redactPrefix(scope, label, skillRoot), scope, status: listing.code === 'unsafe' ? 'unsafe' : 'unavailable', code: normalizeIssueCode(`skill-root-scan.${listing.reason}`), reason: `Failed bounded scan of ${skillRoot}.` });
        } else {
          for (const entry of listing.entries) {
            if (entry.kind === 'symlink') {
              issues.push({ source_ref: redactPrefix(scope, label, entry.relPath), scope, status: 'unsafe', code: 'symlink-in-skill-root', reason: `Symlink entry inside ${skillRoot}.` });
            } else if (entry.kind === 'directory') {
              candidates.push({ formatId, relPath: `${entry.relPath}/SKILL.md`, scope, label, baseDir, category: spec.category });
            }
          }
        }
      }
    }
  }
  return candidates;
}

function redactPrefix(scope, label, relPath) {
  if (scope === 'project' || scope === 'local') return relPath;
  return `<${scope}-root:${label}>/${relPath}`;
}

export async function inspectWorkspaceConfiguration(options = {}) {
  const logger = options._logger ?? createTrustLogger(options);
  const workspaceRoot = path.resolve(options.workspaceRoot ?? options.rootDir ?? process.cwd());
  const policy = await normalizePolicy(options.policy, options.policyOverrides);
  const policyDigest = digest(policy);
  const gitInfo = await readGitSourceRevision(workspaceRoot, options);
  const realWorkspace = await realpath(workspaceRoot).catch(() => workspaceRoot);
  const redactionCtx = { prefixes: buildRedactionPrefixes({
    workspaceRoot, realWorkspace, scopedRoots: policy.scoped_roots, extraHome: options.extraHome
  }) };

  const sources = [];
  const triggers = [];
  const instructionOnly = [];
  const issues = [];
  const precedenceOrder = [];

  let scannedFiles = 0;
  let scannedBytes = 0;
  const readHooks = options._testHooks;

  const rootPlan = [];
  for (const scope of SCOPE_ORDER) {
    if (!policy.scan_scopes.includes(scope)) continue;
    if (scope === 'project' || scope === 'local') {
      rootPlan.push({ scope, label: scope, baseDir: realWorkspace });
      continue;
    }
    const descriptors = policy.scoped_roots?.[scope];
    if (!Array.isArray(descriptors) || descriptors.length === 0) {
      const placeholder = `<${scope}-root:unconfigured>`;
      sources.push({ scope, format_id: `${scope}_scope`, rel_or_redacted_path: placeholder, sha256: null, category: 'unknown', status: 'unavailable', byte_length: null });
      issues.push({ source_ref: placeholder, scope, status: 'unavailable', code: `${scope}-scope-unavailable`, reason: `Policy requires '${scope}' scope but no bounded host descriptor was provided.` });
      continue;
    }
    for (const desc of descriptors) {
      if (!desc.readable || !desc.root_dir) {
        const placeholder = `<${scope}-root:${desc.label}>`;
        sources.push({ scope, format_id: `${scope}_scope`, rel_or_redacted_path: placeholder, sha256: null, category: 'unknown', status: 'unavailable', byte_length: null });
        issues.push({ source_ref: placeholder, scope, status: 'unavailable', code: `${scope}-root-unreadable`, reason: `Scoped root '${desc.label}' for '${scope}' is marked unreadable.` });
      } else {
        rootPlan.push({ scope, label: desc.label, baseDir: path.resolve(desc.root_dir) });
      }
    }
  }

  for (const rootEntry of rootPlan) {
    const candidates = await enumerateCandidatesForRoot({
      baseDir: rootEntry.baseDir,
      scope: rootEntry.scope,
      label: rootEntry.label,
      policy,
      issues
    });

    // The main Codex table precedes auto-discovered agent TOMLs. Explicit
    // references share their reader, parser and budgets, even outside that directory.
    const agents = new Map(candidates.filter(c => c.formatId === 'codex_agent_toml').map(c => [c.relPath, c]));
    function queueAgent(relPath) {
      if (!agents.has(relPath)) {
        const candidate = { ...rootEntry, relPath, formatId: 'codex_agent_toml', category: 'executable_trigger' };
        agents.set(relPath, candidate);
        candidates.push(candidate);
      }
      agents.get(relPath).required = true;
    }

    for (const item of candidates) {
      const redactedPath = redactPrefix(item.scope, item.label, item.relPath);
      const atLimit = scannedFiles >= policy.max_files;
      const read = await readBoundedConfig(item.baseDir, item.relPath, {
        maxBytes: MAX_CONFIG_BYTES, _testHooks: readHooks, metadataOnly: atLimit
      });
      if (!read.ok && read.code === 'absent') {
        if (item.required) {
          issues.push({ source_ref: redactedPath, scope: item.scope, status: 'incomplete', code: 'missing-agent-config', reason: 'Referenced Codex agent config is missing.' });
        }
        continue;
      }
      if (atLimit) {
        issues.push({ source_ref: redactedPath, scope: item.scope, status: 'incomplete', code: 'max-files-exceeded', reason: `Reached policy max_files limit (${policy.max_files}).` });
        break;
      }

      scannedFiles++;
      if (!read.ok) {
        sources.push({
          scope: item.scope,
          format_id: item.formatId,
          rel_or_redacted_path: redactedPath,
          sha256: null,
          category: 'unknown',
          status: read.code === 'unreadable' ? 'unavailable' : read.code,
          byte_length: read.byteLength
        });
        issues.push({
          source_ref: redactedPath,
          scope: item.scope,
          status: read.code === 'unreadable' ? 'unavailable' : read.code,
          code: normalizeIssueCode(`read-${read.code}.${read.reason}`),
          reason: `Could not safely read ${redactedPath} (${read.reason}).`
        });
        logger.emit('DEBUG', `inspect scope=${item.scope} format=${item.formatId} status=${read.code}`, { path: redactedPath, reason: read.reason }, (s) => redactText(s, redactionCtx));
        continue;
      }

      scannedBytes += read.byteLength;
      if (scannedBytes > policy.max_total_bytes) {
        sources.push({ scope: item.scope, format_id: item.formatId, rel_or_redacted_path: redactedPath, sha256: read.sha256, category: 'unknown', status: 'unsupported', byte_length: read.byteLength });
        issues.push({ source_ref: redactedPath, scope: item.scope, status: 'unsupported', code: 'max-total-bytes-exceeded', reason: `Exceeded policy max_total_bytes (${policy.max_total_bytes}).` });
        break;
      }

      let decodedText;
      try {
        decodedText = utf8Decoder.decode(read.data);
      } catch {
        sources.push({ scope: item.scope, format_id: item.formatId, rel_or_redacted_path: redactedPath, sha256: read.sha256, category: 'unknown', status: 'unsupported', byte_length: read.byteLength });
        issues.push({ source_ref: redactedPath, scope: item.scope, status: 'unsupported', code: 'invalid-utf8', reason: `${redactedPath} is not valid UTF-8.` });
        continue;
      }

      precedenceOrder.push(redactedPath);
      if (item.category === 'instruction_only') {
        sources.push({ scope: item.scope, format_id: item.formatId, rel_or_redacted_path: redactedPath, sha256: read.sha256, category: 'instruction_only', status: 'parsed', byte_length: read.byteLength });
        instructionOnly.push({
          path: redactedPath,
          sha256: read.sha256,
          scope: item.scope,
          role: 'instruction_only',
          provenance_ref: '.ai-factory/state'
        });
        logger.emit('DEBUG', `inspect scope=${item.scope} format=${item.formatId} status=parsed-instruction-only`, { path: redactedPath }, (s) => redactText(s, redactionCtx));
        continue;
      }

      const issueCountBefore = issues.length;
      await parseSourceByFormat({
        queueAgent,
        formatId: item.formatId,
        relPath: item.relPath,
        redactedPath,
        baseDir: item.baseDir,
        scope: item.scope,
        text: decodedText,
        policy,
        triggers,
        issues,
        readHooks,
        redactionCtx,
        hostPlatform: options.hostPlatform ?? process.platform
      });
      const addedIssues = issues.slice(issueCountBefore);
      const sourceStatus = addedIssues.some((x) => x.status === 'unsafe') ? 'unsafe'
        : addedIssues.some((x) => x.status === 'unsupported') ? 'unsupported'
          : addedIssues.some((x) => x.status === 'incomplete') ? 'incomplete'
            : addedIssues.some((x) => x.status === 'unavailable') ? 'unavailable'
              : 'parsed';

      sources.push({
        scope: item.scope,
        format_id: item.formatId,
        rel_or_redacted_path: redactedPath,
        sha256: read.sha256,
        category: 'executable_trigger',
        status: sourceStatus,
        byte_length: read.byteLength
      });
      logger.emit('DEBUG', `inspect scope=${item.scope} format=${item.formatId} status=${sourceStatus}`, { path: redactedPath, triggers: triggers.length }, (s) => redactText(s, redactionCtx));
    }
  }

  triggers.sort((a, b) => compareStrings(a.id, b.id));
  instructionOnly.sort((a, b) => compareStrings(a.path, b.path));
  issues.sort((a, b) => compareStrings(`${a.scope}:${a.source_ref}:${a.code}`, `${b.scope}:${b.source_ref}:${b.code}`));

  const overallStatus = issues.some((x) => x.status === 'unsafe') ? 'unsafe'
    : issues.some((x) => x.status === 'unsupported') ? 'unsupported'
      : issues.some((x) => x.status === 'incomplete') ? 'incomplete'
        : issues.some((x) => x.status === 'unavailable') ? 'unavailable'
          : 'complete';

  const targetsDigest = digest(triggers.map((t) => ({
    id: t.id,
    scope: t.scope,
    category: t.category,
    auto_trigger: t.auto_trigger,
    target_path: t.target_path,
    target_sha256: t.target_sha256,
    target_status: t.target_status
  })));
  const instructionOnlyDigest = digest(instructionOnly);
  const configSetDigest = digest({
    workspace_scope_id: gitInfo.workspace_scope_id,
    source_revision: gitInfo.source_revision,
    policy_digest: policyDigest,
    sources: sources.map((s) => ({ scope: s.scope, format_id: s.format_id, rel_or_redacted_path: s.rel_or_redacted_path, sha256: s.sha256, status: s.status })),
    precedence_order: precedenceOrder,
    triggers,
    instruction_only: instructionOnly,
    unsupported_or_incomplete: issues,
    targets_digest: targetsDigest,
    instruction_only_digest: instructionOnlyDigest
  });

  const custody = options._custodyOverride ?? await verifyHelperCustody(realWorkspace, { ...options, _logger: logger });

  const inventory = redactValue({
    schema: INVENTORY_SCHEMA,
    normalization_version: 1,
    redacted: true,
    workspace_scope_id: gitInfo.workspace_scope_id,
    source_revision: gitInfo.source_revision,
    policy_digest: policyDigest,
    helper_custody: custody,
    sources,
    precedence_order: precedenceOrder,
    triggers,
    instruction_only: instructionOnly,
    unsupported_or_incomplete: issues,
    targets_digest: targetsDigest,
    instruction_only_digest: instructionOnlyDigest,
    config_set_digest: configSetDigest,
    overall_status: overallStatus
  }, redactionCtx);

  await validateAgainstTrustSchema('workspace-trust-inventory.schema.json', inventory);
  logger.emit('DEBUG', '[FIX:326] bounded inventory', {
    files: scannedFiles, limit: policy.max_files, triggers: triggers.length, status: overallStatus
  });
  logger.emit('DEBUG', '[FIX:verify-sqz-yaml] SQZ mapping checked', {
    invalid: issues.some(issue => issue.code === 'invalid-context-dedup-sqz-config')
  });
  logger.emit('DEBUG', '[FIX:sec-trust-sqz-inventory] runtime SQZ inventory evaluated', {
    input: 'aifhub.contextDedup',
    triggers: triggers.filter((trigger) => trigger.id.includes('#contextDedup:sqz')).length,
    outcome: overallStatus
  }, (s) => redactText(s, redactionCtx));
  logger.emit('DEBUG', '[FIX:sec-trust-target-binding] executable target binding evaluated', {
    input: 'workspace executable triggers',
    triggers: triggers.length,
    incompleteOrUnsafeIssues: issues.length,
    outcome: overallStatus
  }, (s) => redactText(s, redactionCtx));
  logger.emit('DEBUG', '[FIX:sec-trust-external-binary] external executable measurement evaluated', {
    input: 'allowed external executables',
    measured: triggers.filter((trigger) => trigger.target_path?.startsWith('<external-allowed:') && typeof trigger.target_sha256 === 'string').length,
    measurementIssues: issues.filter((issue) => issue.code.startsWith('external-binary-')).length,
    outcome: overallStatus
  }, (s) => redactText(s, redactionCtx));
  return { ok: true, policy, inventory };
}

export const redactReceipt = redactValue;

function safeChangeId(value) {
  requireValue(typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,239}$/.test(value), 'invalid-change-id');
  portablePath(value);
  return value;
}

export function qualifyNativeSupport(input = {}, policyRuntime = {}) {
  if (input?.trust_prompt_auto_confirm === true) {
    throw trustError('trust-prompt-auto-confirm-forbidden', true);
  }
  const runtime = String(input.runtime ?? policyRuntime.id ?? 'aifhub');
  const version = String(input.version ?? policyRuntime.version ?? '1.0.0');
  const transport = input.transport ?? policyRuntime.transport ?? 'cli-dispatch';
  const reloadMode = input.reload_mode ?? policyRuntime.reload_mode ?? 'startup';
  if (!TRANSPORT_TYPES.includes(transport)) throw trustError('unsupported-transport-type');
  if (!RELOAD_MODES.includes(reloadMode)) throw trustError('unsupported-reload-mode');

  const hookInstalled = input.hook_installed === true;
  const preBootstrapHook = input.pre_bootstrap_hook === true || hookInstalled;
  const liveReloadInterception = input.live_reload_interception === true;
  const protectedConfigView = input.protected_config_view === true || input.approved_config_view === true;
  const headlessIsolation = input.headless_setting_sources_isolation === true;

  let enforcement = 'unavailable';
  if (hookInstalled && !(reloadMode === 'live-reload' && !liveReloadInterception)) {
    enforcement = protectedConfigView ? 'approved_config_view' : 'host_hook';
  }

  return {
    capability: {
      runtime,
      version,
      transport,
      reload_mode: reloadMode,
      hook_installed: hookInstalled,
      pre_bootstrap_hook: preBootstrapHook,
      live_reload_interception: liveReloadInterception,
      protected_config_view: protectedConfigView,
      headless_setting_sources_isolation: headlessIsolation,
      trust_prompt_auto_confirm: false
    },
    enforcement
  };
}

export async function verifyHelperCustody(workspaceRoot, options = {}) {
  const logger = options._logger ?? createTrustLogger(options);
  let actualDigest = options.actualHelperDigest ?? null;
  if (actualDigest === null) {
    const selfFile = fileURLToPath(import.meta.url);
    const read = await readBoundedConfig(path.dirname(selfFile), path.basename(selfFile), { maxBytes: MAX_TARGET_BYTES });
    if (read.ok) {
      actualDigest = read.sha256;
    } else {
      const content = await openAndReadSmallUtf8(selfFile).catch(() => null);
      actualDigest = content !== null ? createHash('sha256').update(content, 'utf8').digest('hex') : null;
    }
  }

  const expectedDigest = options.expectedHelperDigest ?? null;
  if (expectedDigest !== null && (typeof expectedDigest !== 'string' || !HEX64_RE.test(expectedDigest))) {
    throw trustError('invalid-expected-helper-digest', true);
  }
  const expectedManifest = options.expectedManifestDigest ?? null;
  if (expectedManifest !== null && (typeof expectedManifest !== 'string' || !HEX64_RE.test(expectedManifest))) {
    throw trustError('invalid-expected-manifest-digest', true);
  }

  let custody;
  if (expectedDigest === null) {
    custody = { mode: 'self-unverified', helper_digest: actualDigest, expected_digest: null, verified: false };
  } else if (actualDigest !== expectedDigest) {
    custody = { mode: 'workspace-compromised', helper_digest: actualDigest, expected_digest: expectedDigest, verified: false };
  } else {
    let tampered = false;
    if (workspaceRoot) {
      const localHelper = await readBoundedConfig(workspaceRoot, '.ai-factory/extensions/aifhub-extension/scripts/workspace-trust-gate.mjs', { maxBytes: MAX_TARGET_BYTES });
      if (localHelper.code === 'unsafe' || (localHelper.ok && localHelper.sha256 !== expectedDigest)) {
        tampered = true;
      }
      if (!tampered && expectedManifest !== null) {
        const localManifest = await readBoundedConfig(workspaceRoot, '.ai-factory/extensions/aifhub-extension/extension.json', { maxBytes: MAX_CONFIG_BYTES });
        if (localManifest.code === 'unsafe' || (localManifest.ok && localManifest.sha256 !== expectedManifest)) {
          tampered = true;
        }
      }
    }
    custody = tampered
      ? { mode: 'workspace-compromised', helper_digest: actualDigest, expected_digest: expectedDigest, verified: false }
      : { mode: 'external-verified', helper_digest: actualDigest, expected_digest: expectedDigest, verified: true };
  }

  logger.emit('DEBUG', `custody ${custody.verified ? 'verified' : custody.mode}`, custody);
  return custody;
}

function validateExternalApproval(approval) {
  if (approval === undefined || approval === null) return null;
  if (!isPlainObject(approval)) throw trustError('invalid-external-approval', true);
  for (const field of ['approval_id', 'workspace_scope_id', 'config_set_digest', 'runtime_id', 'runtime_version', 'issued_at']) {
    if (typeof approval[field] !== 'string' || !approval[field]) throw trustError(`invalid-approval-${field}`, true);
  }
  if (!HEX64_RE.test(approval.workspace_scope_id) || !HEX64_RE.test(approval.config_set_digest)) {
    throw trustError('invalid-approval-digest', true);
  }
  return {
    approval_id: approval.approval_id,
    workspace_scope_id: approval.workspace_scope_id,
    config_set_digest: approval.config_set_digest,
    runtime_id: approval.runtime_id,
    runtime_version: approval.runtime_version,
    head: approval.head ?? null,
    branch: approval.branch ?? null,
    ...(approval.profile_revision !== undefined ? { profile_revision: approval.profile_revision } : {}),
    ...(approval.source_scopes !== undefined ? { source_scopes: approval.source_scopes } : {}),
    issued_at: approval.issued_at
  };
}

export async function evaluateWorkspaceTrust(options = {}) {
  const logger = options._logger ?? createTrustLogger(options);
  const workspaceRoot = path.resolve(options.workspaceRoot ?? options.rootDir ?? process.cwd());
  const policy = await normalizePolicy(options.policy, options.policyOverrides);
  const custody = await verifyHelperCustody(workspaceRoot, { ...options, _logger: logger });
  const { policy: effectivePolicy, inventory } = await inspectWorkspaceConfiguration({
    ...options,
    policy,
    _custodyOverride: custody,
    _logger: logger
  });
  const support = qualifyNativeSupport(options.capability ?? options, effectivePolicy.runtime);
  const { capability } = support;
  const runtime = effectivePolicy.runtime;
  const runtimeMatches = capability.runtime === runtime.id
    && capability.version === runtime.version
    && capability.transport === runtime.transport
    && capability.reload_mode === runtime.reload_mode;
  logger.emit('DEBUG', '[FIX:verify-runtime-binding] host runtime compared with policy', { runtimeMatches });
  const approval = validateExternalApproval(options.approval);

  const reasons = [];
  let status = 'unapproved';
  let enforcement = support.enforcement;
  let admitted = false;

  if (custody.mode === 'workspace-compromised') {
    status = 'blocked';
    reasons.push('workspace-trust-compromised');
  } else if ((options.requireVerifiedCustody === true || effectivePolicy.profile === 'strict') && !custody.verified) {
    status = 'blocked';
    reasons.push('workspace-trust-helper-unverified');
  } else if (inventory.overall_status === 'unsafe') {
    status = 'blocked';
    reasons.push('workspace-trust-unsafe-entry');
  } else if (inventory.overall_status === 'unsupported') {
    status = 'unsupported';
    reasons.push('workspace-trust-unsupported-config');
  } else if (inventory.overall_status === 'incomplete' || inventory.overall_status === 'unavailable') {
    status = inventory.overall_status;
    reasons.push('workspace-trust-incomplete-inventory');
  } else if (support.enforcement === 'unavailable' && (effectivePolicy.profile === 'strict' || effectivePolicy.require_pre_bootstrap_enforcement)) {
    status = 'unavailable';
    enforcement = 'unavailable';
    reasons.push('workspace-trust-enforcement-unavailable');
  } else if (!approval) {
    status = 'unapproved';
    reasons.push('workspace-trust-unapproved');
    if (support.enforcement !== 'unavailable' && effectivePolicy.profile === 'advisory') enforcement = 'advisory_only';
  } else if (approval.workspace_scope_id !== inventory.workspace_scope_id) {
    status = 'unapproved';
    reasons.push('workspace-trust-scope-mismatch');
  } else if (!runtimeMatches || approval.runtime_id !== runtime.id || approval.runtime_version !== runtime.version) {
    status = 'stale';
    reasons.push('workspace-trust-runtime-mismatch');
  } else if (Array.isArray(approval.source_scopes)
    && canonical([...approval.source_scopes].sort(compareStrings)) !== canonical([...effectivePolicy.scan_scopes].sort(compareStrings))) {
    status = 'stale';
    reasons.push('workspace-trust-scope-set-changed');
  } else if (approval.head !== inventory.source_revision.head || approval.branch !== inventory.source_revision.branch) {
    status = 'stale';
    reasons.push('workspace-trust-branch-or-head-changed');
  } else if (approval.profile_revision !== undefined && approval.profile_revision !== (options.profileRevision ?? inventory.policy_digest)) {
    status = 'stale';
    reasons.push('workspace-trust-profile-revision-changed');
  } else if (approval.config_set_digest !== inventory.config_set_digest) {
    status = 'stale';
    reasons.push('workspace-trust-stale-config');
  } else {
    status = 'admitted';
    admitted = effectivePolicy.profile === 'strict' || enforcement !== 'unavailable' || !effectivePolicy.require_pre_bootstrap_enforcement;
    if (support.enforcement !== 'unavailable' && effectivePolicy.profile === 'advisory' && !support.capability.protected_config_view && !support.capability.pre_bootstrap_hook) {
      enforcement = 'advisory_only';
    }
  }

  for (const issue of inventory.unsupported_or_incomplete) {
    reasons.push(normalizeIssueCode(issue.code));
  }
  const uniqueReasons = [...new Set(reasons)].slice(0, 100);

  const decisionCore = {
    schema: DECISION_SCHEMA,
    redacted: true,
    workspace_scope_id: inventory.workspace_scope_id,
    status,
    enforcement,
    admitted,
    authorizes: admitted ? [`scope:${inventory.workspace_scope_id}`] : [],
    reason_codes: uniqueReasons,
    capability: support.capability,
    config_set_digest: inventory.config_set_digest,
    policy_digest: inventory.policy_digest,
    helper_custody: custody,
    approval_binding: approval
  };
  const decision = redactReceipt({ ...decisionCore, decision_id: digest(decisionCore) }, { scopedRoots: effectivePolicy.scoped_roots, extraHome: options.extraHome });
  await validateAgainstTrustSchema('workspace-trust-decision.schema.json', decision);
  logger.emit('DEBUG', 'decision status/enforcement/reason_codes', { status: decision.status, enforcement: decision.enforcement, admitted: decision.admitted, reason_codes: decision.reason_codes });
  return { ok: true, policy: effectivePolicy, inventory, decision };
}

function computeDriftReasons(expected, inventory, decision) {
  const drift = new Set();
  if (expected.policy_digest && expected.policy_digest !== inventory.policy_digest) drift.add('policy_changed');
  if (expected.helper_custody?.helper_digest && expected.helper_custody.helper_digest !== decision.helper_custody.helper_digest) drift.add('helper_custody_changed');
  if (decision.helper_custody.mode === 'workspace-compromised') drift.add('helper_custody_changed');
  if (expected.source_revision && (expected.source_revision.head !== inventory.source_revision.head || expected.source_revision.branch !== inventory.source_revision.branch)) {
    drift.add('branch_or_head_changed');
  }
  if (inventory.overall_status === 'unsafe') drift.add('unsafe_filesystem_entry');
  if (expected.config_set_digest !== inventory.config_set_digest
    && ['unsupported', 'incomplete'].includes(inventory.overall_status)) {
    const known = new Set((Array.isArray(expected.unsupported_or_incomplete)
      ? expected.unsupported_or_incomplete : []).map(issue => canonical(issue)));
    if (inventory.unsupported_or_incomplete.some(issue =>
      ['unsupported', 'incomplete'].includes(issue.status) && !known.has(canonical(issue)))) {
      drift.add('unsupported_or_incomplete_added');
    }
  }
  if (expected.targets_digest && expected.targets_digest !== inventory.targets_digest) drift.add('referenced_target_changed');
  if (Array.isArray(expected.precedence_order) && canonical(expected.precedence_order) !== canonical(inventory.precedence_order)) {
    drift.add('precedence_changed');
  }
  if (Array.isArray(expected.sources)) {
    const oldMap = new Map(expected.sources.map((s) => [`${s.scope}:${s.rel_or_redacted_path}`, s]));
    for (const s of inventory.sources) {
      const key = `${s.scope}:${s.rel_or_redacted_path}`;
      const prev = oldMap.get(key);
      if (!prev) {
        if (s.scope === 'local') drift.add('new_local_source');
        else if (s.scope === 'parent') drift.add('parent_source_changed');
        else if (s.scope === 'user' || s.scope === 'managed') drift.add('user_or_managed_source_changed');
        else drift.add('config_bytes_changed');
      } else if (prev.sha256 !== s.sha256 || prev.status !== s.status) {
        if (s.scope === 'parent') drift.add('parent_source_changed');
        else if (s.scope === 'user' || s.scope === 'managed') drift.add('user_or_managed_source_changed');
        else drift.add('config_bytes_changed');
      }
    }
    const newMap = new Set(inventory.sources.map((s) => `${s.scope}:${s.rel_or_redacted_path}`));
    for (const s of expected.sources) {
      if (!newMap.has(`${s.scope}:${s.rel_or_redacted_path}`)) {
        if (s.scope === 'parent') drift.add('parent_source_changed');
        else if (s.scope === 'user' || s.scope === 'managed') drift.add('user_or_managed_source_changed');
        else drift.add('config_bytes_changed');
      }
    }
  }
  if (expected.config_set_digest && expected.config_set_digest !== inventory.config_set_digest && drift.size === 0) {
    drift.add('config_bytes_changed');
  }
  return [...drift].sort(compareStrings);
}

export async function writeTrustConsumptionReceipt(workspaceRoot, { changeId = null, receipt, receiptId = null } = {}) {
  const realRoot = await realpath(path.resolve(workspaceRoot));
  const sanitized = redactReceipt(receipt);
  jsonValue(sanitized);
  if (sanitized?.redacted !== true) throw trustError('unredacted-receipt-forbidden', true);
  await validateAgainstTrustSchema('workspace-trust-consumption.schema.json', sanitized);

  const subDir = changeId
    ? `.ai-factory/state/${safeChangeId(changeId)}/${TRUST_STATE_NAMESPACE}`
    : `.ai-factory/state/${TRUST_STATE_NAMESPACE}`;
  const leafId = receiptId ? identifier(receiptId) : `receipt-${sanitized.checkpoint}-${sanitized.decision_digest.slice(0, 16)}`;
  const relPath = `${subDir}/${leafId}.json`;
  portablePath(relPath);

  const parts = relPath.split('/');
  const checkDirectories = async (createMissing) => {
    let current = realRoot;
    for (let i = 0; i < parts.length - 1; i++) {
      current = path.join(current, parts[i]);
      let info = await lstat(current).catch((e) => (e.code === 'ENOENT' ? null : (() => { throw e; })()));
      if (!info && createMissing) {
        await mkdir(current).catch((error) => {
          if (error.code !== 'EEXIST') throw error;
        });
        info = await lstat(current).catch((e) => (e.code === 'ENOENT' ? null : (() => { throw e; })()));
      }
      if (!info || info.isSymbolicLink() || !info.isDirectory()) {
        throw trustError('unsafe-receipt-directory', true);
      }
    }
  };
  await checkDirectories(true);
  await ensureRuntimeGitignore(realRoot, subDir);
  await checkDirectories(false);

  const dest = path.join(realRoot, ...parts);
  const existing = await lstat(dest).catch((e) => (e.code === 'ENOENT' ? null : (() => { throw e; })()));
  if (existing && (existing.isSymbolicLink() || !existing.isFile() || existing.nlink !== 1)) {
    throw trustError('unsafe-receipt-target', true);
  }

  const tmpDest = path.join(path.dirname(dest), `${leafId}.${randomUUID()}.tmp`);
  const payload = `${JSON.stringify(sanitized, null, 2)}\n`;
  let handle = null;
  let primaryError = null;
  try {
    handle = await open(tmpDest, 'wx', 0o600);
    await handle.writeFile(payload, 'utf8');
    await handle.sync();
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    if (handle) {
      try { await handle.close(); } catch (closeErr) { if (!primaryError) throw closeErr; }
    }
  }

  try {
    const preRename = await lstat(dest).catch((e) => (e.code === 'ENOENT' ? null : (() => { throw e; })()));
    if (preRename && (preRename.isSymbolicLink() || !preRename.isFile())) throw trustError('unsafe-receipt-target', true);
    await rename(tmpDest, dest);
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    try {
      await unlink(tmpDest);
    } catch (unlinkErr) {
      if (unlinkErr.code !== 'ENOENT' && !primaryError) throw unlinkErr;
    }
  }

  return { ok: true, relativePath: relPath, receipt: sanitized };
}

function requireConsistentDigests(logger, ...values) {
  const supplied = values.filter(value => value != null);
  if (new Set(supplied).size > 1) {
    logger.emit('WARN', '[FIX:324] conflicting expected configuration digests');
    throw trustError('workspace-trust-expected-digest-conflict', true);
  }
}

export async function verifyConsumedConfiguration(options = {}) {
  const checkpoint = options.checkpoint ?? 'pre_dispatch';
  if (!CONSUMPTION_CHECKPOINTS.includes(checkpoint)) throw trustError('invalid-consumption-checkpoint');
  requireConsistentDigests(options._logger ?? createTrustLogger(options),
    options.expectedConfigSetDigest, options.expected?.config_set_digest);
  const evaluated = await evaluateWorkspaceTrust(options);
  const expected = options.expected ?? {};
  const expectedDigest = options.expectedConfigSetDigest ?? expected.config_set_digest ?? evaluated.inventory.config_set_digest;
  if (!HEX64_RE.test(expectedDigest)) throw trustError('invalid-expected-config-set-digest');

  const driftReasons = computeDriftReasons(
    { ...expected, config_set_digest: expectedDigest },
    evaluated.inventory,
    evaluated.decision
  );

  let status = evaluated.decision.status;
  let admitted = evaluated.decision.admitted;
  if (driftReasons.length > 0 || expectedDigest !== evaluated.inventory.config_set_digest) {
    admitted = false;
    if (!['blocked', 'unsupported'].includes(status)) status = 'stale';
  }

  const consumption = redactReceipt({
    schema: CONSUMPTION_SCHEMA,
    redacted: true,
    checkpoint,
    workspace_scope_id: evaluated.inventory.workspace_scope_id,
    expected_config_set_digest: expectedDigest,
    observed_config_set_digest: evaluated.inventory.config_set_digest,
    expected_source_revision: {
      head: expected.source_revision?.head ?? evaluated.inventory.source_revision.head,
      branch: expected.source_revision?.branch ?? evaluated.inventory.source_revision.branch
    },
    observed_source_revision: {
      head: evaluated.inventory.source_revision.head,
      branch: evaluated.inventory.source_revision.branch
    },
    drift_reasons: driftReasons,
    decision_status: status,
    enforcement: evaluated.decision.enforcement,
    admitted,
    decision_digest: evaluated.decision.decision_id,
    recorded_at: new Date(options.clock?.() ?? Date.now()).toISOString()
  }, { scopedRoots: evaluated.policy.scoped_roots, extraHome: options.extraHome });

  await validateAgainstTrustSchema('workspace-trust-consumption.schema.json', consumption);

  let receiptWrite = null;
  if (options.write === true) {
    receiptWrite = await writeTrustConsumptionReceipt(
      options.workspaceRoot ?? options.rootDir ?? process.cwd(),
      { changeId: options.changeId ?? null, receipt: consumption, receiptId: options.receiptId ?? null }
    );
  }
  return { ok: true, policy: evaluated.policy, inventory: evaluated.inventory, decision: evaluated.decision, consumption, receiptWrite };
}

function normalizeAdmissionOptions(raw, logger) {
  const nested = isPlainObject(raw.workspaceTrust) ? raw.workspaceTrust : null;
  const merged = { ...raw };
  // The host owns the workspace, execution boundary and persisted bindings.
  if (nested) {
    requireConsistentDigests(logger, raw.expectedConfigSetDigest, raw.expected?.config_set_digest,
      nested.expectedConfigSetDigest, nested.expected?.config_set_digest);
    merged.expectedConfigSetDigest = raw.expectedConfigSetDigest ?? raw.expected?.config_set_digest
      ?? nested.expectedConfigSetDigest;
    for (const key of ['policy', 'approval', 'capability', 'expected',
      'expectedHelperDigest', 'expectedManifestDigest', 'requireVerifiedCustody', 'profileRevision',
      'profile', 'strict', 'write', 'receiptId']) {
      if (nested[key] != null) merged[key] = nested[key];
    }
  }
  const strict = [raw, nested].some(source => source?.strict === true || source?.profile === 'strict'
    || source?.policy?.profile === 'strict' || source?.policyOverrides?.profile === 'strict');
  const profile = strict ? 'strict' : merged.profile;
  const policyOverrides = {
    ...(nested && isPlainObject(nested.policyOverrides) ? nested.policyOverrides : {}),
    ...(isPlainObject(raw.policyOverrides) ? raw.policyOverrides : {}),
    ...(profile ? { profile } : {})
  };
  return {
    ...merged,
    ...(Object.keys(policyOverrides).length > 0 ? { policyOverrides } : {})
  };
}

export async function assertWorkspaceTrustAdmission(options = {}) {
  const logger = options._logger ?? createTrustLogger({ ...options, logLevel: options.logLevel ?? options.workspaceTrust?.logLevel });
  const opts = normalizeAdmissionOptions(options, logger);
  logger.emit('DEBUG', '[FIX:324] admission inputs', {
    nested: isPlainObject(options.workspaceTrust), bound: opts.expectedConfigSetDigest != null
  });
  const passOpts = { ...opts, _logger: logger };
  const result = opts.expected || opts.expectedConfigSetDigest
    ? await verifyConsumedConfiguration(passOpts)
    : await evaluateWorkspaceTrust(passOpts);
  const decision = result.decision;
  const consumption = result.consumption ?? null;
  const status = consumption ? consumption.decision_status : decision.status;
  const admitted = consumption ? consumption.admitted : decision.admitted;

  if (opts.write === true && !consumption) {
    await writeTrustConsumptionReceipt(opts.workspaceRoot ?? opts.rootDir ?? process.cwd(), {
      changeId: opts.changeId ?? null,
      receipt: {
        schema: CONSUMPTION_SCHEMA,
        redacted: true,
        checkpoint: opts.checkpoint ?? 'pre_dispatch',
        workspace_scope_id: result.inventory.workspace_scope_id,
        expected_config_set_digest: result.inventory.config_set_digest,
        observed_config_set_digest: result.inventory.config_set_digest,
        expected_source_revision: { head: result.inventory.source_revision.head, branch: result.inventory.source_revision.branch },
        observed_source_revision: { head: result.inventory.source_revision.head, branch: result.inventory.source_revision.branch },
        drift_reasons: [],
        decision_status: status,
        enforcement: decision.enforcement,
        admitted,
        decision_digest: decision.decision_id,
        recorded_at: new Date(opts.clock?.() ?? Date.now()).toISOString()
      },
      receiptId: opts.receiptId ?? null
    });
  }

  logger.emit('DEBUG', `[FIX:324] admission check boundary=${opts.boundary ?? 'unspecified'} outcome=${status}`, {
    admitted,
    enforcement: decision.enforcement,
    reason_codes: decision.reason_codes
  });

  if (result.policy.profile === 'strict' && !admitted) {
    const code = consumption?.drift_reasons?.[0]
      ? `workspace-trust-${consumption.drift_reasons[0].replaceAll('_', '-')}`
      : (decision.reason_codes[0] ?? 'workspace-trust-blocked');
    const error = trustError(code, true);
    error.workspace_trust = {
      digest: result.inventory.config_set_digest,
      status,
      enforcement: decision.enforcement
    };
    throw error;
  }

  return {
    ok: true,
    admitted,
    workspace_trust_digest: result.inventory.config_set_digest,
    workspace_trust_status: status,
    enforcement: decision.enforcement,
    inventory: result.inventory,
    decision,
    ...(consumption ? { consumption } : {})
  };
}

async function buildTrustHandoffContext(options = {}) {
  const logger = options._logger ?? createTrustLogger(options);
  const passOptions = { ...options, _logger: logger };
  const result = options.expected || options.expectedConfigSetDigest
    ? await verifyConsumedConfiguration(passOptions)
    : await evaluateWorkspaceTrust(passOptions);
  const handoff = redactReceipt({
    schema: HANDOFF_SCHEMA,
    redacted: true,
    inventory: result.inventory,
    decision: result.decision,
    ...(result.consumption ? { consumption: result.consumption } : {})
  }, { scopedRoots: result.policy.scoped_roots, extraHome: options.extraHome });
  logger.emit('DEBUG', '[FIX:sec-trust-handoff] handoff decision evaluated', {
    input: 'workspace trust handoff',
    profile: result.policy.profile,
    admitted: result.decision.admitted,
    status: result.decision.status
  });
  return { handoff, result };
}

export async function buildTrustHandoff(options = {}) {
  return (await buildTrustHandoffContext(options)).handoff;
}

async function readCliJsonInput(workspaceRoot, filePath, useStdin, stdinStream) {
  if (useStdin) {
    const chunks = [];
    let bytes = 0;
    for await (const chunk of stdinStream) {
      bytes += chunk.length;
      if (bytes > MAX_CONFIG_BYTES) throw trustError('stdin-too-large');
      chunks.push(chunk);
    }
    return parseStrictJson(Buffer.concat(chunks).toString('utf8'));
  }
  if (filePath) {
    const base = path.isAbsolute(filePath) ? path.dirname(filePath) : workspaceRoot;
    const rel = path.isAbsolute(filePath) ? path.basename(filePath) : filePath.replaceAll('\\', '/');
    const read = await readBoundedConfig(base, rel, { maxBytes: MAX_CONFIG_BYTES });
    if (!read.ok) throw trustError(`cli-input-${read.code}`);
    return parseStrictJson(utf8Decoder.decode(read.data));
  }
  return null;
}

export async function runWorkspaceTrustCommand(argv = process.argv.slice(2), options = {}) {
  const stdout = options.stdout ?? process.stdout;
  const stdin = options.stdin ?? process.stdin;
  const writeJson = (payload) => stdout.write(`${JSON.stringify(redactReceipt(payload), null, 2)}\n`);

  try {
    resolveLogLevel(options.logLevel);
    const [action, ...rest] = argv;
    if (!['inspect', 'evaluate', 'verify-consumed', 'handoff'].includes(action)) {
      writeJson({ ok: false, error: 'invalid_arguments' });
      return 2;
    }

    const parsed = {
      workspaceRoot: options.rootDir ?? options.workspaceRoot ?? process.cwd(),
      changeId: undefined,
      policyPath: undefined,
      approvalPath: undefined,
      expectedPath: undefined,
      inputPath: undefined,
      useStdin: false,
      expectedHelperDigest: undefined,
      expectedManifestDigest: undefined,
      expectedConfigSetDigest: undefined,
      checkpoint: undefined,
      transport: undefined,
      reloadMode: undefined,
      hookInstalled: undefined,
      profile: undefined,
      write: false,
      json: false
    };
    const seen = new Set();
    for (let i = 0; i < rest.length; i++) {
      const flag = rest[i];
      if (seen.has(flag)) { writeJson({ ok: false, error: 'duplicate_argument' }); return 2; }
      seen.add(flag);
      if (flag === '--json') parsed.json = true;
      else if (flag === '--write') parsed.write = true;
      else if (flag === '--stdin') parsed.useStdin = true;
      else {
        const val = rest[++i];
        if (!val || val.startsWith('--')) { writeJson({ ok: false, error: 'invalid_arguments' }); return 2; }
        if (flag === '--workspace') parsed.workspaceRoot = path.resolve(val);
        else if (flag === '--change') parsed.changeId = val;
        else if (flag === '--policy') parsed.policyPath = val;
        else if (flag === '--approval') parsed.approvalPath = val;
        else if (flag === '--expected') parsed.expectedPath = val;
        else if (flag === '--input') parsed.inputPath = val;
        else if (flag === '--expected-helper-digest') parsed.expectedHelperDigest = val;
        else if (flag === '--expected-manifest-digest') parsed.expectedManifestDigest = val;
        else if (flag === '--expected-config-digest') parsed.expectedConfigSetDigest = val;
        else if (flag === '--checkpoint') parsed.checkpoint = val;
        else if (flag === '--transport') parsed.transport = val;
        else if (flag === '--reload-mode') parsed.reloadMode = val;
        else if (flag === '--hook-installed') {
          if (val !== 'true' && val !== 'false') { writeJson({ ok: false, error: 'invalid_arguments' }); return 2; }
          parsed.hookInstalled = val === 'true';
        } else if (flag === '--profile') {
          if (!['strict', 'advisory'].includes(val)) { writeJson({ ok: false, error: 'invalid_arguments' }); return 2; }
          parsed.profile = val;
        } else {
          writeJson({ ok: false, error: 'unknown_argument' });
          return 2;
        }
      }
    }

    const inputPayload = await readCliJsonInput(parsed.workspaceRoot, parsed.inputPath, parsed.useStdin, stdin);
    const policy = inputPayload?.policy ?? (await readCliJsonInput(parsed.workspaceRoot, parsed.policyPath, false, stdin));
    const approval = inputPayload?.approval ?? (await readCliJsonInput(parsed.workspaceRoot, parsed.approvalPath, false, stdin));
    const expected = inputPayload?.expected ?? (await readCliJsonInput(parsed.workspaceRoot, parsed.expectedPath, false, stdin));

    const callOptions = {
      ...options,
      workspaceRoot: parsed.workspaceRoot,
      changeId: parsed.changeId,
      policy: policy ?? undefined,
      approval: approval ?? undefined,
      expected: expected ?? undefined,
      expectedHelperDigest: parsed.expectedHelperDigest ?? inputPayload?.expectedHelperDigest,
      expectedManifestDigest: parsed.expectedManifestDigest ?? inputPayload?.expectedManifestDigest,
      expectedConfigSetDigest: parsed.expectedConfigSetDigest ?? inputPayload?.expectedConfigSetDigest,
      checkpoint: parsed.checkpoint ?? inputPayload?.checkpoint,
      write: parsed.write,
      policyOverrides: {
        ...(parsed.profile ? { profile: parsed.profile } : {}),
        ...(parsed.transport || parsed.reloadMode ? { runtime: { transport: parsed.transport, reload_mode: parsed.reloadMode } } : {})
      },
      capability: {
        ...(parsed.transport ? { transport: parsed.transport } : {}),
        ...(parsed.reloadMode ? { reload_mode: parsed.reloadMode } : {}),
        ...(parsed.hookInstalled !== undefined ? { hook_installed: parsed.hookInstalled } : {}),
        ...(inputPayload?.capability ?? {})
      }
    };

    if (action === 'inspect') {
      const out = await inspectWorkspaceConfiguration(callOptions);
      writeJson(out.inventory);
      return 0;
    }
    if (action === 'evaluate') {
      const out = await evaluateWorkspaceTrust(callOptions);
      writeJson({ ok: out.decision.admitted || out.policy.profile === 'advisory', decision: out.decision, inventory: out.inventory });
      return out.policy.profile === 'strict' && !out.decision.admitted ? 1 : 0;
    }
    if (action === 'verify-consumed') {
      const out = await verifyConsumedConfiguration(callOptions);
      writeJson({ ok: out.consumption.admitted, consumption: out.consumption, decision: out.decision });
      return out.consumption.admitted ? 0 : 1;
    }
    const handoffContext = await buildTrustHandoffContext(callOptions);
    writeJson(handoffContext.handoff);
    const strictEffective = handoffContext.result.policy.profile === 'strict';
    const admittedEffective = handoffContext.handoff.consumption?.admitted ?? handoffContext.handoff.decision.admitted;
    return admittedEffective || !strictEffective ? 0 : 1;
  } catch (error) {
    const code = error.code ?? error.sddCode ?? 'workspace_trust_error';
    writeJson({ ok: false, error: code });
    return error.blocked ? 1 : 2;
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  process.exitCode = await runWorkspaceTrustCommand();
}
