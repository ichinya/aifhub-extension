import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { prepareQaManifest } from './qa-manifest.mjs';
import { qaStore } from './qa-manifest-store.mjs';
import { observeQaSnapshot } from './qa-manifest-inputs.mjs';
import { resolvePlanContextCommand } from './common-plan-resolver.mjs';

const change = 'link-example';
const source = 'notes/research.md';
const dataDir = `local-state/${change}/hypothesis-links`;
const config = 'aifhub:\n  tools:\n    openspec: true\npaths:\n  research: notes/research.md\n  state: local-state\n';
const example = {
  en: {
    heading: 'Project hypotheses', revision: 'revision', accepted: 'Accepted action',
    labels: ['Project scope', 'Source', 'Source claim and conditions', 'Hypothesis', 'Baseline',
      'Decision criterion and window', 'Balancing constraints / stop conditions', 'Planning status', 'Experiment']
  },
  ru: {
    heading: 'Гипотезы проекта', revision: 'ревизия', accepted: 'Принятое действие',
    labels: ['Область проекта', 'Источник', 'Утверждение источника и условия', 'Гипотеза', 'Базовый уровень',
      'Критерий решения и окно', 'Ограничения / условия остановки', 'Статус планирования', 'Эксперимент']
  }
};
const fields = ['local demo', 'SYN-001 revision 1 section 1', 'only with receiver handling', 'one bounded retry',
  'unknown', 'one effect within two attempts', '1000 ms budget', 'accepted', 'EXP-001 revision 1'];

function documents(lang, options) {
  const { heading, revision, accepted, labels } = example[lang];
  const summary = options.summary ?? `HYP-001 ${revision} 1. ${accepted}: EXP-001 revision 1. ${fields[1]}. ${fields[2]}. ${fields[5]}. ${fields[6]}.`;
  const sha = createHash('sha256').update(summary + '\n').digest('hex');
  const card = `### HYP-001 — ${revision} 1\n\n| Field | Value |\n|---|---|\n` +
    labels.map((name, i) => `| ${name} | ${i === 7 ? options.status ?? fields[i] : fields[i]} |`).join('\n');
  const research = `# Research\nUpdated: 2026-11-28\n\n## Active Summary\n<!-- aif:active-summary:start -->\n${summary}\n<!-- aif:active-summary:end -->\n\n## ${heading}\n\n${options.cards?.(card) ?? card}\n\n## Sessions\n`;
  const meta = `Source: \`${source}\` (Active Summary, Updated: 2026-11-28${options.noHash ? '' : ', SHA256: ' + (options.hash ?? sha)})`;
  const proposal = options.noSection ? '# Proposal\n' : `# Proposal\n\n## Research Context\n\n${meta}\n\n${summary}\n\n## Impact\n\nLocal only.\n`;
  return { proposal, research, sha, summary };
}

async function fixture(t, lang = 'en', options = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aifhub-hyp-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }));
  execFileSync('git', ['init', '--quiet', root]);
  const { proposal, research, sha } = documents(lang, options);
  for (const [file, content] of Object.entries({
    '.gitignore': '/local-state/\n', '.ai-factory/config.yaml': config, [source]: research,
    ['.ai-factory/qa/' + change + '/evidence.md']: 'Existing QA evidence.\n',
    [`openspec/changes/${change}/proposal.md`]: proposal
  })) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), content);
  }
  return { root, sha };
}

async function command(root, args, options = {}) {
  let stdout = '', stderr = '';
  const code = await resolvePlanContextCommand(['hypothesis', ...args, '--json'], {
    ...options, rootDir: root, logLevel: options.logLevel ?? 'INFO', stdout: { write: s => { stdout += s; } }, stderr: { write: s => { stderr += s; } }
  });
  return { code, stdout, stderr };
}
const bind = (root, options) => command(root, ['bind', '--change', change, '--hypothesis', 'HYP-001', '--revision', '1'], options);

async function status(root, id = change) {
  const result = await command(root, ['status', '--change', id]);
  assert.equal(result.code, 0, result.stdout);
  return JSON.parse(result.stdout).bindings;
}

async function treeSnapshot(root, dir = '') {
  const result = [];
  for (const entry of (await readdir(path.join(root, dir), { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name === '.git') continue;
    const relative = path.join(dir, entry.name);
    const file = path.join(root, relative);
    const { mtimeNs } = await stat(file, { bigint: true });
    result.push([relative, mtimeNs, entry.isFile() ? await readFile(file) : null]);
    if (entry.isDirectory()) result.push(...await treeSnapshot(root, relative));
  }
  return result;
}

const hiddenLocator = 'fixture-private/volume-nine.md';
const sha256 = value => createHash('sha256').update(value).digest('hex');
function assertPrivate(output, sensitive = hiddenLocator) {
  for (const value of [sensitive, sha256(sensitive)]) assert.equal(output.includes(value), false);
}

function sourceCard(value) {
  return {
    summary: documents('en', {}).summary.replace(fields[1], value),
    cards: card => card.replace(fields[1], value)
  };
}

test('exact source revision in prose binds and remains current', async t => {
  const ref = 'SRC-001 revision 10';
  const options = sourceCard(ref);
  options.summary = options.summary.replace(ref, 'Evidence from (' + ref + ') supports the check');
  const { root } = await fixture(t, 'en', options);
  const result = await bind(root);
  assert.equal(result.code, 0, result.stdout);
  const id = JSON.parse(result.stdout).binding_id;
  const record = JSON.parse(await readFile(path.join(root, dataDir, id + '.json'), 'utf8'));
  assert.equal(record.source.ref, ref);
  const [row] = await status(root);
  assert.equal(row.binding_id, id);
  assert.equal(row.status, 'current');
});

for (const committed of ['SRC-001 revision 10', 'SRC-001 revision 1.2', 'other-SRC-001 revision 1']) {
  test('exact source revision refuses a partial reference in ' + committed, async t => {
    const ref = 'SRC-001 revision 1';
    const options = sourceCard(ref);
    options.summary = options.summary.replace(ref, committed);
    const { root } = await fixture(t, 'en', options);
    const result = await bind(root);
    assert.equal(result.code, 2);
    assert.equal(JSON.parse(result.stdout).error, 'source_revision_unavailable');
    assert.deepEqual(await status(root), []);
    await assert.rejects(stat(path.join(root, 'local-state')), { code: 'ENOENT' });
  });
}

for (const [name, ref, mentions] of [
  ['conflict after match', 'SRC-001 revision 1', ['SRC-001 revision 1', 'SRC-001 revision 10']],
  ['conflict before match', 'SRC-001 revision 1', ['SRC-001 revision 10', 'SRC-001 revision 1']],
  ['cited section', fields[1], [fields[1], 'SYN-001 rev. 1.2, section 2']],
  ['locator with edition', 'guide.md edition 3', ['guide.md edition 3', 'guide.md издание 4']],
  ['version shorthand', 'Manual v1.2', ['Manual v1.2', 'Manual v1.3']],
  ['redacted reference', 'SRC-007 revision 2 (redacted)', ['SRC-007 revision 2 (redacted)', 'SRC-007 revision 3']]
]) {
  test('source agreement refuses ' + name + ' before writing', async t => {
    const options = sourceCard(ref);
    options.summary = options.summary.replace(ref, mentions.map(value => 'Source: ' + value).join('. '));
    const { root } = await fixture(t, 'en', options);
    const before = await treeSnapshot(root);
    const result = await bind(root);
    assert.equal(result.code, 2);
    assert.equal(JSON.parse(result.stdout).error, 'source_revision_unavailable');
    assert.deepEqual(await status(root), []);
    assert.deepEqual(await treeSnapshot(root), before);
  });
}

test('source agreement permits repeated citations, other locators and independent actions', async t => {
  const ref = 'SRC-001 revision 1';
  const options = sourceCard(ref);
  options.summary += ' Source: (' + ref + '). Source: SRC-002 revision 10. Source: other-SRC-001 revision 2.' +
    '\n\nHYP-002 revision 1. Accepted action: Source: SRC-001 revision 10.';
  const { root } = await fixture(t, 'en', options);
  assert.equal((await bind(root)).code, 0);
  assert.equal((await status(root))[0].status, 'current');
});

async function checkHistoricalSource(t, committed, id, summarySha, ref = 'SRC-001 revision 1',
  hypothesisSha = '693688e3f8b4d0f9b33f620cfb304fd7426f184855aeefb8bdadbdd82513732a') {
  const options = sourceCard(ref);
  options.summary = documents('en', {}).summary.replace(fields[1], committed);
  const { root } = await fixture(t, 'en', options);
  // These records were captured from earlier CLI versions that accepted the input.
  const record = {
    schema: 'aifhub.hypothesis-link.v1', owner: 'aifhub-plan-context', binding_id: id,
    change: { id: change, research_path: source, summary_sha256: summarySha },
    hypothesis: {
      id: 'HYP-001', revision: 1, sha256: hypothesisSha,
      criterion_sha256: '4fff046e0b9c10eb2af1279f0dff0849bdf3c15a38b8050ba709364461ec72e7'
    },
    source: { ref, sha256: sha256(ref), provenance: 'available' },
    experiment: { id: 'EXP-001', revision: 1 }
  };
  await mkdir(path.join(root, dataDir), { recursive: true });
  await writeFile(path.join(root, dataDir, id + '.json'), JSON.stringify(record, null, 2) + '\n');
  const before = await treeSnapshot(root);
  const [row] = await status(root);
  assert.equal(row.binding_id, id);
  assert.equal(row.status, 'unknown');
  assert.deepEqual(row.reasons, ['source_revision_unavailable']);
  assert.equal(row.research_drift, false);
  const retry = await bind(root);
  assert.equal(retry.code, 2);
  assert.equal(JSON.parse(retry.stdout).error, 'source_revision_unavailable');
  assert.deepEqual(await treeSnapshot(root), before);
  return root;
}

test('exact source revision rechecks a previously saved prefix binding without rewriting history', async t => {
  await checkHistoricalSource(t, 'SRC-001 revision 10', '155bbd75c3c5fa46fa43c41a4c904b219f5d9a75bcde66437a8fb3b4a220e071',
    'db057f41c7037c0228757fe86b77458ef5944a95393030447079ba468119fd4d');
});

test('source agreement rechecks an ambiguous historical binding even after the live card changes', async t => {
  const root = await checkHistoricalSource(t, 'Source: SRC-001 revision 1. Source: SRC-001 revision 10',
    'd5e2a6884268eb36edf52aba8fbca22507ee117552d48cad30fcff8fff17f50c', '539c86752bee221bbc4922bdbf7f3d6584d87d7a4179f3a089ea2ecd5fdd7c5b');
  const live = path.join(root, source);
  await writeFile(live, (await readFile(live, 'utf8')).replace('| Source | SRC-001 revision 1 |', '| Source | SRC-001 revision 3 |'));
  const before = await treeSnapshot(root);
  const [row] = await status(root);
  assert.equal(row.status, 'unknown');
  assert.deepEqual(row.reasons, ['source_revision_unavailable']);
  assert.deepEqual(await treeSnapshot(root), before);

  const research = await readFile(live, 'utf8');
  await writeFile(live, research.replace('| Planning status | accepted |', '| Planning status | rejected |'));
  const [afterRejection] = await status(root);
  assert.equal(afterRejection.status, 'unknown');
  assert.deepEqual(afterRejection.reasons, ['source_revision_unavailable']);
});

const editionOne = 'guide.md (edition 1), section 2';
const editionTwo = 'guide.md (edition 2), section 2';
const namedEditionOne = 'Guide v2 Notes.md (edition 1), section 2';
const namedEditionTwo = 'Guide v2 Notes.md (edition 2), section 2';
const editionInFilename = 'Guide edition 2 Notes.md';
const editionFileV3 = editionInFilename + ' v3';
const editionFileV4 = editionInFilename + ' v4';
const parenthesizedTitle = 'Different (Guide v3) Notes.md';
for (const [scenario, ref, citations, allowed, localName] of [
  ['whole locator in ordinary prose', editionFileV3, ['Evidence from (' + editionFileV3 + ') supports this action'], true],
  ['plain citation with prose on both sides', editionFileV3, ['Evidence from ' + editionFileV3 + ' supports this action'], true],
  ['possessive apostrophe before a source label', 'Guide v3', ["We checked the authors' notes. Source: Guide v3"], true],
  ['apostrophe inside a quoted locator', "O'Brien Guide v3", ["Evidence from 'O'Brien Guide v3' supports the decision"], true],
  ['plain longer citation with prose on both sides', editionFileV3, ['Evidence from Different ' + editionFileV3 + ' supports this action'], false],
  ['longer locator in ordinary prose', editionFileV3, ['Evidence from (Different ' + editionFileV3 + ') supports this action'], false],
  ['longer locator in quoted prose', editionFileV3, ['По данным «Different ' + editionFileV3 + '» проверили действие'], false],
  ['two distinct prose locators', editionFileV3, ['Evidence from (' + editionFileV3 + ') and (Different ' + editionFileV4 + ') supports this action'], true],
  ['conflicting revisions in prose', editionFileV3, ['Evidence from (' + editionFileV3 + ') and (' + editionFileV4 + ') supports this action'], false],
  ['conflict in first mixed list operand', 'Guide v3', ['Guide v3', '(Guide v4) and Notes v2'], false],
  ['conflict in last mixed list operand', 'Guide v3', ['Guide v3', 'Notes v2 and (Guide v4)'], false],
  ['wrapped operand before plain citation', 'Guide v4', ['Evidence from (Guide v4) and Notes v2 supports this action'], true],
  ['plain operand after wrapped citation', 'Notes v2', ['Evidence from (Guide v4) and Notes v2 supports this action'], true],
  ['plain operand before wrapped citation', 'Notes v2', ['Evidence from Notes v2 and (Guide v4) supports this action'], true],
  ['unwrapped list includes both revisions', 'Guide v4', ['Source: Guide v4 and Guide v3'], false],
  ['conflict before a filename', 'Guide v3', ['Source: Guide v3. Evidence from Guide v4 and Notes.md v2 supports this action'], false],
  ['conflict after a filename', 'Guide v3', ['Source: Guide v3. Evidence from Notes.md v2 and Guide v4 supports this action'], false],
  ['filename after a conjunction', 'Notes.md v2', ['Source: Guide v4 and Notes.md v2'], true],
  ['filename before a conjunction', 'Notes.md v2', ['Source: Notes.md v2 and Guide v4'], true],
  ['filename after a comma and conjunction', 'Notes.md v2', ['Source: Guide v4, Handbook v1, or Notes.md v2'], true],
  ['filename after a Russian conjunction', 'Notes.md v2', ['По данным Guide v4 или Notes.md v2 проверили действие'], true],
  ['middle operand of Russian list', 'Guide v4', ['По данным «Notes v2», Guide v4 и (Other v1) проверили действие'], true],
  ['restriction on one repeated operand', 'Guide v4', ['Guide v4 (redacted) and (Guide v4)'], false],
  ['restriction on another operand', 'Notes v2', ['Guide v4 (redacted) and (Notes v2)'], true],
  ['public filename before an independently restricted source', 'Guide v2 and Notes.md v1',
    ['Guide v2 and Notes.md v1', 'Handbook v4 (redacted)'], true, 'Guide v2 and Notes.md'],
  ['public filename after an independently restricted source', 'Guide v2 and Notes.md v1',
    ['Handbook v4 (redacted)', 'Guide v2 and Notes.md v1'], true, 'Guide v2 and Notes.md'],
  ['restricted neighbor does not expose an inner filename fragment', 'Guide v2',
    ['Handbook v4 (redacted)', 'Guide v2 and Notes.md v1'], false, 'Guide v2 and Notes.md'],
  ['public filename and restricted operand in one list', 'Guide v2 and Notes.md v1',
    ['Source: Guide v2 and Notes.md v1 and Handbook v4 (redacted)'], true, 'Guide v2 and Notes.md'],
  ['public compound operand after redaction in one list', 'Guide v2 and Notes.md v1',
    ['Source: Handbook v4 (redacted) and Guide v2 and Notes.md v1'], true, 'Guide v2 and Notes.md'],
  ['restriction on a later occurrence of the same compound filename', 'Guide v2 and Notes.md v1',
    ['Guide v2 and Notes.md v1', 'Guide v2 and Notes.md v1 (redacted)'], false, 'Guide v2 and Notes.md'],
  ['restriction on an earlier occurrence of the same compound filename', 'Guide v2 and Notes.md v1',
    ['Guide v2 and Notes.md v1 (redacted)', 'Guide v2 and Notes.md v1'], false, 'Guide v2 and Notes.md'],
  ['conjunction in a source title', 'Research and Development Guide v3', ['Source: Research and Development Guide v3'], true],
  ['local filename containing two apparent list items', 'Guide v2 and Notes.md v1',
    ['Source: Guide v2 and Notes.md v1'], true, 'Guide v2 and Notes.md'],
  ['internal version inside a filename containing a conjunction', 'Guide v2',
    ['Evidence from Guide v2 and Notes.md v1 supports this action'], false, 'Guide v2 and Notes.md'],
  ['compound filename with an opaque extension', 'Guide v2 and Notes.custom v1',
    ['Source: Guide v2 and Notes.custom v1'], true, 'Guide v2 and Notes.custom'],
  ['inner source of an opaque filename', 'Guide v2',
    ['Source: Guide v2 and Notes.custom v1'], false, 'Guide v2 and Notes.custom'],
  ['extensionless compound filename', 'Guide v2 and Notes v1',
    ['Source: Guide v2 and Notes v1'], true, 'Guide v2 and Notes'],
  ['fragment of an extensionless filename', 'Guide v2',
    ['Source: Guide v2 and Notes v1'], false, 'Guide v2 and Notes'],
  ...['. ', '; '].flatMap(separator => {
    const name = 'Guide v2' + separator + 'Field Notes.custom';
    const citation = name + ' v1';
    return [
      ['whole filename with ' + separator, citation, ['Source: ' + citation], true, name],
      ['fragment before ' + separator, 'Guide v2', ['Source: ' + citation], false, name],
      ['unversioned whole filename with ' + separator, 'Guide v2', ['Source: ' + name], false, name],
      ['independent statements with ' + separator, 'Guide v2', ['Source: ' + citation], true, 'Field Notes.custom'],
      ['conflicting outer revisions with ' + separator, citation, [citation, name + ' v2'], false, name]
    ];
  }),
  ['multiple sentence boundaries inside an opaque filename', 'Design. Notes; Index.custom v1',
    ['Source: Design. Notes; Index.custom v1'], true, 'Design. Notes; Index.custom'],
  ['multi-separator filename between independent sources', 'Guide v2, Notes v1 and Index v4',
    ['Source: Manual v8 and Guide v2, Notes v1 and Index v4 and Atlas v6'], true, 'Guide v2, Notes v1 and Index'],
  ['middle fragment of a multi-separator filename', 'Notes v1',
    ['Source: Manual v8 and Guide v2, Notes v1 and Index v4 and Atlas v6'], false, 'Guide v2, Notes v1 and Index'],
  ['comma inside a single filename', 'Guide v2, Notes.md edition 1', ['Source: Guide v2, Notes.md edition 1'], true],
  ['inner version in comma filename', 'Guide v2', ['Source: Guide v2, Notes.md edition 1'], false],
  ['internal version is not the prose citation revision', 'Guide v2', ['Evidence from (Guide v2 Notes.md v3) supports this action'], false],
  ['enclosure inside a title belongs to the outer source', 'Guide v2', ['Different (Guide v2) Notes.md v3'], false],
  ['parentheses within a labelled title', 'Guide v3', ['Source: ' + parenthesizedTitle], false, parenthesizedTitle],
  ['parentheses within a title in prose', 'Guide v3',
    ['Evidence from (' + parenthesizedTitle + ') supports this action'], false, parenthesizedTitle],
  ['title words after a leading enclosure', 'Guide v3', ['Source: (Guide v3) Field Notes'], false],
  ['prose introduction followed by a longer title', 'Guide v3',
    ['Evidence from Different (Guide v3) Notes supports this action'], false],
  ['foreign title and independent reference', 'Guide v4', [parenthesizedTitle, 'Guide v4'], true, parenthesizedTitle],
  ['independent reference next to an enclosed foreign title', 'Guide v4',
    ['Evidence from (' + parenthesizedTitle + ') and (Guide v4) supports this action'], true],
  ['genuine reference follows an unwrapped title', 'Guide v4',
    ['Evidence from ' + parenthesizedTitle + ' and (Guide v4) supports this action'], true],
  ['genuine reference precedes an unwrapped title', 'Guide v4',
    ['Evidence from (Guide v4) and ' + parenthesizedTitle + ' supports this action'], true],
  ['foreign title has its own terminal revision', parenthesizedTitle + ' v4', [parenthesizedTitle + ' v4'], true, parenthesizedTitle],
  ['redundant wrappers surround the whole reference', 'Guide v3', ['Source: «(Guide v3)»'], true],
  ['independent reference in narrative prose', 'Guide v3', ['The audit used (Guide v3) in our discussion'], true],
  ['restricted reference in narrative prose', 'Guide v3',
    ['The audit used (Guide v3) (redacted) when making the decision', 'Guide v3'], false],
  ['document suffix follows an enclosure in narrative prose', 'Guide v3', ['Our audit cites (Guide v3) Notes.md'], false],
  ['complete unlabelled local title without an extension', 'Guide v3',
    ['Different (Guide v3) Field Notes'], false, 'Different (Guide v3) Field Notes'],
  ['same locator and two different revisions inside quotes', editionFileV3, ['По данным «' + editionFileV4 + '» и «' + editionFileV3 + '» проверили действие'], false],
  ['word after a missing locator is a section', 'revision 1, section v3', ['Source: revision 1, section v3'], false],
  ['two revisions without a locator', 'revision 1, revision 2', ['revision 1, revision 2'], false],
  ['three revisions without a locator', 'revision 1, revision 2, revision 3', ['revision 1, revision 2, revision 3'], false],
  ['parenthesized revision used as a locator', '(edition 1), revision 2', ['(edition 1), revision 2'], false],
  ['bare edition with versioned section', 'edition 1, section v3', ['edition 1, section v3'], true],
  ['filename ending in an edition', 'Guide edition 2.md', ['Guide edition 2.md'], false],
  ['filename ending in a symbolic revision-like token', 'Guide revision notes.md', ['Guide revision notes.md'], false],
  ['document name with a distinct symbolic revision', 'Guide revision notes.md revision release.stable',
    ['Guide revision notes.md revision release.stable'], true],
  ['explicit file-like revision tag', 'Guide (revision notes.md)', ['Guide (revision notes.md)'], true],
  ['actual local filename with an opaque ending', 'Guide revision notes.custom', ['Guide revision notes.custom'],
    false, 'Guide revision notes.custom'],
  ['actual local filename plus separate version', 'Guide revision notes.custom v3', ['Guide revision notes.custom v3'],
    true, 'Guide revision notes.custom'],
  ['a literal filename is not a conflicting opaque revision', 'Guide revision release.stable',
    ['Guide revision release.stable', 'Guide revision notes.custom'], true, 'Guide revision notes.custom'],
  ['local name ending in a bare shorthand', 'Guide v3', ['Guide v3'], false, 'Guide v3'],
  ['filename ending in an edition with distinct revision', 'Guide edition 2.md revision 3', ['Guide edition 2.md revision 3'], true],
  ['filename is not a competing edition', 'Guide edition 1', ['Guide edition 1', 'Guide edition 2.md'], true],
  ['numeric edition', 'Guide edition 2.1', ['Guide edition 2.1'], true],
  ['symbolic revision', 'Guide revision release.stable', ['Guide revision release.stable'], true],
  ['semantic version with build metadata', 'Guide revision 1.2-rc.1+build.7', ['Guide revision 1.2-rc.1+build.7'], true],
  ['edition in filename, terminal shorthand', editionFileV3, [editionFileV3], true],
  ['edition in filename, conflicting shorthand', editionFileV3, [editionFileV3, editionFileV4], false],
  ['edition in filename, conflict first', editionFileV3, [editionFileV4, editionFileV3], false],
  ['edition in filename, different case', editionFileV3, [editionFileV3.replace('Notes', 'notes')], false],
  ['edition in filename without revision', editionInFilename, [editionInFilename], false],
  ['labelled longer filename', editionFileV3, ['Source: Different ' + editionFileV3], false],
  ['quoted labelled filename', editionFileV3, ['Source: «' + editionFileV3 + '»'], true],
  ['labelled longer filename with prose', editionFileV3, ['Source: Different ' + editionFileV3 + ' supports the decision'], false],
  ['different labelled filename contains an edition', 'Guide v5', ['Guide v5', editionFileV3], true],
  ['edition and section together in parentheses', editionInFilename + ' (edition 3, section 2)',
    [editionInFilename + ' (edition 3, section 2)'], true],
  ['shorthand with versioned section', editionFileV3 + ', section v4', [editionFileV3 + ', section v4'], true],
  ['bare revision in summary', 'revision 1', ['Source: revision 1'], false],
  ['bare shorthand with page', 'v3, page 12', ['Source: v3, page 12'], false],
  ['edition without place', 'edition 2', ['Source: edition 2'], false],
  ['edition with page', 'edition 2, page 12', ['Source: edition 2, page 12'], true],
  ['anonymous edition, conflicting page citation', 'edition 2, page 12',
    ['Source: edition 2, page 12', 'edition 3, page 12'], false],
  ['anonymous edition, named source on same page', 'edition 2, page 12',
    ['Source: edition 2, page 12', 'Another book edition 3, page 12'], true],
  ['versioned name, matching first edition', namedEditionOne, [namedEditionOne], true],
  ['versioned name, matching second edition', namedEditionTwo, [namedEditionTwo], true],
  ['versioned name, conflicting editions', namedEditionOne, [namedEditionOne, namedEditionTwo], false],
  ['versioned name, reversed editions', namedEditionTwo, [namedEditionTwo, namedEditionOne], false],
  ['versioned name, wrong case', namedEditionOne, [namedEditionOne.replace('Notes', 'notes')], false],
  ['versioned name, distinct source', namedEditionOne, [namedEditionOne, namedEditionTwo.replace('Notes', 'notes')], true],
  ['versioned name with a comma', 'Guide v2, Notes.md edition 1',
    ['Guide v2, Notes.md edition 1', 'Guide v2, Notes.md edition 2'], false],
  ['versioned name with a section version', 'Guide v2 Notes.md edition 1, section v3',
    ['Guide v2 Notes.md edition 1, section v3', 'Guide v2 Notes.md edition 2, section v3'], false],
  ['versioned name with section in title', 'Guide v2 section notes.md (edition 1)',
    ['Guide v2 section notes.md (edition 1)', 'Guide v2 section notes.md (edition 3)'], false],
  ['filename alone with shorthand inside', 'Guide v2 Notes.md', ['Guide v2 Notes.md'], false],
  ['filename alone with parenthesized shorthand', 'Guide (v2) Notes.md', ['Guide (v2) Notes.md'], false],
  ['filename alone ending in version and extension', 'Guide v2.md', ['Guide v2.md'], false],
  ['edition repeated', editionOne, [editionOne, editionOne], true],
  ['edition conflict', editionOne, [editionOne, editionTwo], false],
  ['edition conflict in reverse order', editionTwo, [editionOne, editionTwo], false],
  ['edition plain then parenthesized', 'guide.md edition 2', ['guide.md edition 2', editionOne], false],
  ['edition parenthesized then plain', editionOne, [editionOne, 'guide.md издание 2'], false],
  ['locator case mismatch', 'Guide.md revision 1', ['guide.md revision 1'], false],
  ['locator case distinguishes two sources', 'Guide.md revision 1', ['Guide.md REVISION 1', 'guide.md revision 10'], true],
  ['locator case distinguishes a redacted source', 'Guide.md edition 1', ['Guide.md edition 1', 'guide.md edition 1 (redacted)'], true]
]) {
  test('source citation ' + scenario, async t => {
    const options = sourceCard(ref);
    options.summary = documents('en', {}).summary.replace(fields[1], citations.join('. Source: '));
    const { root } = await fixture(t, 'en', options);
    if (localName) await writeFile(path.join(root, localName), 'Source fixture.');
    const result = await bind(root);
    assert.equal(result.code, allowed ? 0 : 2, result.stdout);
    if (allowed) {
      const [row] = await status(root);
      assert.equal(row.status, 'current');
      assert.equal(row.provenance, 'available');
    } else {
      assert.equal(JSON.parse(result.stdout).error, 'source_revision_unavailable');
      assert.deepEqual(await status(root), []);
      await assert.rejects(stat(path.join(root, 'local-state')), { code: 'ENOENT' });
    }
  });
}

for (const prefix of ['', './', '.\\', './.\\', './docs/./', '.\\docs\\.\\']) {
  test('source citation rechecks a saved local filename with prefix ' + JSON.stringify(prefix), async t => {
    const name = 'Guide revision notes.custom';
    const ref = prefix + name;
    const { root } = await fixture(t, 'en', sourceCard(ref));
    assert.equal((await bind(root)).code, 0);
    const filename = path.join(root, ...ref.split(/[/\\]/u));
    await mkdir(path.dirname(filename), { recursive: true });
    await writeFile(filename, 'Source fixture.');
    const before = await treeSnapshot(root);
    const [row] = await status(root);
    assert.equal(row.status, 'unknown');
    assert.deepEqual(row.reasons, ['source_revision_unavailable']);
    const retry = await bind(root);
    assert.equal(retry.code, 2);
    assert.equal(JSON.parse(retry.stdout).error, 'source_revision_unavailable');
    assert.deepEqual(await treeSnapshot(root), before);
  });
}

test('source citation edition rechecks an ambiguous saved link', async t => {
  await checkHistoricalSource(t, editionOne + '. Source: ' + editionTwo,
    '0a0f020e5d307c72e7ef694c10b70b8258349fd09fda4690bc64f060b88eefb6', '51949901ee6c470e923341e004f0626d3d24ccbc791229b2dfa13e96f25943d1',
    editionOne, 'a15338e33542e2cb46eab6fde367d318cbfba7589c5c36dbbaae0a0a291a95fc');
});

test('source citation versioned name rechecks both kinds of previously accepted links', async t => {
  const terms = '312574d4ce9b68d9ea3ba62c19ba843c39143791e69998d70b74ea60834fd6f6';
  await checkHistoricalSource(t, namedEditionOne + '. Source: ' + namedEditionTwo,
    'e63b4f5f620e68d8cc9a9b210418d5f2b84eb720ae4fb26fb144ddd3545d4d07', 'e2b3424e1fff20d9bf458406cc51ea5e22c0af56810001e027984f0f966ce262',
    namedEditionOne, terms);
  await checkHistoricalSource(t, namedEditionOne.replace('Notes', 'notes'),
    'e2a5a61dadffd30e41ccde8a08dbc9ad44dc375111083c737a95a044d2dc7a78', '79672fa68e6753243b2fcca0e3389ce1ad8757a155d488414d85c172766b6490',
    namedEditionOne, terms);
});

test('source citation locator rechecks a case-mismatched saved link', async t => {
  await checkHistoricalSource(t, 'guide.md revision 1',
    'f6b0905a8abb3c1c7657adfbf8c92bed0bad339fcfcc70923ca1c42a5dd705c0', '83e107a7c06ad2ff5a1382090f0b3d084442d10b6faa15a6f781e8909a7b512b',
    'Guide.md revision 1', '0cebd0f2bcf9d3909b95e3b9937b5804fc324bab7bd77c8372ddc4e34cd96251');
});

test('source citation rechecks previously accepted filename and bare revision links', async t => {
  await checkHistoricalSource(t, editionFileV3 + '. Source: ' + editionFileV4,
    '0c0198064bf284beaf5e64e72b1cbd82794aa03add0c4eac3d194c89e38a67aa', 'd4e352c52d55bfbbb3725d60cc98fe09dfd20607c5bf962a6bc8653736236c8b',
    editionFileV3, 'eb6d652d1dbdc29c3fb5effc289e69ba437f0adbfdb06c3f92d767a7ea72f914');
  await checkHistoricalSource(t, 'Source: revision 1',
    '6e678af8c110355075c65dbdc653938bc35dcef87af3b6aa0cd70847f8a43442', '01295093744bd82402144ba8be6b179f208d4140b032d6f36deafc8c75d2b036',
    'revision 1', '35063e0cce0dd668596ec73605b460679b76f023cf3902dc5c1ce86ff4c83c3e');
});

test('source citation reports unknown when the live source loses its locator', async t => {
  const { root } = await fixture(t);
  assert.equal((await bind(root)).code, 0);
  const file = path.join(root, source);
  await writeFile(file, (await readFile(file, 'utf8')).replace('| Source | ' + fields[1], '| Source | revision 1'));
  const before = await treeSnapshot(root);
  const [row] = await status(root);
  assert.equal(row.status, 'unknown');
  assert.deepEqual(row.reasons, ['source_revision_unavailable']);
  assert.deepEqual(await treeSnapshot(root), before);
});

for (const [ref, prose, id, summarySha, hypothesisSha] of [
  ['Guide v3', 'Source: ' + parenthesizedTitle,
    '2f9f68915543ccf5cffa73a0c8c2d994b3facf08a1b9f3e6991b973a87c8f881', '0d1939d1440e66cc14535e1887c3a4493d71e9496f77867582769effc78a49e0',
    'c6eb8d6b68644b8f5ce49e6f5008db0bb3a373210ab51c0d6af7f03cf4731c30'],
  [editionFileV3, 'Evidence from (Different ' + editionFileV3 + ') supports this action',
    '2f3c4dbd2b5587b65044dbd0cca0ee4d950c3eae86a0fee71a4e11bb8c58f7a8', '95d3d01b9915d781e884212a99923eeea9245c3db6969ac951a5d339e20f1f64',
    'eb6d652d1dbdc29c3fb5effc289e69ba437f0adbfdb06c3f92d767a7ea72f914'],
  ['revision 1, section v3', 'Source: revision 1, section v3',
    '592cabb79b7322d8c2f741bce08f241b9d2f879fef5dc90f1f3e3d525e62c6be', 'f679451a8fef87b67b82ba6160ccfb620d1e79c79fecbae96c485a2ef535428b',
    'c20fe930db913aef22e1c5d5ba660cdb252e2c6b52755c50792c0558eb90dd2b'],
  ['Guide edition 2.md', 'Source: Guide edition 2.md',
    'df6de2a4e0f5f71bc214a042d43fe3a383ea29a1561760097d76609014b934b1', '34ae9ddfdcf78079bd72dc37cf8fa92705fe3549e5231c1d53ec6e22633b756a',
    '8cf1cc15720919b6c4951024589eaa90c5b4016ff4dc07da9a0fc2b94ac675b1']
]) {
  test('source citation preserves a historical incomplete or mismatched link for ' + ref, async t => {
    await checkHistoricalSource(t, prose, id, summarySha, ref, hypothesisSha);
  });
}

test('redacted source binds only the approved neutral revision and reports limited provenance', async t => {
  const { root } = await fixture(t, 'en', sourceCard('SRC-007 revision 2 (redacted)'));
  const canonical = await treeSnapshot(root, 'openspec'), qa = await treeSnapshot(root, '.ai-factory/qa');
  const file = path.join(root, source);
  const original = await readFile(file, 'utf8');
  await writeFile(file, original + '\n' + hiddenLocator);
  const first = await bind(root);
  assert.equal(first.code, 0, first.stdout);
  const id = JSON.parse(first.stdout).binding_id;
  const saved = path.join(root, dataDir, id + '.json');
  const bytes = await readFile(saved, 'utf8');
  assert.deepEqual(JSON.parse(bytes).source, { id: 'SRC-007', revision: 2, provenance: 'redacted' });
  const output = await command(root, ['status', '--change', change]);
  const [row] = JSON.parse(output.stdout).bindings;
  assert.equal(row.status, 'unknown');
  assert.equal(row.provenance, 'redacted');
  assert.deepEqual(row.reasons, ['source_revision_unavailable']);
  assertPrivate(first.stdout + first.stderr + output.stdout + output.stderr + bytes);
  await writeFile(file, original + '\n' + hiddenLocator + '-changed');
  assert.deepEqual(JSON.parse((await bind(root)).stdout), { ok: true, binding_id: id, created: false });
  assert.equal(await readFile(saved, 'utf8'), bytes);
  assert.deepEqual(await treeSnapshot(root, 'openspec'), canonical);
  assert.deepEqual(await treeSnapshot(root, '.ai-factory/qa'), qa);
});

for (const [name, restricted] of Object.entries({
  'bare redaction': 'redacted', 'unknown source': 'unknown', 'neutral ID without revision': 'SRC-007 (redacted)',
  'locator without revision': hiddenLocator, 'mixed private and public fields': 'SRC-007 revision 2 (redacted) ' + hiddenLocator,
  'unknown revision': 'SRC-007 revision unknown', 'unset revision': 'SRC-007 revision TBD',
  'source map restricted by owner': hiddenLocator + ' revision 2 --redact-source-map'
})) {
  test('bind refuses ' + name + ' without disclosing or writing', async t => {
    const { root } = await fixture(t, 'en', sourceCard(restricted));
    const before = await treeSnapshot(root);
    const r = await bind(root);
    assert.equal(r.code, 2);
    assert.equal(JSON.parse(r.stdout).error, 'source_revision_unavailable');
    assertPrivate(r.stdout + r.stderr);
    assert.deepEqual(await treeSnapshot(root), before);
  });
}

test('revoking source access hides the formerly public ref and digest on both output streams', async t => {
  const wasPublic = hiddenLocator + ' revision 2';
  const { root } = await fixture(t, 'en', sourceCard(wasPublic));
  const first = await bind(root);
  const file = path.join(root, dataDir, JSON.parse(first.stdout).binding_id + '.json');
  const history = await readFile(file, 'utf8');
  assert.ok(history.includes(wasPublic) && history.includes(sha256(wasPublic)));
  const live = path.join(root, source);
  await writeFile(live, (await readFile(live, 'utf8')).replace('| Source | ' + wasPublic, '| Source | redacted'));
  const before = await treeSnapshot(root);
  const r = await command(root, ['status', '--change', change]);
  assert.equal(r.code, 0);
  const [row] = JSON.parse(r.stdout).bindings;
  assert.equal(row.status, 'unknown');
  assert.equal(row.provenance, 'redacted');
  assertPrivate(r.stdout + r.stderr);
  assertPrivate(r.stdout + r.stderr, wasPublic);
  assert.deepEqual(await treeSnapshot(root), before);
  const original = documents('en', sourceCard(wasPublic)).research;
  await writeFile(live, original.replace(wasPublic, 'SRC-007 revision 2 (redacted)'));
  const summaryOnly = await command(root, ['status', '--change', change]);
  const [revoked] = JSON.parse(summaryOnly.stdout).bindings;
  assert.equal(revoked.status, 'unknown');
  assert.equal(revoked.provenance, 'redacted');
  assertPrivate(summaryOnly.stdout + summaryOnly.stderr, wasPublic);
  assert.equal(await readFile(file, 'utf8'), history);
});

async function addLiveSourceNote(root, note) {
  const file = path.join(root, source);
  const end = '<!-- aif:active-summary:end -->';
  const original = await readFile(file, 'utf8');
  assert.ok(original.includes(end));
  await writeFile(file, original.replace(end, 'Source: ' + note + '\n' + end));
}

test('live disclosure is checked before preparing a binding', async t => {
  const { root } = await fixture(t);
  await addLiveSourceNote(root, 'redacted');
  let prepared = false;
  const result = await bind(root, { beforePublish() {
    prepared = true;
    throw Error('unexpected publication stage');
  } });
  assert.equal(JSON.parse(result.stdout).error, 'source_revision_unavailable');
  assert.equal(result.code, 2);
  assert.equal(prepared, false);
  assert.deepEqual(await status(root), []);
  await assert.rejects(stat(path.join(root, 'local-state')), { code: 'ENOENT' });
});

test('live disclosure is rechecked before final publication', async t => {
  const { root } = await fixture(t);
  let prepared = false;
  const result = await bind(root, { beforePublish: async () => {
    prepared = true;
    await addLiveSourceNote(root, 'redacted');
  } });
  assert.equal(prepared, true);
  assert.equal(result.code, 2);
  assert.equal(JSON.parse(result.stdout).error, 'binding_inputs_changed');
  assert.deepEqual(await readdir(path.join(root, dataDir)), []);
});

test('live disclosure distinguishes an independent source and preserves an existing record after withdrawal', async t => {
  const { root } = await fixture(t);
  await addLiveSourceNote(root, 'Handbook v4 (redacted)');
  await addLiveSourceNote(root, 'SRC-008 revision 3 (redacted)');
  const first = await bind(root);
  assert.equal(first.code, 0, first.stdout);
  assert.equal((await status(root))[0].status, 'current');
  const saved = path.join(root, dataDir, JSON.parse(first.stdout).binding_id + '.json');
  const bytes = await readFile(saved), previous = await stat(saved, { bigint: true });
  await addLiveSourceNote(root, 'redacted');
  const retry = await bind(root);
  assert.equal(retry.code, 2);
  assert.equal(JSON.parse(retry.stdout).error, 'source_revision_unavailable');
  assert.equal((await status(root))[0].provenance, 'redacted');
  assert.deepEqual(await readFile(saved), bytes);
  assert.equal((await stat(saved, { bigint: true })).mtimeNs, previous.mtimeNs);
});

test('live disclosure requires the currently approved neutral revision', async t => {
  const approved = 'SRC-007 revision 2 (redacted)';
  const base = documents('en', {}).summary.replace(fields[1] + '. ', '');
  const { root } = await fixture(t, 'en', {
    ...sourceCard(approved), summary: base + '\nSource: ' + approved, hash: sha256(base + '\n')
  });
  const result = await bind(root);
  assert.equal(result.code, 0, result.stdout);
  const saved = path.join(root, dataDir, JSON.parse(result.stdout).binding_id + '.json');
  const bytes = await readFile(saved);
  assert.deepEqual(JSON.parse(bytes).source, { id: 'SRC-007', revision: 2, provenance: 'redacted' });
  const file = path.join(root, source);
  const research = await readFile(file, 'utf8');
  await writeFile(file, research.replace('Source: ' + approved, 'Source: SRC-008 revision 3 (redacted)'));
  const retry = await bind(root);
  assert.equal(retry.code, 2);
  assert.equal(JSON.parse(retry.stdout).error, 'source_revision_unavailable');
  assert.deepEqual(await readFile(saved), bytes);
});

test('protected output paths, redirected state and a non-ignored runtime leave project files intact', async t => {
  const { root } = await fixture(t);
  const cfg = path.join(root, '.ai-factory/config.yaml');
  const qa = path.join(root, '.ai-factory/qa');
  await symlink(qa, path.join(root, 'local-link'), process.platform === 'win32' ? 'junction' : 'dir');
  for (const [state, extraConfig, error] of [
    ['openspec/changes', '', 'unsafe_state_path'], ['.ai-factory/qa', '', 'unsafe_state_path'],
    ['custom-specs/cache', '  specs: custom-specs/\n', 'unsafe_state_path'],
    ['local-link', '', 'unsafe_state_path'], ['nonignored', '', 'runtime_not_ignored']
  ]) {
    await writeFile(cfg, config.replace('state: local-state', 'state: ' + state) + extraConfig);
    const before = await treeSnapshot(root);
    const r = await bind(root);
    assert.equal(JSON.parse(r.stdout).error, error, state);
    assert.deepEqual(await treeSnapshot(root), before);
  }
});

test('a file appearing after preparation remains intact when the losing publisher checks it', async t => {
  const { root } = await fixture(t);
  let winner;
  const losing = await bind(root, { beforePublish: async () => {
    winner = JSON.parse((await bind(root)).stdout);
    assert.ok(winner.created);
    await writeFile(path.join(root, dataDir, winner.binding_id + '.json'), 'owner edit\n');
  } });
  assert.equal(JSON.parse(losing.stdout).error, 'binding_conflict');
  assert.deepEqual(await readdir(path.join(root, dataDir)), [winner.binding_id + '.json']);
  assert.equal(await readFile(path.join(root, dataDir, winner.binding_id + '.json'), 'utf8'), 'owner edit\n');
});

test('manual edits survive a conflicting bind, and concurrent binds publish just one complete record', async t => {
  const { root } = await fixture(t);
  const canonical = await treeSnapshot(root, 'openspec'), qa = await treeSnapshot(root, '.ai-factory/qa');
  const pair = await Promise.all([bind(root), bind(root)]);
  for (const r of pair) assert.equal(r.code, 0, r.stdout);
  const rows = pair.map(r => JSON.parse(r.stdout));
  assert.deepEqual(rows.map(r => r.created).sort(), [false, true]);
  assert.equal(rows[0].binding_id, rows[1].binding_id);
  const dir = path.join(root, dataDir), name = rows[0].binding_id + '.json';
  assert.deepEqual(await readdir(dir), [name]);
  const file = path.join(dir, name);
  assert.equal(JSON.parse(await readFile(file, 'utf8')).binding_id, rows[0].binding_id);
  await writeFile(file, 'manual edit\n');
  const before = await treeSnapshot(root);
  assert.equal(JSON.parse((await bind(root)).stdout).error, 'binding_conflict');
  assert.deepEqual(await treeSnapshot(root), before);
  assert.deepEqual(await treeSnapshot(root, 'openspec'), canonical);
  assert.deepEqual(await treeSnapshot(root, '.ai-factory/qa'), qa);
});

for (const mutation of ['failure', 'changed source', 'withdrawn source']) {
  test('prepared publication is discarded on ' + mutation, async t => {
    const { root } = await fixture(t);
    const dir = path.join(root, dataDir);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'keep'), 'other state');
    const canonical = await treeSnapshot(root, 'openspec'), qa = await treeSnapshot(root, '.ai-factory/qa');
    let prepared = false;
    const r = await bind(root, { beforePublish: async () => {
      prepared = (await readdir(dir)).some(name => name.endsWith('.tmp'));
      if (mutation === 'failure') throw Error(hiddenLocator);
      const live = path.join(root, source);
      const previous = await readFile(live, 'utf8');
      await writeFile(live, mutation === 'changed source' ? previous.replace('| Baseline | unknown', '| Baseline | new')
        : previous.replace('| Source | ' + fields[1], '| Source | redacted'));
    } });
    assert.ok(prepared);
    assert.equal(r.code, 2);
    assert.equal(JSON.parse(r.stdout).error, mutation === 'failure' ? 'binding_io_failed' : 'binding_inputs_changed');
    assertPrivate(r.stdout + r.stderr);
    assert.deepEqual(await readdir(dir), ['keep']);
    assert.equal(await readFile(path.join(dir, 'keep'), 'utf8'), 'other state');
    assert.deepEqual(await treeSnapshot(root, 'openspec'), canonical);
    assert.deepEqual(await treeSnapshot(root, '.ai-factory/qa'), qa);
  });
}

test('status of an ordinary change is empty without creating state; unknown change is distinct', async t => {
  const { root } = await fixture(t, 'en', { noSection: true });
  const before = await treeSnapshot(root);
  assert.deepEqual(await status(root), []);
  const missing = await command(root, ['status', '--change', 'absent']);
  assert.equal(JSON.parse(missing.stdout).error, 'change_not_found');
  assert.notEqual(missing.code, 0);
  assert.deepEqual(await treeSnapshot(root), before);
});

test('status distinguishes pinned terms, source availability, and unrelated research edits without writes', async t => {
  const { root } = await fixture(t);
  assert.equal((await bind(root)).code, 0);
  const target = path.join(root, source);
  const initial = await readFile(target, 'utf8');
  const cases = [
    [initial, 'current', null, 'available', false],
    [initial.replace('## Sessions', '#### OBS-001\n| Experiment | EXP-001 revision 2 |\n\n## Sessions'), 'current', null, 'available', false],
    [initial.replace('<!-- aif:active-summary:end', 'Unrelated note.\n<!-- aif:active-summary:end'), 'current', null, 'available', true],
    [initial.replace('| Decision criterion and window | ' + fields[5], '| Decision criterion and window | one effect'), 'stale', 'criterion_changed', 'available', false],
    [initial.replace('| Decision criterion and window | ' + fields[5], '| Decision criterion and window | unknown'), 'unknown', 'criterion_unavailable', 'available', false],
    [initial.replace('| Baseline | unknown', '| Baseline | two effects'), 'stale', 'hypothesis_changed', 'available', false],
    [initial.replace('| Experiment | EXP-001 revision 1', '| Experiment | EXP-001 revision 2'), 'stale', 'experiment_changed', 'available', false],
    [initial.replace('| Source | SYN-001 revision 1', '| Source | SYN-001 revision 2'), 'stale', 'source_changed', 'available', false],
    [initial.replace('| Source | ' + fields[1], '| Source | redacted'), 'unknown', 'source_revision_unavailable', 'redacted', false],
    [initial.replace('| Source | ' + fields[1], '| Source | unknown'), 'unknown', 'source_revision_unavailable', 'unknown', false],
    [initial.replace('| Planning status | accepted', '| Planning status | rejected'), 'stale', 'planning_status_changed', 'available', false],
  ];
  for (const [content, expected, reason, provenance, drift] of cases) {
    await writeFile(target, content);
    const before = await treeSnapshot(root);
    const [row] = await status(root);
    assert.equal(row.status, expected, String(reason));
    assert.deepEqual(row.reasons, reason ? [reason] : []);
    assert.equal(row.provenance, provenance);
    assert.equal(row.research_drift, drift);
    assert.ok(!JSON.stringify(row).includes(fields[1]));
    assert.deepEqual(await treeSnapshot(root), before);
  }
  await rm(target);
  const [missing] = await status(root);
  assert.equal(missing.status, 'unknown');
  assert.deepEqual(missing.reasons, ['research_missing']);
});

test('explicit successor supersedes a retained card; two competing successors are ambiguous', async t => {
  const { root } = await fixture(t);
  assert.equal((await bind(root)).code, 0);
  const file = path.join(root, source);
  const initial = await readFile(file, 'utf8');
  const card = initial.slice(initial.indexOf('### HYP'), initial.indexOf('## Sessions'));
  const revised = rev => card.replace('revision 1', 'revision ' + rev) + '| Supersedes | HYP-001 revision 1 |\n';
  for (const [cards, expected, reasons] of [
    [card.replace('revision 1', 'revision 2'), 'current', []],
    [revised(2), 'stale', ['hypothesis_superseded']],
    [revised(2) + '\n' + revised(3), 'unknown', ['ambiguous_successor']]
  ]) {
    await writeFile(file, initial.replace('## Sessions', cards + '\n## Sessions'));
    const [row] = await status(root);
    assert.equal(row.status, expected);
    assert.deepEqual(row.reasons, reasons);
  }
});

test('explicit proposal rebase and rebind retain two independently readable identities', async t => {
  const { root } = await fixture(t);
  const initial = await bind(root);
  assert.equal(initial.code, 0, JSON.parse(initial.stdout).error);
  const first = JSON.parse(initial.stdout).binding_id;
  const file = path.join(root, dataDir, first + '.json');
  const original = await readFile(file);
  const updated = documents('en', { summary: documents('en', {}).summary + '\nA new planning decision.' });
  await writeFile(path.join(root, source), updated.research);
  await writeFile(path.join(root, 'openspec/changes', change, 'proposal.md'), updated.proposal);
  const rebound = await bind(root);
  assert.equal(rebound.code, 0, JSON.parse(rebound.stdout).error);
  const second = JSON.parse(rebound.stdout).binding_id;
  assert.ok(second);
  assert.notEqual(first, second);
  const rows = await status(root);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.find(r => r.binding_id === first).reasons, ['change_changed']);
  assert.equal(rows.find(r => r.binding_id === first).status, 'stale');
  assert.equal(rows.find(r => r.binding_id === second).status, 'current');
  assert.deepEqual(await readFile(file), original);
});

test('bind reports a Git failure separately from a non-ignored runtime', async t => {
  const { root } = await fixture(t);
  await writeFile(path.join(root, '.git/config'), '[invalid config\n');
  const result = await bind(root);
  assert.equal(result.code, 2);
  assert.equal(JSON.parse(result.stdout).error, 'runtime_ignore_check_failed');
  await assert.rejects(stat(path.join(root, 'local-state')), { code: 'ENOENT' });
});

test('older binding format remains readable and can be rebound without rewriting its bytes', async t => {
  const { root } = await fixture(t);
  const id = JSON.parse((await bind(root)).stdout).binding_id;
  const file = path.join(root, dataDir, id + '.json');
  const record = JSON.parse(await readFile(file, 'utf8'));
  delete record.hypothesis.criterion_sha256;
  await writeFile(file, JSON.stringify(record, null, 2) + '\n');
  const before = await treeSnapshot(root);
  assert.equal((await status(root))[0].status, 'current');
  assert.deepEqual(JSON.parse((await bind(root)).stdout), { ok: true, binding_id: id, created: false });
  assert.deepEqual(await treeSnapshot(root), before);
  record.owner = 'different';
  await writeFile(file, JSON.stringify(record));
  const [invalid] = await status(root);
  assert.equal(invalid.status, 'unknown');
  assert.deepEqual(invalid.reasons, ['binding_invalid']);
});

test('ultra binds and checks only the exact bundle named by the change', async t => {
  const { root } = await fixture(t);
  const { research, proposal } = documents('en', {});
  const selected = 'notes/research/selected/RESEARCH.md';
  for (const slug of ['selected', 'other']) {
    const dir = path.join(root, 'notes/research', slug);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'INDEX.md'), '<!-- aif:research-mode:ultra -->\nStatus: active\n\n## Artifact Index\n\n| Artifact | Purpose |\n|---|---|\n| [RESEARCH.md](RESEARCH.md) | Selected research |\n');
    await writeFile(path.join(dir, 'RESEARCH.md'), research.replace('# Research\n', '# Research\nStatus: active\n'));
  }
  await writeFile(path.join(root, 'openspec/changes', change, 'proposal.md'), proposal.replace(source, selected));
  const result = await bind(root);
  assert.equal(result.code, 0, result.stdout);
  assert.equal((await status(root))[0].status, 'current');
  const file = path.join(root, selected);
  await writeFile(file, (await readFile(file, 'utf8')).replace('| Baseline | unknown', '| Baseline | changed'));
  assert.equal((await status(root))[0].status, 'stale');
  await rm(path.join(path.dirname(file), 'INDEX.md'));
  assert.equal((await status(root))[0].status, 'unknown');
});

for (const lang of ['en', 'ru']) {
  test(`bind accepts a saved ${lang} H3 card, pins the snapshot and repeats without writing`, async t => {
    const { root, sha } = await fixture(t, lang);
    const first = await bind(root);
    assert.equal(first.code, 0, first.stdout);
    assert.deepEqual(JSON.parse(first.stderr), { level: 'INFO', operation: 'hypothesis.bind', outcome: 'created' });
    const { binding_id } = JSON.parse(first.stdout);
    assert.match(binding_id, /^[a-f0-9]{64}$/);
    const dir = path.join(root, dataDir);
    assert.deepEqual(await readdir(dir), [binding_id + '.json']);
    const file = path.join(dir, binding_id + '.json');
    const bytes = await readFile(file), before = await stat(file, { bigint: true });
    const record = JSON.parse(bytes);
    assert.deepEqual(record.change, { id: change, research_path: source, summary_sha256: sha });
    assert.equal(record.hypothesis.id, 'HYP-001');
    assert.equal(record.hypothesis.revision, 1);
    assert.notEqual(record.source.sha256, record.hypothesis.sha256);
    assert.equal(JSON.parse((await bind(root)).stdout).binding_id, binding_id);
    assert.deepEqual(await readFile(file), bytes);
    assert.equal((await stat(file, { bigint: true })).mtimeNs, before.mtimeNs);
  });
}

for (const [name, criterion, commitment, error] of [
  ['unknown in baseline only', 'unknown', 'Baseline: unknown', 'criterion_unavailable'],
  ['explicit unavailable criterion', 'unknown', 'Criterion: unknown', 'criterion_unavailable'],
  ['hidden Russian criterion', 'скрыт', 'Критерий: скрыт', 'criterion_unavailable'],
  ['concrete value in a baseline', '5 ms', 'Baseline: 5 ms', 'unconfirmed_terms'],
  ['wrapped baseline value', '5 ms', 'Baseline:\n5 ms', 'unconfirmed_terms'],
  ['conflicting explicit criteria', '5 ms', 'Criterion: 5 ms. Criterion: 20 ms', 'unconfirmed_terms'],
  ['unit case in a statement', 'mean power at most 5 mW over 1 h', 'mean power at most 5 MW over 1 h', 'unconfirmed_terms'],
  ['unit case after a label', '5 mW', 'Criterion: 5 MW', 'unconfirmed_terms'],
  ['conflicting unit after a second label', '5 MB', 'Criterion: 5 MB. КРИТЕРИЙ: 5 Mb', 'unconfirmed_terms'],
  ['exact unit after a mixed-case label', '5 mW', 'cRiTeRiOn: 5 mW', null],
  ['identifier case in a statement', 'profile FastPath', 'profile fastpath', 'unconfirmed_terms'],
  ['NFC and whitespace in a criterion', 'Café 5 mW', 'КРИТЕРИЙ: Cafe\u0301\t5 mW', null],
  ['baseline and different criterion', '5 ms', 'Baseline: 5 ms. Criterion: 20 ms', 'unconfirmed_terms'],
  ['unknown baseline and agreed criterion', '5 ms', 'Baseline: unknown. Criterion: 5 ms', null],
  ['Russian criterion field', '5 мс', 'Базовый уровень: неизвестно. Критерий решения и окно: 5 мс', null],
  ['meaningful criterion containing unknown', 'unknown outcomes ≤ 1%', 'unknown outcomes ≤ 1%', null]
]) {
  test('criterion agreement: ' + name, async t => {
    const { root } = await fixture(t, 'en', {
      summary: documents('en', {}).summary.replace(fields[5], commitment),
      cards: card => card.replace(fields[5], criterion)
    });
    const result = await bind(root);
    assert.equal(result.code, error ? 2 : 0, result.stdout);
    if (error) {
      assert.equal(JSON.parse(result.stdout).error, error);
      assert.deepEqual(await status(root), []);
      await assert.rejects(stat(path.join(root, 'local-state')), { code: 'ENOENT' });
    } else {
      assert.equal((await status(root))[0].status, 'current');
    }
  });
}

for (const [field, term] of [['source conditions', fields[2]], ['stop conditions', fields[6]]]) {
  for (const [summaryValue, accepted] of [['5 mW', true], ['5 MW', false]]) {
    test(field + ' must preserve the unit in the card: ' + summaryValue, async t => {
      const { root } = await fixture(t, 'en', {
        summary: documents('en', {}).summary.replace(term, 'power limit ' + summaryValue),
        cards: card => card.replace(term, 'power limit 5 mW')
      });
      const result = await bind(root);
      assert.equal(result.code, accepted ? 0 : 2, result.stdout);
      if (accepted) {
        assert.equal((await status(root))[0].status, 'current');
      } else {
        assert.equal(JSON.parse(result.stdout).error, 'unconfirmed_terms');
        assert.deepEqual(await status(root), []);
        await assert.rejects(stat(path.join(root, 'local-state')), { code: 'ENOENT' });
      }
    });
  }
}

for (const [committed, recorded] of [
  ['15 ms', '5 ms'],
  ['1.5 ms', '5 ms'],
  ['at least 5 ms', '5 ms'],
  ['5 ms under light load', '5 ms']
]) {
  test(`bind requires the complete committed criterion: ${committed} versus ${recorded}`, async t => {
    const { root } = await fixture(t, 'en', {
      summary: documents('en', {}).summary.replace(fields[5], committed),
      cards: card => card.replace(fields[5], recorded)
    });
    const result = await bind(root);
    assert.equal(result.code, 2);
    assert.equal(JSON.parse(result.stdout).error, 'unconfirmed_terms');
    await assert.rejects(stat(path.join(root, 'local-state')), { code: 'ENOENT' });
  });
}

for (const [lang, label] of [
  ['en', 'Project interpretation'], ['en', 'Plan/task references'],
  ['en', 'Implementation / verification'], ['en', 'Outcome'], ['en', 'Decision and limits'],
  ['ru', 'Интерпретация для проекта'], ['ru', 'Реализация/проверка'], ['ru', 'Итог']
]) {
  test('upstream commentary does not supply a criterion: ' + label, async t => {
    const summary = documents(lang, {}).summary.replace(fields[5] + '.', label + ':\n' + fields[5] + '.');
    const { root } = await fixture(t, lang, { summary });
    const result = await bind(root);
    assert.equal(result.code, 2);
    assert.equal(JSON.parse(result.stdout).error, 'unconfirmed_terms');
    assert.deepEqual(await status(root), []);
    await assert.rejects(stat(path.join(root, dataDir)), { code: 'ENOENT' });
  });
}

const pendingExperimentPermission = 'test EXP-001 revision 1 only if the owner grants permission to run this experiment';
const ownerRejectedExperiment = 'test EXP-001 revision 1. The owner explicitly rejected this experiment';
const experimentWasRejected = 'test EXP-001 revision 1. This experiment was explicitly rejected by the owner';
const prohibitedRun = 'do not run EXP-001 revision 1';
const prohibitedRunRu = 'не проводить EXP-001 revision 1';

for (const [lang, action, statusField, accepted] of [
  ['en', prohibitedRun, '', false],
  ['ru', prohibitedRunRu, '', false],
  ['en', "don't execute the experiment EXP-001 revision 1", '', false],
  ['en', 'EXP-001 revision 1 must not be run', '', false],
  ['ru', 'EXP-001 revision 1 запускать нельзя', '', false],
  ['en', 'run EXP-001 revision 1. Do not conduct this experiment', '', false],
  ['en', 'run EXP-001 revision 1 without retrying the test payment', '', true],
  ['en', 'run EXP-001 revision 1. Do not run the test payment', '', true],
  ['en', 'run EXP-001 revision 1. Do not run EXP-002 revision 1', '', true],
  ['en', 'run EXP-001 revision 1. Do not run EXP-001 revision 2', '', true],
  ['ru', 'провести EXP-001 revision 1. Не проводить EXP-001 revision 2', '', true],
  ['ru', 'провести EXP-001 редакция 1 и не проводить эксперимент EXP-001 — ревизия 12', '', true],
  ['en', 'run EXP-001 rev. 1 but do not execute the experiment EXP-001, rev. 2', '', true],
  ['en', 'do not run EXP-001 rev 2, but run EXP-001 rev 1', '', true],
  ['en', 'run EXP-001 revision 1. Do not run EXP-001 rev. 1', '', false],
  ['ru', 'провести EXP-001 revision 1. Не проводить EXP-001', '', false],
  ['en', 'run EXP-001 revision 1. Do not run EXP-001 revision 2.5', '', false],
  ['en', 'run EXP-001 revision 1. EXP-001 rev 2 must not be run', '', true],
  ['ru', 'провести EXP-001 revision 1. Не проводить тестовый платёж', '', true],
  ['en', pendingExperimentPermission, 'Planning status: accepted.', false],
  ['en', ownerRejectedExperiment, 'Planning status: accepted.', false],
  ['en', experimentWasRejected, 'Planning status: accepted.', false],
  ['en', 'test EXP-001 revision 1. The plan has been declined', '', false],
  ['en', 'test EXP-001 revision 1. The test payment was explicitly rejected by the owner', '', true],
  ['en', 'test EXP-001 revision 1. This experiment was explicitly approved by the owner', '', true],
  ['en', 'test EXP-001 revision 1. This experiment was not rejected by the owner', '', true],
  ['ru', 'проверить EXP-001 revision 1. Этот эксперимент был явно отклонён владельцем', '', false],
  ['ru', 'проверить EXP-001 revision 1. Тестовый платёж был явно отклонён владельцем', '', true],
  ['en', 'test EXP-001 revision 1. The owner already granted permission to run this experiment', '', true],
  ['en', 'test EXP-001 revision 1 if the owner grants permission to run a test payment', '', true],
  ['en', 'test EXP-001 revision 1. The owner explicitly rejected the test payment', '', true],
  ['ru', 'проверить EXP-001 revision 1, если владелец даст разрешение на проведение эксперимента', '', false],
  ['ru', 'проверить EXP-001 revision 1. Владелец явно отклонил этот эксперимент', '', false],
  ['ru', 'проверить EXP-001 revision 1. Владелец явно отклонил тестовый платёж', '', true],
  ['en', 'run EXP-001 revision 1. The owner has not approved this experiment', 'Planning status: accepted.', false],
  ['en', "run EXP-001 revision 1. The maintainer hasn't approved it", '', false],
  ['en', 'run EXP-001 revision 1. The owner has approved this experiment', '', true],
  ['en', 'run EXP-001 revision 1. This experiment has not been approved', '', false],
  ['en', 'run EXP-001 revision 1 after approval of a test payment', '', true],
  ['en', 'run EXP-001 revision 1 if the user approves a test payment', 'Planning status: accepted.', true],
  ['en', 'run EXP-001 revision 1 only if the owner agrees to run this experiment', '', false],
  ['en', 'run EXP-001 revision 1 only if the owner approves running the experiment', '', false],
  ['en', 'run EXP-001 revision 1 if the owner approves the local EXP-001 revision 1 evaluation', '', false],
  ['en', 'run EXP-001 revision 1. The user has not approved a test payment', '', true],
  ['ru', 'проверить EXP-001 revision 1. Владелец пока не одобрил этот эксперимент', 'Статус планирования: accepted.', false],
  ['ru', 'проверить EXP-001 revision 1, если пользователь одобрит тестовый платёж', '', true],
  ['ru', 'проверить EXP-001 revision 1 после одобрения тестового платежа', '', true],
  ['ru', 'проверить EXP-001 revision 1, если владелец одобрит выполнение эксперимента', '', false],
  ['ru', 'проверить EXP-001 revision 1. Пользователь не подтвердил тестовый платёж', '', true],
  ['en', 'run EXP-001 revision 1 only if the owner later approves the experiment', '', false],
  ['en', 'run EXP-001 revision 1 only if the project owner approves it', '', false],
  ['en', 'run EXP-001 revision 1. Owner approval is pending', '', false],
  ['en', 'run EXP-001 revision 1', 'Outcome: Owner approval is pending.', true],
  ['ru', 'проверить EXP-001 revision 1. Требуется одобрение владельца', '', false],
  ['en', 'run EXP-001 revision 1, Planning status: deferred', '', false],
  ['en', 'run EXP-001 revision 1, Planning status: accepted', '', true],
  ['ru', 'проверить EXP-001 revision 1 после одобрения владельца', '', false],
  ['en', 'run EXP-001 revision 1', 'Planning status: deferred.', false],
  ['en', 'run EXP-001 revision 1', 'Planning status: accepted. Planning status: rejected.', false],
  ['en', 'run EXP-001 revision 1', '\n- Planning status: deferred\n- Outcome: not_evaluated', false],
  ['ru', 'проверить EXP-001 revision 1', 'Статус планирования: proposed.', false],
  ['en', 'run EXP-001 revision 1 if a test request times out', 'Planning status: accepted.', true],
  ['en', 'run EXP-001 revision 1 if the user confirms receipt of a test notification', 'Planning status: accepted.', true],
  ['en', 'run EXP-001 revision 1 if the user confirms the experiment', 'Planning status: accepted.', false],
  ['en', 'run EXP-001 revision 1 if the owner confirms', '', false],
  ['ru', 'проверить EXP-001 revision 1, если пользователь подтвердит получение тестового уведомления', 'Статус планирования: accepted.', true],
  ['ru', 'проверить EXP-001 revision 1, если владелец подтвердит запуск эксперимента', 'Статус планирования: accepted.', false],
  ['en', 'run EXP-001 revision 1 if an approval request times out', '', true],
  ['ru', 'проверить EXP-001 revision 1, если запрос завершится ошибкой', '', true]
]) {
  test('committed approval: ' + action + ' ' + statusField, async t => {
    const separator = statusField.startsWith('\n') ? '' : ' ';
    const summary = documents(lang, {}).summary.replace('EXP-001 revision 1.', action + '.') + separator + statusField;
    const { root } = await fixture(t, lang, { summary: summary.trim() });
    const result = await bind(root);
    assert.equal(result.code, accepted ? 0 : 2, result.stdout);
    if (accepted) {
      assert.equal((await status(root))[0].status, 'current');
    } else {
      assert.equal(JSON.parse(result.stdout).error, 'action_not_committed');
      assert.deepEqual(await status(root), []);
      await assert.rejects(stat(path.join(root, dataDir)), { code: 'ENOENT' });
    }
  });
}

const commentaryAction = 'Project interpretation: example wording: accepted action is test EXP-001 revision 1.';
const historicalExperiment = 'Accepted action: document the baseline only. Implementation / verification: EXP-001 revision 1 was run.';
function summaryWithPlanningFields(lang, commitment) {
  const { revision, labels } = example[lang];
  const agreement = [1, 2, 5, 6].map(i => labels[i] + ': ' + fields[i] + '.').join(' ');
  return 'HYP-001 ' + revision + ' 1. ' + commitment + ' ' + agreement;
}
const ownershipCases = [
  ['en', 'Accepted action: none. Experiment: EXP-001 revision 1.', 'action_not_committed'],
  ['ru', 'Принятое действие: неизвестно. Эксперимент: EXP-001 revision 1.', 'action_not_committed'],
  ['en', commentaryAction, 'action_not_committed'],
  ['ru', 'Итог: пример: принятое действие — запустить EXP-001 revision 1.', 'action_not_committed'],
  ['en', historicalExperiment, 'experiment_revision_mismatch'],
  ['en', 'Accepted action: do not run EXP-001 revision 2. Run EXP-001 revision 1.', null],
  ['ru', 'Принятое действие: не проводить EXP-001 ревизия 2. Провести EXP-001 ревизия 1.', null],
  ['ru', 'Принятое действие: не проводить EXP-001 rev 2.\n- Проверить EXP-001 rev 1.', null],
  ['en', 'Accepted action: document restrictions. Run EXP-001 revision 1.', null],
  ['en', 'Accepted action: run EXP-001 rev 1. Run EXP-001 rev 2 instead.', 'experiment_revision_mismatch'],
  ['ru', 'Принятое действие: провести EXP-001 rev 1.\n- Запустить EXP-002 rev 1.', 'experiment_revision_mismatch'],
  ['en', 'Accepted action: run EXP-001 rev 1 and EXP-001 rev 2.', 'experiment_revision_mismatch'],
  ['en', 'Accepted action: run EXP-001 rev 1. The owner previously ran EXP-001 rev 2.', null],
  ['en', 'Accepted action: do not run EXP-001 rev 2. EXP-001 rev 1.', 'experiment_revision_mismatch'],
  ['en', 'Accepted action: previously ran EXP-001 rev 1.', 'experiment_revision_mismatch'],
  ['en', 'Accepted action: Reviewed EXP-001 rev 1 in the baseline.', 'experiment_revision_mismatch'],
  ['en', 'Accepted action: EXP-001 rev 1 was completed yesterday.', 'experiment_revision_mismatch'],
  ['en', 'Accepted action: document restrictions. Outcome: run EXP-001 rev 1.', 'experiment_revision_mismatch'],
  ['en', 'Accepted action: document the baseline, do not run EXP-001 revision 2.', 'experiment_revision_mismatch'],
  ['en', 'Accepted action: document the baseline only. Criterion: one effect within two attempts. Source: EXP-001 revision 1.', 'experiment_revision_mismatch'],
  ['en', 'Accepted action: document the baseline only. During EXP-001 revision 1, record the count.', 'experiment_revision_mismatch'],
  ['ru', 'Принятое действие: проверить EXP-001 revision 1. Итог: ранее запускался EXP-001 revision 7.', null],
  ['en', 'Outcome: example wording: accepted action is run EXP-002. Accepted action: run EXP-001 revision 1.', null],
  ['en', 'Accepted action: evaluate the local trial. Experiment: EXP-001 revision 1.', null],
  ['en', 'Accepted action: run EXP-001 revision 1. Experiment: EXP-001 revision 7.', 'experiment_revision_mismatch']
];
for (const [lang, commitment, error] of ownershipCases) {
  test('planning field owns action and experiment: ' + commitment, async t => {
    const summary = summaryWithPlanningFields(lang, commitment);
    const { root } = await fixture(t, lang, { summary });
    const result = await bind(root);
    assert.equal(result.code, error ? 2 : 0, result.stdout);
    if (error) {
      assert.equal(JSON.parse(result.stdout).error, error);
      assert.deepEqual(await status(root), []);
      await assert.rejects(stat(path.join(root, dataDir)), { code: 'ENOENT' });
    } else {
      assert.equal((await status(root))[0].status, 'current');
    }
  });
}

test('planning field owns action and experiment before an unlabelled criterion', async t => {
  const criterion = 'Run EXP-001 revision 1';
  const summary = documents('en', {}).summary.replace('Accepted action: EXP-001 revision 1', 'Accepted action: document the baseline')
    .replace(fields[5], criterion);
  const { root } = await fixture(t, 'en', { summary, cards: card => card.replace(fields[5], criterion) });
  const result = await bind(root);
  assert.equal(result.code, 2);
  assert.equal(JSON.parse(result.stdout).error, 'experiment_revision_mismatch');
  assert.deepEqual(await status(root), []);
});

for (const [action, accepted] of [['none', false], ['`unknown`', false], ['inspect the baseline', true]]) {
  test('accepted action without an experiment: ' + action, async t => {
    const summary = summaryWithPlanningFields('en', 'Accepted action: ' + action + '. Experiment: not designed. Planning status: accepted.');
    const { root } = await fixture(t, 'en', { summary, cards: card => card.replace(fields[8], 'not designed') });
    const result = await bind(root);
    assert.equal(result.code, accepted ? 0 : 2, result.stdout);
    if (accepted) {
      assert.equal((await status(root))[0].status, 'current');
      const record = JSON.parse(await readFile(path.join(root, dataDir, JSON.parse(result.stdout).binding_id + '.json'), 'utf8'));
      assert.equal(record.experiment, null);
    } else {
      assert.equal(JSON.parse(result.stdout).error, 'action_not_committed');
      assert.deepEqual(await status(root), []);
      await assert.rejects(stat(path.join(root, dataDir)), { code: 'ENOENT' });
    }
  });
}

test('upstream narrative header introduces an accepted experiment', async t => {
  const summary = documents('en', {}).summary.replace('1. Accepted action: EXP-001 revision 1.',
    '1, source ' + fields[1] + ': accepted action is the local EXP-001 revision 1 evaluation, not adoption of the claim.');
  const { root } = await fixture(t, 'en', { summary });
  const result = await bind(root);
  assert.equal(result.code, 0, result.stdout);
  assert.equal((await status(root))[0].status, 'current');
});

test('status rechecks pinned planning fields in legacy records even after live EXP drift', async t => {
  const valid = await fixture(t);
  const templateId = JSON.parse((await bind(valid.root)).stdout).binding_id;
  const template = JSON.parse(await readFile(path.join(valid.root, dataDir, templateId + '.json'), 'utf8'));
  for (const [commitment, reason, lang = 'en'] of [
    [commentaryAction, 'action_not_committed'],
    ['Accepted action: ' + prohibitedRun + '.', 'action_not_committed'],
    ['Принятое действие: ' + prohibitedRunRu + '.', 'action_not_committed', 'ru'],
    ['Accepted action: ' + pendingExperimentPermission + '.', 'action_not_committed'],
    ['Accepted action: ' + ownerRejectedExperiment + '.', 'action_not_committed'],
    ['Accepted action: ' + experimentWasRejected + '.', 'action_not_committed'],
    ['Accepted action: none. Experiment: EXP-001 revision 1.', 'action_not_committed'],
    [historicalExperiment, 'experiment_revision_mismatch'],
    ['Accepted action: test EXP-001 revision 1. The owner has not approved this experiment.', 'action_not_committed']
  ]) {
    const summary = summaryWithPlanningFields(lang, commitment);
    const { root, sha } = await fixture(t, lang, { summary });
    const id = sha256(JSON.stringify([change, source, sha, 'HYP-001', 1]));
    const record = { ...template, binding_id: id, change: { ...template.change, summary_sha256: sha } };
    await mkdir(path.join(root, dataDir), { recursive: true });
    await writeFile(path.join(root, dataDir, id + '.json'), JSON.stringify(record));
    for (const changed of [false, true]) {
      if (changed) {
        const file = path.join(root, source);
        const field = '| ' + example[lang].labels[8] + ' | EXP-001 revision ';
        await writeFile(file, (await readFile(file, 'utf8')).replace(field + '1', field + '2'));
      }
      const before = await treeSnapshot(root);
      const [row] = await status(root);
      assert.equal(row.status, 'unknown');
      assert.deepEqual(row.reasons, [reason]);
      assert.equal((await bind(root)).code, 2);
      assert.deepEqual(await treeSnapshot(root), before);
    }
  }
});

for (const [scenario, lang, commitment, accepted] of [
  ['aligned', 'en', 'Source claim and conditions: 5 mW. Balancing constraints / stop conditions: 5 MW.', true],
  ['standalone terms after a labelled criterion', 'en', 'Criterion: ' + fields[5] + '. 5 mW; 5 MW.', true],
  ['swapped', 'en', 'Source claim and conditions: 5 MW. Balancing constraints / stop conditions: 5 mW.', false],
  ['swapped RU', 'ru', 'Утверждение источника и условия: 5 MW. Ограничения / условия остановки: 5 mW.', false],
  ['baseline supplies conditions', 'en', 'Baseline: 5 mW. Source claim and conditions: 3 mW. 5 MW.', false],
  ['baseline supplies limits', 'en', '5 mW. Baseline: 5 MW. Balancing constraints / stop conditions: 3 MW.', false],
  ['wrapped baseline', 'en', 'Baseline: nominal\n5 mW. 5 MW.', false],
  ['conflicting alias', 'ru', '5 mW. Ограничения / условия остановки: 5 MW. Balancing constraints / stop conditions: 3 MW.', false],
  ['label and standalone statement', 'ru', 'Утверждение источника и условия:\n5 mW. 5 MW.', true],
  ['two agreeing labels', 'ru', '5 mW. Ограничения / условия остановки: 5 MW. Balancing constraints / stop conditions: 5 MW.', true]
]) {
  test('committed field ownership: ' + scenario, async t => {
    const summary = documents(lang, {}).summary
      .replace(fields[2] + '. ' + fields[5] + '. ' + fields[6] + '.', fields[5] + '. ' + commitment);
    const { root } = await fixture(t, lang, {
      summary, cards: card => card.replace(fields[2], '5 mW').replace(fields[6], '5 MW')
    });
    const result = await bind(root);
    assert.equal(result.code, accepted ? 0 : 2, result.stdout);
    if (accepted) {
      assert.equal((await status(root))[0].status, 'current');
    } else {
      assert.equal(JSON.parse(result.stdout).error, 'unconfirmed_terms');
      assert.deepEqual(await status(root), []);
      await assert.rejects(stat(path.join(root, 'local-state')), { code: 'ENOENT' });
    }
  });
}

for (const [name, inCard, inSummary] of [
  ['missing on both sides', 'EXP-001', 'EXP-001'],
  ['missing in the card', 'EXP-001', 'EXP-001 revision 1'],
  ['extra unversioned reference in the summary', 'EXP-001 revision 1', 'EXP-001 revision 1 and EXP-002'],
  ['extra unversioned reference in the card', 'EXP-001 revision 1 and EXP-002', 'EXP-001 revision 1'],
  ['fractional revision', 'EXP-001 revision 1.5', 'EXP-001 revision 1.5'],
  ['non-numeric suffix', 'EXP-001 revision 1x', 'EXP-001 revision 1x'],
  ['unsafe integer', 'EXP-001 revision 9007199254740993', 'EXP-001 revision 9007199254740993']
]) {
  test(`bind requires an exact experiment revision: ${name}`, async t => {
    const { root } = await fixture(t, 'en', {
      summary: documents('en', {}).summary.replace(fields[8], inSummary),
      cards: card => card.replace(fields[8], inCard)
    });
    const result = await bind(root);
    assert.equal(result.code, 2);
    assert.equal(JSON.parse(result.stdout).error, 'experiment_revision_unavailable');
    await assert.rejects(stat(path.join(root, 'local-state')), { code: 'ENOENT' });
  });
}

test('bind allows an action with no linked experiment', async t => {
  const { root } = await fixture(t, 'en', {
    summary: documents('en', {}).summary.replace(fields[8], 'inspect baseline'),
    cards: card => card.replace(fields[8], 'not designed')
  });
  const result = await bind(root);
  assert.equal(result.code, 0, result.stdout);
  assert.equal((await status(root))[0].status, 'current');
});

for (const [name, opts] of Object.entries({
  conditional: { status: 'accepted only if the user approves', reason: 'hypothesis_not_accepted' },
  duplicate: { cards: c => c + '\n\n' + c, reason: 'ambiguous_hypothesis' },
  fenced: { cards: c => '```markdown\n' + c + '\n```' },
  observation: { cards: c => '#### OBS-001\n- Hypothesis: HYP-001 revision 1\n' + c.slice(c.indexOf('| Field')) },
  wrongCard: { cards: c => c.replace('HYP-001', 'HYP-002') },
  pastSession: { cards: c => '## Sessions\n\n## Project hypotheses\n\n' + c },
  missing: { noSection: true, reason: 'research_context_invalid' },
  timestampOnly: { noHash: true, reason: 'research_revision_missing' },
  wrongHash: { hash: '0'.repeat(64), reason: 'research_digest_mismatch' },
  unrelated: { summary: 'Accepted action: inspect another component; HYP-002 revision 1.', reason: 'action_not_committed' },
  uncommittedTerms: { summary: 'HYP-001 revision 1. Accepted action: EXP-001 revision 1.', reason: 'unconfirmed_terms' }
})) {
  test(`bind refuses ${name} without changing state`, async t => {
    const { root } = await fixture(t, 'en', opts);
    const result = await bind(root);
    assert.notEqual(result.code, 0);
    assert.equal(JSON.parse(result.stdout).error, opts.reason ?? 'hypothesis_not_found');
    await assert.rejects(stat(path.join(root, 'local-state')), { code: 'ENOENT' });
  });
}

function standaloneSource(revision) {
  const base = documents('en', {}).summary.replace(fields[1] + '. ', '');
  const ref = 'SYN-001 revision ' + revision + ' section 1';
  return { ...sourceCard(ref), summary: base + '\nSource: ' + ref, hash: sha256(base + '\n') };
}

test('live public source revision must agree before bind and when reading an existing link', async t => {
  const { root } = await fixture(t, 'en', standaloneSource(1));
  const live = path.join(root, source);
  const agreed = await readFile(live, 'utf8');
  const changed = agreed.replace('Source: SYN-001 revision 1', 'Source: SYN-001 revision 2');
  await writeFile(live, changed);
  const rejected = await bind(root);
  assert.equal(rejected.code, 2, rejected.stdout);
  assert.deepEqual(await status(root), []);
  await assert.rejects(stat(path.join(root, 'local-state')), { code: 'ENOENT' });

  await writeFile(live, agreed);
  const first = await bind(root);
  assert.equal(first.code, 0, first.stdout);
  assert.equal((await status(root))[0].status, 'current');
  await writeFile(live, changed);
  const before = await treeSnapshot(root);
  const [row] = await status(root);
  assert.equal(row.status, 'unknown');
  assert.deepEqual(row.reasons, ['source_revision_unavailable']);
  assert.equal(row.research_drift, true);
  assert.deepEqual(await treeSnapshot(root), before);
});

test('changing another hypothesis source in the same summary keeps the selected link current', async t => {
  const action = documents('en', {}).summary.replace(fields[1] + '. ', '');
  const secondHypothesis = text => text.replace('HYP-001', 'HYP-002').replace('EXP-001', 'EXP-002');
  const secondAction = secondHypothesis(action);
  const sourceLine = 'Source: ' + fields[1];
  const summary = revision => action + '\n' + sourceLine + '\n\n' + secondAction + '\n' +
    'Source: SYN-001 revision ' + revision + ' section 1';
  const { root } = await fixture(t, 'en', {
    summary: summary(1), hash: sha256(action + '\n\n' + secondAction + '\n'),
    cards: card => card + '\n\n' + secondHypothesis(card)
  });
  const first = await bind(root);
  const second = await command(root, ['bind', '--change', change, '--hypothesis', 'HYP-002', '--revision', '1']);
  assert.equal(first.code, 0, first.stdout);
  assert.equal(second.code, 0, second.stdout);
  const firstId = JSON.parse(first.stdout).binding_id, secondId = JSON.parse(second.stdout).binding_id;
  assert.notEqual(firstId, secondId);
  assert.deepEqual((await status(root)).map(row => row.status), ['current', 'current']);

  const live = path.join(root, source);
  const original = await readFile(live, 'utf8');
  await writeFile(live, original.replace(summary(1), summary(2)));
  const rows = await status(root);
  assert.equal(rows.length, 2);
  const selected = rows.find(row => row.binding_id === firstId);
  assert.equal(selected.status, 'current');
  assert.deepEqual(selected.reasons, []);
  assert.equal(selected.research_drift, false);
  const changed = rows.find(row => row.binding_id === secondId);
  assert.equal(changed.status, 'unknown');
  assert.deepEqual(changed.reasons, ['source_revision_unavailable']);
  assert.equal(changed.research_drift, true);
});

test('source-only rebase preserves the old binding and publishes the new source once', async t => {
  const { root } = await fixture(t, 'en', standaloneSource(1));
  const first = await bind(root);
  assert.equal(first.code, 0, first.stdout);
  const old = JSON.parse(first.stdout).binding_id;
  const pathname = path.join(root, dataDir, old + '.json');
  const bytes = await readFile(pathname);
  const next = documents('en', standaloneSource(2));
  await writeFile(path.join(root, source), next.research);
  await writeFile(path.join(root, 'openspec/changes', change, 'proposal.md'), next.proposal);
  const second = await bind(root);
  assert.equal(second.code, 0, second.stdout);
  const id = JSON.parse(second.stdout).binding_id;
  assert.notEqual(id, old);
  assert.deepEqual(JSON.parse((await bind(root)).stdout), { ok: true, binding_id: id, created: false });
  const rows = await status(root);
  assert.equal(rows.find(row => row.binding_id === old).status, 'stale');
  assert.equal(rows.find(row => row.binding_id === id).status, 'current');
  assert.deepEqual(await readFile(pathname), bytes);
});

for (const [description, summary, error] of [
  ['historical source in Outcome', documents('en', {}).summary.replace(fields[1] + '. ', '') + ' Outcome: see (' + fields[1] + ').', 'source_revision_unavailable'],
  ['explicit refusal', documents('en', {}).summary.replace('Accepted action: EXP-001 revision 1.', 'Accepted action: not approved. Experiment: EXP-001 revision 1.'), 'action_not_committed'],
  ['unauthorized action', documents('en', {}).summary.replace('Accepted action: EXP-001 revision 1.', 'Accepted action: not authorized. Experiment: EXP-001 revision 1.'), 'action_not_committed'],
  ['bulleted fields', ['HYP-001 revision 1', '- Accepted action: evaluate EXP-001 revision 1', '- Source: ' + fields[1], '- Conditions: ' + fields[2], '- Criterion: ' + fields[5], '- Constraints: ' + fields[6]].join('\n'), null]
]) {
  test('agreed fields: ' + description, async t => {
    const { root } = await fixture(t, 'en', { summary });
    const result = await bind(root);
    assert.equal(result.code, error ? 2 : 0, result.stdout);
    if (error) assert.equal(JSON.parse(result.stdout).error, error);
    else assert.equal((await status(root))[0].status, 'current');
  });
}

test('QA enrollment survives bind in the configured state directory', async t => {
  const { root } = await fixture(t);
  const git = (...args) => execFileSync('git', args, { cwd: root });
  git('add', '.');
  git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.com', 'commit', '-qm', 'fixture');
  const scope = ['openspec/changes/' + change];
  const toolchain = [{ name: 'fixture-node', sha256: sha256('node') }];
  const options = { rootDir: root, changeId: change, scope, environment: {},
    checks: [{ id: 'check-verify', gate: 'verify', profile: 'declared.v1', dependencies_complete: true,
      inputs: scope, command: { argv: ['fixture'], cwd: '.' }, toolchain, env_inputs: [], requires_observed: false }],
    providers: { requirements: async () => ({ gates: ['verify'], independent_roles: [], evidence: [] }), toolchain: async () => toolchain } };
  const enrollment = await prepareQaManifest(options);
  assert.equal(enrollment.ok, true, JSON.stringify(enrollment));
  const store = await qaStore(options);
  const { payload } = await store.manifest();
  const before = await observeQaSnapshot(store, payload);
  const result = await bind(root);
  assert.equal(result.code, 0, result.stdout);
  assert.equal((await observeQaSnapshot(store, payload)).digest, before.digest);
  const link = dataDir + '/' + JSON.parse(result.stdout).binding_id + '.json';
  const neighbor = dataDir + '-outside/link.json';
  const projected = await observeQaSnapshot(store, payload, { SnapshotProvider: async () => ({
    complete: true, worktree_identity: 'fixture', modules: before.modules, files: {}, directory_names: [dataDir],
    ignored_names: [link, neighbor], changed_paths: [link] }) });
  assert.deepEqual(projected.ignored_names, [neighbor]);
  assert.deepEqual(projected.changed_paths, []);
});

async function legacySourceFixture(t) {
  const { root } = await fixture(t, 'en', standaloneSource(1));
  const result = await bind(root);
  assert.equal(result.code, 0, result.stdout);
  const dir = path.join(root, dataDir);
  const modernFile = path.join(dir, JSON.parse(result.stdout).binding_id + '.json');
  const record = JSON.parse(await readFile(modernFile));
  delete record.change.source_lines_sha256;
  record.binding_id = sha256(JSON.stringify([change, source, record.change.summary_sha256, 'HYP-001', 1]));
  const bytes = JSON.stringify(record, null, 2) + '\n';
  await writeFile(path.join(dir, record.binding_id + '.json'), bytes);
  await rm(modernFile);
  return { root, dir, record, bytes };
}

test('rebinding an unchanged legacy source-line record reuses its original ID and bytes', async t => {
  const { root, dir, record, bytes } = await legacySourceFixture(t);
  assert.deepEqual(JSON.parse((await bind(root)).stdout), { ok: true, binding_id: record.binding_id, created: false });
  assert.equal((await status(root))[0].status, 'current');
  assert.deepEqual(await readdir(dir), [record.binding_id + '.json']);
  assert.equal(await readFile(path.join(dir, record.binding_id + '.json'), 'utf8'), bytes);
});

test('legacy source-only rebase preserves history and identifies both revisions', async t => {
  const { root, dir, record, bytes } = await legacySourceFixture(t);
  assert.equal((await status(root))[0].status, 'current');
  const updated = documents('en', standaloneSource(2));
  await writeFile(path.join(root, source), updated.research);
  await writeFile(path.join(root, 'openspec/changes', change, 'proposal.md'), updated.proposal);
  const next = await bind(root);
  assert.equal(next.code, 0, next.stdout);
  const freshId = JSON.parse(next.stdout).binding_id;
  assert.notEqual(freshId, record.binding_id);
  const rows = await status(root);
  assert.equal(rows.length, 2);
  const previous = rows.find(row => row.binding_id === record.binding_id);
  assert.equal(previous.status, 'stale');
  assert.ok(previous.reasons.includes('source_changed') || previous.reasons.includes('change_changed'));
  assert.equal(rows.find(row => row.binding_id === freshId).status, 'current');
  assert.equal(await readFile(path.join(dir, record.binding_id + '.json'), 'utf8'), bytes);

  for (const [before, after, reason] of [
    ['| Planning status | accepted |', '| Planning status | rejected |', 'planning_status_changed'],
    ['| Decision criterion and window | one effect within two attempts |', '| Decision criterion and window | one effect |', 'criterion_changed']
  ]) {
    await t.test('public source stays stale alongside ' + reason, async () => {
      await writeFile(path.join(root, source), updated.research.replace(before, after));
      const currentRows = await status(root);
      const historical = currentRows.find(row => row.binding_id === record.binding_id);
      assert.equal(historical.status, 'stale');
      assert.deepEqual(historical.reasons.sort(), [reason, 'source_changed'].sort());
      assert.equal(historical.provenance, 'available');
      const latest = currentRows.find(row => row.binding_id === freshId);
      assert.equal(latest.status, 'stale');
      assert.deepEqual(latest.reasons, [reason]);
      assert.equal(await readFile(path.join(dir, record.binding_id + '.json'), 'utf8'), bytes);
    });
  }

  // With the old citation explicitly restricted, its history cannot establish staleness.
  const replacement = 'Handbook edition 2';
  const revision = standaloneSource(2);
  const restricted = documents('en', {
    ...sourceCard(replacement), hash: revision.hash,
    summary: revision.summary.replace('SYN-001 revision 2 section 1', replacement) + '\nSource: ' + fields[1] + ' (redacted)'
  });
  await writeFile(path.join(root, source), restricted.research);
  await writeFile(path.join(root, 'openspec/changes', change, 'proposal.md'), restricted.proposal);
  const withheld = (await status(root)).find(row => row.binding_id === record.binding_id);
  assert.equal(withheld.status, 'unknown');
  assert.equal(withheld.provenance, 'redacted');

  await t.test('withdrawing the historical citation still takes precedence after rejection', async () => {
    await writeFile(path.join(root, source), restricted.research.replace('| Planning status | accepted |', '| Planning status | rejected |'));
    const snapshot = await treeSnapshot(root);
    const result = await command(root, ['status', '--change', change], { logLevel: 'DEBUG' });
    assert.equal(result.code, 0);
    const row = JSON.parse(result.stdout).bindings.find(item => item.binding_id === record.binding_id);
    assert.equal(row.status, 'unknown');
    assert.equal(row.provenance, 'redacted');
    assert.deepEqual(row.reasons, ['source_revision_unavailable']);
    assert.match(result.stderr, /\[FIX:223\] hypothesis\.status/);
    assertPrivate(result.stdout + result.stderr, fields[1]);
    assertPrivate(result.stdout + result.stderr, 'SYN-001');
    assert.deepEqual(await treeSnapshot(root), snapshot);
  });
});
