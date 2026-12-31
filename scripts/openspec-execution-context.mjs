// openspec-execution-context.mjs - OpenSpec implement/fix runtime context helpers
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { assertSessionBriefBinding, inspectSessionBrief, sessionBriefPaths } from './session-brief.mjs';
import { buildCompositionBaseline, recordCompositionConsumption } from './instruction-composition.mjs';
import { resolvePlanTarget, resolvePlanContext } from './common-plan-resolver.mjs';
import { parseStrictJson } from './json-strict.mjs';
import { readProviderFile, safeProviderPath } from './provider-files.mjs';

import {
  ensureRuntimeLayout,
  normalizeChangeId
} from './active-change-resolver.mjs';
import {
  detectOpenSpec as defaultDetectOpenSpec,
  getOpenSpecInstructions as defaultGetOpenSpecInstructions
} from './openspec-runner.mjs';

const MODE = 'openspec-native';
const GENERATED_DIR = path.join('.ai-factory', 'rules', 'generated');
const TRACE_FILE_PREFIX = 'openspec-rules-trace-';
const INSTRUCTIONS_ARTIFACT = 'apply';
const REQUIRED_CHANGE_ARTIFACTS = ['proposal.md', 'design.md', 'tasks.md'];

export async function buildImplementationContext(options = {}) {
  const rootDir = resolveRootDir(options);
  let resolverResult;
  try { resolverResult = await resolvePlanTarget({
    rootDir,
    cwd: options.cwd ?? process.cwd(),
    changeId: options.changeId,
    getCurrentBranch: options.getCurrentBranch
  }); } catch (error) {
    const code = error.planResolverCode ?? error.message;
    return createContextFailure({ resolverResult: { ok: false, warnings: [], errors: [] },
      errors: error.planResolverErrors ?? [{ code: typeof code === 'string' && /^[a-z0-9_-]+$/.test(code) ? code : 'plan_context_unresolved' }] });
  }
  const mode = resolveMode(resolverResult.methodology);

  if (!resolverResult.ok) {
    return createContextFailure({
      resolverResult,
      warnings: resolverResult.warnings,
      errors: resolverResult.errors
    });
  }

  const sessionBrief = await inspectSessionBrief({ ...options, rootDir, changeId: resolverResult.changeId, includeBrief: true });
  // Existing fail-closed channel (composition drift policy), checked first so
  // observed instruction drift carries its own code even when the brief went
  // stale in the same update. Null hooks (unavailable degradation) stay
  // advisory and fall through to the brief gate.
  const composition = await compositionBindingStatus(resolverResult.changeId, { rootDir });
  if (composition.status === 'stale' || composition.status === 'unavailable-pinned') {
    return {
      ...createContextFailure({ resolverResult, errors: [{
        code: 'instruction-composition-stale',
        message: 'Return to the planning owner to recompile: the observed instruction composition no longer matches the baseline pinned by the SessionBrief.'
      }] }),
      sessionBrief,
      owner_handoff: sessionBrief.owner_handoff ?? null
    };
  }
  if (!sessionBrief.ok) {
    return {
      ...createContextFailure({ resolverResult, errors: [{
        code: 'session-brief-not-current',
        message: 'Return to the planning owner to compile a current SessionBrief before implementation.'
      }] }),
      sessionBrief,
      owner_handoff: sessionBrief.owner_handoff ?? null
    };
  }

  const layout = await ensureRuntimeLayout(resolverResult.changeId, {
    rootDir,
    cwd: options.cwd,
    stateDir: options.stateDir,
    qaDir: options.qaDir
  });
  const canonical = mode === MODE
    ? await collectCanonicalChangeArtifacts(resolverResult.changeId, { ...options, rootDir })
    : await collectClassicArtifacts(resolverResult.changeId, { ...options, rootDir }, sessionBrief);
  const generatedRules = mode === MODE
    ? await collectGeneratedRules(resolverResult.changeId, { ...options, rootDir })
    : { generatedRules: [], warnings: [{ code: 'classic-generated-rules-not-applicable', message: 'Classic uses native plan and project rules.' }], errors: [] };
  const config = await readExecutionConfig(rootDir);
  const instructions = mode === MODE && config.useInstructionsApply
    ? await collectOpenSpecInstructions(resolverResult.changeId, { ...options, rootDir })
    : createDisabledInstructionsResult();
  const warnings = dedupeDiagnostics([
    ...resolverResult.warnings,
    ...canonical.warnings,
    ...generatedRules.warnings,
    ...instructions.warnings
  ]);
  const errors = [
    ...canonical.errors,
    ...generatedRules.errors,
    ...instructions.errors
  ];

  return {
    ok: errors.length === 0,
    mode,
    changeId: resolverResult.changeId,
    resolver: createResolverSummary(resolverResult),
    paths: {
      change: resolverResult.changePath ?? path.dirname(path.join(rootDir, canonical.entrypoint)),
      state: layout.statePath,
      qa: layout.qaPath,
      generatedRules: path.join(rootDir, GENERATED_DIR)
    },
    canonicalArtifacts: sessionBrief.status === 'valid'
      ? briefSourceReferences(canonical.canonicalArtifacts, sessionBrief.sources)
      : canonical.canonicalArtifacts,
    instructionComposition: composition,
    sessionBrief,
    generatedRules: sessionBrief.status === 'valid'
      ? briefSourceReferences(generatedRules.generatedRules, sessionBrief.sources)
      : generatedRules.generatedRules,
    openspecInstructions: instructions.openspecInstructions,
    warnings,
    errors
  };
}

function briefSourceReferences(value, sources) {
  if (Array.isArray(value)) return value.map((item) => briefSourceReferences(item, sources));
  if (!value || typeof value !== 'object') return value;
  if (typeof value.content === 'string' && typeof value.path === 'string') {
    const { content: _content, ...reference } = value;
    if (value.exists === false) return reference;
    const source = sources.find((source) => source.path === value.path);
    if (!source) throw new Error('missing_session_brief_source');
    return { ...reference, sha256: source.sha256, fidelity: source.fidelity ?? 'full' };
  }
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, briefSourceReferences(item, sources)]));
}

function resolveMode(methodology) { return methodology === 'openspec' ? 'openspec-native' : 'aifactory-classic'; }

export async function buildFixContext(options = {}) {
  const context = await buildImplementationContext({ ...options, role: 'fix' });

  if (!context.ok) {
    return {
      ...context,
      qaEvidence: []
    };
  }

  const qa = await collectQaEvidence(context.changeId, {
    ...options,
    rootDir: resolveRootDir(options),
    qaDir: context.paths.qa
  });
  const missingQa = qa.qaEvidence.length === 0;
  const warnings = dedupeDiagnostics([
    ...context.warnings,
    ...qa.warnings,
    ...(missingQa ? [missingQaEvidenceDiagnostic()] : [])
  ]);
  const errors = [
    ...context.errors,
    ...qa.errors,
    ...(missingQa && options.requireQaEvidence ? [missingQaEvidenceDiagnostic()] : [])
  ];

  return {
    ...context,
    ok: errors.length === 0,
    qaEvidence: qa.qaEvidence,
    warnings,
    errors
  };
}

async function collectClassicArtifacts(changeId, options, sessionBrief) {
  const context = await resolvePlanContext({ ...options, changeId, methodology: 'aifactory' });
  const errors = [...context.errors];
  if (sessionBrief.status === 'valid' && context.source_revision !== sessionBrief.brief.plan_context.source_revision) errors.push({ code: 'sources_changed_during_context_build' });
  const artifacts = {};
  for (const document of context.documents) {
    artifacts[document.path === context.entrypoint ? 'proposal' : path.posix.basename(document.path).replace(/\.[^.]+$/, '')] = {
      path: document.path, exists: true, sha256: document.sha256, fidelity: document.fidelity ?? 'full'
    };
  }
  return { canonicalArtifacts: artifacts, entrypoint: context.entrypoint, warnings: [], errors };
}

// Coverage staleness compares path membership before hashing recorded files.
// Enumerating the deltas must not read the entire base or hydrate them twice.
export async function listCoverageSourcePaths(changeId, options = {}) {
  const rootDir = resolveRootDir(options);
  const normalized = normalizeChangeId(changeId);
  if (!normalized.ok) throw new Error(normalized.error.message);
  const changeDir = path.join(rootDir, 'openspec', 'changes', normalized.changeId);
  const specs = path.join(changeDir, 'specs');
  const paths = [path.join(changeDir, 'tasks.md')];
  if (await isDirectory(specs)) await collectFilePaths(specs, paths, isSpecMarkdown);
  if (process.env.LOG_LEVEL === 'debug') console.error('[FIX:R12] coverage source count', paths.length);
  return paths.map(file => toPosix(path.relative(rootDir, file)));
}

export async function collectCanonicalChangeArtifacts(changeId, options = {}) {
  const rootDir = resolveRootDir(options);
  const normalized = normalizeChangeId(changeId);

  if (!normalized.ok) {
    return {
      ok: false,
      changeId: null,
      canonicalArtifacts: {},
      warnings: [],
      errors: [normalized.error]
    };
  }

  const resolvedChangeId = normalized.changeId;
  const changeDir = path.join(rootDir, 'openspec', 'changes', resolvedChangeId);
  const artifacts = {};
  const warnings = [];

  for (const fileName of REQUIRED_CHANGE_ARTIFACTS) {
    const artifact = await readOptionalTextFile(rootDir, path.join(changeDir, fileName));
    artifacts[artifactKey(fileName)] = artifact;

    if (!artifact.exists) {
      warnings.push({
        code: 'missing-canonical-artifact',
        message: `Canonical OpenSpec artifact is missing: ${artifact.path}`,
        path: artifact.path
      });
    }
  }

  const baseSpecs = await collectTextFiles(rootDir, path.join(rootDir, 'openspec', 'specs'), isSpecMarkdown);
  const deltaSpecs = await collectTextFiles(rootDir, path.join(changeDir, 'specs'), isSpecMarkdown);

  return {
    ok: true,
    changeId: resolvedChangeId,
    canonicalArtifacts: {
      proposal: artifacts.proposal,
      design: artifacts.design,
      tasks: artifacts.tasks,
      baseSpecs,
      deltaSpecs
    },
    warnings,
    errors: []
  };
}

export async function collectGeneratedRules(changeId, options = {}) {
  const rootDir = resolveRootDir(options);
  const normalized = normalizeChangeId(changeId);

  if (!normalized.ok) {
    return {
      ok: false,
      changeId: null,
      generatedRules: [],
      warnings: [],
      errors: [normalized.error]
    };
  }

  const resolvedChangeId = normalized.changeId;
  const generatedDir = path.join(rootDir, GENERATED_DIR);
  const strictReader = options.strict ? (options.readSource ?? readProviderFile) : null;
  const read = strictReader ? (root, file) => readBoundedRuleFile(root, file, strictReader) : readOptionalTextFile;
  const fingerprints = await collectCurrentSpecFingerprints(rootDir, resolvedChangeId, strictReader ? read : null);
  const trace = await readGeneratedRulesTrace(rootDir, generatedDir, resolvedChangeId, read, Boolean(strictReader));
  const expected = [
    {
      kind: 'merged',
      fileName: `openspec-merged-${resolvedChangeId}.md`,
      expectedFingerprints: new Map([...fingerprints.base, ...fingerprints.delta]),
      traceInputKinds: ['base-spec', 'delta-spec'],
      traceOutputKind: 'merged-rules'
    },
    {
      kind: 'change',
      fileName: `openspec-change-${resolvedChangeId}.md`,
      expectedFingerprints: fingerprints.delta,
      traceInputKinds: ['delta-spec'],
      traceOutputKind: 'change-rules'
    },
    {
      kind: 'base',
      fileName: 'openspec-base.md',
      expectedFingerprints: fingerprints.base,
      traceInputKinds: ['base-spec'],
      traceOutputKind: 'base-rules'
    }
  ];
  const generatedRules = [];
  const warnings = [];
  let generatedMarkdownExists = false;

  for (const expectedFile of expected) {
    const filePath = path.join(generatedDir, expectedFile.fileName);
    const item = await read(rootDir, filePath);
    generatedMarkdownExists ||= item.exists;
    const traceStale = item.exists && trace.exists && trace.valid
      ? determineTraceStaleness(trace.inputs, expectedFile.expectedFingerprints, expectedFile.traceInputKinds)
      : null;
    const traceOutputStale = item.exists && trace.exists && trace.valid
      ? determineTraceOutputStaleness(trace.outputs, item, expectedFile.traceOutputKind, Boolean(strictReader))
      : null;
    const markdownStale = item.exists && !(trace.exists && trace.valid)
      ? determineStaleness(item.content, expectedFile.expectedFingerprints)
      : null;
    const stale = trace.exists && trace.valid
      ? combineTraceStaleness(traceStale, traceOutputStale)
      : markdownStale;

    generatedRules.push({
      kind: expectedFile.kind,
      path: item.path,
      exists: item.exists,
      stale,
      staleSource: trace.exists && trace.valid
        ? traceOutputStale === null ? 'trace' : 'trace-output'
        : 'markdown',
      trace: summarizeGeneratedRulesTrace(trace, stale),
      ...(strictReader ? { verified: traceStale === false && traceOutputStale === false, sha256: item.sha256 } : {}),
      content: item.content
    });

    if (!item.exists) {
      warnings.push({
        code: 'missing-generated-rules',
        message: `Generated OpenSpec rules are missing: ${item.path}`,
        path: item.path
      });
      continue;
    }

    if (stale === true) {
      warnings.push({
        code: 'stale-generated-rules',
        message: `Generated OpenSpec rules are stale: ${item.path}`,
        path: item.path
      });
    }
  }

  if (generatedMarkdownExists && !trace.exists) {
    warnings.push({
      code: 'missing-generated-rules-trace',
      message: `Generated OpenSpec rules trace is missing: ${trace.path}`,
      path: trace.path
    });
  } else if (generatedMarkdownExists && trace.exists && !trace.valid) {
    warnings.push({
      code: 'invalid-generated-rules-trace',
      message: `Generated OpenSpec rules trace is invalid: ${trace.path}`,
      path: trace.path,
      detail: trace.error
    });
  }

  return {
    ok: true,
    changeId: resolvedChangeId,
    generatedRules,
    warnings: dedupeDiagnostics(warnings),
    errors: []
  };
}

export async function collectQaEvidence(changeId, options = {}) {
  const rootDir = resolveRootDir(options);
  const normalized = normalizeChangeId(changeId);

  if (!normalized.ok) {
    return {
      ok: false,
      changeId: null,
      qaEvidence: [],
      warnings: [],
      errors: [normalized.error]
    };
  }

  const qaDir = options.qaDir !== undefined
    ? resolveFromRoot(rootDir, options.qaDir)
    : path.join(rootDir, '.ai-factory', 'qa', normalized.changeId);
  const qaEvidence = await collectTextFiles(rootDir, qaDir, () => true);

  return {
    ok: true,
    changeId: normalized.changeId,
    qaEvidence,
    warnings: [],
    errors: []
  };
}

export async function writeExecutionTrace(changeId, trace, options = {}) {
  return writeTrace({
    changeId,
    trace,
    options,
    type: 'Implementation',
    directoryName: 'implementation'
  });
}

export async function writeFixTrace(changeId, trace, options = {}) {
  return writeTrace({
    changeId,
    trace,
    options,
    type: 'Fix',
    directoryName: 'fixes'
  });
}

async function collectOpenSpecInstructions(changeId, options) {
  const detectOpenSpec = options.detectOpenSpec ?? defaultDetectOpenSpec;
  const getOpenSpecInstructions = options.getOpenSpecInstructions ?? defaultGetOpenSpecInstructions;
  const runOptions = createOpenSpecRunOptions(options);
  const unavailable = (detail) => ({
    openspecInstructions: createUnavailableInstructions(detail),
    warnings: [
      {
        code: 'openspec-instructions-unavailable',
        message: 'OpenSpec apply instructions were unavailable; continuing with filesystem artifacts.',
        detail
      }
    ],
    errors: []
  });

  let detection;

  try {
    detection = await detectOpenSpec(runOptions);
  } catch (err) {
    return unavailable(err?.message ?? 'OpenSpec detection failed.');
  }

  if (!detection?.available || !detection?.canValidate) {
    return unavailable(detection?.errors?.[0]?.message ?? detection?.reason ?? 'OpenSpec CLI is unavailable or unsupported.');
  }

  let instructions;

  try {
    instructions = await getOpenSpecInstructions(INSTRUCTIONS_ARTIFACT, {
      ...runOptions,
      change: changeId
    });
  } catch (err) {
    return unavailable(err?.message ?? 'OpenSpec instructions command failed.');
  }

  if (!instructions?.ok) {
    return unavailable(instructions?.error?.message ?? 'OpenSpec instructions command failed.');
  }

  return {
    openspecInstructions: {
      available: true,
      artifact: INSTRUCTIONS_ARTIFACT,
      json: instructions.json ?? null,
      stdout: instructions.stdout ?? '',
      stderr: instructions.stderr ?? '',
      raw: instructions
    },
    warnings: Array.isArray(instructions.json?.warnings)
      ? instructions.json.warnings
        .filter((message) => typeof message === 'string' && message.trim())
        .map((message) => ({ code: 'openspec-apply-warning', message }))
      : [],
    errors: []
  };
}

async function readExecutionConfig(rootDir) {
  const defaults = {
    useInstructionsApply: true
  };

  try {
    const raw = await readFile(path.join(rootDir, '.ai-factory', 'config.yaml'), 'utf8');
    return {
      ...defaults,
      ...parseOpenSpecExecutionConfig(raw)
    };
  } catch {
    return defaults;
  }
}

function parseOpenSpecExecutionConfig(raw) {
  const values = {};
  const lines = String(raw ?? '').split(/\r?\n/);
  let aifhubIndent = null;
  let openspecIndent = null;

  for (const rawLine of lines) {
    if (/^\s*(?:#.*)?$/.test(rawLine)) {
      continue;
    }

    const match = rawLine.match(/^(\s*)([A-Za-z0-9_-]+):(?:\s*(.*?))?\s*$/);
    if (!match) {
      continue;
    }

    const indent = match[1].length;
    const key = match[2];
    const rawValue = match[3] ?? '';

    if (aifhubIndent !== null && indent <= aifhubIndent && key !== 'aifhub') {
      aifhubIndent = null;
      openspecIndent = null;
    }

    if (openspecIndent !== null && indent <= openspecIndent && key !== 'openspec') {
      openspecIndent = null;
    }

    if (key === 'aifhub') {
      aifhubIndent = indent;
      openspecIndent = null;
      continue;
    }

    if (aifhubIndent !== null && key === 'openspec' && indent > aifhubIndent) {
      openspecIndent = indent;
      continue;
    }

    if (aifhubIndent !== null && openspecIndent !== null && indent > openspecIndent && key === 'useInstructionsApply') {
      const parsed = parseBooleanScalar(rawValue);

      if (parsed !== null) {
        values.useInstructionsApply = parsed;
      }
    }
  }

  return values;
}

async function writeTrace({ changeId, trace, options, type, directoryName }) {
  const normalized = normalizeChangeId(changeId);

  if (!normalized.ok) {
    throw new Error(normalized.error.message);
  }

  const runId = normalizeRunId(options.runId ?? createDefaultRunId(options));
  const rootDir = resolveRootDir(options);
  // Existing fail-closed channel: the composition binding next to the brief
  // binding. Codes distinguish brief mismatch, missing composition binding,
  // and observed instruction drift; context_digest is not overloaded.
  const composition = await assertCompositionTraceBinding(normalized.changeId, trace, { ...options, rootDir });
  await assertSessionBriefBinding(normalized.changeId, trace?.sessionBriefDigest, { ...options, rootDir });
  const layout = await ensureRuntimeLayout(normalized.changeId, {
    rootDir,
    cwd: options.cwd,
    stateDir: options.stateDir,
    qaDir: options.qaDir
  });
  assertSafeTraceStatePath(rootDir, layout.statePath);

  const outputDir = path.join(layout.statePath, directoryName);
  const targetPath = path.resolve(outputDir, `${runId}.md`);

  if (!isWithinDirectory(targetPath, outputDir) || !isWithinDirectory(targetPath, layout.statePath)) {
    throw new Error(`Trace output path escapes runtime state: ${targetPath}`);
  }

  await mkdir(outputDir, { recursive: true });
  await writeFile(targetPath, renderTraceMarkdown({
    changeId: normalized.changeId,
    trace,
    type,
    composition
  }), 'utf8');

  return {
    ok: true,
    changeId: normalized.changeId,
    runId,
    path: targetPath,
    relativePath: toPosix(path.relative(rootDir, targetPath)),
    instructionComposition: composition,
    warnings: [],
    errors: []
  };
}

const COMPOSITION_DIGEST = /^[a-f0-9]{64}$/;

function compositionBindingError(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

// Read the composition baseline digest pinned by the STORED brief (compile-time
// observation). Read directly so a stale brief still yields its pinned hook and
// drift is reported with the composition code, not only the brief code. The
// read is size-bounded (briefs are capped at 2 MiB by the compiler; anything
// larger is foreign and degrades to a null hook) and fully guarded.
async function readPinnedCompositionDigest(changeId, rootDir) {
  try {
    const raw = await readFile(path.join(rootDir, sessionBriefPaths(changeId).json));
    if (raw.length === 0 || raw.length > 2 * 1024 * 1024) return null;
    const parsed = JSON.parse(raw.toString('utf8'));
    const digest = parsed?.instruction_composition_digest;
    return typeof digest === 'string' && COMPOSITION_DIGEST.test(digest) ? digest : null;
  } catch { return null; }
}

// Compare the pinned composition baseline against the currently observed
// instruction surface (same-runtime digest from the single producer). Advisory
// for null hooks; never throws for environmental failures. Digest equality
// alone is not "verified": the per-runtime surface statuses travel with the
// comparison, so an incomplete/unavailable runtime renders its honest status
// (review F6).
async function compositionBindingStatus(changeId, options = {}) {
  const rootDir = resolveRootDir(options);
  const pinned = await readPinnedCompositionDigest(changeId, rootDir);
  if (pinned === null) return { pinned: null, digest: null, status: 'unavailable' };
  const current = await buildCompositionBaseline(rootDir);
  if (current.digest === null) return { pinned, digest: null, status: 'unavailable-pinned' };
  if (current.digest !== pinned) return { pinned, digest: current.digest, status: 'stale' };
  // Per-runtime statuses are the worst-case surface verdict; 'unavailable'
  // here means declared runtime directories are absent, not that the ledger
  // or the producer is missing.
  const surface = current.status === 'verified' ? 'verified' : current.status;
  return { pinned, digest: current.digest, status: surface };
}

// Trace write-gate. A null hook keeps traces writable (unavailable degradation,
// legacy briefs, disabled projects); a non-null hook requires the caller to
// echo the pinned baseline digest and the baseline to still match the observed
// surface. Runs before the brief binding so drift carries its own code; the
// brief binding authority still runs afterwards, unchanged. Digest equality
// with an incomplete/unavailable surface stays advisory-honest: it renders the
// real status and any consumption attempt fails incomplete, without inventing
// a second drift authority (review F6).
async function assertCompositionTraceBinding(changeId, trace, options = {}) {
  const rootDir = resolveRootDir(options);
  const composition = await compositionBindingStatus(changeId, { ...options, rootDir });
  if (composition.status === 'unavailable' && composition.pinned === null) return { pinned: null, digest: null, status: 'unavailable' };
  const declared = trace?.instructionCompositionDigest ?? null;
  if (typeof declared !== 'string' || !COMPOSITION_DIGEST.test(declared)) {
    throw compositionBindingError('instruction_composition_binding_missing');
  }
  if (declared !== composition.pinned) throw compositionBindingError('instruction_composition_mismatch');
  if (composition.status === 'stale') throw compositionBindingError('instruction_composition_stale');
  if (composition.status === 'unavailable-pinned') throw compositionBindingError('instruction_composition_unavailable');
  const result = { pinned: composition.pinned, digest: composition.digest, status: composition.status };
  // Optional structured consumption: when the caller reports the agent
  // declaration, the write-gate records the immutable consumption against the
  // prepared attempt pinned by THIS baseline index (compile derives the
  // attempt id from the digest, review F2/F11) and refuses stale or
  // incomplete verdicts (contract decisions 8/11).
  const consumption = trace?.instructionComposition;
  if (consumption && typeof consumption === 'object' && !Array.isArray(consumption)) {
    const record = await recordCompositionConsumption(rootDir, changeId, {
      attemptId: consumption.attemptId ?? `compile-${composition.pinned.slice(0, 16)}`,
      runtimeId: consumption.runtimeId,
      declaration: consumption.declaration ?? undefined,
      predecessorConsumptionId: consumption.predecessorConsumptionId,
      expectedIndexDigest: composition.pinned
    });
    if (record.status === 'stale') throw compositionBindingError('instruction_composition_stale');
    if (record.status === 'incomplete') throw compositionBindingError('instruction_composition_consumption_incomplete');
    // An unverified consumption degrades the rendered status: the trace must
    // not claim verified next to an unverified consumption (review R2).
    if (record.status === 'unverified') result.status = 'unverified';
    result.consumption = { consumption_id: record.consumption_id, status: record.status, assessment: record.assessment };
  } else if (result.status === 'verified') {
    // No structured consumption was supplied, so nothing about reference
    // declarations was validated: the rendered status must not claim verified
    // (user decision 1 — "не имитировать наблюдение"; review R2 principle
    // extended to the absent record, review round three). The digest binding
    // itself stays enforced; the surface verdict travels as before.
    result.status = 'unverified';
  }
  return result;
}

function assertSafeTraceStatePath(rootDir, statePath) {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedStatePath = path.resolve(statePath);

  if (!isWithinDirectory(resolvedStatePath, resolvedRoot)) {
    throw new Error(`Trace state path escapes repository root: ${resolvedStatePath}`);
  }

  for (const forbiddenDir of [
    path.join(resolvedRoot, 'openspec', 'changes'),
    path.join(resolvedRoot, '.ai-factory', 'plans')
  ]) {
    if (isWithinDirectory(resolvedStatePath, forbiddenDir)) {
      throw new Error('Trace state path must stay outside canonical OpenSpec changes and legacy plan folders.');
    }
  }
}

function renderTraceMarkdown({ changeId, trace, type, composition = null }) {
  const nextStep = trace?.nextStep ?? `/aif-verify ${changeId}`;
  const lines = [
    `# ${type} Trace: ${changeId}`,
    '',
    '## Summary',
    '',
    normalizeTraceText(trace?.summary, 'No summary provided.'),
    '',
    '## Canonical artifacts read',
    '',
    ...renderList(trace?.canonicalArtifactsRead),
    '',
    ...(trace?.sessionBriefDigest ? [
      '## SessionBrief binding', '', `Digest: ${trace.sessionBriefDigest}`, ''
    ] : []),
    // Own H2 section only: the SessionBrief binding section must keep its
    // single `Digest:` line for plan-compliance parsing.
    ...(composition?.digest ? [
      '## Instruction composition', '', `Digest: ${composition.digest}`, `Status: ${composition.status}`,
      ...(composition.consumption ? [`Consumption: ${composition.consumption.consumption_id} ${composition.consumption.status}`] : []), ''
    ] : []),
    '## Generated rules read',
    '',
    ...renderList(trace?.generatedRulesRead),
    '',
    ...renderImplementationEvidenceSections(type, trace),
    ...renderFixEvidenceSections(type, trace),
    '## Changed files',
    '',
    ...renderList(trace?.changedFiles),
    '',
    '## Next step',
    '',
    nextStep,
    ''
  ];

  return lines.join('\n');
}

function renderImplementationEvidenceSections(type, trace) {
  const cycleFields = [
    'testCheck',
    'redResult',
    'greenResult',
    'refactorResult'
  ];
  const hasCycleEvidence = cycleFields.some((field) => Object.hasOwn(trace ?? {}, field));
  const hasFallbackDecision = Object.hasOwn(trace ?? {}, 'fallbackDecision');

  if (
    type !== 'Implementation'
    || (!hasCycleEvidence && !hasFallbackDecision)
  ) {
    return [];
  }

  if (!hasCycleEvidence) {
    return [
      '## Development cycle',
      '',
      '### Fallback decision',
      '',
      ...renderTraceDetail(trace?.fallbackDecision, 'Not applicable or not recorded.'),
      ''
    ];
  }

  return [
    '## Development cycle',
    '',
    '### Focused automated check',
    '',
    ...renderTraceDetail(trace?.testCheck, 'Not recorded.'),
    '',
    '### RED result',
    '',
    ...renderTraceDetail(trace?.redResult, 'Not recorded.'),
    '',
    '### GREEN result',
    '',
    ...renderTraceDetail(trace?.greenResult, 'Not recorded.'),
    '',
    '### REFACTOR result',
    '',
    ...renderTraceDetail(trace?.refactorResult, 'Not recorded.'),
    '',
    '### Fallback decision',
    '',
    ...renderTraceDetail(trace?.fallbackDecision, 'Not applicable or not recorded.'),
    ''
  ];
}

function renderFixEvidenceSections(type, trace) {
  if (type !== 'Fix') {
    return [];
  }

  return [
    '## QA evidence read',
    '',
    ...renderEvidenceList(trace?.qaEvidenceRead),
    '',
    '## Root cause evidence',
    '',
    ...renderTraceDetail(trace?.rootCauseEvidence, 'Not recorded.'),
    '',
    '## Hypothesis',
    '',
    ...renderTraceDetail(trace?.hypothesis, 'Not recorded.'),
    '',
    '## Experiment',
    '',
    ...renderTraceDetail(trace?.experiment, 'Not recorded.'),
    '',
    '## Regression check',
    '',
    ...renderTraceDetail(trace?.regressionCheck, 'Not recorded.'),
    '',
    '## Pre-fix result',
    '',
    ...renderTraceDetail(trace?.preFixResult, 'Not recorded.'),
    '',
    '## Post-fix result',
    '',
    ...renderTraceDetail(trace?.postFixResult, 'Not recorded.'),
    '',
    '## Fallback decision',
    '',
    ...renderTraceDetail(trace?.fallbackDecision, 'Not applicable or not recorded.'),
    ''
  ];
}

function renderEvidenceList(values) {
  const rendered = renderList(values);
  return rendered.length === 1 && rendered[0] === '- none'
    ? ['- not recorded']
    : rendered;
}

function renderTraceDetail(value, fallback) {
  if (value === undefined || value === null || value === '') {
    return [fallback];
  }

  if (typeof value === 'object') {
    return [
      '```json',
      JSON.stringify(value, null, 2),
      '```'
    ];
  }

  return [normalizeTraceText(value, fallback)];
}

function renderList(values) {
  const items = Array.isArray(values) ? values.filter((value) => String(value).trim().length > 0) : [];

  if (items.length === 0) {
    return ['- none'];
  }

  return items.map((item) => `- ${item}`);
}

function normalizeTraceText(value, fallback) {
  const text = String(value ?? '').trim();
  return text.length > 0 ? text : fallback;
}

function normalizeRunId(input) {
  if (typeof input !== 'string') {
    throw new Error(`Invalid OpenSpec run id: ${JSON.stringify(input)}.`);
  }

  const runId = input.trim();

  if (
    runId.length === 0
    || path.isAbsolute(runId)
    || runId.includes('/')
    || runId.includes('\\')
    || runId === '..'
    || runId.includes('..')
    || !/^[A-Za-z0-9._-]+$/.test(runId)
  ) {
    throw new Error(`Invalid OpenSpec run id: ${JSON.stringify(input)}.`);
  }

  return runId;
}

function createDefaultRunId(options = {}) {
  const date = options.now instanceof Date ? options.now : new Date(options.now ?? Date.now());
  return `run-${date.toISOString().replace(/[:.]/g, '-')}`;
}

async function collectCurrentSpecFingerprints(rootDir, changeId, read = null) {
  const baseFiles = await collectTextFiles(rootDir, path.join(rootDir, 'openspec', 'specs'), isSpecMarkdown, read);
  const deltaFiles = await collectTextFiles(
    rootDir,
    path.join(rootDir, 'openspec', 'changes', changeId, 'specs'),
    isSpecMarkdown,
    read
  );

  return {
    base: fingerprintMap(baseFiles),
    delta: fingerprintMap(deltaFiles)
  };
}

function fingerprintMap(files) {
  return new Map(files.map((file) => [
    file.path,
    createFingerprint(file.content)
  ]));
}

function createFingerprint(content) {
  return `sha256:${createHash('sha256').update(content).digest('hex')}`;
}

function determineStaleness(content, expectedFingerprints) {
  const actualFingerprints = parseSourceFingerprints(content);

  if (actualFingerprints.size === 0 && expectedFingerprints.size === 0) {
    return false;
  }

  if (actualFingerprints.size === 0) {
    return null;
  }

  if (actualFingerprints.size !== expectedFingerprints.size) {
    return true;
  }

  for (const [relativePath, fingerprint] of expectedFingerprints) {
    if (actualFingerprints.get(relativePath) !== fingerprint) {
      return true;
    }
  }

  for (const relativePath of actualFingerprints.keys()) {
    if (!expectedFingerprints.has(relativePath)) {
      return true;
    }
  }

  return false;
}

async function readGeneratedRulesTrace(rootDir, generatedDir, changeId, read = readOptionalTextFile, strict = false) {
  const filePath = path.join(generatedDir, `${TRACE_FILE_PREFIX}${changeId}.json`);
  const item = await read(rootDir, filePath);

  if (!item.exists) {
    return {
      path: item.path,
      exists: false,
      valid: false,
      stale: null,
      inputs: [],
      outputs: [],
      content: '',
      error: null
    };
  }

  try {
    const parsed = strict ? parseStrictJson(item.content) : JSON.parse(item.content);
    const rawInputs = parsed?.inputs;
    const inputs = Array.isArray(rawInputs)
      ? rawInputs.map(normalizeTraceInput).filter(Boolean)
      : [];
    const rawOutputs = parsed?.outputs;
    const outputs = rawOutputs === undefined
      ? []
      : Array.isArray(rawOutputs)
        ? rawOutputs.map(normalizeTraceOutput).filter(Boolean)
        : [];

    if (
      parsed?.schema_version !== 1
      || !Array.isArray(rawInputs)
      || inputs.length !== rawInputs.length
      || rawOutputs !== undefined && (!Array.isArray(rawOutputs) || outputs.length !== rawOutputs.length)
      || strict && (!uniqueCanonicalTracePaths(rawInputs) || !uniqueCanonicalTracePaths(rawOutputs ?? []))
    ) {
      return {
        path: item.path,
        exists: true,
        valid: false,
        stale: null,
        inputs: [],
        outputs: [],
        content: item.content,
        error: 'Trace JSON must have schema_version 1 and valid inputs/outputs.'
      };
    }

    return {
      path: item.path,
      exists: true,
      valid: true,
      stale: null,
      inputs,
      outputs,
      content: item.content,
      error: null
    };
  } catch (err) {
    return {
      path: item.path,
      exists: true,
      valid: false,
      stale: null,
      inputs: [],
      outputs: [],
      content: item.content,
      error: err?.message ?? 'Invalid JSON.'
    };
  }
}

function uniqueCanonicalTracePaths(items) {
  const paths = items.map(item => item.path);
  return paths.every(value => !value.includes('\\') && !value.includes(':')
    && value.split('/').every(part => part && part !== '.' && part !== '..'))
    && new Set(paths).size === paths.length;
}

function normalizeTraceInput(input) {
  if (
    input === null
    || typeof input !== 'object'
    || typeof input.path !== 'string'
    || typeof input.sha256 !== 'string'
    || typeof input.kind !== 'string'
  ) {
    return null;
  }

  const sha256 = input.sha256.startsWith('sha256:')
    ? input.sha256
    : `sha256:${input.sha256}`;

  return {
    path: toPosix(input.path),
    sha256,
    kind: input.kind
  };
}

function normalizeTraceOutput(output) {
  if (
    output === null
    || typeof output !== 'object'
    || typeof output.path !== 'string'
    || typeof output.sha256 !== 'string'
    || typeof output.kind !== 'string'
  ) {
    return null;
  }

  const sha256 = output.sha256.startsWith('sha256:')
    ? output.sha256
    : `sha256:${output.sha256}`;

  return {
    path: toPosix(output.path),
    sha256,
    kind: output.kind
  };
}

function combineTraceStaleness(inputStale, outputStale) {
  if (inputStale === true || outputStale === true) {
    return true;
  }

  if (inputStale === false && (outputStale === false || outputStale === null)) {
    return false;
  }

  return inputStale ?? outputStale;
}

function determineTraceStaleness(inputs, expectedFingerprints, traceInputKinds) {
  const allowedKinds = new Set(traceInputKinds);
  const actualFingerprints = new Map(
    inputs
      .filter((input) => allowedKinds.has(input.kind))
      .map((input) => [input.path, input.sha256])
  );

  if (actualFingerprints.size === 0 && expectedFingerprints.size === 0) {
    return false;
  }

  if (actualFingerprints.size === 0) {
    return true;
  }

  if (actualFingerprints.size !== expectedFingerprints.size) {
    return true;
  }

  for (const [relativePath, fingerprint] of expectedFingerprints) {
    if (actualFingerprints.get(relativePath) !== fingerprint) {
      return true;
    }
  }

  for (const relativePath of actualFingerprints.keys()) {
    if (!expectedFingerprints.has(relativePath)) {
      return true;
    }
  }

  return false;
}

function determineTraceOutputStaleness(outputs, generatedRule, traceOutputKind, strict = false) {
  if (!Array.isArray(outputs) || outputs.length === 0) {
    return null;
  }

  const output = outputs.find(item => strict
    ? item.path === generatedRule.path && item.kind === traceOutputKind
    : item.path === generatedRule.path || item.kind === traceOutputKind);

  if (output === undefined) {
    return null;
  }

  return output.sha256 !== (generatedRule.sha256 ?? createFingerprint(generatedRule.content));
}

function summarizeGeneratedRulesTrace(trace, stale) {
  return {
    path: trace.path,
    exists: trace.exists,
    valid: trace.valid,
    stale,
    outputs: trace.outputs.length,
    error: trace.error
  };
}

function parseSourceFingerprints(content) {
  const fingerprints = new Map();
  const pattern = /^-\s+(sha256:\S+)\s+(.+?)\s*$/gm;
  let match;

  while ((match = pattern.exec(content)) !== null) {
    fingerprints.set(toPosix(match[2].trim()), match[1].trim());
  }

  return fingerprints;
}

async function collectTextFiles(rootDir, directoryPath, predicate, read = null) {
  const guard = read ? async directory => (await safeProviderPath(rootDir, toPosix(path.relative(rootDir, directory)))).exists : null;
  if (!(guard ? await guard(directoryPath) : await isDirectory(directoryPath))) {
    return [];
  }

  const filePaths = [];
  await collectFilePaths(directoryPath, filePaths, predicate, guard);

  const sorted = filePaths.sort((left, right) => toPosix(path.relative(rootDir, left)).localeCompare(toPosix(path.relative(rootDir, right))));
  const result = [];

  for (const filePath of sorted) {
    if (read) {
      const item = await read(rootDir, filePath);
      if (!item.exists) throw new Error('sources_changed_during_read');
      result.push(item);
      continue;
    }
    const content = await readFile(filePath, 'utf8');
    result.push({
      path: toPosix(path.relative(rootDir, filePath)),
      content
    });
  }

  return result;
}

async function collectFilePaths(directoryPath, filePaths, predicate, guard = null) {
  if (guard && !await guard(directoryPath)) throw new Error('sources_changed_during_read');
  const entries = await readdir(directoryPath, { withFileTypes: true });
  const sortedEntries = entries.sort((left, right) => left.name.localeCompare(right.name));

  for (const entry of sortedEntries) {
    if (entry.name === '.gitignore') continue;
    if (guard && entry.isSymbolicLink()) throw new Error('unsafe_path');
    const childPath = path.join(directoryPath, entry.name);

    if (entry.isDirectory()) {
      await collectFilePaths(childPath, filePaths, predicate, guard);
      continue;
    }

    if (entry.isFile() && predicate(childPath)) {
      filePaths.push(childPath);
    }
  }
}

async function readBoundedRuleFile(rootDir, filePath, reader) {
  const relativePath = toPosix(path.relative(rootDir, filePath));
  const bytes = await reader(rootDir, relativePath, 4 * 1024 * 1024);
  if (!bytes) return { path: relativePath, exists: false, content: '' };
  return {
    path: relativePath, exists: true,
    content: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes),
    sha256: createFingerprint(bytes)
  };
}

async function readOptionalTextFile(rootDir, filePath) {
  const relativePath = toPosix(path.relative(rootDir, filePath));

  try {
    return {
      path: relativePath,
      exists: true,
      content: await readFile(filePath, 'utf8')
    };
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      throw err;
    }

    return {
      path: relativePath,
      exists: false,
      content: ''
    };
  }
}

function createContextFailure({ resolverResult, warnings = [], errors = [] }) {
  return {
    ok: false,
    mode: resolverResult?.methodology === 'aifactory' ? 'aifactory-classic' : MODE,
    changeId: null,
    resolver: createResolverSummary(resolverResult),
    paths: {},
    canonicalArtifacts: {},
    generatedRules: [],
    openspecInstructions: createUnavailableInstructions(null),
    warnings: dedupeDiagnostics(warnings),
    errors
  };
}

function createResolverSummary(result) {
  return {
    source: result?.source ?? null,
    candidates: result?.candidates ?? [],
    warnings: result?.warnings ?? []
  };
}

function createUnavailableInstructions(detail) {
  return {
    available: false,
    artifact: INSTRUCTIONS_ARTIFACT,
    json: null,
    stdout: '',
    stderr: '',
    raw: null,
    detail
  };
}

function createDisabledInstructionsResult() {
  return {
    openspecInstructions: createUnavailableInstructions('useInstructionsApply-disabled'),
    warnings: [
      {
        code: 'openspec-instructions-disabled',
        message: 'OpenSpec apply instructions skipped because aifhub.openspec.useInstructionsApply is false.'
      }
    ],
    errors: []
  };
}

function parseBooleanScalar(rawValue) {
  const value = stripInlineComment(rawValue).trim().replace(/^["']|["']$/g, '').toLowerCase();

  if (value === 'true') {
    return true;
  }

  if (value === 'false') {
    return false;
  }

  return null;
}

function stripInlineComment(value) {
  let quote = null;

  for (let index = 0; index < String(value).length; index += 1) {
    const char = String(value)[index];

    if ((char === '"' || char === "'") && (index === 0 || String(value)[index - 1] !== '\\')) {
      quote = quote === char ? null : quote ?? char;
      continue;
    }

    if (char === '#' && quote === null) {
      return String(value).slice(0, index);
    }
  }

  return String(value);
}

function missingQaEvidenceDiagnostic() {
  return {
    code: 'missing-qa-evidence',
    message: 'No QA evidence was found for this change. Run /aif-verify before /aif-fix when possible.'
  };
}

function createOpenSpecRunOptions(options) {
  return {
    cwd: options.rootDir,
    command: options.command,
    env: options.env,
    executor: options.executor,
    nodeVersion: options.nodeVersion
  };
}

function artifactKey(fileName) {
  return path.basename(fileName, path.extname(fileName));
}

function isSpecMarkdown(filePath) {
  return path.basename(filePath) === 'spec.md';
}

async function isDirectory(targetPath) {
  try {
    const item = await stat(targetPath);
    return item.isDirectory();
  } catch {
    return false;
  }
}

function isWithinDirectory(targetPath, directoryPath) {
  const relative = path.relative(directoryPath, targetPath);
  return relative.length === 0 || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function resolveRootDir(options = {}) {
  return path.resolve(options.rootDir ?? process.cwd());
}

function resolveFromRoot(rootDir, value) {
  return path.resolve(rootDir, value);
}

function toPosix(value) {
  return String(value).replaceAll('\\', '/');
}

function dedupeDiagnostics(diagnostics) {
  const seen = new Set();
  const result = [];

  for (const diagnostic of diagnostics) {
    const key = `${diagnostic.code ?? ''}:${diagnostic.message ?? ''}:${diagnostic.path ?? ''}`;

    if (!seen.has(key)) {
      seen.add(key);
      result.push(diagnostic);
    }
  }

  return result;
}
