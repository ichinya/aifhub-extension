/**
 * Unit tests for scripts/opencode-consumer/smoke.mjs without OpenCode binaries.
 */

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import {
  HERE,
  REPO,
  SmokeError,
  closeJobHost,
  dependenciesDigest,
  executable,
  fingerprintSummary,
  install,
  installCase,
  isolatedEnv,
  packageDigest,
  protectedPaths,
  run,
  sanitizedError,
  snapshot,
  unpackSource,
  verifyNoAuth,
  verifyRuntimePaths,
  withTempDir
} from './smoke.mjs';

after(async () => {
  await closeJobHost();
});

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function buildTar(entries) {
  const blocks = [];
  for (const { name, content } of entries) {
    const body = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const header = Buffer.alloc(512, 0);
    Buffer.from(name, 'utf8').copy(header, 0, 0, 100);
    Buffer.from('0000644\0', 'ascii').copy(header, 100);
    Buffer.from('0000000\0', 'ascii').copy(header, 108);
    Buffer.from('0000000\0', 'ascii').copy(header, 116);
    Buffer.from(body.length.toString(8).padStart(11, '0') + '\0', 'ascii').copy(header, 124);
    Buffer.from('00000000000\0', 'ascii').copy(header, 136);
    Buffer.from('        ', 'ascii').copy(header, 148);
    header[156] = 0x30;
    Buffer.from('ustar\0', 'ascii').copy(header, 257);
    Buffer.from('00', 'ascii').copy(header, 263);
    let checksum = 0;
    for (let i = 0; i < 512; i += 1) checksum += header[i];
    Buffer.from(checksum.toString(8).padStart(6, '0') + '\0 ', 'ascii').copy(header, 148);
    blocks.push(header);
    if (body.length > 0) {
      blocks.push(body);
      const rem = body.length % 512;
      if (rem !== 0) blocks.push(Buffer.alloc(512 - rem, 0));
    }
  }
  blocks.push(Buffer.alloc(1024, 0));
  return Buffer.concat(blocks);
}

async function withEnv(overrides, fn) {
  const saved = new Map();
  for (const [k, v] of Object.entries(overrides)) {
    saved.set(k, Object.prototype.hasOwnProperty.call(process.env, k) ? process.env[k] : undefined);
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of saved.entries()) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

async function makeMinimalInstallFixture(root) {
  const v1 = path.join(root, 'v1.exe');
  const v2 = path.join(root, 'v2.exe');
  const v2Zip = path.join(root, 'opencode-windows-x64.zip');
  fs.writeFileSync(v1, 'v1-binary');
  fs.writeFileSync(v2, 'v2-binary');
  fs.writeFileSync(v2Zip, 'v2-zip');
  const factory = path.join(root, 'ai-factory');
  fs.mkdirSync(path.join(factory, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(factory, 'node_modules', 'commander'), { recursive: true });
  const launcher = path.join(factory, 'bin', 'ai-factory.js');
  fs.writeFileSync(launcher, '', 'utf8');
  fs.writeFileSync(path.join(factory, 'package.json'), JSON.stringify({ version: '2.23.0' }), 'utf8');
  fs.writeFileSync(path.join(factory, 'node_modules', 'commander', 'index.js'), 'export default {};\n', 'utf8');
  const pins = JSON.parse(fs.readFileSync(path.join(HERE, 'pins.json'), 'utf8'));
  const nodeExe = executable('node.exe');
  const gitExe = executable('git.exe');
  const env = isolatedEnv(path.join(root, 'preflight'), nodeExe, gitExe, root);
  const archive = path.join(root, 'aifhub.tar');
  await run(
    'fixture git archive',
    [
      gitExe, '-C', REPO,
      '-c', 'core.attributesFile=NUL',
      '-c', 'core.autocrlf=false',
      '-c', 'tar.umask=0002',
      'archive', '--format=tar', '-o', archive, pins.aifhub.revision
    ],
    root,
    env
  );
  const testPins = structuredClone(pins);
  testPins.opencode.v1.exeSha256 = sha256(fs.readFileSync(v1));
  testPins.opencode.v2.exeSha256 = sha256(fs.readFileSync(v2));
  testPins.opencode.v2.releaseZipSha256 = sha256(fs.readFileSync(v2Zip));
  testPins.aiFactory.launcherSha256 = sha256(fs.readFileSync(launcher));
  testPins.aiFactory.packageTreeSha256 = packageDigest(factory);
  testPins.aiFactory.nodeModulesTreeSha256 = dependenciesDigest(path.join(factory, 'node_modules'));
  testPins.aifhub.gitArchiveTarSha256 = sha256(fs.readFileSync(archive));
  const envVars = {
    OPENCODE_V1_EXE: v1,
    OPENCODE_V2_EXE: v2,
    OPENCODE_V2_ZIP: v2Zip,
    AIF_FACTORY_ROOT: factory
  };
  return { testPins, envVars };
}

describe('SmokeHelpersTest', () => {
  it('sanitizedError hides raw non-SmokeError messages', () => {
    assert.equal(sanitizedError(new SmokeError('safe reason')), 'safe reason');
    const err = new Error('C:\\secret\\file');
    err.name = 'PermissionError';
    err.code = 'EACCES';
    assert.equal(sanitizedError(err), 'PermissionError (code EACCES)');
    assert.equal(sanitizedError(new RangeError('raw json payload')), 'RangeError');
  });

  it('fingerprintSummary tracks absent and modified entries', () => {
    const before = { configuration: { a: 'h1', b: 'absent', c: 'h3' } };
    const after = { configuration: { a: 'h1', b: 'h2', c: 'absent' } };
    const summary = fingerprintSummary(before, after).configuration;
    assert.equal(summary.checked, 3);
    assert.equal(summary.absentBefore, 1);
    assert.equal(summary.absentAfter, 1);
    assert.equal(summary.unchanged, false);
  });

  it('LOG_LEVEL validation writes result.json cleanly', async () => {
    await withTempDir(os.tmpdir(), 'aif-smoke-test-', async (root) => {
      for (const [rawLevel, expectLogError, tag] of [['', false, 'empty'], ['   ', true, 'ws'], ['BOGUS', true, 'bogus']]) {
        const dest = path.join(root, `case_${tag}`);
        const proc = spawnSync(
          process.execPath,
          [path.join(HERE, 'smoke.mjs'), '--case', 'install'],
          {
            env: { ...process.env, LOG_LEVEL: rawLevel, AIF_SMOKE_RESULTS: dest },
            encoding: 'utf8',
            windowsHide: true
          }
        );
        assert.equal(proc.status, 1);
        assert.ok(!proc.stderr.includes('at '));
        const runs = fs.readdirSync(dest).filter((n) => n.startsWith('run-'));
        assert.equal(runs.length, 1);
        const payload = JSON.parse(fs.readFileSync(path.join(dest, runs[0], 'result.json'), 'utf8'));
        assert.equal(payload.status, 'fail');
        if (expectLogError) assert.equal(payload.error, 'invalid LOG_LEVEL');
        else assert.ok(!payload.error.includes('LOG_LEVEL'));
      }
    });
  });

  it('protectedPaths rejects root and dot OPENCODE_DB overrides', async () => {
    await withTempDir(os.tmpdir(), 'aif-smoke-test-', async (root) => {
      for (const badDb of ['C:\\', '.', '..']) {
        await withEnv({ OPENCODE_DB: badDb }, async () => {
          assert.throws(() => protectedPaths([], root), (err) => err instanceof SmokeError && /invalid OPENCODE_DB path/.test(err.message));
        });
      }
      await withEnv({ OPENCODE_DB: ':memory:' }, async () => {
        const groups = protectedPaths([], root);
        assert.ok(groups.configuration instanceof Set);
      });
    });
  });

  it('protectedPaths covers quoted PATH entries, .bat shims, and scoped npm packages', async () => {
    await withTempDir(os.tmpdir(), 'aif-smoke-test-', async (root) => {
      const quotedDir = path.join(root, 'quoted bin');
      fs.mkdirSync(quotedDir);
      const appdata = path.join(root, 'roaming');
      const scopedExe = path.join(appdata, 'npm', 'node_modules', '@acme', 'opencode-cli', 'bin', 'opencode.exe');
      fs.mkdirSync(path.dirname(scopedExe), { recursive: true });
      fs.writeFileSync(scopedExe, 'exe');
      await withEnv({ PATH: `"${quotedDir}"${path.delimiter}${process.env.PATH || ''}`, APPDATA: appdata }, async () => {
        const binaries = protectedPaths([], root).binary;
        assert.ok(binaries.has(path.join(quotedDir, 'opencode.exe')));
        assert.ok(binaries.has(path.join(quotedDir, 'opencode.bat')));
        assert.ok(binaries.has(path.join(quotedDir, 'ai-factory.bat')));
        assert.ok(binaries.has(scopedExe));
      });
    });
  });

  it('verifyRuntimePaths accepts spaces and rejects duplicates or malformed lines', async () => {
    await withTempDir(os.tmpdir(), 'aif-smoke-test-', async (root) => {
      const spaced = path.join(root, 'profile dir');
      const env = {
        HOME: path.join(spaced, 'home'),
        XDG_CONFIG_HOME: path.join(spaced, 'cfg'),
        XDG_DATA_HOME: path.join(spaced, 'data'),
        XDG_CACHE_HOME: path.join(spaced, 'cache'),
        XDG_STATE_HOME: path.join(spaced, 'state')
      };
      const validOutput = Buffer.from([
        `home   ${env.HOME}`,
        `config ${path.join(env.XDG_CONFIG_HOME, 'opencode')}`,
        `data   ${path.join(env.XDG_DATA_HOME, 'opencode')}`,
        `cache  ${path.join(env.XDG_CACHE_HOME, 'opencode')}`,
        `state  ${path.join(env.XDG_STATE_HOME, 'opencode')}`,
        `db     ${path.join(env.XDG_DATA_HOME, 'opencode', 'opencode.db')}`
      ].join('\r\n'), 'utf8');
      const parsed = await verifyRuntimePaths(path.join(root, 'opencode.exe'), root, env, root, {
        expectDb: true,
        runFn: async () => validOutput
      });
      assert.equal(parsed.home, 'profile dir/home');
      assert.equal(parsed.db, 'profile dir/data/opencode/opencode.db');

      const dupOutput = Buffer.from(`home C:\\outside\\evil\r\n${validOutput.toString('utf8')}`, 'utf8');
      await assert.rejects(
        verifyRuntimePaths(path.join(root, 'opencode.exe'), root, env, root, {
          expectDb: true,
          runFn: async () => dupOutput
        }),
        /duplicate home/
      );

      const badLine = Buffer.concat([Buffer.from('WARNING\r\n', 'utf8'), validOutput]);
      await assert.rejects(
        verifyRuntimePaths(path.join(root, 'opencode.exe'), root, env, root, {
          expectDb: true,
          runFn: async () => badLine
        }),
        /malformed debug paths line/
      );
    });
  });

  it('verifyNoAuth uses lstat-style existence check', () => {
    let called = false;
    assert.throws(() => {
      verifyNoAuth('C:/sandbox', { config: 'c', data: 'd', state: 's' }, (p) => {
        called = true;
        return p.endsWith('auth.json');
      });
    }, /authorization file/);
    assert.equal(called, true);
  });

  it('unpackSource extracts valid tar entries and blocks traversal', async () => {
    await withTempDir(os.tmpdir(), 'aif-smoke-test-', async (root) => {
      const okArchive = path.join(root, 'ok.tar');
      fs.writeFileSync(okArchive, buildTar([{ name: 'pkg/file.txt', content: 'hello' }]));
      unpackSource(okArchive, path.join(root, 'out'));
      assert.equal(fs.readFileSync(path.join(root, 'out', 'pkg', 'file.txt'), 'utf8'), 'hello');

      for (const [idx, badName] of ['sub\\..\\..\\evil.txt', 'a/../../evil.txt', '/abs.txt'].entries()) {
        const badArchive = path.join(root, `bad_${idx}.tar`);
        fs.writeFileSync(badArchive, buildTar([{ name: badName, content: 'x' }]));
        assert.throws(() => unpackSource(badArchive, path.join(root, `bad_out_${idx}`)), /unsafe AIFHub archive member/);
      }
    });
  });

  it('packageDigest matches independent hash and rejects root node_modules junction', async () => {
    await withTempDir(os.tmpdir(), 'aif-smoke-test-', async (root) => {
      const pkg = path.join(root, 'pkg');
      fs.mkdirSync(pkg);
      fs.writeFileSync(path.join(pkg, 'a.txt'), 'ok');
      const expected = sha256(Buffer.from(`${sha256(Buffer.from('ok'))}  a.txt\n`, 'utf8'));
      assert.equal(packageDigest(pkg), expected);

      if (process.platform === 'win32') {
        const ext = path.join(root, 'ext');
        fs.mkdirSync(ext);
        const nm = path.join(pkg, 'node_modules');
        execFileSync(process.env.ComSpec, ['/c', 'mklink', '/J', nm, ext], { stdio: 'ignore' });
        try {
          assert.throws(() => packageDigest(pkg), /reparse point/);
        } finally {
          fs.rmdirSync(nm);
        }
      }
    });
  });

  it('dependenciesDigest verifies tree and rejects missing dir or reparse point', async () => {
    await withTempDir(os.tmpdir(), 'aif-smoke-test-', async (root) => {
      const nm = path.join(root, 'node_modules');
      const dep = path.join(nm, 'commander');
      fs.mkdirSync(dep, { recursive: true });
      fs.writeFileSync(path.join(dep, 'index.js'), 'module.exports = {};');
      const expected = sha256(Buffer.from(`${sha256(Buffer.from('module.exports = {};'))}  commander/index.js\n`, 'utf8'));
      assert.equal(dependenciesDigest(nm), expected);
      assert.throws(() => dependenciesDigest(path.join(root, 'missing')), /node_modules directory missing/);

      if (process.platform === 'win32') {
        const ext = path.join(root, 'ext');
        fs.mkdirSync(ext);
        const link = path.join(nm, 'evil-link');
        execFileSync(process.env.ComSpec, ['/c', 'mklink', '/J', link, ext], { stdio: 'ignore' });
        try {
          assert.throws(() => dependenciesDigest(nm), /reparse point/);
        } finally {
          fs.rmdirSync(link);
        }
      }
    });
  });

  it('install rejects tampered node_modules dependency', async () => {
    await withTempDir(os.tmpdir(), 'aif-smoke-test-', async (root) => {
      const { testPins, envVars } = await makeMinimalInstallFixture(root);
      fs.writeFileSync(
        path.join(envVars.AIF_FACTORY_ROOT, 'node_modules', 'commander', 'index.js'),
        'export default { compromised: true };\n',
        'utf8'
      );
      const res = { phase: 'preflight', sha256: {}, cases: {} };
      await withEnv(envVars, async () => {
        await assert.rejects(install(testPins, res, root), /AI Factory dependencies: SHA-256 mismatch/);
      });
      assert.deepEqual(res.cases, {});
    });
  });

  it('run enforces stdout cap, timeout, and orphan cleanup via Windows Job Object', { skip: process.platform !== 'win32' }, async () => {
    await withTempDir(os.tmpdir(), 'aif-smoke-test-', async (root) => {
      const nodeExe = executable('node.exe');
      const gitExe = executable('git.exe');
      const env = isolatedEnv(path.join(root, 'profile'), nodeExe, gitExe, root);

      const t0 = Date.now();
      await assert.rejects(
        run(
          'big-stdout',
          [nodeExe, '-e', 'process.stdout.write(Buffer.alloc(2*1024*1024, 65), () => setTimeout(() => {}, 10000));'],
          root, env, 15
        ),
        /exceeds capture limit/
      );
      assert.ok(Date.now() - t0 < 10000);

      const orphanJs = [
        "const cp=require('child_process');",
        "const p=cp.spawn(process.execPath,['-e','setInterval(()=>{},1000)'],",
        "{detached:true,stdio:['ignore','inherit','ignore']});",
        'p.unref();console.log(p.pid);'
      ].join('');
      const t1 = Date.now();
      const out = await run('orphan', [nodeExe, '-e', orphanJs], root, env, 10);
      assert.ok(Date.now() - t1 < 5000);
      const bgPid = Number(out.toString('utf8').trim());
      const chk = spawnSync('tasklist', ['/FI', `PID eq ${bgPid}`, '/NH'], { encoding: 'utf8', windowsHide: true });
      assert.ok(!chk.stdout.includes(String(bgPid)));

      const t2 = Date.now();
      await assert.rejects(
        run('timeout', [nodeExe, '-e', 'setTimeout(()=>{}, 10000)'], root, env, 0.4),
        /timed out/
      );
      assert.ok(Date.now() - t2 < 3000);
    });
  });

  it('installCase validates extension list and opencode.json', async () => {
    const cases = [
      ['bad_list', Buffer.from('no extensions\n'), '{"mcp":{"aifhub":{"type":"local","command":["ai-factory","aifhub-mcp"]}}}', /extension list/],
      ['bad_json', Buffer.from('aifhub-extension 1.8.3\n'), 'not json', SyntaxError],
      ['missing_mcp', Buffer.from('aifhub-extension 1.8.3\n'), '{"mcp":{}}', /mcp\.aifhub/],
      ['valid', Buffer.from('aifhub-extension 1.8.3\n'), '{"mcp":{"aifhub":{"type":"local","command":["ai-factory","aifhub-mcp"]}}}', null]
    ];
    const pins = {
      opencode: { v1: { version: '1.19.6' } },
      aiFactory: { version: '2.23.0' },
      aifhub: { version: '1.8.3' }
    };
    const nodeExe = executable('node.exe');
    const gitExe = executable('git.exe');
    for (const [label, listOut, ocConfig, expectedErr] of cases) {
      await withTempDir(os.tmpdir(), 'aif-smoke-test-', async (root) => {
        const binDir = path.join(root, 'tools', 'v1');
        fs.mkdirSync(binDir, { recursive: true });
        const binary = path.join(binDir, 'opencode.exe');
        fs.writeFileSync(binary, 'exe');
        const source = path.join(root, 'source');
        fs.mkdirSync(source);
        fs.writeFileSync(path.join(source, 'extension.json'), '{"version":"1.8.3"}', 'utf8');
        const runFn = async (step, _argv, cwd, env) => {
          if (step === 'opencode version') return Buffer.from('opencode v1.19.6\n');
          if (step === 'git project root') return Buffer.from(cwd);
          if (step === 'opencode debug paths') {
            return Buffer.from([
              `home ${env.HOME}`,
              `config ${path.join(env.XDG_CONFIG_HOME, 'opencode')}`,
              `data ${path.join(env.XDG_DATA_HOME, 'opencode')}`,
              `cache ${path.join(env.XDG_CACHE_HOME, 'opencode')}`,
              `state ${path.join(env.XDG_STATE_HOME, 'opencode')}`
            ].join('\n'));
          }
          if (step === 'ai-factory extension add') {
            fs.writeFileSync(
              path.join(cwd, '.ai-factory.json'),
              JSON.stringify({ version: '2.23.0', extensions: [{ name: 'aifhub-extension', version: '1.8.3' }] }),
              'utf8'
            );
            const manifest = path.join(cwd, '.ai-factory', 'extensions', 'aifhub-extension', 'extension.json');
            fs.mkdirSync(path.dirname(manifest), { recursive: true });
            fs.copyFileSync(path.join(source, 'extension.json'), manifest);
            fs.writeFileSync(path.join(cwd, 'opencode.json'), ocConfig, 'utf8');
          }
          if (step === 'ai-factory extension list') return listOut;
          return Buffer.alloc(0);
        };
        const row = {};
        if (label === 'valid') {
          await installCase('v1', binary, nodeExe, gitExe, path.join(root, 'launcher'), source, root, path.join(root, 'tools'), pins, row, { runFn });
          assert.equal(row.status, 'pass');
        } else if (expectedErr === SyntaxError) {
          await assert.rejects(
            installCase('v1', binary, nodeExe, gitExe, path.join(root, 'launcher'), source, root, path.join(root, 'tools'), pins, row, { runFn }),
            SyntaxError
          );
        } else {
          await assert.rejects(
            installCase('v1', binary, nodeExe, gitExe, path.join(root, 'launcher'), source, root, path.join(root, 'tools'), pins, row, { runFn }),
            expectedErr
          );
        }
      });
    }
  });

  it('install runs v2 after v1 failure and sets cleanup phase', async () => {
    await withTempDir(os.tmpdir(), 'aif-smoke-test-', async (root) => {
      const { testPins, envVars } = await makeMinimalInstallFixture(root);
      const seen = [];
      const fakeRun = async (label, ...args) => {
        if (label === 'ai-factory shim version') return Buffer.from('2.23.0\n');
        return run(label, ...args);
      };
      const fakeCase = async (name, _bin, _n, _g, _l, _s, _r, _t, _p, row) => {
        seen.push(name);
        if (name === 'v1') throw new SmokeError('simulated v1 failure');
        row.status = 'pass';
      };
      const res = { phase: 'preflight', sha256: {}, cases: {} };
      await withEnv(envVars, async () => {
        await assert.rejects(install(testPins, res, root, { runFn: fakeRun, installCaseFn: fakeCase }), /simulated v1 failure/);
      });
      assert.deepEqual(seen, ['v1', 'v2']);
      assert.equal(res.cases.v1.status, 'fail');
      assert.equal(res.cases.v1.error, 'simulated v1 failure');
      assert.equal(res.cases.v2.status, 'pass');

      let snapCount = 0;
      const changedSnap = () => {
        snapCount += 1;
        return { binary: { file: snapCount === 1 ? 'before' : 'after' } };
      };
      const resCleanup = { phase: 'preflight', sha256: {}, cases: {} };
      await withEnv(envVars, async () => {
        await assert.rejects(
          install(testPins, resCleanup, root, {
            runFn: fakeRun,
            installCaseFn: async (_n, _b, _no, _g, _l, _s, _r, _t, _p, row) => { row.status = 'pass'; },
            snapshotFn: changedSnap
          }),
          /user files changed/
        );
      });
      assert.equal(resCleanup.phase, 'cleanup');
    });
  });

  it('install snapshot error does not mask primary error', async () => {
    await withTempDir(os.tmpdir(), 'aif-smoke-test-', async (root) => {
      const { testPins, envVars } = await makeMinimalInstallFixture(root);
      testPins.opencode.v1.exeSha256 = '0'.repeat(64);
      let calls = 0;
      const flakySnapshot = (...args) => {
        calls += 1;
        if (calls === 2) {
          const err = new Error('C:\\locked\\opencode.db');
          err.name = 'PermissionError';
          err.code = 'EACCES';
          throw err;
        }
        return snapshot(...args);
      };
      const res = { phase: 'preflight', sha256: {}, cases: {} };
      await withEnv(envVars, async () => {
        await assert.rejects(install(testPins, res, root, { snapshotFn: flakySnapshot }), /SHA-256 mismatch/);
      });
      assert.equal(res.userFilesError, 'PermissionError (code EACCES)');
    });
  });
});
