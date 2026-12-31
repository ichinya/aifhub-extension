import { readProviderFile } from './provider-files.mjs';
import { stripYamlInlineComment } from './simple-yaml.mjs';

export const TOOL_IDS = Object.freeze(['openspec', 'hlv', 'lekalo']);

// Strip separated comments before scanning for keys or tabs. Keep indentation
// and fused suffixes such as true#off visible to the strict readers.
export function toolConfigLines(raw) {
  const source = String(raw).replace(/^\uFEFF/, '').split(/\r?\n/);
  const lines = [];
  let inHub = false;
  let pendingParent;
  let block;
  for (let index = 0; index < source.length; index++) {
    const rawLine = source[index];
    // Inside a block scalar even a line starting with # is content. Consume
    // it before stripping comments or exposing lines to the section readers.
    if (block) {
      const spaces = rawLine.search(/[^ ]/);
      if (spaces < 0) continue;
      if (spaces > block.owner) {
        block.minIndent ??= spaces;
        if (spaces >= block.minIndent) continue;
        rejectMisplacedHub(rawLine, index);
      }
      block = undefined;
    }
    const prefix = stripYamlInlineComment(rawLine);
    const line = prefix.length === rawLine.length ? rawLine : prefix.trimEnd();
    if (!line.trim()) continue;
    lines.push(line);
    if (/^\S/.test(line)) inHub = /^aifhub\s*:/.test(line);
    const parent = pendingParent;
    pendingParent = undefined;
    if (inHub) continue;
    const indent = line.search(/\S/);
    const text = line.trim();
    // Compact lists can put several dashes and a key on the same line.
    // The innermost dash or key owns the scalar, not its opening quote.
    const markers = text.match(/^(?:-[ \t]+)*/)[0];
    const item = text.slice(markers.length);
    const itemIndent = indent + markers.length;
    const scalarParent = markers ? indent + markers.lastIndexOf('-') : parent ?? Math.max(0, indent - 1);
    const value = scalarValue(item);
    if (item === '-' || (!value && item.endsWith(':'))) pendingParent = itemIndent;
    // The width can precede or follow a chomping sign (|2-, >+2).
    const indicator = (value || item).match(/^[|>](?:[+-]?([1-9])?|([1-9])[+-])$/);
    if (indicator) {
      const owner = value ? itemIndent : scalarParent;
      const width = Number(indicator[1] ?? indicator[2]);
      block = { owner, minIndent: width ? owner + width : undefined };
      if (process.env.LOG_LEVEL === 'debug') console.error('[FIX:R8] block scalar at line', index + 1);
      continue;
    }
    if (!/^["']/.test(value)) continue;
    const owner = value !== item ? itemIndent : scalarParent;
    const end = quotedEnd(source, index, owner + 1, value);
    if (process.env.LOG_LEVEL === 'debug' && end > index) {
      console.error('[FIX:R8] quoted continuation lines', end - index, 'at line', index + 1);
    }
    index = end;
  }
  if (lines[0] === '---') lines.shift();
  if (lines.at(-1) === '...') lines.pop();
  return lines;
}

// Keep tool switches strict: malformed opt-in must never select another artifact
// owner or silently disable a required provider. Other namespaces remain opaque.
export function parseToolConfig(raw = '') {
  const lines = toolConfigLines(raw);
  if (lines.some((line) => /^["']aifhub["']|^<<\s*:|^\{|^---|^\.\.\.|^%/.test(line))) throw new Error('unsupported_tool_config');
  const { start, legacy } = findHubSection(lines);
  if (start === undefined) return toolResult(false, {}, null);
  if (!/^aifhub: *$/.test(lines[start])) throw new Error('unsupported_aifhub');
  const end = lines.findIndex((line, index) => index > start && /^\S/.test(line));
  const hub = lines.slice(start + 1, end < 0 ? undefined : end);
  if (hub.some((line) => /\t|^  <<\s*:|^  ["']/.test(line))) throw new Error('unsupported_aifhub');
  const toolStarts = hub.flatMap((line, index) => /^  tools\s*:/.test(line) ? [index] : []);
  if (toolStarts.length > 1) throw new Error('duplicate_tools');
  if (!toolStarts.length) {
    if (hub.some((line) => /\btools\s*:/.test(line))) throw new Error('invalid_tools_indent');
    return toolResult(false, {}, legacy);
  }
  const index = toolStarts[0];
  const next = hub.findIndex((line, position) => position > index && /^  \S/.test(line));
  const body = hub.slice(index + 1, next < 0 ? undefined : next);
  if (/^  tools: +\{\} *$/.test(hub[index])) {
    if (body.length) throw new Error('invalid_empty_tools');
    return toolResult(true, {}, null);
  }
  if (!/^  tools: *$/.test(hub[index])) throw new Error('invalid_tools');
  if (!body.length) throw new Error('invalid_tools');
  const tools = {};
  for (const line of body) {
    const match = line.match(/^    ([a-z][a-z0-9_]*): +(true|false) *$/);
    if (!match || !TOOL_IDS.includes(match[1]) || Object.hasOwn(tools, match[1])) throw new Error('invalid_tool_switch');
    tools[match[1]] = match[2] === 'true';
  }
  return toolResult(true, tools, null);
}

// A leading quote starts the value unless a complete quoted key precedes
// the mapping separator. A colon inside that quote is ordinary text.
function scalarValue(item) {
  if (/^["']/.test(item)) {
    const close = closingQuote(item, item[0], 1);
    if (close < 0) return item;
    const rest = item.slice(close + 1).trimStart();
    return /^:[ \t]/.test(rest) ? rest.slice(1).trimStart() : '';
  }
  const colon = item.search(/:(?=[ \t]|$)/);
  return colon > 0 ? item.slice(colon + 1).trimStart() : '';
}

function closingQuote(line, quote, start) {
  for (let i = start; i < line.length; i++) {
    if (quote === '"' && line[i] === '\\') {
      i++;
    } else if (line[i] === quote) {
      if (quote === "'" && line[i + 1] === "'") i++;
      else return i;
    }
  }
  return -1;
}

function rejectMisplacedHub(line, index) {
  if (!/^\s+aifhub\s*:/.test(line)) return;
  if (process.env.LOG_LEVEL === 'debug') console.error('[FIX:R8] invalid continuation indent at line', index + 1);
  throw new Error('invalid_aifhub_indent');
}

// Inspect raw continuations because # is ordinary text until the closing quote.
// Only skip confirmed continuations outside the managed namespace.
function quotedEnd(lines, index, minIndent, value) {
  const quote = value[0];
  if (closingQuote(value, quote, 1) >= 0) return index;
  for (let i = index + 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    if (line.search(/\S/) < minIndent) {
      rejectMisplacedHub(line, i);
      break;
    }
    if (closingQuote(line, quote, 0) >= 0) return i;
  }
  if (process.env.LOG_LEVEL === 'debug') console.error('[FIX:R8] unconfirmed quoted value at line', index + 1);
  return index;
}

function findHubSection(lines) {
  const debug = process.env.LOG_LEVEL === 'debug';
  if (debug) console.error('[FIX:R6] scanning config lines', lines.length);
  let start;
  let legacy = null;
  const parents = [];
  let inHub = false;
  for (const [index, line] of lines.entries()) {
    const indent = line.search(/\S/);
    const text = line.slice(indent);
    while (parents.length && parents.at(-1).indent >= indent) parents.pop();
    const parent = parents.at(-1);
    if (parent) parent.childIndent ??= indent;
    if (parent?.literal && indent >= parent.childIndent) continue;

    // Only a real child or a sibling at the established width can be an
    // unrelated nested key. A scalar cannot own a deeper mapping.
    const aligned = indent === 0 || (parent?.allowsBlock && parent.childIndent === indent);
    const key = text.match(/^(aifhub|tools|artifactProtocol)\s*:/)?.[1];
    if (indent === 0) {
      inHub = key === 'aifhub';
      if (inHub) {
        if (start !== undefined) throw new Error('duplicate_aifhub');
        start = index;
      }
    } else if (inHub && key === 'artifactProtocol' && (!aligned || parent?.indent === 0)) {
      // Explicit tools override the mode, but a malformed marker must still block writes.
      const marker = aligned && line.match(/^  artifactProtocol: +(["']?)(openspec|ai-factory)\1 *$/);
      if (legacy !== null || !marker) {
        const code = legacy !== null ? 'duplicate_artifact_protocol' : 'invalid_artifact_protocol';
        if (debug) console.error('[FIX:R6]', code, 'at entry', index + 1);
        throw new Error(code);
      }
      legacy = marker[2];
    } else if (key === 'aifhub' || (inHub && key === 'tools')) {
      const misplacedTools = key === 'tools' && parent?.indent === 0 && indent !== 2;
      if (!aligned || misplacedTools || line.slice(0, indent).includes('\t')) {
        if (debug) console.error('[FIX:R6] invalid indentation', key, 'at entry', index + 1);
        throw new Error(key === 'tools' ? 'invalid_tools_indent' : 'invalid_aifhub_indent');
      }
    }

    const colon = text.search(/:(?=[ \t]|$)/);
    const value = text.slice(colon + 1).trimStart();
    const literal = inHub && colon > 0 && value.match(/^[|>][+-]?([1-9])?/);
    const mapping = colon > 0 && (!value || /^[#&!]/.test(value));
    const sequence = /^-(?:$| +[^ ]+:(?: |$))/.test(text);
    parents.push({
      indent,
      allowsBlock: aligned && (mapping || sequence),
      literal: Boolean(literal),
      childIndent: literal?.[1] ? indent + Number(literal[1]) : undefined
    });
  }
  return { start, legacy };
}

function toolResult(explicit, values, legacy) {
  if (process.env.LOG_LEVEL === 'debug') console.error('[FIX:R6] tool config', explicit, Object.keys(values).length);
  const tools = { openspec: legacy === 'openspec', hlv: false, lekalo: false, ...values };
  return { explicit, tools, mode: tools.openspec ? 'openspec' : 'ai-factory' };
}

export async function readToolConfig(rootDir) {
  const bytes = await readProviderFile(rootDir, '.ai-factory/config.yaml', 256 * 1024);
  return parseToolConfig(bytes === null ? '' : new TextDecoder('utf-8', { fatal: true }).decode(bytes));
}

export function toolArtifactPaths(selection, paths = {}) {
  if (!selection.explicit) return paths;
  return { ...paths,
    plans: selection.tools.openspec ? 'openspec/changes' : '.ai-factory/plans',
    specs: selection.tools.openspec ? 'openspec/specs' : '.ai-factory/specs' };
}
