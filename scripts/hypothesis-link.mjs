import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { link, lstat, mkdir, open, readdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { normalizeChangeId } from './active-change-resolver.mjs';
import { hypothesisStoragePaths, overlaps } from './hypothesis-storage-paths.mjs';
import { parseStrictJson } from './json-strict.mjs';
import { createMarkdownCodeMask, findExactMarkdownH2Sections } from './markdown-structural-markers.mjs';
import { digest, readProviderFile, safeProviderPath } from './provider-files.mjs';
import { runGuardGit } from './git-guard-command.mjs';
import { ACTIVE_SUMMARY_END, ACTIVE_SUMMARY_START, digestUltraResearchActiveSummary, resolveUltraResearchSource } from './ultra-research-resolver.mjs';

const run = promisify(execFile);
const utf8 = new TextDecoder('utf-8', { fatal: true });
const aliases = {
  scope: ['project scope', 'область проекта', 'область применения'],
  source: ['source', 'источник'],
  conditions: ['source claim and conditions', 'утверждение источника и условия', 'тезис источника и условия'],
  claim: ['hypothesis', 'гипотеза'],
  baseline: ['baseline', 'базовый уровень', 'исходный уровень'],
  criterion: ['decision criterion and window', 'критерий решения и окно', 'критерий и окно'],
  limits: ['balancing constraints / stop conditions', 'ограничения / условия остановки', 'балансирующие ограничения / условия остановки'],
  status: ['planning status', 'статус планирования'],
  experiment: ['experiment', 'эксперимент']
};
const fieldNames = new Map(Object.entries(aliases).flatMap(([key, labels]) => labels.map(label => [label, key])));
for (const key of ['supersedes', 'заменяет']) fieldNames.set(key, 'supersedes');
for (const key of ['superseded by', 'заменена на']) fieldNames.set(key, 'successor');
class BindingError extends Error {}
function refuse(code) { throw new BindingError(code); }

function parseArgs(argv) {
  const [action, ...args] = argv;
  if (action !== 'bind' && action !== 'status') refuse('invalid_arguments');
  const values = new Map();
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (values.has(key)) refuse('invalid_arguments');
    if (key === '--json') values.set(key, true);
    else {
      if (!['--change', '--hypothesis', '--revision'].includes(key)) refuse('invalid_arguments');
      const value = args[++i];
      if (!value || value.startsWith('--')) refuse('invalid_arguments');
      values.set(key, value);
    }
  }
  const id = values.get('--change'), hyp = values.get('--hypothesis'), rev = values.get('--revision');
  if (!normalizeChangeId(id).ok || id !== id.trim() || ['.', 'archive'].includes(id.toLowerCase())) refuse('invalid_arguments');
  if (action === 'status') {
    if (hyp || rev) refuse('invalid_arguments');
    return { action, id };
  }
  if (!/^HYP-[0-9]{1,16}$/.test(hyp) || !/^[1-9][0-9]*$/.test(rev) || !Number.isSafeInteger(Number(rev))) refuse('invalid_arguments');
  return { action, id, hyp, rev: Number(rev) };
}

async function readText(root, relative, missing) {
  const bytes = await readProviderFile(root, relative);
  if (!bytes) refuse(missing);
  return utf8.decode(bytes);
}

function snapshot(proposal) {
  const sections = findExactMarkdownH2Sections(proposal.replace(/<!--[\s\S]*?-->/g, ''), 'Research Context');
  if (sections.length !== 1) refuse('research_context_invalid');
  const lines = [...sections[0]];
  while (lines.length && !lines[0].trim()) lines.shift();
  const meta = /^(?:Source|Reference):\s+(?:\x60([^\x60]+)\x60|([^\s]+))\s+\(Active Summary,\s*Updated:\s*([^,\n]+),\s*SHA256:\s*([a-f0-9]{64})\)\s*$/.exec(lines.shift() ?? '');
  if (!meta) refuse('research_revision_missing');
  while (lines.length && !lines[0].trim()) lines.shift();
  const summary = lines.join('\n');
  if (digestUltraResearchActiveSummary(summary).sha256 !== meta[4]) refuse('research_digest_mismatch');
  return { researchPath: meta[1] ?? meta[2], sha: meta[4], updated: meta[3].trim(), summary };
}

function realLines(content) {
  const lines = content.replace(/\r\n?/g, '\n').split('\n');
  const code = createMarkdownCodeMask(lines);
  return lines.map((line, i) => code[i] ? '' : line);
}

function liveSummary(research) {
  const lines = research.replace(/\r\n?/g, '\n').split('\n');
  const code = createMarkdownCodeMask(lines);
  const positions = marker => lines.flatMap((l, i) => !code[i] && l.trim() === marker ? [i] : []);
  const starts = positions(ACTIVE_SUMMARY_START), ends = positions(ACTIVE_SUMMARY_END);
  if (starts.length !== 1 || ends.length !== 1 || starts[0] >= ends[0]) refuse('active_summary_invalid');
  const updated = lines.slice(0, starts[0]).flatMap((l, i) => !code[i] && l.startsWith('Updated:') ? [l.slice(8).trim()] : []);
  if (updated.length !== 1 || !updated[0]) refuse('active_summary_invalid');
  const summary = lines.slice(starts[0] + 1, ends[0]).join('\n');
  const sha = digestUltraResearchActiveSummary(summary).sha256;
  return { sha, summary, updated: updated[0], body: lines.slice(ends[0] + 1).join('\n') };
}

function cardsForHypothesis(research, hyp) {
  const lines = realLines(research.replace(/<!--[\s\S]*?-->/g, ''));
  const cards = [];
  let inSection = false, fields = null;
  for (const line of lines) {
    if (/^## (?:Sessions|Сессии|Archived Summaries|Архив сводок)\s*$/iu.test(line)) break;
    if (/^#{1,2}\s/.test(line)) {
      inSection = /^## (?:Project hypotheses|Гипотезы проекта|Проектные гипотезы)\s*$/iu.test(line);
      fields = null;
    } else if (/^###\s/.test(line)) {
      const heading = /^### (HYP-[0-9]+)\s*[,—–-]\s*(?:revision|ревизия|ревизии|редакция|версия)\s+([1-9][0-9]*)(?=\s*[:—–-]|\s*$)/iu.exec(line);
      fields = null;
      if (inSection && heading?.[1] === hyp) {
        fields = {};
        cards.push({ revision: Number(heading[2]), fields });
      }
    } else if (/^#{4,6}\s/.test(line)) {
      fields = null; // OBS and other subheadings do not own the card's table.
    } else if (fields) {
      const row = /^\|\s*([^|]+?)\s*\|\s*((?:\\\||[^|])+?)\s*\|\s*$/.exec(line);
      if (!row) continue;
      const key = fieldNames.get(row[1].toLowerCase());
      if (!key) continue;
      if (Object.hasOwn(fields, key)) { fields[key] = null; continue; }
      fields[key] = row[2].replace(/\\\|/g, '|').trim();
    }
  }
  return cards;
}

function selectedCard(cards, revision) {
  const matches = cards.filter(card => card.revision === revision);
  if (matches.length !== 1) refuse(matches.length ? 'ambiguous_hypothesis' : 'hypothesis_not_found');
  const card = matches[0].fields;
  if (Object.values(card).includes(null)) refuse('ambiguous_field');
  if (Object.keys(aliases).some(k => !card[k] || /^<.*>$/u.test(card[k]))) refuse('missing_card_field');
  return card;
}

const comparable = text => text.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
const optionalReferenceRevision = /(?:\s*[,—–-]?\s*(?:revision|rev\.?|ревизия|редакция|версия)\s+([1-9][0-9]*)(?![\p{L}\p{N}\p{M}_-]|[.,]\p{N}))?/.source;
const referenceMention = new RegExp(/(?:^|[^A-Z0-9-])((?:HYP|EXP)-[0-9]+)/.source + optionalReferenceRevision, 'giu');
function references(text, prefix) {
  const found = [];
  for (const match of text.matchAll(referenceMention)) {
    const id = match[1].toUpperCase();
    if (!id.startsWith(prefix + '-')) continue;
    const revision = Number(match[2]);
    if (Number.isSafeInteger(revision)) found.push({ id, revision });
    else if (prefix === 'EXP') refuse('experiment_revision_unavailable');
  }
  return found;
}

function hypothesisBlocks(summary, id, revision) {
  const blocks = realLines(summary.replace(/<!--[\s\S]*?-->/g, '')).join('\n').split(/\n\s*\n/);
  return blocks.filter(block => references(block, 'HYP').some(r => r.id === id && r.revision === revision));
}

const statementStart = /(?:^|[.;!?]\s+|\n[ \t]*(?:[-*]\s+)?)/.source;
const normalizedLabel = label => label.toLowerCase().replace(/[ \t]*\/[ \t]*/g, '/');
const summaryFields = new Map([...fieldNames, ['criterion', 'criterion'], ['критерий', 'criterion'],
  ['conditions', 'conditions'], ['условия', 'conditions'], ['stop conditions', 'limits'],
  ['условия остановки', 'limits'], ['constraints', 'limits'], ['ограничения', 'limits'],
  ['accepted action', 'action'], ['принятое действие', 'action']].map(([label, key]) => [normalizedLabel(label), key]));
// These upstream fields contain commentary or observations, never agreed terms.
for (const label of ['project interpretation', 'интерпретация проекта', 'интерпретация для проекта', 'проектная интерпретация',
  'plan/task references', 'ссылки на план/задачи', 'ссылки на план и задачи',
  'implementation / verification', 'реализация / проверка', 'реализация / верификация',
  'outcome', 'результат', 'исход', 'итог', 'decision and limits', 'решение и ограничения']) {
  summaryFields.set(normalizedLabel(label), 'commentary');
}
const actionLabel = /accepted action|принятое действие/.source;
const fieldLabels = [...summaryFields.keys()].map(label => label.replaceAll('/', '[ \\t]*/[ \\t]*')).join('|');
const summaryLabel = new RegExp('(' + statementStart + '|,[ \\t]+|:[ \\t]+|[ \\t]+[-—][ \\t]+)(?:('
  + fieldLabels + ')[ \\t]*:[ \\t]*|(' + actionLabel + ')(?:\\s+is\\s+|\\s+—\\s+))', 'giu');
// Upstream also writes "HYP-001 revision 1, source ...: accepted action is ...".
const narrativeHeader = /^\s*(?:>\s*)?HYP-[0-9]+\s+(?:rev(?:ision)?\.?|ревизия|редакция|версия)\s+[1-9][0-9]*(?:,\s*(?:source|источник)\s+[^:\n]+)?$/iu;
function committedTermPattern(term, boundary) {
  // Match the whole field while preserving punctuation inside criteria and constraints.
  const literal = term.normalize('NFC').trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  const end = /[.!?]$/.test(term.trim()) ? '(?=$|\\s|[.;!?])' : '(?=$|[.;!?](?:\\s|$)|\\n)';
  return new RegExp(boundary + literal + end, 'u');
}

function requireAvailableCriterion(criterion) {
  if (/^(?:unknown|redacted|unavailable|not specified|tbd|n\/a|неизвест(?:но|ен)?|не указан|скрыт)[.!]?$/iu.test(criterion)) {
    refuse('criterion_unavailable');
  }
}

function summaryFieldValues(block) {
  const parts = [];
  let key = null, start = 0, fieldStart = 0;
  for (const label of block.matchAll(summaryLabel)) {
    const next = summaryFields.get(normalizedLabel(label[2] ?? label[3]));
    if (label[1].startsWith(':') || /^[ \t]+[-—][ \t]+$/u.test(label[1])) {
      if (next !== 'action' || key !== null || !narrativeHeader.test(block.slice(0, label.index))) continue;
    }
    if (label[3] && key === 'commentary') continue;
    // A comma introducing the next named field is a separator, not part of the value.
    const end = /^[,\n]/u.test(label[1]) ? label.index : label.index + label[1].length;
    parts.push({ key, text: block.slice(start, end), original: block.slice(fieldStart, end) });
    fieldStart = end;
    key = next;
    start = label.index + label[0].length;
  }
  parts.push({ key, text: block.slice(start), original: block.slice(fieldStart) });
  return parts;
}

function confirmsField(parts, key, card) {
  const term = card[key];
  const labelled = parts.filter(part => part.key === key);
  if (labelled.length) {
    const pattern = committedTermPattern(term, '^');
    return labelled.every(part => pattern.test(part.text.trim().replace(/\n(?![ \t]*[-*]\s)/gu, ' ')));
  }
  const standalone = committedTermPattern(term, statementStart);
  return parts.some(part => {
    if (part.key === 'commentary') return false;
    const text = part.text.trimStart().replace(/\n(?![ \t]*[-*]\s)/gu, ' ');
    if (!part.key) return standalone.test(text);
    // Consume the other field's value, including punctuation inside it.
    // A soft line break or semicolon alone need not end an unknown value.
    const owned = card[part.key] && committedTermPattern(card[part.key], '^').exec(text);
    if (owned) return standalone.test(text.slice(owned[0].length).trimStart());
    const end = /[.!?]\s+|\n[ \t]*[-*]\s+/u.exec(text);
    return end && standalone.test(text.slice(end.index + end[0].length).trimStart());
  });
}

// An omitted object refers back to the action. An explicit object distinguishes
// permission to run the experiment from an approval event in the system under test.
const englishPlanningObject = /^(?:(?:it|this|that)?\s*(?:$|[.,;:!?])|(?:(?:the|this|that|their|our|a|an|local|planned|proposed)\s+)*(?:experiment|action|plan|proposal|permission|approval|consent|decision|start|launch|execution|EXP-\d+)\b|that\s+(?:the\s+)?(?:action|experiment|plan|we|it)\s+(?:can|may|should)\s+(?:run|start|proceed)\b)/iu;
const russianPlanningObject = /^(?:(?:это|его|её)?\s*(?:$|[.,;:!?])|(?:(?:этот|это|эту|этого|предложенный|предложенное|предложенного|локальный)\s+)*(?:эксперимент(?:а)?|действие|действия|план|решение|разрешение|одобрение|согласие|запуск|проведение|EXP-\d+)(?![\p{L}\p{N}_])|что\s+(?:можно|разрешено)\s+(?:начать|запустить|провести))/iu;
const englishActor = /\b(?:(?:the|a|its|project|product|repository|change)\s+)*(?:owner|user|maintainer)\s+/.source;
const russianActor = /(?:владелец|пользователь|ответственный)\s+/.source;
// Grants with an outstanding condition and explicit refusals both need an object.
// A refusal of a test payment, for example, does not withdraw consent to run the test.
const englishRefusal = englishActor + /(?:(?:has|had|explicitly|formally|already)\s+)*(?:reject(?:s|ed)?|decline[sd]?)\b/.source;
const russianRefusal = russianActor + /(?:(?:явно|уже|официально)\s+)*(?:отклонил[аи]?|отклоняет)(?![\p{L}\p{N}_])/.source;
const scopedApprovalClauses = [
  {
    clause: new RegExp('(?:' + /\b(?:if|when|once|unless|until|after)\s+/.source + englishActor
      + /(?:(?:later|explicitly|has|also|first|still|formally|not|yet)\s+)*/.source + '|' + englishActor
      + /(?:(?:has|had|does|did|will|would|can)(?:\s+(?:still\s+)?not|n['’]t)|has\s+yet\s+to|never)\s+(?:yet\s+)?/.source + ')'
      + /(?:approve[sd]?|agree[sd]?|consent(?:s|ed)?|sign(?:s|ed)?\s+off|confirm(?:s|ed)?|grant(?:s|ed)?\s+permission)\b/.source
      + '|' + englishRefusal, 'giu'),
    prefix: /^(?:(?:to|on|for)\s+)?(?:(?:run(?:ning)?|perform(?:ing)?|conduct(?:ing)?|launch(?:ing)?|start(?:ing)?|execut(?:e|ing))\s+)?/iu,
    planningObject: englishPlanningObject
  },
  {
    clause: new RegExp('(?:' + /(?:если|когда|пока)\s+/.source + russianActor
      + /(?:(?:позже|затем|явно|сначала|не)\s+)*/.source + '|' + russianActor
      + /(?:(?:пока|ещё|еще|явно)\s+)*не\s+/.source + ')'
      + /(?:одобри(?:т|л[аи]?)|одобря(?:ет|л[аи]?)|согласует|согласовал[аи]?|подтверди(?:т|л[аи]?)|(?:даст|дал[аи]?)\s+(?:согласие|разрешение))(?![\p{L}\p{N}_])/.source
      + '|' + russianRefusal, 'giu'),
    prefix: /^(?:на\s+)?(?:(?:выполнение|проведение|выполнить|провести)\s+)?/iu,
    planningObject: russianPlanningObject
  },
  {
    clause: /\b(?:pending|awaiting|requires?|subject to|only with|after|upon|until)\s+(?:(?:the|an?|owner['’]s|user['’]s|owner|user|maintainer|their|explicit|prior|final)\s+)*(?:approval|consent|sign-off)\b/giu,
    prefix: /^(?:(?:by|from)\s+(?:the\s+)?(?:owner|user|maintainer)\s*)?(?:(?:of|for|to|on)\s+)?/iu,
    planningObject: englishPlanningObject
  },
  {
    clause: /(?:после|при условии|при наличии|в ожидании|ожидает|ожидается|требуется)\s+(?:(?:явного|явное|предварительного|предварительное)\s+)?(?:одобрени[яе]|согласовани[яе]|согласи[яе]|разрешени[яе])(?![\p{L}\p{N}_])/giu,
    prefix: /^(?:(?:владельца|пользователя|ответственного)\s*)?(?:на\s+)?/iu,
    planningObject: russianPlanningObject
  }
];
const approvalClauses = [
  // In passive decisions the planning target is the subject. Match the whole
  // subject so a rejected payment or another event in the experiment stays valid.
  /(?:^|[.;:!?\n]\s*|\b(?:and|but)\s+)(?:(?:this|that|the|our|proposed|planned|local)\s+)*(?:experiment|action|plan|proposal|EXP-\d+)(?:\s+(?:revision|rev\.?)\s+\d+)?\s+(?:is|was|(?:has|had)\s+been)\s+(?:(?:explicitly|formally|already)\s+)*(?:rejected|declined|denied)\b/iu,
  /(?:^|[.;:!?\n]\s*|(?<!\p{L})(?:но|и)\s+)(?:(?:этот|это|предложенный|предложенное|локальный)\s+)*(?:эксперимент|действие|план|EXP-\d+)\s+(?:(?:был[оа]?|явно|официально|уже)\s+)*отклон[её]н[ао]?(?!\p{L})/iu,
  /\b(?:if|when|once|unless|until|after)\s+(?:(?:it is|explicitly|formally)\s+)*approved\b|\b(?:owner|user) approval (?:is |remains )?pending\b/iu,
  /\b(?:experiment|action|plan|EXP-\d+|it)\s+(?:(?:has|had)\s+not\s+(?:yet\s+)?been|(?:is|was)\s+not)\s+(?:approved|authorized)\b/iu,
  /(?:эксперимент|план|действие|EXP-\d+)\s+(?:(?:пока|ещё|еще)\s+)?не\s+(?:одобрен[оа]?|согласован[оа]?)(?!\p{L})/iu
];

function awaitsApproval(text) {
  if (approvalClauses.some(pattern => pattern.test(text))) return true;
  for (const { clause, prefix, planningObject } of scopedApprovalClauses) {
    for (const match of text.matchAll(clause)) {
      const object = text.slice(match.index + match[0].length).trimStart().replace(prefix, '');
      if (planningObject.test(object)) return true;
    }
  }
  return false;
}

function firstFieldStatement(text) {
  return text.trim().split(/(?<!\brev)[.!?](?=\s|$)|\n[ \t]*[-*]\s+/iu, 1)[0].trim();
}

function hasAcceptedAction(text) {
  const statement = firstFieldStatement(text).replace(/^(\x60|\*\*|__|\*|_)(.+)\1$/u, '$2').trim();
  const absent = /^(?:none|no (?:accepted )?action|unknown|unavailable|not (?:accepted|approved|authorized|authorised|specified|designed)|rejected|declined|denied|tbd|n\/a|[-–—]|нет|отсутствует|неизвестно|не (?:принято|одобрено|согласовано|разрешено|указано|определено))$/iu;
  return Boolean(statement) && !statement.startsWith(';') && !absent.test(statement);
}

function acceptedActionBlock(summary, args) {
  const candidates = hypothesisBlocks(summary, args.hyp, args.rev);
  if (candidates.length !== 1) refuse('action_not_committed');
  const block = candidates[0], refs = references(block, 'HYP');
  if (refs.some(r => r.id !== args.hyp || r.revision !== args.rev)) refuse('action_not_committed');
  const fields = summaryFieldValues(block.normalize('NFC'));
  let hasAction = false;
  for (const { key, text } of fields) {
    const value = text.replace(/\n[ \t]*[-*][ \t]*$/u, '').trim();
    if (key === 'status' && (!/^accepted(?:$|[.;!?](?=\s|$))/u.test(value) || awaitsApproval(value))) {
      refuse('action_not_committed');
    }
    if (key === 'action') {
      if (!hasAcceptedAction(value) || awaitsApproval(value)) refuse('action_not_committed');
      hasAction = true;
    }
    if (key === 'experiment' && awaitsApproval(value)) refuse('action_not_committed');
  }
  if (!hasAction) refuse('action_not_committed');
  return { block, fields };
}

function confirmAgreedFields(values, card) {
  requireAvailableCriterion(card.criterion);
  for (const key of ['criterion', 'conditions', 'limits']) {
    if (!confirmsField(values, key, card)) refuse('unconfirmed_terms');
  }
}

// Check the verb governing the selected experiment. A prohibition on a payment
// or on another named experiment can be part of an approved procedure.
const executionTarget = new RegExp(/(?<![\p{L}\p{N}_-])(?:(?:the|this|that|local|planned|proposed|этот|это|локальный|предложенный)\s+)*(?:(?:experiment|action|эксперимент|действие)(?:\s+(EXP-\d+))?|(EXP-\d+))/.source
  + optionalReferenceRevision + /(?![\p{L}\p{N}_-])/.source, 'giu');
const englishRun = /(?:run|launch|start|conduct|perform|execute|carry\s+out|test)/.source;
const russianRun = /(?:проводить|провести|запускать|запустить|выполнять|выполнить|начинать|начать|проверять|проверить)/.source;
const prohibitedBeforeTarget = new RegExp('(?:' + /\b(?:not(?:\s+to)?|never|cannot|[a-z]+n['’]t)\s+/.source + englishRun
  + '|' + /(?<!\p{L})(?:не(?:\s+следует)?|нельзя|запрещено)\s+/.source + russianRun + ')\\s+$', 'iu');
const prohibitedAfterTarget = new RegExp('^\\s+(?:'
  + /(?:(?:must|shall|should|may|will|can)\s+not|cannot|(?:must|should|wo|ca)n['’]t)\s+(?:be\s+)?(?:run|started|launched|conducted|performed|executed|tested)\b/.source
  + '|' + russianRun + /\s+(?:нельзя|запрещено)(?!\p{L})/.source
  + '|' + /(?:не(?:\s+следует)?|нельзя|запрещено)\s+/.source + russianRun + '(?!\\p{L}))', 'iu');

const directiveStart = /(?:^|[.,;:!?\n]\s*|(?<!\p{L})(?:and|but|then|и|но|затем)\s+)\s*(?:[-+•]|\d+[.)])?\s*/.source;
const affirmativeCommand = new RegExp(directiveStart
  + /(?:(?:please|then|instead|also|we\s+(?:will|shall)|затем|также)\s+)*/.source
  + '(?:' + englishRun + '|' + russianRun + '|evaluate|rerun|repeat|проведите|запустите|выполните|проверьте)\\s+(?:both\\s+)?$', 'iu');
const coordinatedTarget = /^\s*(?:,|and|or|и|или)\s*(?:(?:and|or|и|или)\s+)?$/iu;
const shortTargetEnd = /^\s*(?:(?:evaluation|trial)\s*)?(?:$|[.,;:!?\n]|(?:and|or|и|или)(?!\p{L}))/iu;

function planningReferences(text, experiment, card) {
  // In a prose summary the next unlabelled source, criterion or limit can itself
  // contain an imperative. Its statement belongs to that card field.
  let endOfField = text.length;
  for (const term of [card.source, card.conditions, card.criterion, card.limits]) {
    const nextField = committedTermPattern(term, /(?:[.;!?]\s+|\n[ \t]*[-*]\s+)/.source).exec(text);
    if (nextField) endOfField = Math.min(endOfField, nextField.index);
  }
  text = text.slice(0, endOfField);
  const plain = text.replace(/[\x60*]/gu, ' ');
  const committed = [];
  let previousEnd = null;
  for (const match of plain.matchAll(executionTarget)) {
    const end = match.index + match[0].length;
    const before = plain.slice(0, match.index), after = plain.slice(end);
    const named = match[1] ?? match[2];
    const revision = Number(match[3]);
    if (prohibitedBeforeTarget.test(before) || prohibitedAfterTarget.test(after)) {
      if (experiment && (!named || named.toUpperCase() === experiment.id)
        && (!Number.isSafeInteger(revision) || revision === experiment.revision)) refuse('action_not_committed');
      previousEnd = null;
      continue;
    }
    // Only the initial field value may be an implicit experiment reference.
    // Later sentences and list items need their own operative verb or a
    // coordinated object of the preceding directive.
    const shortValue = !before.trim() && shortTargetEnd.test(after);
    const coordinated = previousEnd !== null && coordinatedTarget.test(plain.slice(previousEnd, match.index));
    if (named && (shortValue || coordinated || affirmativeCommand.test(before))) {
      if (!Number.isSafeInteger(revision)) refuse('experiment_revision_unavailable');
      committed.push({ id: named.toUpperCase(), revision });
      previousEnd = end;
    } else previousEnd = null;
  }
  return committed;
}

function confirmCommittedExperiment(fields, experiment, card) {
  const planning = fields.filter(({ key }) => key === 'action' || key === 'experiment');
  const committed = planning.flatMap(({ text }) => planningReferences(text, experiment, card));
  if (committed.some(ref => ref.id !== experiment?.id || ref.revision !== experiment?.revision)
    || (experiment && !committed.length)) refuse('experiment_revision_mismatch');
}

async function committedTerms(root, { block, fields }, card) {
  confirmAgreedFields(fields, card);
  const exp = references(card.experiment, 'EXP');
  if (!exp.length && /\bEXP-|unknown|redacted|неизвест|скрыт/iu.test(card.experiment)) refuse('experiment_revision_unavailable');
  if (exp.length > 1) refuse('experiment_revision_mismatch');
  confirmCommittedExperiment(fields, exp[0], card);
  return { experiment: exp[0] ?? null, source: await permittedSource(root, card.source, block) };
}

const redaction = /\bredacted\b|скрыт|--redact-source-map\b/iu;
const neutralId = /^(?:SRC|SYN)-[0-9]{1,16}$/u;
const approvedNeutral = /^((?:SRC|SYN)-[0-9]{1,16})\s+(?:revision|ревизия|редакция|версия)\s+([1-9][0-9]*)$/iu;

async function summaryRestrictsSource(blocks, citation) {
  for (const block of blocks) {
    if (!redaction.test(block)) continue;
    if (block.includes('--redact-source-map')
      || /(?:source|источник|provenance)\s*[:;,(-]*\s*(?:redacted|скрыт)/iu.test(block)) return true;
    const agreement = sourceAgreement(citation, await summaryCitations(block, citation?.locator));
    if (agreement.restricted) return true;
    // A neutral replacement can withdraw the old public reference. A separate
    // neutral source does not withdraw a still-confirmed public citation.
    if (!agreement.confirmed && /(?:SRC|SYN)-[0-9]+\s+(?:revision|ревизия|редакция|версия)\s+\d+\s*[:;,(-]*\s*(?:redacted|скрыт)|(?:redacted|скрыт)\s*[:;]\s*(?:SRC|SYN)-/iu.test(block)) return true;
  }
  return false;
}

const citationEnd = /(?=[.,;:!?]?(?:$|[\s)\]}"'\x60»”]))/.source;
const versionSeparator = /(?:^|(?:,\s*|\s+)?(\()\s*|,\s*|\s+)/.source;
const sourceVersion = /((?:rev(?:ision)?\.?|edition|ревизия|редакция|издание|версия)\s+|v(?=\d))([\p{L}\p{N}_-]+(?:[.+][\p{L}\p{N}_-]+|,\d+)*)/.source;
const revisionPattern = new RegExp(versionSeparator + sourceVersion + citationEnd, 'giu');
const numericVersion = /^\d+(?:[.,]\d+)*(?:[-+][\w.-]+)*$/u;
const editionMarker = /^(?:edition|издание)$/u;
const revisionField = '(?:' + sourceVersion + '|\\(\\s*' + sourceVersion + '\\s*\\))';
const revisionOnly = new RegExp('^' + revisionField + '(?:(?:\\s*[,;]\\s*|\\s+)' + revisionField + ')*$', 'iu');
const documentSuffix = /\.(?:adoc|asciidoc|docx?|epub|html?|markdown|mdx?|odt|pdf|rst|txt)$/iu;
const barePlace = /^(?:section|chapter|page|раздел|глава|страница|§)$/iu;
const sectionReference = /^[\s,;]+(?:(?:section|chapter|page|раздел|глава|страница)\s+|§\s*)(?:[\p{L}\p{N}][\p{L}\p{N}._/–—-]*|"[^"]+"|«[^»]+»)(?:\s+\p{L}[\p{L}-]*)*$/iu;
const disclosureNote = /\s*(?:\((?:redacted|скрыт)\)|[;,]\s*(?:redacted|скрыт))\s*$/iu;

function parseSourceCitation(field) {
  const text = field.replace(disclosureNote, '').trim();
  for (const match of text.matchAll(revisionPattern)) {
    const marker = match[2].trimEnd().toLowerCase();
    const version = match[3];
    if (marker === 'v' && !numericVersion.test(version)) continue;
    let place = text.slice(match.index + match[0].length);
    if (match[1]) {
      // Accept both "(edition 2), page 3" and "(edition 2, page 3)".
      if (/^\s*\)/u.test(place)) place = place.replace(/^\s*\)/u, '');
      else if (place.endsWith(')')) place = place.slice(0, -1).trimEnd();
      else continue;
    }
    if (place && !sectionReference.test(place)) continue;

    // A filename can end in "edition 2.md" or "revision notes.md".
    // A comma or parentheses makes a file-like revision tag explicit.
    const separated = match[1] || match[0].startsWith(',');
    if (!separated && !numericVersion.test(version) && /\.\p{L}[\p{L}\p{N}]*$/u.test(version)
      && (editionMarker.test(marker) || /^\d/u.test(version) || documentSuffix.test(version))) continue;

    const prefix = text.slice(0, match.index);
    // Upstream introduces the neutral ID with "This example, SYN-001".
    const neutral = /^(.*[,;:]\s*)((?:SRC|SYN)-\d+)$/iu.exec(prefix);
    const locator = neutral?.[2] ?? prefix;
    if (!/[\p{L}\p{N}]/u.test(locator)) {
      // The trailing section belongs to this revision even when it is invalid.
      if (prefix || !editionMarker.test(marker) || !place) return null;
    } else if (barePlace.test(locator) || revisionOnly.test(locator)) return null;
    const possibleFilename = !separated && locator && !neutralId.test(locator)
      ? text.slice(0, match.index + match[0].length) : null;
    return { locator, possibleFilename, introduction: comparable(neutral?.[1] ?? ''), marker, version,
      place: comparable(place.replace(/^[\s,;]+/u, '')), restricted: redaction.test(field) };
  }
  return null;
}

const citationWrappers = new Map([['(', ')'], ['[', ']'], ['{', '}'], ['"', '"'], ["'", "'"], ['\x60', '\x60'], ['«', '»'], ['“', '”']]);
const proseIntroduction = /^(?:evidence from|according to|по данным|согласно)\s+/iu;
const prosePredicate = /\s+(?:supports?|confirms?|подтверждает|подтверждают|проверили)\s+/iu;
const operandStart = /(?:,|(?:^|\s)(?:and|or|и|или))\s*$/iu;
const operandEnd = /^\s*(?:,|(?:and|or|и|или)(?=\s|$))/iu;

function parseSummaryClause(value, labelled) {
  const text = labelled ? value : value.replace(proseIntroduction, '');
  const citation = parseSourceCitation(text);
  if (citation) return citation;
  const predicate = prosePredicate.exec(text);
  return predicate ? parseSourceCitation(text.slice(0, predicate.index)) : null;
}

// Read forward from a field, clause or balanced enclosure. A complete outer
// source owns any version-like text inside its title, even inside parentheses.
async function summaryCitations(block, selectedLocator, root) {
  const sentenceBreak = /(?<!\brev)(?<!\brevision)[.!?](?=\s|$)|\n|;(?!\s*(?:section|chapter|page|раздел|глава|страница|§|redacted|скрыт)(?:\s|$))/iuy;
  const sourceLabel = /(?:source|источник)\s*:\s*/iuy;
  const separator = /(?:,\s+(?:(?:and|or|и|или)\s+)?|\s+(?:and|or|и|или)\s+)/iuy;
  const continuation = /^(?:\(?\s*(?:rev(?:ision)?\.?|edition|ревизия|редакция|издание|версия|section|chapter|page|раздел|глава|страница|redacted|скрыт)(?=[\s)]|$)|§|v\d)/iu;
  const stack = [], enclosed = [], separators = [], citations = [];
  let start = 0, sentenceStart = 0, labelled = false;
  function* readOperand(from, end, items) {
    const clause = block.slice(from, end).trim();
    const direct = parseSummaryClause(clause, labelled);
    if (direct) {
      yield direct;
      return;
    }
    const sourceText = labelled ? clause : clause.replace(proseIntroduction, '');
    const enclosingName = sourceText.split(prosePredicate, 1)[0].trim();
    for (const [index, item] of items.entries()) {
      if (!item.citation) continue;
      const lead = block.slice(items[index - 1]?.end ?? from, item.open).trimStart();
      const after = block.slice(item.end, items[index + 1]?.open ?? end);
      const atStart = !(labelled ? lead : lead.replace(proseIntroduction, '')).trim() || operandStart.test(lead);
      const atEnd = !after.trim() || operandEnd.test(after) || prosePredicate.exec(after)?.index === 0;
      if ((!atStart || !atEnd) && (labelled || sourceText !== clause)) continue;
      // In free prose, a file extension after the closing bracket can complete
      // a title. For opaque names, check the whole public name against metadata.
      if (!atEnd && /\.\p{L}[\p{L}\p{N}]*$/u.test(after.split(prosePredicate, 1)[0].trim())) continue;
      const enclosingFilename = enclosingName !== block.slice(item.open, item.end) && !redaction.test(clause)
        ? enclosingName : null;
      yield { ...item.citation, enclosingFilename };
    }
  }
  async function compoundOperand(from, index, cuts, end) {
    if (!selectedLocator) return null;
    const selectedAt = block.indexOf(selectedLocator, from);
    if (selectedAt < 0 || selectedAt >= end) return null;
    // Prefer the longest complete name containing the selected locator. A marked
    // occurrence can revoke that exact name without consulting the filesystem.
    for (let boundary = cuts.length; boundary > index; boundary--) {
      const limit = cuts[boundary]?.open ?? end;
      if (limit < selectedAt + selectedLocator.length) break;
      const span = block.slice(from, limit);
      const marked = redaction.test(span);
      if (!marked && !root) continue;
      const whole = parseSummaryClause(span.trim(), labelled);
      const locator = whole?.locator ?? (labelled ? span.trim() : span.trim().replace(proseIntroduction, ''));
      if (!locator.includes(selectedLocator)) continue;
      const start = from + span.indexOf(locator);
      if (start > cuts[index].open || start + locator.length <= cuts[boundary - 1].end) continue;
      if (marked ? whole?.restricted && locator === selectedLocator : await isLocalFilename(root, locator)) {
        return { whole, boundary };
      }
    }
    return null;
  }
  async function finishClause(end) {
    let from = start, firstItem = 0;
    const items = enclosed.splice(0);
    const cuts = separators.splice(0);
    for (let index = 0; index < cuts.length; index++) {
      const cut = cuts[index];
      const next = cuts[index + 1];
      const right = block.slice(cut.end, next?.open ?? end).trim();
      const leftItems = items.slice(firstItem, cut.item);
      const left = [...readOperand(from, cut.open, leftItems)];
      const rightItems = items.slice(cut.item, next?.item ?? items.length);
      const beginsWrapped = rightItems[0]?.open === cut.end && rightItems[0].citation;
      const compound = await compoundOperand(from, index, cuts, end);
      if (compound) {
        // An existing file without an outer revision consumes its inner text too.
        if (compound.whole) citations.push(compound.whole);
        const nextCut = cuts[compound.boundary];
        if (!nextCut) return;
        from = nextCut.end;
        firstItem = nextCut.item;
        if (nextCut.sentence) labelled = false;
        index = compound.boundary;
        continue;
      }
      if (cut.sentence) {
        citations.push(...left);
        from = cut.end;
        firstItem = cut.item;
        labelled = false;
        continue;
      }
      if (!left.length && !beginsWrapped) continue;
      const rightCitation = parseSummaryClause(right, labelled);
      // A bare comma can belong to a filename such as "Guide v2, Notes.md".
      const bareComma = block.slice(cut.open, cut.end).trim() === ',';
      if (bareComma && !leftItems.length && !rightItems.length && documentSuffix.test(rightCitation?.locator ?? '')
        && !documentSuffix.test(left[0]?.locator ?? '')) continue;
      if ((!next || next.sentence) && !rightCitation && !beginsWrapped) continue;
      citations.push(...left);
      from = cut.end;
      firstItem = cut.item;
    }
    citations.push(...readOperand(from, end, items.slice(firstItem)));
  }
  for (let i = 0; i < block.length; i++) {
    const char = block[i];
    const wordApostrophe = char === "'" && /[\p{L}\p{N}]/u.test(block[i - 1] ?? '');
    if (wordApostrophe && /[\p{L}\p{N}]/u.test(block[i + 1] ?? '')) continue;
    if (stack.length && char === stack.at(-1).close) {
      const frame = stack.pop();
      const body = block.slice(frame.open + 1, i).trim();
      let citation = parseSourceCitation(body);
      // Nesting may wrap the entire reference. Text alongside a child belongs
      // to the parent's title, even when the parent has no separate revision.
      const child = frame.child;
      if (!citation && child && block.slice(child.open, child.end) === body) citation = child.citation;
      if (citation && !citation.locator && !frame.standalone) citation = null;
      if (citation && /^\s*\((?:redacted|скрыт)\)/iu.test(block.slice(i + 1))) citation = { ...citation, restricted: true };
      const item = { open: frame.open, end: i + 1, citation };
      if (stack.length) stack.at(-1).child = item;
      else enclosed.push(item);
      continue;
    }
    if (citationWrappers.has(char)) {
      if (wordApostrophe) continue;
      const standalone = !block.slice(sentenceStart, i).trimStart().replace(proseIntroduction, '').trim();
      stack.push({ open: i, close: citationWrappers.get(char), standalone });
      continue;
    }
    if (stack.length) continue;
    sourceLabel.lastIndex = sentenceBreak.lastIndex = separator.lastIndex = i;
    if ((i === 0 || /[\s,;]/u.test(block[i - 1])) && sourceLabel.test(block)) {
      await finishClause(i);
      sentenceStart = start = sourceLabel.lastIndex;
      i = start - 1;
      labelled = true;
    } else if (sentenceBreak.test(block)) {
      sentenceStart = i + 1;
      if (char === '\n') {
        await finishClause(i);
        start = sentenceStart;
        labelled = false;
      } else {
        // Sentence punctuation can also be part of a complete public filename.
        separators.push({ open: i, end: sentenceStart, item: enclosed.length, sentence: true });
      }
    } else if (separator.test(block)) {
      const end = separator.lastIndex;
      if (!continuation.test(block.slice(end))) separators.push({ open: i, end, item: enclosed.length });
      i = end - 1;
    }
  }
  await finishClause(block.length);
  return citations;
}

function sourceAgreement(expected, citations) {
  const result = { confirmed: false, conflict: false, restricted: false };
  if (!expected) return result;
  for (const actual of citations) {
    if (actual.locator !== expected.locator) continue;
    if (!expected.locator && actual.place !== expected.place) continue;
    if (actual.version !== expected.version) {
      result.conflict = true;
      continue;
    }
    if (actual.marker !== expected.marker || (expected.introduction && actual.introduction !== expected.introduction)
      || (expected.place && actual.place !== expected.place)) continue;
    result.confirmed = true;
    result.restricted ||= actual.restricted;
  }
  return result;
}

async function isLocalFilename(root, reference) {
  const parts = reference.replaceAll('\\', '/').split('/');
  if (/[:*?"<>|\x00-\x1f]/u.test(reference) || parts.some(part => !part
    || part === '..' || part.toLowerCase() === '.git')) return false;
  const relative = parts.filter(part => part !== '.').join('/');
  if (!relative) return false;
  // Check existence relative to a confined parent. POSIX may reject a span
  // of prose as too long for a directory entry; it cannot then be a filename.
  const parent = path.posix.dirname(relative);
  try {
    const dir = parent === '.' ? { exists: true, path: root } : await safeProviderPath(root, parent);
    if (!dir.exists) return false;
    await lstat(path.join(dir.path, path.posix.basename(relative)));
    return (await safeProviderPath(root, relative)).exists;
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENAMETOOLONG') return false;
    refuse('source_revision_unavailable');
  }
}

async function permittedSource(root, value, summary) {
  const citation = parseSourceCitation(value);
  if (!citation) refuse('source_revision_unavailable');
  const hidden = redaction.test(value);
  if (!hidden && (/\b(?:unknown|tbd|n\/a|not specified|unavailable)\b|неизвест|не указан/iu.test(value)
    || (summary !== undefined && await summaryRestrictsSource([summary], citation)))) refuse('source_revision_unavailable');
  const agreementText = summary === undefined ? '' : summaryFieldValues(summary)
    .map(field => field.key === 'commentary' ? '\n' : field.original).join('');
  const citations = summary === undefined ? [] : (await summaryCitations(agreementText, citation.locator, hidden ? undefined : root))
    .filter(item => item.locator === citation.locator);
  const filenames = new Set();
  if (!hidden) {
    const names = new Set([citation, ...citations].filter(item => !item.restricted)
      .flatMap(item => [item.possibleFilename, item.enclosingFilename]));
    for (const name of names) if (name && await isLocalFilename(root, name)) filenames.add(name);
    if (filenames.has(citation.possibleFilename)) refuse('source_revision_unavailable');
  }
  if (summary !== undefined) {
    const agreement = sourceAgreement(citation, citations.filter(item =>
      !filenames.has(item.possibleFilename) && !filenames.has(item.enclosingFilename)));
    if (!agreement.confirmed || agreement.conflict) refuse('source_revision_unavailable');
  }
  if (hidden) {
    // The entire field must be an approved neutral reference. Never extract an ID from a private locator.
    const neutral = approvedNeutral.exec(value.replace(/^(?:redacted|скрыт)\s*[:;]\s*|\s*(?:\((?:redacted|скрыт)\)|[;,]\s*(?:redacted|скрыт))$/iu, '').trim());
    if (!neutral || !neutralId.test(neutral[1]) || !Number.isSafeInteger(Number(neutral[2]))) refuse('source_revision_unavailable');
    return { id: neutral[1], revision: Number(neutral[2]), provenance: 'redacted' };
  }
  return { ref: value, sha256: digest(value), provenance: 'available' };
}

async function changeInputs(root, id) {
  let inputs;
  try { inputs = await hypothesisStoragePaths(root, id); }
  catch { refuse('unsafe_state_path'); }
  if (!inputs) refuse('openspec_mode_required');
  const proposal = await readText(root, 'openspec/changes/' + id + '/proposal.md', 'change_not_found');
  return { ...inputs, proposal };
}

async function selectedResearch(root, inputs, snap) {
  if (overlaps(inputs.state, snap.researchPath)) refuse('unsafe_state_path');
  let revision;
  if (snap.researchPath !== inputs.researchPath) {
    const resolved = await resolveUltraResearchSource({ rootDir: root, researchPath: inputs.researchPath, explicitResearchPath: snap.researchPath });
    if (!resolved.ok || resolved.source.path !== snap.researchPath) refuse('ultra_research_unavailable');
    revision = resolved.revision;
  }
  const live = liveSummary(await readText(root, snap.researchPath, 'research_missing'));
  if (revision && (revision.sha256 !== live.sha || revision.updated !== live.updated)) refuse('research_drift');
  return live;
}

// The upstream summary digest deliberately omits standalone Source: lines.
const standaloneSourceLine = /^\s*Source:\s/u;
function sourceLines(summary) {
  return summary.split('\n').filter(line => standaloneSourceLine.test(line)).map(line => line.trimEnd());
}

function sourceLinesChanged(liveBlocks, pinnedBlock) {
  return liveBlocks.flatMap(sourceLines).join('\n') !== sourceLines(pinnedBlock).join('\n');
}

function sourceLinesDigest(summary) {
  const sources = sourceLines(summary);
  return sources.length ? digest(JSON.stringify(sources)) : null;
}

function bindingId(change, hyp) {
  const identity = [change.id, change.research_path, change.summary_sha256, hyp.id, hyp.revision];
  if (change.source_lines_sha256) identity.push(change.source_lines_sha256);
  return digest(JSON.stringify(identity));
}

function termsDigest(card, sourceDigest, experiment) {
  return digest(JSON.stringify({ source_sha256: sourceDigest, conditions: card.conditions, scope: card.scope,
    hypothesis: card.claim, baseline: card.baseline, criterion: card.criterion, limits: card.limits, experiment }));
}

async function prepare(root, args) {
  const inputs = await changeInputs(root, args.id);
  const snap = snapshot(inputs.proposal);
  const live = await selectedResearch(root, inputs, snap);
  if (live.sha !== snap.sha || live.updated !== snap.updated) refuse('research_drift');
  const cards = cardsForHypothesis(live.body, args.hyp);
  const card = selectedCard(cards, args.rev);
  if (card.status !== 'accepted') refuse('hypothesis_not_accepted');
  if (checkSuccessor(cards, { id: args.hyp, revision: args.rev }, card)) refuse('hypothesis_superseded');
  const pinned = acceptedActionBlock(snap.summary, args);
  // Source metadata can change without changing the Active Summary digest.
  // Confirm the selected live citation, including its revision and disclosure.
  if (live.summary !== snap.summary) {
    const blocks = hypothesisBlocks(live.summary, args.hyp, args.rev);
    if (redaction.test(card.source) || sourceLinesChanged(blocks, pinned.block)) {
      await permittedSource(root, card.source, acceptedActionBlock(live.summary, args).block);
    } else if (await summaryRestrictsSource(blocks, parseSourceCitation(card.source))) {
      refuse('source_revision_unavailable');
    }
  }
  const { experiment, source } = await committedTerms(root, pinned, card);
  const change = { id: args.id, research_path: snap.researchPath, summary_sha256: snap.sha };
  const sourceDigest = sourceLinesDigest(snap.summary);
  if (sourceDigest) change.source_lines_sha256 = sourceDigest;
  const hypothesis = { id: args.hyp, revision: args.rev, sha256: termsDigest(card, source.sha256 ?? null, experiment), criterion_sha256: digest(card.criterion) };
  const binding_id = bindingId(change, hypothesis);
  const record = { schema: 'aifhub.hypothesis-link.v1', owner: 'aifhub-plan-context', binding_id, change, hypothesis, source, experiment };
  return { file: inputs.dir + '/' + binding_id + '.json', record };
}

// Records written before the optional criterion fingerprint have the same identity.
function sameBinding(bytes, record, canonical) {
  if (!bytes || bytes.equals(canonical)) return Boolean(bytes);
  const { criterion_sha256, ...hypothesis } = record.hypothesis;
  return bytes.equals(Buffer.from(JSON.stringify({ ...record, hypothesis }, null, 2) + '\n'));
}

async function requireIgnored(root, relative) {
  try {
    await runGuardGit(run, ['check-ignore', '-q', '--', relative], { cwd: root });
  } catch (error) {
    if (error.killed || error.code === 'ETIMEDOUT') refuse('runtime_ignore_check_timeout');
    if (error.code === 1 && !error.signal) refuse('runtime_not_ignored');
    refuse('runtime_ignore_check_failed');
  }
}

async function readPublishedBinding(root, file) {
  // Between link and unlink a competing publisher's complete file briefly has two links.
  // Retry only regular files; the normal confined reader still has to accept the final object.
  for (const wait of [0, 1, 5, 20, 80]) {
    try { return await readProviderFile(root, file); }
    catch (error) {
      if (!['unsafe_path', 'unsafe_file', 'file_changed'].includes(error.message)) throw error;
      const parent = await safeProviderPath(root, path.posix.dirname(file));
      const info = await lstat(path.join(parent.path, path.posix.basename(file)));
      if (!info.isFile() || info.nlink > 2) throw error;
      await delay(wait);
    }
  }
  return readProviderFile(root, file);
}

async function publish(root, args, beforePublish) {
  const { file, record } = await prepare(root, args);
  const bytes = Buffer.from(JSON.stringify(record, null, 2) + '\n');
  const dir = path.posix.dirname(file);
  await requireIgnored(root, dir + '/');
  await requireIgnored(root, file);
  const existing = await readPublishedBinding(root, file);
  if (existing) {
    if (!sameBinding(existing, record, bytes)) refuse('binding_conflict');
    return { ok: true, binding_id: record.binding_id, created: false };
  }
  if (record.change.source_lines_sha256) {
    // Older writers keyed only by the upstream digest. Reuse an identical legacy
    // record in place. A pinned source revision change gets its own new file.
    const { source_lines_sha256, ...change } = record.change;
    const legacyId = bindingId(change, record.hypothesis);
    const legacy = await readPublishedBinding(root, dir + '/' + legacyId + '.json');
    if (legacy) {
      const expected = { ...record, change, binding_id: legacyId };
      if (sameBinding(legacy, expected, Buffer.from(JSON.stringify(expected, null, 2) + '\n'))) {
        return { ok: true, binding_id: legacyId, created: false };
      }
      const previous = parseStrictJson(legacy.toString('utf8'));
      validateRecord(previous, change.id, legacyId);
      if (JSON.stringify(previous.source) === JSON.stringify(record.source)) refuse('binding_conflict');
    }
  }
  const directory = await safeProviderPath(root, dir);
  await mkdir(directory.path, { recursive: true });
  const tempRelative = dir + '/.' + randomUUID() + '.tmp';
  const temp = await safeProviderPath(root, tempRelative);
  let created = false;
  const handle = await open(temp.path, 'wx', 0o600);
  let identity;
  try {
    try {
      identity = await handle.stat({ bigint: true });
      await handle.writeFile(bytes);
    } finally { await handle.close(); }
    await beforePublish?.();
    await requireIgnored(root, dir + '/');
    await requireIgnored(root, file);
    if (!(await readProviderFile(root, tempRelative))?.equals(bytes)) refuse('binding_inputs_changed');
    let check;
    try { check = await prepare(root, args); } catch { refuse('binding_inputs_changed'); }
    if (check.file !== file || JSON.stringify(check.record) !== JSON.stringify(record)) refuse('binding_inputs_changed');
    const parent = await safeProviderPath(root, dir);
    try { await link(temp.path, path.join(parent.path, path.posix.basename(file))); created = true; }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  } finally {
    const parent = await safeProviderPath(root, dir);
    const current = await lstat(path.join(parent.path, path.posix.basename(tempRelative)), { bigint: true }).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (current && identity && current.dev === identity.dev && current.ino === identity.ino) await unlink(temp.path);
  }
  if (!created && !sameBinding(await readPublishedBinding(root, file), record, bytes)) refuse('binding_conflict');
  return { ok: true, binding_id: record.binding_id, created };
}

function checkSuccessor(cards, hypothesis, pinned) {
  const { id, revision } = hypothesis;
  const targets = new Set();
  if (pinned.successor) {
    const next = references(pinned.successor, 'HYP');
    if (next.length !== 1 || next[0].id !== id || next[0].revision <= revision) refuse('ambiguous_successor');
    targets.add(next[0].revision);
  }
  for (const candidate of cards) {
    const previous = references(candidate.fields.supersedes ?? '', 'HYP');
    if (!previous.some(ref => ref.id === id && ref.revision === revision)) continue;
    if (previous.length !== 1 || candidate.revision <= revision) refuse('ambiguous_successor');
    targets.add(candidate.revision);
  }
  if (!targets.size) return false;
  if (targets.size !== 1) refuse('ambiguous_successor');
  const [next] = targets;
  const successor = selectedCard(cards, next);
  if (successor.supersedes) {
    const refs = references(successor.supersedes, 'HYP');
    if (refs.length !== 1 || refs[0].id !== id || refs[0].revision !== revision) refuse('ambiguous_successor');
  }
  return true;
}

const isHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
function validSource(source) {
  if (source?.provenance === 'available') return typeof source.ref === 'string' && isHash(source.sha256);
  return source?.provenance === 'redacted' && Object.keys(source).length === 3 && neutralId.test(source.id)
    && Number.isSafeInteger(source.revision) && source.revision > 0;
}

function validateRecord(record, id, fileId) {
  const { change, hypothesis, source, experiment } = record ?? {};
  if (record?.schema !== 'aifhub.hypothesis-link.v1' || record.owner !== 'aifhub-plan-context'
    || record.binding_id !== fileId || change?.id !== id || typeof change.research_path !== 'string'
    || (Object.hasOwn(change, 'source_lines_sha256') && !isHash(change.source_lines_sha256))
    || !isHash(change.summary_sha256) || !/^HYP-[0-9]{1,16}$/.test(hypothesis?.id)
    || !Number.isSafeInteger(hypothesis.revision) || hypothesis.revision <= 0 || !isHash(hypothesis.sha256)
    || (Object.hasOwn(hypothesis, 'criterion_sha256') && !isHash(hypothesis.criterion_sha256))
    || bindingId(change, hypothesis) !== fileId || !validSource(source)
    || (experiment !== null && (!/^EXP-[0-9]+$/.test(experiment?.id) || !Number.isSafeInteger(experiment.revision)
      || experiment.revision <= 0))) refuse('binding_invalid');
}

async function confirmHistoricalSource(root, previous, current, block, allowSourceLineRebase) {
  try {
    await permittedSource(root, previous, block);
    return;
  } catch (error) {
    if (!allowSourceLineRebase || !(error instanceof BindingError) || error.message !== 'source_revision_unavailable') throw error;
  }
  // A legacy ID pins all summary lines except standalone Source: metadata.
  // Confirm the replacement there and in the full action. The unchanged text
  // must also admit the stored revision when its historical citation is restored.
  await permittedSource(root, current, sourceLines(block).join('\n'));
  await permittedSource(root, current, block);
  const pinnedLines = block.split('\n').filter(line => !standaloneSourceLine.test(line));
  await permittedSource(root, previous, [...pinnedLines, 'Source: ' + previous].join('\n'));
}

async function inspectCard(root, record, live, committedSummary, row) {
  const { hypothesis, source, experiment } = record;
  const cards = cardsForHypothesis(live.body, hypothesis.id);
  const card = selectedCard(cards, hypothesis.revision);
  const liveBlocks = hypothesisBlocks(live.summary, hypothesis.id, hypothesis.revision);
  if (redaction.test(card.source) || source.provenance === 'redacted'
    || await summaryRestrictsSource(liveBlocks, parseSourceCitation(card.source))) {
    row.provenance = 'redacted';
    refuse('source_revision_unavailable');
  }
  const observed = await permittedSource(root, card.source);
  row.provenance = observed.provenance;
  if (digest(source.ref) !== source.sha256) refuse('binding_invalid');
  requireAvailableCriterion(card.criterion);
  const superseded = checkSuccessor(cards, hypothesis, card);
  const exp = references(card.experiment, 'EXP');
  if (exp.length > 1 || (!exp.length && /\bEXP-|unknown|redacted|неизвест|скрыт/iu.test(card.experiment))) refuse('experiment_revision_unavailable');

  const reasons = [];
  if (superseded) reasons.push('hypothesis_superseded');
  if (card.status !== 'accepted') reasons.push('planning_status_changed');
  const sourceChanged = observed.sha256 !== source.sha256;
  if (sourceChanged) reasons.push('source_changed');
  if ((exp[0]?.id ?? null) !== (experiment?.id ?? null) || (exp[0]?.revision ?? null) !== (experiment?.revision ?? null)) reasons.push('experiment_changed');
  // Keep the pinned source and EXP here so their drift cannot masquerade as changed terms.
  const sameTerms = termsDigest(card, source.sha256, experiment) === hypothesis.sha256;
  if (!sameTerms) {
    reasons.push(hypothesis.criterion_sha256 && digest(card.criterion) !== hypothesis.criterion_sha256
      ? 'criterion_changed' : 'hypothesis_changed');
  }
  // Validate the historical source against its own action even when the live card has changed.
  const selected = { hyp: hypothesis.id, rev: hypothesis.revision };
  const pinned = acceptedActionBlock(committedSummary, selected);
  if (live.summary !== committedSummary && sourceLinesChanged(liveBlocks, pinned.block)) {
    row.research_drift = true;
    await permittedSource(root, card.source, acceptedActionBlock(live.summary, selected).block);
  }
  if (reasons.length) {
    const legacySourceChanged = sourceChanged && !record.change.source_lines_sha256;
    if (legacySourceChanged && await summaryRestrictsSource([pinned.block, ...liveBlocks], parseSourceCitation(source.ref))) {
      row.provenance = 'redacted';
      refuse('source_revision_unavailable');
    }
    await confirmHistoricalSource(root, source.ref, card.source, pinned.block, legacySourceChanged);
    confirmCommittedExperiment(pinned.fields, experiment, card);
    if (sameTerms) confirmAgreedFields(pinned.fields, card);
  }
  else await committedTerms(root, pinned, card);
  return { ...row, status: reasons.length ? 'stale' : 'current', reasons };
}

async function bindingStatus(root, id) {
  const inputs = await changeInputs(root, id);
  const dir = await safeProviderPath(root, inputs.dir);
  const names = dir.exists ? (await readdir(dir.path)).filter(name => /^[a-f0-9]{64}\.json$/.test(name)).sort() : [];
  const bindings = [];
  if (!names.length) return { ok: true, bindings };

  let snap, live, issue;
  try {
    snap = snapshot(inputs.proposal);
    live = await selectedResearch(root, inputs, snap);
  } catch (error) { issue = error instanceof BindingError ? error.message : 'research_unavailable'; }
  for (const name of names) {
    const fileId = name.slice(0, -5);
    const row = { binding_id: fileId, status: 'unknown', reasons: [], provenance: 'unknown', research_drift: null };
    try {
      const record = parseStrictJson(await readText(root, inputs.dir + '/' + name, 'binding_invalid'));
      validateRecord(record, id, fileId);
      if (snap && (snap.sha !== record.change.summary_sha256 || snap.researchPath !== record.change.research_path
        || (record.change.source_lines_sha256 && sourceLinesDigest(snap.summary) !== record.change.source_lines_sha256))) {
        bindings.push({ ...row, status: 'stale', reasons: ['change_changed'] });
        continue;
      }
      if (issue) refuse(issue);
      row.research_drift = live.sha !== snap.sha || live.updated !== snap.updated;
      bindings.push(await inspectCard(root, record, live, snap.summary, row));
    } catch (error) {
      bindings.push({ ...row, reasons: [error instanceof BindingError ? error.message : 'binding_invalid'] });
    }
  }
  return { ok: true, bindings };
}

export async function runHypothesisCommand(argv, options = {}) {
  const stdout = options.stdout ?? process.stdout, stderr = options.stderr ?? process.stderr;
  let result;
  const status = argv[0] === 'status';
  try {
    const args = parseArgs(argv);
    const root = path.resolve(options.rootDir ?? process.cwd());
    result = status ? await bindingStatus(root, args.id) : await publish(root, args, options.beforePublish);
  }
  catch (error) { result = { ok: false, error: error instanceof BindingError ? error.message : 'binding_io_failed' }; }
  if (argv.includes('--json')) stdout.write(JSON.stringify(result) + '\n');
  else if (status && result.ok) {
    stdout.write(result.bindings.map(row => [row.binding_id, row.status, ...row.reasons, 'provenance=' + row.provenance].join(' ')).join('\n') || 'No hypothesis bindings');
    stdout.write('\n');
  }
  else stdout.write((result.ok ? 'Hypothesis binding: ' + result.binding_id : 'Hypothesis binding failed: ' + result.error) + '\n');
  const level = (options.logLevel ?? process.env.LOG_LEVEL ?? '').toUpperCase();
  if (['INFO', 'DEBUG', 'TRACE'].includes(level)) {
    const outcome = result.ok ? (status ? 'read' : result.created ? 'created' : 'existing') : result.error;
    stderr.write(JSON.stringify({ level: 'INFO', operation: status ? 'hypothesis.status' : 'hypothesis.bind', outcome }) + '\n');
    if (!status && level !== 'INFO') stderr.write('[FIX:223] hypothesis.bind ' + outcome + '\n');
    if (status && level !== 'INFO' && result.ok) {
      const unknownSources = result.bindings.filter(row => row.reasons.includes('source_revision_unavailable')).length;
      const uncommittedActions = result.bindings.filter(row => row.reasons.includes('action_not_committed')).length;
      const changedSources = result.bindings.filter(row => row.reasons.includes('source_changed')).length;
      stderr.write('[FIX:223] hypothesis.status sources_unavailable=' + unknownSources + ' actions_uncommitted=' + uncommittedActions + ' sources_changed=' + changedSources + '\n');
    }
  }
  return result.ok ? 0 : 2;
}
