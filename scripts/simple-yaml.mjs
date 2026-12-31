const UNSAFE_YAML_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const LINE_FEED = String.fromCharCode(10);
const CARRIAGE_RETURN = String.fromCharCode(13);

export function parseSimpleYaml(raw, { onInvalid, parseValue = parseScalar, mappingsOnly = false } = {}) {
  const root = {};
  const stack = [{ indent: -1, value: root, parent: null, key: null }];
  // Report the mapping path before lossy recovery. Existing readers still
  // receive the same permissive result, and diagnostics never include values.
  function invalid(indent, key) {
    if (!onInvalid) return;
    const path = [];
    for (let i = 1; i < stack.length && stack[i].indent < indent; i++) path.push(stack[i].key);
    if (key !== undefined) path.push(key);
    onInvalid(path);
  }
  const source = String(raw ?? '');
  if (process.env.LOG_LEVEL === 'debug' && source.startsWith('\uFEFF')) console.error('[FIX:R1] YAML BOM removed');
  const normalized = source.replace(/^\uFEFF/, '')
    .replaceAll(CARRIAGE_RETURN + LINE_FEED, LINE_FEED)
    .replaceAll(CARRIAGE_RETURN, LINE_FEED);

  for (const rawLine of normalized.split(LINE_FEED)) {
    if (!rawLine.trim() || rawLine.trimStart().startsWith('#')) {
      continue;
    }

    const listMatch = rawLine.match(/^([ \t]*)-[ \t]+(.+?)[ \t]*$/);
    if (listMatch) {
      if (mappingsOnly) continue;
      const indent = listMatch[1].length;
      while (stack.length > 1 && indent <= stack.at(-1).indent) {
        stack.pop();
      }
      const holder = stack.at(-1);
      if (!Array.isArray(holder.value) && holder.parent && holder.key) {
        holder.value = [];
        holder.parent[holder.key] = holder.value;
      }
      if (Array.isArray(holder.value)) {
        holder.value.push(parseScalar(listMatch[2]));
      }
      continue;
    }

    const match = rawLine.match(/^([ \t]*)([A-Za-z0-9_-]+):(?:[ \t]*(.*?))?[ \t]*$/);
    if (!match) {
      invalid(rawLine.length - rawLine.trimStart().length);
      continue;
    }

    const indent = match[1].length;
    const key = match[2];
    // A comment after a mapping key does not turn its children into siblings.
    const rawValue = stripYamlInlineComment(match[3] ?? '').trim();

    if (UNSAFE_YAML_KEYS.has(key)) {
      invalid(indent, key);
      continue;
    }

    while (stack.length > 1 && indent <= stack.at(-1).indent) {
      stack.pop();
    }

    const holder = stack.at(-1);
    const parent = holder.value;
    if (onInvalid) {
      holder.childIndent ??= indent;
      if (Object.hasOwn(parent, key) || Array.isArray(parent) || holder.childIndent !== indent
        || match[1].includes('\t') || (rawValue && !/[ \t]/.test(rawLine[indent + key.length + 1]))) {
        invalid(indent, key);
      }
    }

    if (rawValue.length === 0) {
      parent[key] = {};
      stack.push({ indent, value: parent[key], parent, key });
    } else {
      parent[key] = parseValue(rawValue, onInvalid && (() => invalid(indent, key)));
    }
  }

  return root;
}

function parseScalar(rawValue, onInvalid) {
  const scalar = stripYamlInlineComment(rawValue).trim();
  if (onInvalid && (/^["']|["']$/.test(scalar)
    ? !/^(?:"(?:[^"\\]|\\.)*"|'(?:[^']|'')*')$/.test(scalar)
    : !scalar || /^[!&*[\]{}|>]/.test(scalar) || /:[ \t]/.test(scalar))) {
    onInvalid();
  }
  const value = scalar.replace(/^["']|["']$/g, '');
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^-?[0-9]+$/.test(value)) return Number.parseInt(value, 10);
  return value;
}

export function stripYamlInlineComment(value) {
  let quote = null;
  for (let index = 0; index < String(value).length; index += 1) {
    const character = value[index];
    if ((character === '"' || character === "'") && value.charCodeAt(index - 1) !== 92) {
      quote = quote === character ? null : quote ?? character;
    }
    if (character === '#' && quote === null && (index === 0 || /[ \t]/.test(value[index - 1]))) {
      return value.slice(0, index);
    }
  }
  return String(value);
}
