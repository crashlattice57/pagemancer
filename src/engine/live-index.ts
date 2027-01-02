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
    else if (/\.(?:astro|vue|svelte|html?)$/i.test(path)) scanMarkup(content, /\.astro$/i.test(path), emit, /\.(?:astro|vue|svelte)$/i.test(path), /\.vue$/i.test(path));
    else if (/\.(?:mdx?|mdoc|markdown)$/i.test(path)) scanMarkdown(content, /\.mdx$/i.test(path), emit);
    else if (/\.ya?ml$/i.test(path)) scanYaml(content, emit);
    else scanScript(content, /\.tsx?$/i.test(path), emit);
  } catch {
    // A malformed file must not prevent editing other pages.
    return [];
  }
  markTwins(content, entries);
  return entries.sort((a, b) => a.start - b.start);
}

/** { price: 10, perPage: 10 }: a 10 on the page could be either. */
function markTwins(content: string, entries: SourceEntry[]) {
  const seen = new Map<string, Map<number, string[]>>();
  for (const e of entries) {
    if (e.kind !== 'number' || !e.within) continue;
    const [from, to] = e.within;
    let names = seen.get(from + ':' + to);
    if (!names) {
      seen.set(from + ':' + to, (names = new Map()));
      // A record this long is not one that is shown as a card or a row.
      if (to - from <= 20_000) for (const m of content.slice(from, to).matchAll(/(?<![\w.])\d+(?:\.\d+)?(?![\w.])/g)) {
        const at = from + m.index;
        const name = /([\w$-]*)["']?\s*:\s*["']?$/.exec(content.slice(Math.max(from, at - 60), at))?.[1] ?? '';
        names.set(Number(m[0]), [...(names.get(Number(m[0])) ?? []), name].slice(0, 20));
      }
    }
    const all = names.get(Number(e.text)) ?? [];
    if (all.length !== 1) e.twin = !all.length || all.filter((name) => !name || /price|cost|amount|fee|rate|total|value|sale|from/i.test(name)).length > 1 ? 'price' : true;
  }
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
/** Names of values that are numbers people read, and not a size, a position or a time in milliseconds. */
const readWords = /^(?:price|cost|amount|fee|rate|rating|total|count|year|reviews?|stats?|value|number|qty|quantity|discount|percent|percentage|salary|age|score|stock|capacity|seats|guests|servings|calories|sqft|beds|baths|founded|since)$/i;
/** What may stand before one of them: "unitPrice", "reviewCount". Any other word makes it a name the code goes by. */
const numberKinds = /^(?:unit|base|sale|regular|original|old|new|starting|start|list|full|member|monthly|yearly|annual|weekly|daily|hourly|nightly|average|avg|review|year|child|adult|senior|family|ticket|star|guest|room|seat|delivery|shipping|service|special|entry|in)$/i;
/** Goes by whole words: "storage" does not end in "age", and "retryCount" is for the code. */
function readNumber(name: string): boolean {
  const words = name.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+/g) ?? [];
  return readWords.test(words.pop() ?? '') && words.every((w) => numberKinds.test(w));
}
/** Attributes and props that hold words for a person, whatever element they are on. */
const wordAttribute = /^(?:alt|title|placeholder|label|caption|description|heading|headline|subheading|subtitle|text|message|aria-(?:label|description|placeholder|valuetext|roledescription))$/i;
/** The elements whose text is always read by people. What a component of the site does with its text, nothing here can tell. */
const wordElements = new Set(('h1 h2 h3 h4 h5 h6 p span a button li dt dd td th caption label legend figcaption blockquote div section article header footer main aside nav ' +
  'summary option optgroup strong em b i u s small big mark sup sub abbr cite q time address del ins code pre kbd samp output data var title').split(' '));
/** And those that say something in an attribute. */
const sayingElements = new Set([...wordElements, 'img', 'input', 'textarea', 'select', 'area', 'svg', 'form', 'table', 'ul', 'ol', 'dl', 'fieldset', 'figure', 'video', 'audio', 'track']);
const partOf = (before: boolean, after: boolean, whole: number): Pick<Entry, 'part' | 'whole'> =>
  before || after ? { part: before ? after ? '<>' : '<' : '>', whole } : {};
/** A stretch of `text with ${something} in it` that looks like an address, a style or a class name, and not like wording. */
const isCode = (text: string) =>
  !/\s/.test(text) || /[{}]|[\w-]=["'\w]|[=!]==?|=>|^\s*[\w-]+:[^;]*;|;\s*[\w-]+:|;\s*$|<[a-z/!]|:\/\/|^\s*[\w-]+\(|\d(?:px|r?em|vh|vw|%|deg|ms)\b|\bvar\(|^\s*(?:px|r?em|vh|vw|deg|ms|solid|dashed|ease)\b|^(?:GET|POST|PUT|PATCH|DELETE|SELECT|INSERT|UPDATE|Bearer|Basic)\b/.test(text);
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

/**
 * `place` is for a piece of code inside a template: 'text' when what it gives is shown as words, 'code' when it is not.
 * `strict` leaves every string that isn't shown as words to an owner.
 */
function scanScript(content: string, ts: boolean, emit: Emit, expression = false, place: 'text' | 'code' = 'code', strict = false) {
  // Import attributes are on by default in Babel 8, which dropped the plugin from its types.
  const plugins: ParserPlugin[] = ['jsx', 'decorators-legacy', 'importAttributes' as ParserPlugin];
  if (ts) plugins.push('typescript');
  const options = { sourceType: 'unambiguous' as const, plugins, errorRecovery: true, allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true };
  const ast = expression ? parseExpression(content, options) : parse(content, options);
  if (ast.errors?.length) return [];

  /** Strings joined with something that is not a string: 'Copyright ' + year. */
  const beside = new WeakMap<Node, Pick<Entry, 'part' | 'whole'>>();
  function addends(node: Node): Node[] {
    return node.type === 'BinaryExpression' && node.operator === '+' ? [...addends(node.left), ...addends(node.right)] : [node];
  }

  let record: [number, number] | undefined;

  /** Expressions whose text goes on the page as words. React, Vue, Svelte and Astro never read those as HTML. */
  const shown = new WeakSet<Node>();
  function show(node: Node) {
    shown.add(node);
    if (node.type === 'ConditionalExpression') {
      show(node.consequent);
      show(node.alternate);
    } else if (node.type === 'LogicalExpression') {
      show(node.left);
      show(node.right);
    } else if (/^(?:TSAsExpression|TSNonNullExpression|TSSatisfiesExpression|ParenthesizedExpression)$/.test(node.type)) show((node as unknown as { expression: Node }).expression);
    else if (node.type === 'CallExpression' && !node.arguments.length && node.callee.type === 'MemberExpression' && /^(?:trim|toUpperCase|toLowerCase|toString)$/.test(nodeName(node.callee.property) ?? '')) show(node.callee.object);
  }
  function walk(node: Node, hint?: string, tag?: string, attr?: string, directAttribute = false) {
    switch (node.type) {
      case 'ObjectExpression': {
        const outer = record;
        record = [node.start!, node.end!];
        for (const property of node.properties) walk(property, hint, tag);
        record = outer;
        return;
      }
      case 'ArrayExpression':
        for (const item of node.elements) if (item) walk(item, hint, tag);
        return;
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
        if (node.operator === '+' && !beside.has(node)) {
          const all = addends(node);
          const inner = (n: Node) => {
            if (n.type !== 'BinaryExpression' || n.operator !== '+') return;
            beside.set(n, {});
            inner(n.left);
            inner(n.right);
          };
          inner(node);
          all.forEach((n, i) => n.type === 'StringLiteral' && beside.set(n, partOf(i > 0, i < all.length - 1, node.start!)));
        }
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
        if (node.value.type === 'NumericLiteral' && readNumber(nodeName(node.key) ?? '')) {
          const { start, end } = node.value;
          const text = content.slice(start!, end!);
          if (/^\d+(?:\.\d+)?$/.test(text)) emit({ kind: 'number', start: start!, end: end!, text, attr: nodeName(node.key), hint, within: record });
          return;
        }
        walk(node.value, hint, tag, nodeName(node.key));
        return;
      case 'JSXElement':
        tag = nodeName(node.openingElement.name);
        break;
      case 'JSXAttribute': {
        const name = nodeName(node.name);
        if (node.value?.type === 'JSXExpressionContainer' && wordAttribute.test(name ?? '') && sayingElements.has(tag ?? '')) show(node.value.expression);
        if (node.value && name && !skipAttribute(name)) walk(node.value, hint, tag, name, true);
        return;
      }
      case 'JSXExpressionContainer':
        if (!directAttribute && wordElements.has(tag ?? '')) show(node.expression);
        walk(node.expression, hint, tag, attr);
        return;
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
        if (node.type === 'TemplateLiteral' && node.expressions.length) {
          const last = node.quasis.length - 1;
          // A tag can begin in one stretch and end in the next, so none of it is for an editor.
          const html = node.quasis.some((q) => /<[a-z!/?]/i.test(q.value.cooked ?? '<a'));
          node.quasis.forEach((q, i) => {
            const words = q.value.cooked;
            if (words == null || !/\p{L}{2,}/u.test(words)) return;
            emit({ kind: 'template', start: q.start!, end: q.end!, text: words, quote: '`', attr, hint: directAttribute ? tag : hint,
              ...partOf(i > 0, i < last, node.start!), ...(isOutside(tag, attr) || isCode(words) || html || !shown.has(node) ? { outside: true } : {}) });
          });
          break;
        }
        const text = node.type === 'StringLiteral' ? node.value : node.quasis[0].value.cooked;
        if (text == null || text.trim().length < 2) return;
        const kind = directAttribute ? 'jsx-attr' : node.type === 'TemplateLiteral' ? 'template' : 'string';
        const quote = content[node.start!] as SourceEntry['quote'];
        emit({ kind, start: node.start! + 1, end: node.end! - 1, text, quote, attr, hint: directAttribute ? tag : hint,
          ...beside.get(node), ...(isOutside(tag, attr) || (strict && !shown.has(node)) ? { outside: true } : {}) });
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
  if (ast.type !== 'File' && place === 'text') show(ast);
  walk(ast.type === 'File' ? ast.program : ast);
}

/** Scan a piece of code that sits inside another file (a script block, a {expression}), keeping file positions. */
function scanInner(content: string, start: number, end: number, emit: Emit, expression: boolean, place: 'text' | 'code' = 'code', strict = false) {
  const { start: from, end: to, raw } = trimmed(content, start, end);
  if (!raw) return;
  try {
    const inner: Emit = entry => emit({ ...entry, start: entry.start + from, end: entry.end + from,
      ...(entry.whole === undefined ? {} : { whole: entry.whole + from }), ...(entry.within ? { within: [entry.within[0] + from, entry.within[1] + from] } : {}) });
    inner.imports = emit.imports;
    scanScript(raw, true, inner, expression, place, strict);
  } catch {
    // Not plain code (a template block such as {#each}): nothing to pick up here.
  }
  void to;
}

function scanJson(content: string, emit: Emit) {
  JSON.parse(content.charCodeAt(0) === 0xfeff ? content.slice(1) : content); // Validate first, including escape sequences and nesting.
  const parents: (string | undefined)[] = [];
  const records: [number, number][] = [];
  let key: string | undefined;
  for (const token of content.matchAll(/"(?:\\.|[^"\\])*"|[[\]{},]|\d[\d.eE+-]*/g)) {
    const raw = token[0];
    if (/^\d/.test(raw)) {
      if (key && readNumber(key) && /^\d+(?:\.\d+)?$/.test(raw) && content[token.index - 1] !== '-') emit({ kind: 'number', start: token.index, end: token.index + raw.length, text: raw, attr: key, within: records.at(-1) });
      continue;
    }
    if (raw === '{') records.push([token.index, content.length]);
    if (raw === '}') {
      const ended = records.pop();
      if (ended) ended[1] = token.index + 1;
    }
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

/**
 * Strings in a Vue template. Vue turns HTML signs into characters before it runs the code, so a string that holds
 * a sign for a quote is not one string. Only what the writer itself puts there is taken for wording.
 */
function vueStrings(content: string, inside: NonNullable<SourceEntry['inside']>, emit: Emit): Emit {
  return entry => {
    const raw = content.slice(entry.start, entry.end);
    const signs = raw.replace(/&amp;/g, '').replace(/&(?:quot|apos);/g, sign => ((sign === '&quot;' ? '"' : "'") === inside ? '' : sign));
    if (/&[a-z#]/i.test(signs) || /\\\d/.test(raw) || (inside === '{' && (/<[a-z/!?]/i.test(raw) || raw.includes('}')))) return;
    emit({ ...entry, text: decodeHtml(entry.text), ...(entry.kind === 'string' || entry.kind === 'template' ? { inside } : {}) });
  };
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
      // Astro and Svelte: title={`Map of ${park}`}.
      const named = /([\w:.-]+)=$/.exec(content.slice(Math.max(start, i - 60), i))?.[1];
      if (code && emit) scanInner(content, i + 1, close - 1, emit, true, named && wordAttribute.test(named) && sayingElements.has(name) ? 'text' : 'code');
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
    const bound = /^(?::|v-bind:)([\w-]+)$/.exec(attr)?.[1];
    if (bound && code && emit && !match[1] && /['`]/.test(content.slice(begin, end)) && !skipAttribute(bound)) {
      // Vue: :label="'Park guide'". The words sit in quotes inside other quotes, so what is typed there is kept from ending either.
      const inner = vueStrings(content, field[2] as '"' | "'", entry => emit({ ...entry, attr: entry.attr ?? bound, ...(isOutside(name, bound) ? { outside: true } : {}) }));
      scanInner(content, begin, end, inner, true, wordAttribute.test(bound) && sayingElements.has(name) ? 'text' : 'code', true);
    }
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

function scanMarkup(content: string, astro: boolean, emit: Emit, code = astro, vue = false) {
  const header = astro ? frontmatter(content) : null;
  let i = header?.index === 0 ? header[0].length : 0;
  if (header?.index === 0) {
    const from = content.indexOf(header[1], 3);
    scanInner(content, from, from + header[1].length, emit, false);
  }
  // Where the sentence being read began, and whether something was filled in just before this point.
  let whole = -1;
  let before = false;
  // The elements this point is in, the nearest last.
  const inside: string[] = [];
  while (i < content.length) {
    if (content[i] === '{') {
      const close = afterExpression(content, i);
      // Vue writes {{ like this }}.
      const two = vue && content[i + 1] === '{' && content[close - 2] === '}' ? 1 : 0;
      if (code) scanInner(content, i + 1 + two, close - 1 - two, two ? vueStrings(content, '{', emit) : emit, true, wordElements.has(inside[inside.length - 1]) ? 'text' : 'code', !!two);
      // {#if} and {/each} are layout. They put no words beside these.
      const layout = /^\{\s*[#/:@%]/.test(content.slice(i, i + 12));
      if (whole < 0 || layout) whole = layout ? -1 : i;
      before = !layout;
      i = close;
    } else if (content[i] === '}') {
      i++;
    } else if (content[i] === '<' && /[a-z!\/]/i.test(content[i + 1])) {
      const tag = /^<(\/?)([\w:.-]+)/.exec(content.slice(i, i + 200));
      i = Math.max(i + 1, afterTag(content, i, emit, code));
      // afterTag has read a script or a style to its end.
      if (tag?.[1]) {
        let at = inside.length - 1;
        while (at >= 0 && at > inside.length - 200 && inside[at] !== tag[2]) at--;
        if (at >= 0 && inside[at] === tag[2]) inside.length = at;
      } else if (tag && !(vue && tag[2] === 'template') && content[i - 2] !== '/' && !/^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr|script|style)$/i.test(tag[2])) inside.push(tag[2]);
      whole = -1;
      before = false;
    } else {
      const from = i++;
      while (i < content.length && !/[<{}]/.test(content[i])) i++;
      const { start, end, raw } = trimmed(content, from, i);
      const text = decodeHtml(raw);
      if (whole < 0) whole = from;
      const after = content[i] === '{' && !/^\{\s*[#/:@%]/.test(content.slice(i, i + 12));
      if (text.trim()) emit({ kind: 'markup-text', start, end, text, ...partOf(before, after, whole) });
      if (text.trim()) before = false;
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
    if (/^\d+(?:\.\d+)?$/.test(text) && readNumber(attr)) return emit({ kind: 'number', start, end: start + text.length, text, attr });
    if (!text || /^(?:["'|>[{#&!]|(?:true|false|null|~|[-+]?\d+(?:\.\d+)?|\d{4}-\d{2}-\d{2}.*)$)/i.test(text)) return;
    emit({ kind: 'md-text', start, end: start + text.length, text, attr });
  }
}

const yamlPlain = /^(?:["'|>[{#&!*%@`]|(?:true|false|null|~|[-+]?\d+(?:\.\d+)?|\d{4}-\d{2}-\d{2}.*)$)/i;

/**
 * One line of YAML beyond the plain "key: value": list items, "- key: value" and the lines of a text
 * block ("key: |"). Returns true when the line was handled.
 */
function yamlExtra(line: string, offset: number, state: { block: number; key: string; parent: string; whole?: number }, emit: Emit): boolean {
  const indent = /^\s*/.exec(line)![0].length;
  if (state.block >= 0) {
    if (!line.trim()) return true;
    if (indent > state.block) {
      const text = line.trim();
      // The site runs these lines together, so each is one stretch of what the page says.
      if (state.whole === undefined) state.whole = offset;
      emit({ kind: 'yaml-text', start: offset + indent, end: offset + indent + text.length, text, attr: state.key, block: true, ...partOf(true, true, state.whole) });
      return true;
    }
    state.block = -1;
  }
  const m = /^(\s*(?:-\s+)*)(?:([\w.-]+):(?:[ \t]+|$))?(.*)$/.exec(line);
  if (!m) return false;
  const [, lead, key, rest] = m;
  if (key && /^[|>][-+\d]*\s*$/.test(rest)) {
    state.block = lead.length;
    state.whole = undefined;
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

export function mdValue(raw: string) {
  return decodeHtml(raw.replace(/\\([\\*_`[\]<>~|()])/g, '$1'));
}

/** Lines that run together on the page, without the marks of a quote they begin with. */
function oneLine(text: string): string {
  if (!text.includes('\n')) return text;
  const lines = text.split('\n');
  return lines.map((line, n) => {
    let to = line.length;
    if (n < lines.length - 1) while (to > 0 && (line[to - 1] === ' ' || line[to - 1] === '\t' || (to === line.length && line[to - 1] === '\r'))) to--;
    return n ? line.slice(0, to).replace(/^[ \t]*(?:>[ \t]*)*/, '') : line.slice(0, to);
  }).join(' ');
}

function inlineMarkdown(line: string, offset: number, mdx: boolean, emit: Emit) {
  // Something the site fills in, just before the words that are read next.
  let filled = false;
  function add(from: number, to: number, attr?: string, code = false, after = false) {
    const { start, end, raw } = trimmed(line, from, to);
    const beside = attr || code ? {} : partOf(filled, after, offset);
    filled = after;
    if (raw) emit({ kind: 'md-text', start: offset + start, end: offset + end,
      text: oneLine(code ? raw : mdValue(raw)), attr, quote: code ? '`' : undefined, ...beside });
  }

  let start = 0;
  let i = 0;
const target = /\]\(\s*<?((?:\\.|[^\s()<>\\]|\([^()]*\))*)>?(?:\s+["'][^"']*["'])?\s*\)/y;
  // Where the next ] is, and what stands after it. Kept, so a line of nothing but [ is read once.
  let close = -1;
  let stands: RegExpExecArray | null = null;
  const after = (from: number) => {
    if (close >= from) return stands;
    for (close = from; close < line.length && line[close] !== ']'; close++) if (line[close] === '\\') close++;
    target.lastIndex = close;
    return (stands = target.exec(line));
  };
  while (i < line.length) {
    const char = line[i];
    if (char === '\\') {
      i += 2;
      continue;
    }
    const image = char === '!';
    if (char === '[' || (image && line[i + 1] === '[')) {
      const label = i + (image ? 2 : 1);
      const found = after(label);
      if (found) {
        add(start, i);
        if (image) add(label, close, 'alt');
        else inlineMarkdown(line.slice(label, close), offset + label, mdx, emit);
        const url = line.indexOf(found[1], close + 2);
        add(url, url + found[1].length, image ? 'src' : 'href');
        start = i = close + found[0].length;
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
    // Eleventy and others write {{ like this }} in Markdown.
    const two = char === '{' && line[i + 1] === '{' ? line.indexOf('}}', i + 2) : -1;
    if (two > i) {
      add(start, i, undefined, false, true);
      start = i = two + 2;
      continue;
    }
    if ((mdx && char === '{') || char === '<') {
      const next = char === '{' ? afterExpression(line, i) : afterTag(line, i);
      if (next > i) {
        add(start, i, undefined, false, char === '{');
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

/** What a paragraph can't contain: these begin something else, or end a line on purpose. */
const mdOpens = /(?<!\\)\||^\s*(?::{3}|:\s|!{3}\s|\?{3}\+?\s|\{:|#{1,6}(?:\s|$)|>|[-*+]\s|\d+[.)]\s|`{3}|~{3}|\||=+\s*$|[-*_](?:\s*[-*_]){2,}\s*$|:?-+:?\s*$|<\/?[a-z!]|\[[^\]]+\]:|(?:import|export)\b)/i;
const mdKeeps = /(?: {2}|\\)$|-->|(?<!\\)\||^\s*(?::{3}|:\s|!{3}\s|\?{3}\+?\s|\{:|\[![a-z]+\]|#{1,6}\s|\||\[[^\]]+\]:|<\/?[a-z!])|\{[{%]/i;

/** Where the paragraph that begins on this line ends. People wrap long paragraphs; the page shows one. */
function paragraphEnd(content: string, start: number, end: number, mdx: boolean, quoted: boolean): number {
  const first = content.slice(start, end);
  // kramdown and others: "A lead sentence {.lead}" names the look of this line.
  const marked = (line: string) => line.endsWith('}') && /^\{:?\s*[.#]/.test(line.slice(line.lastIndexOf('{')));
  const own = (line: string) => !line.trim() || mdKeeps.test(line) || marked(line) || (mdx && /(?<!\\)[<{]/.test(line)) || /^(?: {4}|\t)/.test(line) && start === 0;
  if (own(first)) return end;
  for (;;) {
    if (content[end] === '\r') end++;
    if (content[end] !== '\n') return end;
    const from = end + 1;
    let to = content.indexOf('\n', from);
    if (to < 0) to = content.length;
    if (content[to - 1] === '\r') to--;
    // Every line of a quote begins with the mark of one.
    const line = quoted ? content.slice(from, to).replace(/^\s*>[ \t]?/, '') : content.slice(from, to);
    if (!line.trim() || mdOpens.test(line) || /\{[{%]/.test(line) || (mdx && /(?<!\\)[<{]/.test(line))) return from - 1 - (content[from - 2] === '\r' ? 1 : 0);
    end = to;
    if (/(?: {2}|\\)$/.test(line)) return end;
  }
}

function scanMarkdown(content: string, mdx: boolean, emit: Emit) {
  const header = frontmatter(content);
  const headerEnd = header?.index === 0 ? header[0].length : 0;
  let fence = '';
  let skipTo = 0;
  const yaml = { block: -1, key: '', parent: '' };
  const field: Emit = entry => emit({ ...entry, header: true, ...(entry.kind === 'number' ? { within: [0, headerEnd] } : {}) });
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
    if (/^\s*(?:[-*_ ]{3,}|=+|--?|[| :\t-]*---[| :\t-]*)\s*$/.test(line) || (mdx && /^\s*(?:import|export)\b/.test(line))) continue;
    const prefix = /^(?:\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+))*/.exec(line)![0];
    offset = Math.max(offset + prefix.length, skipTo);
    // A heading is one line, whatever follows it.
    const end = prefix.includes('#') ? match.index + line.length : paragraphEnd(content, offset, match.index + line.length, mdx, prefix.includes('>'));
    if (end > match.index + line.length) {
      skipTo = end;
      inlineMarkdown(content.slice(offset, end), offset, mdx, emit);
      continue;
    }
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
