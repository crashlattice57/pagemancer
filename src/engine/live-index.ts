import { parse, parseExpression, type ParserPlugin } from '@babel/parser';
import { VISITOR_KEYS, type Node } from '@babel/types';
import { parseFragment } from 'parse5';
import { frontmatter, normalize } from './live-normalize.ts';
import type { SourceEntry, SourceFile } from './live-types.ts';

export { frontmatter, normalize };

type Entry = Omit<SourceEntry, 'file' | 'norm'>;
type Emit = ((entry: Entry) => void) & { imports?: string[] };

const excluded = /(?:^|[\\/])(?:node_modules|\.next|dist|build|out|\.git|\.vercel|\.astro|coverage)[\\/]/i;
const ignored = /(?:\.min\.js|\.d\.ts|[-.]lock\.json|(?:^|[\\/])(?:package|tsconfig[^\\/]*|lock)\.json)$/i;
const supported = /\.(?:[jt]sx?|[mc]js|json|astro|vue|svelte|html?|mdx?|mdoc|markdown|ya?ml)$/i;

export function isIndexable(path: string, bytes = 0): boolean {
  return supported.test(path) && !excluded.test(path) && !ignored.test(path) && bytes <= 1_500_000;
}

export function buildIndex(files: SourceFile[], imports?: Map<string, string[]>): SourceEntry[] {
  return files.flatMap(file => {
    const links: string[] = [];
    imports?.set(file.path, links);
    return indexFile(file, imports ? links : undefined);
  });
}

export function indexFile({ path, content }: SourceFile, imports?: string[]): SourceEntry[] {
  const bytes = typeof Buffer === 'undefined' ? new TextEncoder().encode(content).length : Buffer.byteLength(content);
  if (!isIndexable(path, bytes)) return [];
  const entries: SourceEntry[] = [];
  const emit: Emit = entry => entries.push({ file: path, ...entry, norm: normalize(entry.text) });
  emit.imports = imports;
  try {
    if (/\.json$/i.test(path)) scanJson(content, emit);
    else if (/\.(?:astro|vue|svelte|html?)$/i.test(path)) scanMarkup(content, /\.astro$/i.test(path), emit, /\.(?:astro|vue|svelte)$/i.test(path));
    else if (/\.(?:mdx?|mdoc|markdown)$/i.test(path)) scanMarkdown(content, /\.mdx$/i.test(path), emit);
    else if (/\.ya?ml$/i.test(path)) scanYaml(content, emit);
    else scanScript(content, /\.tsx?$/i.test(path), emit);
  } catch {
    // A malformed file must not prevent editing other pages.
    return [];
  }
  return entries.sort((a, b) => a.start - b.start);
}

const ignoredAttributes = new Set([
  'classname', 'class', 'id', 'key', 'ref', 'style', 'type', 'name', 'htmlfor', 'for', 'role', 'rel',
  'target', 'method', 'variant', 'size', 'color', 'as', 'dir', 'lang', 'loading', 'decoding',
  'fetchpriority', 'crossorigin', 'autocomplete', 'inputmode',
]);
/** True for a value that decides what code runs, what is embedded, or where a form goes. */
function isOutside(tag: string | undefined, attr: string | undefined): boolean {
  if (/^(?:formaction|srcdoc)$/i.test(attr ?? '')) return true;
  if (!tag) return false;
  if (/^(?:script|style)$/i.test(tag)) return !attr || /^(?:src|href|__html)$/i.test(attr);
  if (/^(?:iframe|frame|embed|object)$/i.test(tag)) return !attr || /^(?:src|data|href|code)$/i.test(attr);
  return /^(?:form|Form|base|link)$/.test(tag) && /^(?:action|href)$/i.test(attr ?? '');
}

/** Calls whose text tells the computer what to do. What they are given is never wording. */
const commandCalls = new Set([
  'fetch', 'eval', 'Function', 'exec', 'execSync', 'execFile', 'execFileSync', 'spawn', 'spawnSync', 'fork', 'query', 'sql',
  '$queryRaw', '$queryRawUnsafe', '$executeRaw', '$executeRawUnsafe', 'axios', 'setTimeout', 'setInterval', 'readFile', 'readFileSync',
  'writeFile', 'writeFileSync', 'WebSocket', 'EventSource', 'Worker', 'SharedWorker', 'URL', 'createClient', 'importScripts', 'sendBeacon',
]);
const ignoredCalls = new Set(['require', 'cn', 'clsx', 'classNames', 'twMerge', 'cva', 'tw']);

function skipAttribute(name: string): boolean {
  return ignoredAttributes.has(name.toLowerCase()) || /^(?:data-|on)/i.test(name) ||
    /^aria-(?:atomic|busy|checked|disabled|expanded|grabbed|haspopup|hidden|invalid|modal|multiline|multiselectable|pressed|readonly|required|selected)$/i.test(name);
}

function nodeName(node: Node | null | undefined): string | undefined {
  if (node?.type === 'Identifier' || node?.type === 'JSXIdentifier') return node.name;
  if (node?.type === 'StringLiteral') return node.value;
  if (node?.type === 'JSXMemberExpression') return nodeName(node.object) + '.' + node.property.name;
  if (node?.type === 'JSXNamespacedName') return node.namespace.name + ':' + node.name.name;
}

function skipCall(callee: Node): boolean {
  if (callee.type === 'MemberExpression' || callee.type === 'OptionalMemberExpression') {
    return nodeName(callee.object) === 'console' || ignoredCalls.has(nodeName(callee.property) ?? '');
  }
  return ignoredCalls.has(nodeName(callee) ?? '');
}

function calledName(callee: Node): string {
  if (callee.type === 'MemberExpression' || callee.type === 'OptionalMemberExpression') return nodeName(callee.property) ?? '';
  return nodeName(callee) ?? '';
}

function scanScript(content: string, ts: boolean, emit: Emit, expression = false) {
  // Import attributes are on by default in Babel 8, which dropped the plugin from its types.
  const plugins: ParserPlugin[] = ['jsx', 'decorators-legacy', 'importAttributes' as ParserPlugin];
  if (ts) plugins.push('typescript');
  const options = { sourceType: 'unambiguous' as const, plugins, errorRecovery: true, allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true };
  const ast = expression ? parseExpression(content, options) : parse(content, options);
  if (ast.errors?.length) return [];

  function walk(node: Node, hint?: string, tag?: string, attr?: string, directAttribute = false) {
    switch (node.type) {
      case 'ImportDeclaration':
        if (node.importKind !== 'type') emit.imports?.push(node.source.value);
        return;
      case 'ImportExpression':
        if (node.source.type === 'StringLiteral') emit.imports?.push(node.source.value);
        return;
      case 'ExportAllDeclaration':
        if (node.exportKind !== 'type') emit.imports?.push(node.source.value);
        return;
      case 'Directive':
        return;
      case 'ExportNamedDeclaration':
        if (node.source && node.exportKind !== 'type') emit.imports?.push(node.source.value);
        if (node.declaration) walk(node.declaration, hint);
        return;
      case 'CallExpression':
      case 'OptionalCallExpression':
        if (nodeName(node.callee) === 'require' && node.arguments[0]?.type === 'StringLiteral') emit.imports?.push(node.arguments[0].value);
        if (skipCall(node.callee)) return;
        break;
      case 'NewExpression':
        break;
      case 'TaggedTemplateExpression':
        if (skipCall(node.tag) || commandCalls.has(calledName(node.tag))) return;
        break;
      case 'BinaryExpression':
        if (['===', '!==', '==', '!='].includes(node.operator) ||
            [node.left, node.right].some(side => side.type === 'UnaryExpression' && side.operator === 'typeof')) return;
        break;
      case 'VariableDeclarator':
        hint = nodeName(node.id) ?? hint;
        break;
      case 'FunctionDeclaration':
      case 'FunctionExpression':
        hint = nodeName(node.id) ?? hint;
        break;
      case 'ObjectMethod':
      case 'ClassMethod':
        hint = nodeName(node.key) ?? hint;
        break;
      case 'ObjectProperty':
        walk(node.value, hint, tag, nodeName(node.key));
        return;
      case 'JSXElement':
        tag = nodeName(node.openingElement.name);
        break;
      case 'JSXAttribute': {
        const name = nodeName(node.name);
        if (node.value && name && !skipAttribute(name)) walk(node.value, hint, tag, name, true);
        return;
      }
      case 'JSXExpressionContainer':
      case 'TSAsExpression':
      case 'TSNonNullExpression':
      case 'TSSatisfiesExpression':
      case 'TSInstantiationExpression':
      case 'TSTypeAssertion':
        walk(node.expression, hint, tag, attr);
        return;
      case 'JSXText': {
        const text = node.value.split(/\r\n?|\n/).map(line => line.trim()).filter(Boolean).join(' ');
        if (text) emit({ kind: 'jsx-text', start: node.start!, end: node.end!, text, hint: tag ?? hint, ...(isOutside(tag, undefined) ? { outside: true } : {}) });
        return;
      }
      case 'TemplateLiteral':
      case 'StringLiteral': {
        if (node.type === 'TemplateLiteral' && node.expressions.length) break;
        const text = node.type === 'StringLiteral' ? node.value : node.quasis[0].value.cooked;
        if (text == null || text.trim().length < 2) return;
        const kind = directAttribute ? 'jsx-attr' : node.type === 'TemplateLiteral' ? 'template' : 'string';
        const quote = content[node.start!] as SourceEntry['quote'];
        emit({ kind, start: node.start! + 1, end: node.end! - 1, text, quote, attr, hint: directAttribute ? tag : hint,
          ...(isOutside(tag, attr) ? { outside: true } : {}) });
        return;
      }
      case 'TSEnumDeclaration':
      case 'TSEnumBody':
      case 'TSEnumMember':
        break;
      default:
        if (node.type.startsWith('TS')) return;
    }

    const command = (node.type === 'CallExpression' || node.type === 'OptionalCallExpression' || node.type === 'NewExpression') &&
      commandCalls.has(calledName(node.callee));
    for (const key of VISITOR_KEYS[node.type]) {
      if (key === 'key' || (node.type === 'SwitchCase' && key === 'test') ||
          (node.type === 'TSEnumMember' && key === 'id')) continue;
      const child = (node as unknown as Record<string, Node | Node[] | null>)[key];
      if (Array.isArray(child)) {
        for (const item of child) {
          if (command && key === 'arguments' && item && /^(?:StringLiteral|TemplateLiteral|BinaryExpression)$/.test(item.type)) continue;
          if (item) walk(item, hint, tag);
        }
      } else if (child) walk(child, hint, tag);
    }
  }
  walk(ast.type === 'File' ? ast.program : ast);
}

/** Scan a piece of code that sits inside another file (a script block, a {expression}), keeping file positions. */
function scanInner(content: string, start: number, end: number, emit: Emit, expression: boolean) {
  const { start: from, end: to, raw } = trimmed(content, start, end);
  if (!raw) return;
  try {
    const inner: Emit = entry => emit({ ...entry, start: entry.start + from, end: entry.end + from });
    inner.imports = emit.imports;
    scanScript(raw, true, inner, expression);
  } catch {
    // Not plain code (a template block such as {#each}): nothing to pick up here.
  }
  void to;
}

function scanJson(content: string, emit: Emit) {
  JSON.parse(content.charCodeAt(0) === 0xfeff ? content.slice(1) : content); // Validate first, including escape sequences and nesting.
  const parents: (string | undefined)[] = [];
  let key: string | undefined;
  for (const token of content.matchAll(/"(?:\\.|[^"\\])*"|[[\]{},]/g)) {
    const raw = token[0];
    if (raw === '[' || raw === '{') {
      parents.push(raw === '[' ? key ?? parents.at(-1) : undefined);
      key = undefined;
    } else if (raw === ']' || raw === '}') {
      parents.pop();
      key = undefined;
    } else if (raw === ',') {
      key = undefined;
    } else {
      const end = token.index + raw.length;
      let next = end;
      while (/\s/.test(content[next])) next++;
      if (content[next] === ':') key = JSON.parse(raw);
      else emit({ kind: 'json-string', start: token.index + 1, end: end - 1, text: JSON.parse(raw),
        attr: key ?? parents.at(-1), quote: '"' });
    }
  }
}

export function decodeHtml(raw: string): string {
  if (!raw.includes('&')) return raw;
  const fragment = parseFragment(raw.replaceAll('<', '&lt;'));
  return fragment.childNodes.map(node => 'value' in node ? node.value : '').join('');
}

function trimmed(content: string, start: number, end: number) {
  while (start < end && /\s/.test(content[start])) start++;
  while (end > start && /\s/.test(content[end - 1])) end--;
  return { start, end, raw: content.slice(start, end) };
}

export function afterExpression(content: string, start: number): number {
  let depth = 1;
  let quote = '';
  for (let i = start + 1; i < content.length; i++) {
    const char = content[i];
    if (quote) {
      if (char === '\\') i++;
      else if (char === quote) quote = '';
    } else if (/['"`]/.test(char)) quote = char;
    else if (char === '{') depth++;
    else if (char === '}' && --depth === 0) return i + 1;
  }
  return content.length;
}

const editableAttribute = /^(?:alt|title|placeholder|aria-label|content|label|href|src|value)$/i;

export function afterTag(content: string, start: number, emit?: Emit, code = false): number {
  if (content.startsWith('<!--', start)) {
    const close = content.indexOf('-->', start + 4);
    return close < 0 ? content.length : close + 3;
  }
  const tag = /<([/!]?)([\w:.-]+)/y;
  tag.lastIndex = start;
  const match = tag.exec(content);
  if (!match) return start;
  const name = match[2];
  let i = tag.lastIndex;
  const attribute = /([^\s=/>"'{]+)\s*=\s*(["'])/y;
  while (i < content.length && content[i] !== '>') {
    if (content[i] === '{') {
      const close = afterExpression(content, i);
      if (code && emit) scanInner(content, i + 1, close - 1, emit, true);
      i = close;
      continue;
    }
    attribute.lastIndex = i;
    const field = attribute.exec(content);
    if (!field) {
      while (i < content.length && !/[\s>{]/.test(content[i])) i++;
      if (/\s/.test(content[i])) i++;
      continue;
    }
    const begin = attribute.lastIndex;
    const end = content.indexOf(field[2], begin);
    if (end < 0) return content.length;
    const attr = field[1].toLowerCase();
    if (emit && !match[1] && editableAttribute.test(attr)) {
      emit({ kind: 'markup-attr', start: begin, end, text: decodeHtml(content.slice(begin, end)),
        attr, ...(/^img$/i.test(name) ? { imageStart: start } : {}), quote: field[2] as '"' | "'", hint: name,
        ...(isOutside(name, attr) ? { outside: true } : {}) });
    }
    i = end + 1;
  }
  if (!match[1] && /^(script|style)$/i.test(name) && content[i - 1] !== '/') {
    const closing = new RegExp('</' + name + '\\s*>', 'ig');
    closing.lastIndex = i + 1;
    const close = closing.exec(content);
    // The code block of a component holds wording too (a heading kept in a variable, a list of items).
    if (code && emit && /^script$/i.test(name) && !/type\s*=\s*["'](?!module|text\/javascript)/i.test(content.slice(start, i))) {
      scanInner(content, i + 1, close ? close.index : content.length, emit, false);
    }
    return close ? closing.lastIndex : content.length;
  }
  return Math.min(i + 1, content.length);
}

function scanMarkup(content: string, astro: boolean, emit: Emit, code = astro) {
  const header = astro ? frontmatter(content) : null;
  let i = header?.index === 0 ? header[0].length : 0;
  if (header?.index === 0) {
    const from = content.indexOf(header[1], 3);
    scanInner(content, from, from + header[1].length, emit, false);
  }
  while (i < content.length) {
    if (content[i] === '{') {
      const close = afterExpression(content, i);
      if (code) scanInner(content, i + 1, close - 1, emit, true);
      i = close;
    } else if (content[i] === '}') {
      i++;
    } else if (content[i] === '<' && /[a-z!\/]/i.test(content[i + 1])) {
      i = Math.max(i + 1, afterTag(content, i, emit, code));
    } else {
      const from = i++;
      while (i < content.length && !/[<{}]/.test(content[i])) i++;
      const { start, end, raw } = trimmed(content, from, i);
      const text = decodeHtml(raw);
      if (text.trim()) emit({ kind: 'markup-text', start, end, text });
    }
  }
}

function yamlField(line: string, offset: number, emit: Emit) {
  const field = /^\s*([\w.-]+):[ \t]+/.exec(line);
  if (!field) return;
  const start = offset + field[0].length;
  const raw = line.slice(field[0].length).trimEnd();
  const quoted = /^(?:"((?:\\.|[^"\\])*)"|'((?:''|[^'])*)')\s*(?:#.*)?$/.exec(raw);
  const attr = field[1];
  if (quoted) {
    const quote = raw[0] as '"' | "'";
    const value = quoted[1] ?? quoted[2];
    let text = value;
    if (quote === "'") text = value.replaceAll("''", "'");
    else {
      try { text = JSON.parse('"' + value + '"'); } catch { return; }
    }
    emit({ kind: 'md-text', start: start + 1, end: start + 1 + value.length, text, quote, attr });
  } else {
    const text = raw.replace(/(?:^|\s+)#.*$/, '').trimEnd();
    if (!text || /^(?:["'|>[{#&!]|(?:true|false|null|~|[-+]?\d+(?:\.\d+)?|\d{4}-\d{2}-\d{2}.*)$)/i.test(text)) return;
    emit({ kind: 'md-text', start, end: start + text.length, text, attr });
  }
}

const yamlPlain = /^(?:["'|>[{#&!*%@`]|(?:true|false|null|~|[-+]?\d+(?:\.\d+)?|\d{4}-\d{2}-\d{2}.*)$)/i;

/**
 * One line of YAML beyond the plain "key: value": list items, "- key: value" and the lines of a text
 * block ("key: |"). Returns true when the line was handled.
 */
function yamlExtra(line: string, offset: number, state: { block: number; key: string; parent: string }, emit: Emit): boolean {
  const indent = /^\s*/.exec(line)![0].length;
  if (state.block >= 0) {
    if (!line.trim()) return true;
    if (indent > state.block) {
      const text = line.trim();
      emit({ kind: 'yaml-text', start: offset + indent, end: offset + indent + text.length, text, attr: state.key, block: true });
      return true;
    }
    state.block = -1;
  }
  const m = /^(\s*(?:-\s+)*)(?:([\w.-]+):(?:[ \t]+|$))?(.*)$/.exec(line);
  if (!m) return false;
  const [, lead, key, rest] = m;
  if (key && /^[|>][-+\d]*\s*$/.test(rest)) {
    state.block = lead.length;
    state.key = key;
    return true;
  }
  if (key && !rest.trim()) {
    state.parent = key;
    return true;
  }
  const item = lead.includes('-');
  if (!item) return false;
  const raw = rest.trimEnd();
  if (!raw) return true;
  const start = offset + line.length - rest.length;
  const attr = key || state.parent || undefined;
  const quoted = /^(?:"((?:\\.|[^"\\])*)"|'((?:''|[^'])*)')\s*(?:#.*)?$/.exec(raw);
  if (quoted) {
    const quote = raw[0] as '"' | "'";
    const value = quoted[1] ?? quoted[2];
    let text = value;
    if (quote === "'") text = value.replaceAll("''", "'");
    else {
      try { text = JSON.parse('"' + value + '"'); } catch { return true; }
    }
    emit({ kind: 'yaml-text', start: start + 1, end: start + 1 + value.length, text, quote, attr });
    return true;
  }
  const text = raw.replace(/(?:^|\s+)#.*$/, '').trimEnd();
  if (!text || text.length < 2 || yamlPlain.test(text)) return true;
  emit({ kind: 'yaml-text', start, end: start + text.length, text, attr });
  return true;
}

function scanYaml(content: string, emit: Emit) {
  const state = { block: -1, key: '', parent: '' };
  for (const match of content.matchAll(/[^\n]+/g)) {
    const line = match[0].replace(/\r$/, '');
    if (/^\s*(?:#|---|\.\.\.)/.test(line)) continue;
    if (!yamlExtra(line, match.index, state, emit)) yamlField(line, match.index, emit);
  }
}

function mdValue(raw: string) {
  return decodeHtml(raw.replace(/\\([\\*_`[\]<>~|()])/g, '$1'));
}

function inlineMarkdown(line: string, offset: number, mdx: boolean, emit: Emit) {
  function add(from: number, to: number, attr?: string, code = false) {
    const { start, end, raw } = trimmed(line, from, to);
    if (raw) emit({ kind: 'md-text', start: offset + start, end: offset + end,
      text: code ? raw : mdValue(raw), attr, quote: code ? '`' : undefined });
  }

  let start = 0;
  let i = 0;
  const link = /(!?)\[((?:\\.|[^\]\\])*)\]\(\s*<?((?:\\.|[^\s()<>\\]|\([^()]*\))*)>?(?:\s+["'][^"']*["'])?\s*\)/y;
  while (i < line.length) {
    const char = line[i];
    if (char === '\\') {
      i += 2;
      continue;
    }
    if (char === '[' || char === '!') {
      link.lastIndex = i;
      const found = link.exec(line);
      if (found) {
        add(start, i);
        const image = !!found[1];
        const label = i + 1 + found[1].length;
        if (image) add(label, label + found[2].length, 'alt');
        else inlineMarkdown(found[2], offset + label, mdx, emit);
        const url = line.indexOf(found[3], label + found[2].length + 2);
        add(url, url + found[3].length, image ? 'src' : 'href');
        start = i = link.lastIndex;
        continue;
      }
    }
    if (char === '`') {
      let end = i + 1;
      while (line[end] === '`') end++;
      const close = line.indexOf(line.slice(i, end), end);
      if (close >= 0) {
        add(start, i);
        add(end, close, undefined, true);
        start = i = close + end - i;
        continue;
      }
    }
    if ((mdx && char === '{') || char === '<') {
      const next = char === '{' ? afterExpression(line, i) : afterTag(line, i);
      if (next > i) {
        add(start, i);
        start = i = next;
        continue;
      }
    }
    const insideWord = char === '_' && /\w/.test(line[i - 1] ?? '') && /\w/.test(line[i + 1] ?? '');
    if (!insideWord && (char === '*' || char === '_' || char === '|' || line.startsWith('~~', i))) {
      add(start, i);
      i += char === '~' ? 2 : 1;
      start = i;
    } else i++;
  }
  add(start, line.length);
}

function scanMarkdown(content: string, mdx: boolean, emit: Emit) {
  const header = frontmatter(content);
  const headerEnd = header?.index === 0 ? header[0].length : 0;
  let fence = '';
  let skipTo = 0;
  const yaml = { block: -1, key: '', parent: '' };
  const field: Emit = entry => emit({ ...entry, header: true });
  for (const match of content.matchAll(/[^\n]+/g)) {
    const line = match[0].replace(/\r$/, '');
    let offset = match.index;
    if (offset < headerEnd) {
      if (!/^---/.test(line) && !yamlExtra(line, offset, yaml, field)) yamlField(line, offset, field);
      continue;
    }
    // Markdoc tags on their own line are layout, not wording.
    if (/^\s*\{%.*%\}\s*$/.test(line)) continue;
    if (offset + line.length <= skipTo) continue;
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && line.trim() === marker) fence = '';
      continue;
    }
    if (marker) {
      fence = marker;
      continue;
    }
    if (/^\s*(?:[-*_ ]{3,}|[| :\t-]*---[| :\t-]*)$/.test(line) || (mdx && /^\s*(?:import|export)\b/.test(line))) continue;
    const prefix = /^(?:\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+))*/.exec(line)![0];
    offset = Math.max(offset + prefix.length, skipTo);
    const end = match.index + line.length;
    if (mdx) {
      for (let j = offset; j < end; j++) {
        if (content[j] !== '<' || content[j - 1] === '\\') continue;
        const next = afterTag(content, j);
        if (next > end) {
          skipTo = next;
          inlineMarkdown(content.slice(offset, j), offset, mdx, emit);
          break;
        }
        j = Math.max(j, next - 1);
      }
    }
    if (skipTo <= end) inlineMarkdown(content.slice(offset, end), offset, mdx, emit);
  }
}
