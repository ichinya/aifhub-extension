#!/usr/bin/env node
// ai-factory-2-18-live-smoke.mjs - explicit local-toolchain consumer smoke driver
import {
  CONSUMER_TARGET_KEYS,
  EXPECTED_AI_FACTORY_VERSIONS,
  SMOKE_SCHEMA_VERSION,
  SMOKE_STATUS,
  createNoShellProcessRunner,
  runAiFactory218ConsumerSmoke,
  summarizeSmokeResult
} from './ai-factory-2-18-consumer-smoke.mjs';

const slots = ['v217', ...CONSUMER_TARGET_KEYS];
const VALUE_OPTIONS = new Map([
  ...slots.flatMap(key => [
    [`--${key}-command`, `${key}Command`],
    [`--${key}-arg`, `${key}Arg`],
    [`--${key}-root`, `${key}Root`]
  ]),
  ['--extension-root', 'extensionRoot'],
  ['--timeout-ms', 'timeoutMs'],
  ['--comspec', 'comSpec']
]);

function usage() {
  return [
    'Usage:',
    '  npm run smoke:ai-factory-2-18 -- \\',
    '    --v217-command <absolute executable> --v217-arg <local bin/ai-factory.js> --v217-root <local package root> \\',
    '    --<target>-command <absolute executable> --<target>-arg <local bin/ai-factory.js> --<target>-root <local package root> \\',
    '    --extension-root <local aifhub-extension checkout> [--timeout-ms 120000] [--allow-network]',
    '',
    'Exactly one target group is required. --v217-* binds the 2.17.0 update source.',
    ...CONSUMER_TARGET_KEYS.map(key => `  --${key}-* binds the exact ${EXPECTED_AI_FACTORY_VERSIONS[key]} target`),
    'Repeat --<slot>-arg for each fixed argv token. No package is downloaded.',
    'On Windows a caller may instead pass a local .cmd command; the driver uses the explicit/default ComSpec adapter with shell=false.'
  ].join('\n');
}

function parseArguments(argv) {
  const parsed = {
    ...Object.fromEntries(slots.map(key => [`${key}Arg`, []])),
    allowNetwork: false,
    help: false
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--help' || argument === '-h') {
      parsed.help = true;
      continue;
    }
    if (argument === '--allow-network') {
      parsed.allowNetwork = true;
      continue;
    }
    const key = VALUE_OPTIONS.get(argument);
    if (!key) throw new Error('unknown-option');
    if (index + 1 >= argv.length) throw new Error('missing-option-value');
    const value = argv[index + 1];
    index += 1;
    if (key.endsWith('Arg')) parsed[key].push(value);
    else parsed[key] = value;
  }
  return parsed;
}

function notRunResult(code, missing = []) {
  return {
    schemaVersion: SMOKE_SCHEMA_VERSION,
    suite: 'ai-factory-2.x-consumer-compatibility',
    evidence: 'live',
    status: SMOKE_STATUS.NOT_RUN,
    compatibilityScope: 'isolated-local-consumer-contract',
    provesReleaseOrDeployment: false,
    versions: {},
    flows: {
      cleanInstall: { status: SMOKE_STATUS.NOT_RUN },
      globalUpdate: { status: SMOKE_STATUS.NOT_RUN },
      targetedUpdate: { status: SMOKE_STATUS.NOT_RUN }
    },
    events: [],
    failure: {
      flow: 'preflight',
      code,
      ...(missing.length > 0 ? { missing } : {})
    }
  };
}

function exitCodeForStatus(status) {
  if (status === SMOKE_STATUS.PASS) return 0;
  if (status === SMOKE_STATUS.NOT_RUN) return 2;
  return 1;
}

async function main() {
  let parsed;
  try {
    parsed = parseArguments(process.argv.slice(2));
  } catch (error) {
    const result = notRunResult(error.message === 'missing-option-value' ? 'missing-option-value' : 'invalid-live-driver-arguments');
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    process.exitCode = exitCodeForStatus(result.status);
    return;
  }
  if (parsed.help) {
    process.stdout.write(`${usage()}\n`);
    return;
  }

  const required = [
    ['--v217-command', parsed.v217Command],
    ['--v217-root', parsed.v217Root],
    ['--extension-root', parsed.extensionRoot]
  ];
  const missing = required.filter(([, value]) => !value).map(([name]) => name);
  const targetGroups = CONSUMER_TARGET_KEYS.map(key => [
    key, parsed[`${key}Command`], parsed[`${key}Root`], parsed[`${key}Arg`]
  ]);
  const boundTargets = targetGroups.filter(([, command, root, args]) => command || root || args.length > 0);
  if (boundTargets.length > 1) {
    const result = notRunResult('ambiguous-target-toolchain');
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    process.exitCode = exitCodeForStatus(result.status);
    return;
  }
  if (boundTargets.length === 1) {
    const [key, command, root] = boundTargets[0];
    if (!command) missing.push(`--${key}-command`);
    if (!root) missing.push(`--${key}-root`);
  } else {
    for (const suffix of ['command', 'root']) {
      missing.push(CONSUMER_TARGET_KEYS.map(key => `--${key}-${suffix}`).join('|'));
    }
  }
  if (missing.length > 0) {
    const result = notRunResult('missing-live-prerequisite', missing);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    process.exitCode = exitCodeForStatus(result.status);
    return;
  }

  const timeoutMs = parsed.timeoutMs === undefined ? undefined : Number(parsed.timeoutMs);
  const runner = createNoShellProcessRunner({ comSpec: parsed.comSpec ?? process.env.ComSpec });
  const result = await runAiFactory218ConsumerSmoke({
    toolchains: {
      v217: {
        command: parsed.v217Command,
        argv: parsed.v217Arg,
        provenanceRoot: parsed.v217Root
      },
      [boundTargets[0][0]]: {
        command: boundTargets[0][1],
        argv: boundTargets[0][3],
        provenanceRoot: boundTargets[0][2]
      }
    },
    extensionRoot: parsed.extensionRoot,
    runner,
    timeoutMs,
    networkEnabled: parsed.allowNetwork,
    evidence: 'live'
  });
  const summary = summarizeSmokeResult(result);
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  process.exitCode = exitCodeForStatus(summary.status);
}

await main();
