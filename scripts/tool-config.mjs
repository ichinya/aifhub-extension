import { readProviderFile } from './provider-files.mjs';
import { stripYamlInlineComment } from './simple-yaml.mjs';

export const TOOL_IDS = Object.freeze(['openspec', 'hlv', 'lekalo']);

// Strip separated comments before scanning for keys or tabs. Keep indentation
// and fused suffixes such as true#off visible to the strict readers.
export function toolConfigLines(raw) {
  const lines = String(raw).replace(/^\uFEFF/, '').split(/\r?\n/).map((line) => {
    const prefix = stripYamlInlineComment(line);
    return prefix.length === line.length ? line : prefix.trimEnd();
  }).filter((line) => line.trim());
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
    const literal = colon > 0 && value.match(/^[|>][+-]?([1-9])?/);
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
