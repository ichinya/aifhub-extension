/**
 * Reproduce the installed Windows x64 consumers from AIFHub #208 (pure Node.js 18+ ESM).
 */

import { spawn } from 'node:child_process';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO = path.resolve(HERE, '..', '..');
export const PIN_FILE = path.join(HERE, 'pins.json');
export const LAUNCHER = path.join('bin', 'ai-factory.js');
export const MAX_COMMAND_OUTPUT = 1024 * 1024;
export const LOG_LEVELS = Object.freeze({
  CRITICAL: 50,
  ERROR: 40,
  WARNING: 30,
  WARN: 30,
  INFO: 20,
  DEBUG: 10
});
const LEVEL_NAMES = Object.freeze({
  50: 'CRITICAL',
  40: 'ERROR',
  30: 'WARNING',
  20: 'INFO',
  10: 'DEBUG'
});

let currentLogLevel = LOG_LEVELS.INFO;

export function setLogLevel(name) {
  currentLogLevel = LOG_LEVELS[name];
}

function emitLog(level, message) {
  if (level >= currentLogLevel) {
    process.stderr.write(`${LEVEL_NAMES[level] || 'INFO'} ${message}\n`);
  }
}

export const log = Object.freeze({
  debug: (message) => emitLog(LOG_LEVELS.DEBUG, message),
  info: (message) => emitLog(LOG_LEVELS.INFO, message),
  warning: (message) => emitLog(LOG_LEVELS.WARNING, message),
  error: (message) => emitLog(LOG_LEVELS.ERROR, message)
});

// The gate waits on stdin until its process has joined the Windows Job Object.
// The real command and all descendants inherit the job, including on early exit.
const PROCESS_GATE = [
  "import { spawn } from 'node:child_process';",
  "let raw = '';",
  "process.stdin.setEncoding('utf8');",
  "process.stdin.on('data', (chunk) => {",
  "  raw += chunk;",
  "  const nl = raw.indexOf('\\n');",
  '  if (nl !== -1) {',
  '    process.stdin.removeAllListeners();',
  '    const args = JSON.parse(raw.slice(0, nl));',
  "    const child = spawn(args[0], args.slice(1), { stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true });",
  "    child.on('error', () => process.exit(127));",
  "    child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));",
  '  }',
  '});'
].join('\n');

const JOB_HOST_PS = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class AifJobHost {
  [StructLayout(LayoutKind.Sequential)]
  public struct BasicLimits {
    public long PerProcessUserTimeLimit;
    public long PerJobUserTimeLimit;
    public uint LimitFlags;
    public UIntPtr MinimumWorkingSetSize;
    public UIntPtr MaximumWorkingSetSize;
    public uint ActiveProcessLimit;
    public UIntPtr Affinity;
    public uint PriorityClass;
    public uint SchedulingClass;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct IoCounters {
    public ulong ReadOperationCount;
    public ulong WriteOperationCount;
    public ulong OtherOperationCount;
    public ulong ReadTransferCount;
    public ulong WriteTransferCount;
    public ulong OtherTransferCount;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct ExtendedLimits {
    public BasicLimits Basic;
    public IoCounters Io;
    public UIntPtr ProcessMemoryLimit;
    public UIntPtr JobMemoryLimit;
    public UIntPtr PeakProcessMemoryUsed;
    public UIntPtr PeakJobMemoryUsed;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct BasicAccounting {
    public long TotalUserTime;
    public long TotalKernelTime;
    public long ThisPeriodTotalUserTime;
    public long ThisPeriodTotalKernelTime;
    public uint TotalPageFaultCount;
    public uint TotalProcesses;
    public uint ActiveProcesses;
    public uint TotalTerminatedProcesses;
  }

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern IntPtr CreateJobObjectW(IntPtr lpJobAttributes, string lpName);
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool SetInformationJobObject(IntPtr hJob, int infoClass, ref ExtendedLimits lpInfo, uint cbLength);
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool QueryInformationJobObject(IntPtr hJob, int infoClass, out BasicAccounting lpInfo, uint cbLength, IntPtr lpReturnLength);
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool TerminateJobObject(IntPtr hJob, uint uExitCode);
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, uint dwProcessId);
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool CloseHandle(IntPtr hObject);

  static readonly Dictionary<int, IntPtr> Jobs = new Dictionary<int, IntPtr>();
  static int NextId = 1;

  public static int Create() {
    IntPtr job = CreateJobObjectW(IntPtr.Zero, null);
    if (job == IntPtr.Zero) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
    ExtendedLimits limits = new ExtendedLimits();
    limits.Basic.LimitFlags = 0x2000;
    if (!SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(typeof(ExtendedLimits)))) {
      int err = Marshal.GetLastWin32Error();
      CloseHandle(job);
      throw new System.ComponentModel.Win32Exception(err);
    }
    int id = NextId++;
    Jobs[id] = job;
    return id;
  }

  public static void Assign(int id, uint pid) {
    IntPtr job = Jobs[id];
    IntPtr handle = OpenProcess(0x0001 | 0x0100, false, pid);
    if (handle == IntPtr.Zero) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
    try {
      if (!AssignProcessToJobObject(job, handle)) {
        throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
      }
    } finally {
      CloseHandle(handle);
    }
  }

  public static void Terminate(int id) {
    IntPtr job;
    if (!Jobs.TryGetValue(id, out job)) return;
    try {
      if (!TerminateJobObject(job, 1)) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
      System.Diagnostics.Stopwatch sw = System.Diagnostics.Stopwatch.StartNew();
      BasicAccounting info;
      uint size = (uint)Marshal.SizeOf(typeof(BasicAccounting));
      while (true) {
        if (!QueryInformationJobObject(job, 1, out info, size, IntPtr.Zero)) {
          throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
        }
        if (info.ActiveProcesses == 0) break;
        if (sw.ElapsedMilliseconds >= 5000) throw new TimeoutException("child process cleanup timed out");
        System.Threading.Thread.Sleep(50);
      }
    } finally {
      Jobs.Remove(id);
      CloseHandle(job);
    }
  }

  public static void CloseOnly(int id) {
    IntPtr job;
    if (!Jobs.TryGetValue(id, out job)) return;
    Jobs.Remove(id);
    CloseHandle(job);
  }
}
"@
[Console]::Out.WriteLine('READY')
[Console]::Out.Flush()
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $parts = $line.Split(' ')
  try {
    switch ($parts[0]) {
      'CREATE' {
        $id = [AifJobHost]::Create()
        [Console]::Out.WriteLine("OK $id")
      }
      'ASSIGN' {
        [AifJobHost]::Assign([int]$parts[1], [uint32]$parts[2])
        [Console]::Out.WriteLine('OK')
      }
      'TERMINATE' {
        [AifJobHost]::Terminate([int]$parts[1])
        [Console]::Out.WriteLine('OK')
      }
      'CLOSE' {
        [AifJobHost]::CloseOnly([int]$parts[1])
        [Console]::Out.WriteLine('OK')
      }
      default {
        [Console]::Out.WriteLine('ERR unknown')
      }
    }
  } catch {
    [Console]::Out.WriteLine("ERR $($_.Exception.GetType().Name)")
  }
  [Console]::Out.Flush()
}
`;

export class SmokeError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SmokeError';
  }
}

export function assertCond(condition, reason) {
  if (!condition) {
    throw new SmokeError(reason);
  }
}

export function sanitizedError(error) {
  if (error instanceof SmokeError) {
    return error.message;
  }
  const typeName = error?.name || 'Error';
  const code = error?.code ?? error?.errno;
  return code !== undefined && code !== null && code !== ''
    ? `${typeName} (code ${code})`
    : typeName;
}

export function jsonFile(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

export function fingerprint(filePath, hmacKey = null) {
  const hash = hmacKey ? createHmac('sha256', hmacKey) : createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    while (true) {
      const read = fs.readSync(fd, buffer, 0, buffer.length, null);
      if (read === 0) break;
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

export function checkDigest(label, actual, expected) {
  assertCond(
    typeof expected === 'string' && /^[a-f0-9]{64}$/.test(expected),
    `${label}: missing or invalid SHA-256 pin`
  );
  assertCond(actual === expected, `${label}: SHA-256 mismatch`);
  log.debug(`pin verified artifact=${label} sha256=${actual}`);
  return actual;
}

export function requiredPath(variable, { directory = false, defaultValue = null } = {}) {
  const value = process.env[variable] || defaultValue;
  assertCond(Boolean(value), `missing input ${variable}`);
  const resolved = path.resolve(value);
  let st;
  try {
    st = fs.statSync(resolved);
  } catch {
    throw new SmokeError(`missing input ${variable}`);
  }
  assertCond(directory ? st.isDirectory() : st.isFile(), `missing input ${variable}`);
  return resolved;
}

export function isInsideOrEqual(candidate, base) {
  const normCandidate = path.resolve(candidate);
  const normBase = path.resolve(base);
  const rel = path.relative(normBase, normCandidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function toPosixRel(base, target) {
  return path.relative(path.resolve(base), path.resolve(target)).split(path.sep).join('/');
}

export function whichExe(name, searchPath = process.env.PATH || '') {
  const dirs = searchPath.split(path.delimiter);
  const hasExt = path.extname(name) !== '';
  const exts = hasExt ? [''] : (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';');
  for (const rawDir of dirs) {
    const cleaned = rawDir.replace(/^"+|"+$/g, '');
    if (!cleaned) continue;
    for (const ext of exts) {
      const candidate = path.join(cleaned, name + ext);
      try {
        if (fs.statSync(candidate).isFile()) {
          return fs.realpathSync(candidate);
        }
      } catch {
        // continue
      }
    }
  }
  return null;
}

export function executable(name) {
  const found = whichExe(name);
  assertCond(Boolean(found), `missing ${name} on PATH`);
  return found;
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function isolatedEnv(root, nodeExe, gitExe, tools, opencodeBin = null) {
  const env = {};
  for (const key of ['SystemRoot', 'WINDIR', 'ComSpec']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  const home = path.join(root, 'home');
  const folders = {
    HOME: home,
    USERPROFILE: home,
    OPENCODE_TEST_HOME: home,
    APPDATA: path.join(root, 'roaming'),
    LOCALAPPDATA: path.join(root, 'local'),
    PROGRAMDATA: path.join(root, 'programdata'),
    ALLUSERSPROFILE: path.join(root, 'programdata'),
    XDG_CONFIG_HOME: path.join(root, 'config'),
    XDG_DATA_HOME: path.join(root, 'data'),
    XDG_CACHE_HOME: path.join(root, 'cache'),
    XDG_STATE_HOME: path.join(root, 'state'),
    XDG_RUNTIME_DIR: path.join(root, 'runtime'),
    TMP: path.join(root, 'tmp'),
    TEMP: path.join(root, 'tmp'),
    TMPDIR: path.join(root, 'tmp'),
    NPM_CONFIG_CACHE: path.join(root, 'npm-cache')
  };
  for (const [key, dir] of Object.entries(folders)) {
    fs.mkdirSync(dir, { recursive: true });
    env[key] = dir;
  }
  const system32 = path.join(env.SystemRoot || 'C:\\Windows', 'System32');
  const toolDirs = opencodeBin ? [opencodeBin, tools] : [tools];
  const parsedHome = path.parse(home);
  const homeDrive = parsedHome.root.replace(/[\\/]+$/, '');
  Object.assign(env, {
    PATH: [...toolDirs, path.dirname(nodeExe), path.dirname(gitExe), system32].join(path.delimiter),
    PATHEXT: '.COM;.EXE;.BAT;.CMD',
    HOMEDRIVE: homeDrive,
    HOMEPATH: home.slice(homeDrive.length),
    CI: '1',
    NO_COLOR: '1',
    DO_NOT_TRACK: '1',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: 'NUL',
    GIT_TERMINAL_PROMPT: '0',
    GIT_ATTR_NOSYSTEM: '1',
    NPM_CONFIG_OFFLINE: 'true',
    NPM_CONFIG_IGNORE_SCRIPTS: 'true',
    OPENCODE_DISABLE_AUTOUPDATE: '1',
    OPENCODE_DISABLE_AUTO_INSTALL: '1',
    OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
    OPENCODE_DISABLE_LSP_DOWNLOAD: '1',
    OPENCODE_DISABLE_MODELS_FETCH: '1',
    OPENCODE_DISABLE_SHARE: '1',
    OPENCODE_AUTO_SHARE: '0',
    OPENCODE_CONFIG_CONTENT: JSON.stringify({ share: 'disabled', autoupdate: false })
  });
  return env;
}

class JobHostClient {
  constructor() {
    this.proc = null;
    this.rl = null;
    this.pending = [];
    this.readyPromise = null;
    this.closed = false;
  }

  async ensureStarted() {
    if (this.readyPromise) return this.readyPromise;
    this.closed = false;
    this.readyPromise = new Promise((resolve, reject) => {
      const systemRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
      const psExe = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      const env = { SystemRoot: systemRoot, WINDIR: systemRoot, TEMP: os.tmpdir(), TMP: os.tmpdir() };
      const encoded = Buffer.from(JOB_HOST_PS, 'utf16le').toString('base64');
      const proc = spawn(psExe, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
        stdio: ['pipe', 'pipe', 'ignore'],
        env,
        windowsHide: true
      });
      this.proc = proc;
      this.rl = readline.createInterface({ input: proc.stdout });
      let ready = false;
      this.rl.on('line', (line) => {
        const trimmed = line.trim();
        if (!ready) {
          if (trimmed === 'READY') {
            ready = true;
            resolve();
          }
          return;
        }
        const waiter = this.pending.shift();
        if (waiter) waiter.resolve(trimmed);
      });
      proc.on('error', (err) => {
        if (!ready) reject(err);
        this.#failAll(err);
      });
      proc.on('exit', () => {
        this.proc = null;
        this.readyPromise = null;
        if (!ready) reject(new SmokeError('Windows Job Object host exited before ready'));
        this.#failAll(new SmokeError('Windows Job Object host exited'));
      });
    });
    return this.readyPromise;
  }

  #failAll(err) {
    while (this.pending.length > 0) {
      this.pending.shift().reject(err);
    }
  }

  async send(command) {
    await this.ensureStarted();
    return new Promise((resolve, reject) => {
      this.pending.push({ resolve, reject });
      this.proc.stdin.write(`${command}\n`);
    });
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    const proc = this.proc;
    this.proc = null;
    this.readyPromise = null;
    if (this.rl) {
      this.rl.close();
      this.rl = null;
    }
    this.#failAll(new SmokeError('Windows Job Object host closed'));
    if (proc) {
      try { proc.stdin.end(); } catch { /* ignore */ }
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          try { proc.kill(); } catch { /* ignore */ }
          resolve();
        }, 2000);
        proc.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }
}

const jobHost = new JobHostClient();

export async function closeJobHost() {
  await jobHost.close();
}

export async function withProcessJob(fn) {
  assertCond(process.platform === 'win32', 'Windows is required for process jobs');
  const created = await jobHost.send('CREATE');
  assertCond(created.startsWith('OK '), `failed to create process job: ${created}`);
  const jobId = created.slice(3).trim();
  let assigned = false;
  const assign = async (child) => {
    assertCond(Boolean(child?.pid), 'cannot assign process without PID');
    const resp = await jobHost.send(`ASSIGN ${jobId} ${child.pid}`);
    assertCond(resp === 'OK', `failed to assign process to job: ${resp}`);
    assigned = true;
  };
  try {
    return await fn(assign);
  } finally {
    if (assigned) {
      const resp = await jobHost.send(`TERMINATE ${jobId}`);
      if (resp !== 'OK') {
        throw new SmokeError('child process cleanup timed out');
      }
      log.debug('process job closed active_processes=0');
    } else {
      await jobHost.send(`CLOSE ${jobId}`).catch(() => {});
    }
  }
}

export async function run(label, argv, cwd, env, timeoutSeconds = 90) {
  log.debug(`command start step=${label} timeout_seconds=${timeoutSeconds}`);
  const tempFile = path.join(env.TMP || os.tmpdir(), `aif-cmd-${randomBytes(8).toString('hex')}.out`);
  const fd = fs.openSync(tempFile, 'w+');
  let child = null;
  let exitCode = null;
  let spawnError = null;
  try {
    await withProcessJob(async (assign) => {
      child = spawn(process.execPath, ['--input-type=module', '-e', PROCESS_GATE], {
        cwd,
        env,
        stdio: ['pipe', fd, 'ignore'],
        windowsHide: true
      });
      let exited = false;
      child.once('error', (err) => {
        spawnError = err;
        exited = true;
      });
      child.once('exit', (code, signal) => {
        exitCode = code ?? (signal ? 1 : 0);
        exited = true;
      });
      await assign(child);
      child.stdin.write(`${JSON.stringify(argv.map(String))}\n`);
      child.stdin.end();
      const deadline = Date.now() + timeoutSeconds * 1000;
      while (!exited) {
        if (fs.fstatSync(fd).size > MAX_COMMAND_OUTPUT) {
          log.error(`[FIX] command stdout exceeded cap step=${label} limit_bytes=${MAX_COMMAND_OUTPUT}`);
          throw new SmokeError(`${label}: command output exceeds capture limit`);
        }
        if (Date.now() >= deadline) {
          log.error(`[FIX] command timed out step=${label} timeout_seconds=${timeoutSeconds}`);
          throw new SmokeError(`${label}: command timed out`);
        }
        await sleep(Math.min(50, Math.max(1, deadline - Date.now())));
      }
      if (spawnError) throw spawnError;
      assertCond(exitCode === 0, `${label}: command exit ${exitCode}`);
    });
    const size = fs.fstatSync(fd).size;
    assertCond(size <= MAX_COMMAND_OUTPUT, `${label}: command output exceeds capture limit`);
    const buffer = Buffer.alloc(size);
    if (size > 0) {
      fs.readSync(fd, buffer, 0, size, 0);
    }
    log.debug(`command exit step=${label} code=0 output_bytes=${buffer.length}`);
    return buffer;
  } finally {
    if (child && child.exitCode === null) {
      try { child.kill(); } catch { /* ignore */ }
    }
    try { fs.closeSync(fd); } catch { /* ignore */ }
    try { fs.unlinkSync(tempFile); } catch { /* ignore */ }
  }
}

export async function spawnInJob(argv, { cwd, env, assign }) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', PROCESS_GATE], {
    cwd,
    env,
    stdio: ['pipe', 'ignore', 'ignore'],
    windowsHide: true
  });
  await assign(child);
  child.stdin.write(`${JSON.stringify(argv.map(String))}\n`);
  child.stdin.end();
  return child;
}

function isReparseOrSpecial(lstat) {
  return (
    lstat.isSymbolicLink() ||
    lstat.isBlockDevice() ||
    lstat.isCharacterDevice() ||
    lstat.isFIFO() ||
    lstat.isSocket()
  );
}

function walkDigest(rootDir, { skipRootNodeModules = false, errorLabel }) {
  const rows = [];
  const walk = (dir) => {
    const entries = fs.readdirSync(dir);
    for (const name of entries) {
      const full = path.join(dir, name);
      const st = fs.lstatSync(full);
      if (isReparseOrSpecial(st)) {
        if (skipRootNodeModules && dir === rootDir && name === 'node_modules') {
          log.error('[FIX] rejected root node_modules reparse point');
        }
        throw new SmokeError(errorLabel);
      }
      if (skipRootNodeModules && dir === rootDir && name === 'node_modules' && st.isDirectory()) {
        continue;
      }
      if (st.isDirectory()) {
        walk(full);
      } else if (st.isFile()) {
        rows.push([toPosixRel(rootDir, full), fingerprint(full)]);
      } else {
        throw new SmokeError(errorLabel);
      }
    }
  };
  walk(rootDir);
  rows.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const listing = rows.map(([name, digest]) => `${digest}  ${name}\n`).join('');
  return createHash('sha256').update(listing, 'utf8').digest('hex');
}

export function packageDigest(root) {
  return walkDigest(path.resolve(root), {
    skipRootNodeModules: true,
    errorLabel: 'AI Factory package contains a reparse point'
  });
}

export function dependenciesDigest(nodeModulesRoot) {
  const resolved = path.resolve(nodeModulesRoot);
  let st;
  try {
    st = fs.lstatSync(resolved);
  } catch {
    throw new SmokeError('AI Factory node_modules directory missing');
  }
  assertCond(!isReparseOrSpecial(st), 'AI Factory dependencies contain a reparse point');
  assertCond(st.isDirectory(), 'AI Factory node_modules directory missing');
  return walkDigest(resolved, {
    skipRootNodeModules: false,
    errorLabel: 'AI Factory dependencies contain a reparse point'
  });
}

export function copyTreeNoReparse(source, target) {
  const resolvedSource = path.resolve(source);
  const resolvedTarget = path.resolve(target);
  const rootStat = fs.lstatSync(resolvedSource);
  assertCond(!isReparseOrSpecial(rootStat), 'AI Factory installation contains a reparse point');
  assertCond(rootStat.isDirectory(), 'AI Factory installation directory missing');
  fs.mkdirSync(resolvedTarget, { recursive: true });
  for (const name of fs.readdirSync(resolvedSource)) {
    const src = path.join(resolvedSource, name);
    const dst = path.join(resolvedTarget, name);
    const st = fs.lstatSync(src);
    assertCond(!isReparseOrSpecial(st), 'AI Factory installation contains a reparse point');
    if (st.isDirectory()) {
      copyTreeNoReparse(src, dst);
    } else if (st.isFile()) {
      fs.copyFileSync(src, dst);
    } else {
      throw new SmokeError('AI Factory installation contains a reparse point');
    }
  }
}

function parseOctal(buf) {
  const text = buf.toString('ascii').replace(/\0.*$/, '').trim();
  if (!text) return 0;
  return parseInt(text, 8);
}

function parsePaxHeaders(buf) {
  const result = {};
  let offset = 0;
  while (offset < buf.length) {
    const spaceIdx = buf.indexOf(0x20, offset);
    if (spaceIdx === -1) break;
    const len = parseInt(buf.subarray(offset, spaceIdx).toString('ascii'), 10);
    if (!Number.isFinite(len) || len <= 0 || offset + len > buf.length) break;
    const record = buf.subarray(spaceIdx + 1, offset + len - 1).toString('utf8');
    const eqIdx = record.indexOf('=');
    if (eqIdx !== -1) {
      result[record.slice(0, eqIdx)] = record.slice(eqIdx + 1);
    }
    offset += len;
  }
  return result;
}

export function unpackSource(archivePath, targetDir) {
  const target = path.resolve(targetDir);
  fs.mkdirSync(target);
  const data = fs.readFileSync(archivePath);
  const members = [];
  let offset = 0;
  let pax = {};
  let gnuLongName = null;
  while (offset + 512 <= data.length) {
    const header = data.subarray(offset, offset + 512);
    offset += 512;
    if (header.every((byte) => byte === 0)) break;
    const rawName = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const prefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
    const size = parseOctal(header.subarray(124, 136));
    const typeFlag = String.fromCharCode(header[156] || 0x30);
    const dataEnd = offset + size;
    assertCond(dataEnd <= data.length, 'unsafe AIFHub archive member');
    const content = data.subarray(offset, dataEnd);
    offset += Math.ceil(size / 512) * 512;

    if (typeFlag === 'x') {
      pax = { ...pax, ...parsePaxHeaders(content) };
      continue;
    }
    if (typeFlag === 'g') {
      continue;
    }
    if (typeFlag === 'L') {
      gnuLongName = content.toString('utf8').replace(/\0.*$/, '');
      continue;
    }
    const name = pax.path || gnuLongName || (prefix ? `${prefix}/${rawName}` : rawName);
    pax = {};
    gnuLongName = null;
    const isFile = typeFlag === '0' || typeFlag === '\0';
    const isDir = typeFlag === '5';
    assertCond(isFile || isDir, 'unsafe AIFHub archive member');
    assertCond(
      !path.isAbsolute(name) && !/^[A-Za-z]:/.test(name) && !name.startsWith('/') && !name.startsWith('\\'),
      'unsafe AIFHub archive member'
    );
    const normalizedName = name.replaceAll('\\', '/');
    const dest = path.resolve(target, normalizedName);
    assertCond(isInsideOrEqual(dest, target), 'unsafe AIFHub archive member');
    members.push({ isDir, dest, content: Buffer.from(content) });
  }
  log.debug(`[FIX] unpacking archive members=${members.length} filter=node-strict`);
  for (const member of members) {
    if (member.isDir) {
      fs.mkdirSync(member.dest, { recursive: true });
    } else {
      fs.mkdirSync(path.dirname(member.dest), { recursive: true });
      fs.writeFileSync(member.dest, member.content);
    }
  }
}

function expandSimpleGlob(rootDir, segments) {
  let current = [rootDir];
  for (const seg of segments) {
    const regex = new RegExp(`^${seg.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*')}$`, 'i');
    const next = [];
    for (const dir of current) {
      let names;
      try {
        names = fs.readdirSync(dir);
      } catch {
        continue;
      }
      for (const name of names) {
        if (regex.test(name)) {
          next.push(path.join(dir, name));
        }
      }
    }
    current = next;
  }
  return current;
}

export function protectedPaths(inputs, factory) {
  const homes = new Set();
  for (const key of ['HOME', 'USERPROFILE', 'OPENCODE_TEST_HOME']) {
    if (process.env[key]) homes.add(path.resolve(process.env[key]));
  }
  homes.add(path.resolve(os.homedir()));
  const config = new Set();
  const data = new Set();
  const state = new Set();
  const cache = new Set();
  for (const home of homes) {
    config.add(path.join(home, '.config', 'opencode'));
    config.add(path.join(home, '.opencode'));
    data.add(path.join(home, '.local', 'share', 'opencode'));
    state.add(path.join(home, '.local', 'state', 'opencode'));
    cache.add(path.join(home, '.cache', 'opencode'));
  }
  const envMap = [
    ['XDG_CONFIG_HOME', config],
    ['XDG_DATA_HOME', data],
    ['XDG_STATE_HOME', state],
    ['XDG_CACHE_HOME', cache],
    ['APPDATA', config],
    ['LOCALAPPDATA', data]
  ];
  for (const [variable, set] of envMap) {
    if (process.env[variable]) {
      set.add(path.join(process.env[variable], 'opencode'));
    }
  }
  if (process.env.OPENCODE_CONFIG_DIR) {
    config.add(process.env.OPENCODE_CONFIG_DIR);
  }
  const directories = new Set();
  for (const part of (process.env.PATH || '').split(path.delimiter)) {
    const cleaned = part.replace(/^"+|"+$/g, '');
    if (cleaned && path.isAbsolute(cleaned)) {
      directories.add(path.resolve(cleaned));
    }
  }
  for (const home of homes) {
    directories.add(path.join(home, '.opencode', 'bin'));
    directories.add(path.join(home, '.local', 'bin'));
  }
  for (const dir of [...cache, ...data]) {
    directories.add(path.join(dir, 'bin'));
  }
  const executables = new Set();
  const binNames = [
    'opencode', 'opencode.exe', 'opencode.cmd', 'opencode.bat', 'opencode.ps1',
    'ai-factory', 'ai-factory.exe', 'ai-factory.cmd', 'ai-factory.bat', 'ai-factory.ps1'
  ];
  for (const dir of directories) {
    for (const name of binNames) {
      executables.add(path.join(dir, name));
    }
  }
  if (process.env.LOCALAPPDATA) {
    const desktop = path.join(process.env.LOCALAPPDATA, 'opencode');
    executables.add(path.join(desktop, 'opencode-cli.exe'));
    executables.add(path.join(desktop, 'OpenCode.exe'));
  }
  if (process.env.APPDATA) {
    const nm = path.join(process.env.APPDATA, 'npm', 'node_modules');
    const patterns = [
      ['opencode*', 'node_modules', '*', 'bin', 'opencode.exe'],
      ['opencode*', 'bin', 'opencode*'],
      ['@*', 'opencode*', 'node_modules', '*', 'bin', 'opencode.exe'],
      ['@*', 'opencode*', 'bin', 'opencode*']
    ];
    for (const segments of patterns) {
      for (const hit of expandSimpleGlob(nm, segments)) {
        executables.add(hit);
      }
    }
  }
  const roots = new Set([...config, ...data, ...state, REPO, path.join(REPO, '.opencode'), ...homes]);
  const runtime = new Set();
  const configNames = [
    'cli.json', 'opencode.json', 'opencode.jsonc', 'config.json', 'tui.json',
    'provider.json', 'providers.json', 'mcp.json', '.mcp.json',
    'auth.json', 'mcp-auth.json', 'provider-auth.json', '.env'
  ];
  for (const dir of roots) {
    for (const name of configNames) {
      runtime.add(path.join(dir, name));
    }
  }
  for (const key of ['OPENCODE_CONFIG', 'OPENCODE_TUI_CONFIG']) {
    if (process.env[key]) runtime.add(process.env[key]);
  }
  const databases = new Set();
  for (const dir of data) {
    databases.add(path.join(dir, 'opencode.db'));
  }
  const overrideRaw = process.env.OPENCODE_DB;
  if (overrideRaw && overrideRaw !== ':memory:') {
    const baseName = path.basename(overrideRaw);
    if (baseName === '' || baseName === '.' || baseName === '..') {
      log.error('[FIX] rejected invalid OPENCODE_DB override');
      throw new SmokeError('invalid OPENCODE_DB path');
    }
    for (const dir of data) {
      databases.add(path.resolve(dir, overrideRaw));
    }
  }
  for (const db of databases) {
    runtime.add(db);
    for (const suffix of ['-wal', '-shm', '-journal']) {
      runtime.add(db + suffix);
    }
  }
  for (const input of inputs) {
    executables.add(path.resolve(input));
  }
  executables.add(path.join(path.resolve(factory), LAUNCHER));
  return { binary: executables, configuration: runtime };
}

export function snapshot(groups, key) {
  const captured = {};
  for (const [group, paths] of Object.entries(groups)) {
    const entries = {};
    for (const filePath of paths) {
      try {
        const st = fs.statSync(filePath);
        if (!st.isFile()) {
          entries[filePath] = 'present_non_file';
        } else {
          entries[filePath] = fingerprint(filePath, key);
        }
      } catch (err) {
        if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
          entries[filePath] = 'absent';
        } else {
          throw err;
        }
      }
    }
    captured[group] = entries;
  }
  return captured;
}

export function fingerprintSummary(before, after) {
  const summary = {};
  for (const [name, oldMap] of Object.entries(before)) {
    const newMap = after[name] || {};
    const keys = new Set([...Object.keys(oldMap), ...Object.keys(newMap)]);
    let absentBefore = 0;
    let absentAfter = 0;
    let unchanged = true;
    for (const key of keys) {
      const a = Object.prototype.hasOwnProperty.call(oldMap, key) ? oldMap[key] : 'absent';
      const b = Object.prototype.hasOwnProperty.call(newMap, key) ? newMap[key] : 'absent';
      if (a === 'absent') absentBefore += 1;
      if (b === 'absent') absentAfter += 1;
      if (a !== b) unchanged = false;
    }
    summary[name] = { checked: keys.size, absentBefore, absentAfter, unchanged };
  }
  return summary;
}

export async function withTempDir(parent, prefix, fn) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(parent, prefix)));
  try {
    return await fn(dir);
  } finally {
    const deadline = Date.now() + 2500;
    while (fs.existsSync(dir)) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
        break;
      } catch (err) {
        if (
          Date.now() >= deadline ||
          !err ||
          !['EPERM', 'EBUSY', 'EACCES'].includes(err.code)
        ) {
          throw err;
        }
        await sleep(50);
      }
    }
  }
}

export async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      server.close((err) => (err ? reject(err) : resolve(addr.port)));
    });
  });
}

export function httpRequest(method, urlString, { headers = {}, body = null, timeoutMs = 15000, maxBytes = 16 * 1024 * 1024 } = {}) {
  const url = new URL(urlString);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port,
        path: `${url.pathname}${url.search}`,
        method,
        headers
      },
      (res) => {
        const chunks = [];
        let total = 0;
        res.on('data', (chunk) => {
          total += chunk.length;
          if (total > maxBytes) {
            req.destroy(new SmokeError('OpenCode API response exceeds capture limit'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks).toString('utf8') });
        });
        res.on('error', reject);
      }
    );
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error('HTTP timeout'));
    });
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

export async function httpJson(method, urlString, { authHeader = null, data = null, timeoutMs = 25000, maxBytes = 8 * 1024 * 1024 } = {}) {
  const headers = {};
  if (authHeader) headers.Authorization = authHeader;
  let body = null;
  if (data !== null) {
    body = Buffer.from(JSON.stringify(data), 'utf8');
    headers['Content-Type'] = 'application/json';
    headers['Content-Length'] = String(body.length);
  }
  const resp = await httpRequest(method, urlString, { headers, body, timeoutMs, maxBytes });
  return {
    status: resp.status,
    json: resp.body.trim() ? JSON.parse(resp.body) : {}
  };
}

export function pathExistsLex(filePath) {
  try {
    fs.lstatSync(filePath);
    return true;
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
      return false;
    }
    return true;
  }
}

export function verifyNoAuth(caseRoot, paths, lexistsFn = pathExistsLex) {
  for (const key of ['config', 'data', 'state']) {
    for (const filename of ['auth.json', 'mcp-auth.json', 'provider-auth.json']) {
      assertCond(
        !lexistsFn(path.join(caseRoot, paths[key], filename)),
        'authorization file found in the OpenCode test profile'
      );
    }
  }
}

export async function verifyRuntimePaths(binary, project, env, root, { expectDb, runFn = run }) {
  const report = await runFn('opencode debug paths', [binary, 'debug', 'paths'], project, env);
  const rows = {};
  for (const raw of report.toString('utf8').split(/\r?\n/)) {
    if (!raw.trim()) continue;
    const match = /^(\S+)\s+(.+)$/.exec(raw.trim());
    if (!match) {
      log.error('[FIX] malformed debug paths line');
      throw new SmokeError('OpenCode returned a malformed debug paths line');
    }
    const [, key, value] = match;
    if (Object.prototype.hasOwnProperty.call(rows, key)) {
      log.error(`[FIX] duplicate debug paths key=${key}`);
      throw new SmokeError(`OpenCode returned a duplicate ${key} path`);
    }
    rows[key] = value;
  }
  log.debug(`[FIX] parsed debug paths keys=${Object.keys(rows).length}`);
  const expected = { home: env.HOME };
  for (const name of ['config', 'data', 'cache', 'state']) {
    expected[name] = path.join(env[`XDG_${name.toUpperCase()}_HOME`], 'opencode');
  }
  if (expectDb) {
    expected.db = path.join(expected.data, 'opencode.db');
  }
  for (const [name, expPath] of Object.entries(expected)) {
    const rawVal = rows[name] || '';
    assertCond(
      path.isAbsolute(rawVal) && path.resolve(rawVal) === path.resolve(expPath),
      `OpenCode selected an unexpected ${name} path`
    );
  }
  const paths = {};
  for (const [name, rawVal] of Object.entries(rows)) {
    assertCond(
      path.isAbsolute(rawVal) && isInsideOrEqual(rawVal, root),
      'OpenCode reported a path outside the test profile'
    );
    paths[name] = toPosixRel(root, rawVal);
  }
  return paths;
}

export async function installCase(
  name, binary, nodeExe, gitExe, launcher, source, root, tools, pins, row,
  { runFn = run } = {}
) {
  log.info(`scenario start case=${name}`);
  const caseRoot = path.join(root, name);
  const project = path.join(caseRoot, 'project');
  fs.mkdirSync(project, { recursive: true });
  const env = isolatedEnv(path.join(caseRoot, 'profile'), nodeExe, gitExe, tools, path.dirname(binary));
  const found = whichExe('opencode.exe', env.PATH);
  assertCond(
    Boolean(found) && path.resolve(found) === path.resolve(binary),
    'OpenCode on the test PATH does not match the pinned executable'
  );
  let version = (await runFn('opencode version', [binary, '--version'], project, env)).toString('utf8').trim();
  if (version.startsWith('opencode v')) version = version.slice('opencode v'.length);
  assertCond(version === pins.opencode[name].version, 'OpenCode version mismatch');
  await runFn('git init', [gitExe, 'init', '--quiet', '--template='], project, env);
  const gitRoot = (await runFn('git project root', [gitExe, 'rev-parse', '--show-toplevel'], project, env))
    .toString('utf8')
    .replace(/\r?\n$/, '');
  assertCond(path.resolve(gitRoot) === path.resolve(project), 'fixture is not a standalone Git project');
  const beforeInstall = await verifyRuntimePaths(binary, project, env, caseRoot, { expectDb: name === 'v2', runFn });
  verifyNoAuth(caseRoot, beforeInstall);
  Object.assign(row, { version, projectRoot: toPosixRel(root, project) });

  await runFn('ai-factory init', [nodeExe, launcher, 'init', '--agents', 'opencode', '--no-symlinks', '--config'], project, env);
  await runFn('ai-factory extension add', [nodeExe, launcher, 'extension', 'add', source], project, env);
  const listing = (await runFn('ai-factory extension list', [nodeExe, launcher, 'extension', 'list'], project, env)).toString('utf8');
  assertCond(listing.includes('aifhub-extension'), 'AIFHub missing from ai-factory extension list output');
  log.debug(`[FIX] extension list confirmed aifhub-extension case=${name}`);
  const registration = jsonFile(path.join(project, '.ai-factory.json'));
  const manifestPath = path.join(project, '.ai-factory', 'extensions', 'aifhub-extension', 'extension.json');
  const manifest = jsonFile(manifestPath);
  const entries = registration.extensions.filter((entry) => entry.name === 'aifhub-extension');
  assertCond(
    registration.version === pins.aiFactory.version &&
      entries.length === 1 &&
      entries[0].version === manifest.version &&
      manifest.version === pins.aifhub.version,
    'installed version or registration mismatch'
  );
  assertCond(
    fs.readFileSync(manifestPath).equals(fs.readFileSync(path.join(source, 'extension.json'))),
    'installed manifest differs from the verified AIFHub archive'
  );
  const opencodeConfigPath = path.join(project, 'opencode.json');
  assertCond(fs.existsSync(opencodeConfigPath) && fs.statSync(opencodeConfigPath).isFile(), 'OpenCode config missing after install');
  const opencodeConfig = jsonFile(opencodeConfigPath);
  assertCond(
    opencodeConfig &&
      typeof opencodeConfig === 'object' &&
      opencodeConfig.mcp &&
      typeof opencodeConfig.mcp === 'object' &&
      opencodeConfig.mcp.aifhub &&
      typeof opencodeConfig.mcp.aifhub === 'object' &&
      Array.isArray(opencodeConfig.mcp.aifhub.command),
    'OpenCode config missing valid mcp.aifhub entry'
  );
  log.debug(`[FIX] verified opencode.json mcp.aifhub case=${name}`);
  const paths = await verifyRuntimePaths(binary, project, env, caseRoot, { expectDb: name === 'v2', runFn });
  assertCond(JSON.stringify(paths) === JSON.stringify(beforeInstall), 'OpenCode paths changed during install');
  verifyNoAuth(caseRoot, paths);
  Object.assign(row, {
    status: 'pass',
    runtimePaths: paths,
    authFilesAbsent: true,
    factoryVersion: registration.version,
    extensionVersion: manifest.version
  });
  log.info(`scenario exit case=${name} status=pass`);
}

export async function install(pins, result, destination, deps = {}) {
  const runFn = deps.runFn || run;
  const snapshotFn = deps.snapshotFn || snapshot;
  const installCaseFn = deps.installCaseFn || installCase;
  result.phase = 'validate_inputs';
  const v1 = requiredPath('OPENCODE_V1_EXE');
  const v2 = requiredPath('OPENCODE_V2_EXE');
  const v2Zip = requiredPath('OPENCODE_V2_ZIP', {
    defaultValue: path.join(path.dirname(v2), 'opencode-windows-x64.zip')
  });
  const factory = requiredPath('AIF_FACTORY_ROOT', { directory: true });
  const nmPath = path.join(factory, 'node_modules');
  assertCond(fs.existsSync(nmPath) && fs.statSync(nmPath).isDirectory(), 'missing AI Factory npm dependencies');
  const nodeExe = executable('node.exe');
  const gitExe = executable('git.exe');
  const key = randomBytes(32);
  const inputs = [v1, v2, v2Zip];
  const before = snapshotFn(protectedPaths(inputs, factory), key);
  let scratch = null;
  let tempParent = fs.realpathSync(os.tmpdir());
  if (isInsideOrEqual(tempParent, REPO)) {
    tempParent = destination;
  }
  let primaryFailed = false;
  try {
    await withTempDir(tempParent, 'aif-oc-', async (work) => {
      scratch = work;
      const tools = path.join(scratch, 'tools');
      fs.mkdirSync(tools);
      const hashes = result.sha256;
      const binaries = {};
      for (const [name, original] of [['v1', v1], ['v2', v2]]) {
        const binary = path.join(tools, name, 'opencode.exe');
        fs.mkdirSync(path.dirname(binary));
        fs.copyFileSync(original, binary);
        hashes[`${name}Exe`] = checkDigest(
          `${name} EXE`,
          fingerprint(binary),
          pins.opencode[name].exeSha256
        );
        binaries[name] = binary;
      }
      hashes.v2ReleaseZip = checkDigest(
        'V2 release ZIP',
        fingerprint(v2Zip),
        pins.opencode.v2.releaseZipSha256
      );
      hashes.factoryLauncher = checkDigest(
        'AI Factory launcher',
        fingerprint(path.join(factory, LAUNCHER)),
        pins.aiFactory.launcherSha256
      );
      hashes.factoryPackage = checkDigest(
        'AI Factory package',
        packageDigest(factory),
        pins.aiFactory.packageTreeSha256
      );
      hashes.factoryDependencies = checkDigest(
        'AI Factory dependencies',
        dependenciesDigest(nmPath),
        pins.aiFactory.nodeModulesTreeSha256
      );
      assertCond(
        jsonFile(path.join(factory, 'package.json')).version === pins.aiFactory.version,
        'AI Factory package version mismatch'
      );

      const env = isolatedEnv(path.join(scratch, 'preflight'), nodeExe, gitExe, tools);
      const archive = path.join(scratch, 'aifhub.tar');
      const revision = pins.aifhub.revision;
      assertCond(
        typeof revision === 'string' && /^[a-f0-9]{40}$/.test(revision),
        'invalid AIFHub source revision pin'
      );
      await runFn(
        'git archive AIFHub',
        [
          gitExe, '-C', REPO,
          '-c', 'core.attributesFile=NUL',
          '-c', 'core.autocrlf=false',
          '-c', 'tar.umask=0002',
          'archive', '--format=tar', '-o', archive, revision
        ],
        scratch,
        env
      );
      hashes.extensionArchive = checkDigest(
        'AIFHub archive',
        fingerprint(archive),
        pins.aifhub.gitArchiveTarSha256
      );
      const source = path.join(scratch, 'source');
      unpackSource(archive, source);
      assertCond(
        jsonFile(path.join(source, 'extension.json')).version === pins.aifhub.version,
        'AIFHub archive version mismatch'
      );
      result.extensionRevision = revision;

      const stagedFactory = path.join(tools, 'ai-factory');
      copyTreeNoReparse(factory, stagedFactory);
      checkDigest(
        'staged AI Factory package',
        packageDigest(stagedFactory),
        pins.aiFactory.packageTreeSha256
      );
      checkDigest(
        'staged AI Factory dependencies',
        dependenciesDigest(path.join(stagedFactory, 'node_modules')),
        pins.aiFactory.nodeModulesTreeSha256
      );
      fs.writeFileSync(
        path.join(tools, 'ai-factory.cmd'),
        '@"node.exe" "%~dp0ai-factory\\bin\\ai-factory.js" %*\r\n',
        'ascii'
      );
      const cmd = path.join(env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe');
      const versionOut = (await runFn(
        'ai-factory shim version',
        [cmd, '/d', '/v:off', '/c', 'ai-factory.cmd --version'],
        scratch,
        env
      )).toString('utf8').trim();
      assertCond(versionOut === pins.aiFactory.version, 'AI Factory CLI version mismatch');

      result.phase = 'install';
      let firstError = null;
      for (const [name, binary] of Object.entries(binaries)) {
        const row = { status: 'in_progress' };
        result.cases[name] = row;
        try {
          await installCaseFn(
            name, binary, nodeExe, gitExe, path.join(stagedFactory, LAUNCHER),
            source, scratch, tools, pins, row, { runFn }
          );
        } catch (error) {
          row.status = 'fail';
          row.error = sanitizedError(error);
          log.error(`[FIX] scenario failed case=${name} reason=${row.error}`);
          if (firstError === null) firstError = error;
        }
      }
      if (firstError !== null) throw firstError;
    });
  } catch (error) {
    primaryFailed = true;
    throw error;
  } finally {
    result.temporaryRootRemoved = scratch !== null && !fs.existsSync(scratch);
    try {
      const after = snapshotFn(protectedPaths(inputs, factory), key);
      result.userFiles = fingerprintSummary(before, after);
    } catch (error) {
      result.userFilesError = sanitizedError(error);
      log.error(`[FIX] post-run snapshot failed reason=${result.userFilesError}`);
      if (!primaryFailed) {
        result.phase = 'cleanup';
        throw error;
      }
    }
    log.debug(`cleanup temporary_root_removed=${result.temporaryRootRemoved} user_file_groups=${Object.keys(result.userFiles || {}).length}`);
  }
  result.phase = 'cleanup';
  assertCond(result.temporaryRootRemoved, 'temporary root cleanup failed');
  assertCond(
    Object.values(result.userFiles).every((group) => group.unchanged),
    'user files changed during the smoke'
  );
}

export async function runWithIsolatedCleanup({ prefix, pins, result, destination, runBody }) {
  result.phase = 'validate_inputs';
  const v1 = requiredPath('OPENCODE_V1_EXE');
  const v2 = requiredPath('OPENCODE_V2_EXE');
  const v2Zip = requiredPath('OPENCODE_V2_ZIP', {
    defaultValue: path.join(path.dirname(v2), 'opencode-windows-x64.zip')
  });
  const factory = requiredPath('AIF_FACTORY_ROOT', { directory: true });
  const nodeExe = executable('node.exe');
  const gitExe = executable('git.exe');
  const key = randomBytes(32);
  const inputs = [v1, v2, v2Zip];
  const before = snapshot(protectedPaths(inputs, factory), key);
  let scratch = null;
  let tempParent = fs.realpathSync(os.tmpdir());
  if (isInsideOrEqual(tempParent, REPO)) {
    tempParent = destination;
  }
  let primaryFailed = false;
  try {
    await withTempDir(tempParent, prefix, async (work) => {
      scratch = work;
      await runBody({ v1, v2, v2Zip, factory, nodeExe, gitExe, scratch, pins, result });
    });
  } catch (error) {
    primaryFailed = true;
    throw error;
  } finally {
    result.temporaryRootRemoved = scratch !== null && !fs.existsSync(scratch);
    try {
      const after = snapshot(protectedPaths(inputs, factory), key);
      result.userFiles = fingerprintSummary(before, after);
    } catch (error) {
      result.userFilesError = sanitizedError(error);
      log.error(`post-run snapshot failed reason=${result.userFilesError}`);
      if (!primaryFailed) {
        result.phase = 'cleanup';
        throw error;
      }
    }
  }
  result.phase = 'cleanup';
  assertCond(result.temporaryRootRemoved, 'temporary root cleanup failed');
  assertCond(
    Object.values(result.userFiles).every((group) => group.unchanged),
    'user files changed during smoke'
  );
}

export function stageFactoryAndArchive({ v2, v2Zip, factory, nodeExe, gitExe, scratch, tools, pins, result, v1 = null }) {
  return (async () => {
    const hashes = result.sha256;
    const binaries = {};
    const targets = v1 ? [['v1', v1], ['v2', v2]] : [['v2', v2]];
    for (const [name, original] of targets) {
      const binary = path.join(tools, name, 'opencode.exe');
      fs.mkdirSync(path.dirname(binary), { recursive: true });
      fs.copyFileSync(original, binary);
      hashes[`${name}Exe`] = checkDigest(
        `${name} EXE`,
        fingerprint(binary),
        pins.opencode[name].exeSha256
      );
      binaries[name] = binary;
    }
    hashes.v2ReleaseZip = checkDigest(
      'V2 release ZIP',
      fingerprint(v2Zip),
      pins.opencode.v2.releaseZipSha256
    );
    const nmPath = path.join(factory, 'node_modules');
    assertCond(fs.existsSync(nmPath) && fs.statSync(nmPath).isDirectory(), 'missing AI Factory npm dependencies');
    hashes.factoryLauncher = checkDigest(
      'AI Factory launcher',
      fingerprint(path.join(factory, LAUNCHER)),
      pins.aiFactory.launcherSha256
    );
    hashes.factoryPackage = checkDigest(
      'AI Factory package',
      packageDigest(factory),
      pins.aiFactory.packageTreeSha256
    );
    hashes.factoryDependencies = checkDigest(
      'AI Factory dependencies',
      dependenciesDigest(nmPath),
      pins.aiFactory.nodeModulesTreeSha256
    );
    assertCond(
      jsonFile(path.join(factory, 'package.json')).version === pins.aiFactory.version,
      'AI Factory package version mismatch'
    );
    const env = isolatedEnv(path.join(scratch, 'preflight'), nodeExe, gitExe, tools);
    const archive = path.join(scratch, 'aifhub.tar');
    const revision = pins.aifhub.revision;
    assertCond(
      typeof revision === 'string' && /^[a-f0-9]{40}$/.test(revision),
      'invalid AIFHub source revision pin'
    );
    await run(
      'git archive AIFHub',
      [
        gitExe, '-C', REPO,
        '-c', 'core.attributesFile=NUL',
        '-c', 'core.autocrlf=false',
        '-c', 'tar.umask=0002',
        'archive', '--format=tar', '-o', archive, revision
      ],
      scratch,
      env
    );
    hashes.extensionArchive = checkDigest(
      'AIFHub archive',
      fingerprint(archive),
      pins.aifhub.gitArchiveTarSha256
    );
    const source = path.join(scratch, 'source');
    unpackSource(archive, source);
    assertCond(
      jsonFile(path.join(source, 'extension.json')).version === pins.aifhub.version,
      'AIFHub archive version mismatch'
    );
    result.extensionRevision = revision;

    const stagedFactory = path.join(tools, 'ai-factory');
    copyTreeNoReparse(factory, stagedFactory);
    checkDigest('staged AI Factory package', packageDigest(stagedFactory), pins.aiFactory.packageTreeSha256);
    checkDigest(
      'staged AI Factory dependencies',
      dependenciesDigest(path.join(stagedFactory, 'node_modules')),
      pins.aiFactory.nodeModulesTreeSha256
    );
    fs.writeFileSync(
      path.join(tools, 'ai-factory.cmd'),
      '@"node.exe" "%~dp0ai-factory\\bin\\ai-factory.js" %*\r\n',
      'ascii'
    );
    return { binaries, source, stagedFactory, env };
  })();
}

function parseCaseArg(argv) {
  let caseValue = null;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--case') {
      caseValue = argv[i + 1] ?? null;
      i += 1;
    } else if (argv[i].startsWith('--case=')) {
      caseValue = argv[i].slice('--case='.length);
    } else {
      throw new SmokeError(`unexpected argument: ${argv[i]}`);
    }
  }
  return caseValue;
}

export async function main(argv = process.argv.slice(2)) {
  const validCases = new Set(['install', 'discovery', 'session', 'permissions', 'lsp', 'gates']);
  const allSteps = ['install', 'discovery', 'session', 'permissions', 'lsp', 'gates'];
  let caseValue;
  try {
    caseValue = parseCaseArg(argv);
  } catch (error) {
    process.stderr.write(`usage: node scripts/opencode-consumer/smoke.mjs --case <all|list> (${error.message})\n`);
    return 2;
  }
  if (!caseValue) {
    process.stderr.write('usage: node scripts/opencode-consumer/smoke.mjs --case <all|install,discovery,session,permissions,lsp,gates>\n');
    return 2;
  }
  const rawRequested = caseValue.split(',').map((part) => part.trim()).filter(Boolean);
  let requested;
  if (rawRequested.length === 1 && rawRequested[0] === 'all') {
    requested = allSteps;
  } else if (rawRequested.length === 0 || rawRequested.some((part) => !validCases.has(part))) {
    process.stderr.write(`invalid --case value: ${JSON.stringify(caseValue)} (expected all or comma-separated: ${[...validCases].sort().join(', ')})\n`);
    return 2;
  } else {
    requested = rawRequested;
  }

  const result = {
    case: caseValue,
    status: 'fail',
    phase: 'preflight',
    sha256: {},
    cases: {}
  };
  let output = null;
  try {
    assertCond(process.platform === 'win32' && process.arch === 'x64', 'Windows and x64 Node.js are required');
    const destinationRaw = process.env.AIF_SMOKE_RESULTS;
    assertCond(Boolean(destinationRaw), 'missing input AIF_SMOKE_RESULTS');
    const destination = path.resolve(destinationRaw);
    assertCond(!isInsideOrEqual(destination, REPO), 'AIF_SMOKE_RESULTS must be outside the checkout');
    fs.mkdirSync(destination, { recursive: true });
    const runDir = fs.mkdtempSync(path.join(destination, 'run-'));
    output = path.join(runDir, 'result.json');
    const levelName = (process.env.LOG_LEVEL || 'INFO').trim().toUpperCase();
    assertCond(Object.prototype.hasOwnProperty.call(LOG_LEVELS, levelName), 'invalid LOG_LEVEL');
    setLogLevel(levelName);
    log.debug(`[FIX] log level configured level=${levelName}`);
    const pins = jsonFile(PIN_FILE);
    assertCond(pins.platform === 'windows-x64', 'pin platform mismatch');

    let firstError = null;
    let allTempRemoved = null;
    let allUserUnchanged = null;
    const completedSteps = [];
    for (const stepName of requested) {
      let stepFailed = false;
      try {
        if (stepName === 'install') {
          await install(pins, result, destination);
        } else if (stepName === 'discovery') {
          const { runDiscovery } = await import('./discovery.mjs');
          await runDiscovery(pins, result, destination);
        } else if (stepName === 'session') {
          const { runSession } = await import('./session.mjs');
          await runSession(pins, result, destination);
        } else if (stepName === 'permissions') {
          const { runPermissions } = await import('./permissions.mjs');
          await runPermissions(pins, result, destination);
        } else if (stepName === 'lsp') {
          const { runLsp } = await import('./lsp.mjs');
          await runLsp(pins, result, destination);
        } else if (stepName === 'gates') {
          const { runGates } = await import('./gates.mjs');
          await runGates(pins, result, destination);
        }
      } catch (error) {
        stepFailed = true;
        if (firstError === null) firstError = error;
      }
      if (!stepFailed) completedSteps.push(stepName);
      if (Object.prototype.hasOwnProperty.call(result, 'temporaryRootRemoved')) {
        allTempRemoved = allTempRemoved === null
          ? result.temporaryRootRemoved
          : (allTempRemoved && result.temporaryRootRemoved);
      }
      if (result.userFiles) {
        const stepOk = Object.values(result.userFiles).every((group) => group.unchanged);
        allUserUnchanged = allUserUnchanged === null ? stepOk : (allUserUnchanged && stepOk);
      }
    }
    result.completedSteps = completedSteps;
    if (allTempRemoved !== null) result.temporaryRootRemoved = allTempRemoved;
    if (allUserUnchanged !== null && !allUserUnchanged) {
      result.userFilesChangedInEarlierStep = true;
    }
    if (firstError !== null) throw firstError;
    assertCond(allTempRemoved === true, 'temporary root cleanup failed');
    assertCond(allUserUnchanged === true, 'user files changed during smoke run');
    result.status = 'pass';
    result.phase = 'complete';
  } catch (error) {
    result.error = sanitizedError(error);
  } finally {
    await closeJobHost();
  }

  if (output !== null) {
    try {
      fs.writeFileSync(output, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
    } catch {
      log.error('could not write result.json');
      return 1;
    }
    log.info(`result=${path.basename(path.dirname(output))}/result.json`);
  }
  if (result.status !== 'pass') {
    log.error(`phase=${result.phase} reason=${result.error}`);
    return 1;
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => {
    process.exitCode = code;
  });
}
