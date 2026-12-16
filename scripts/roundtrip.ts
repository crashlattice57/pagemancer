// Proves the engine is lossless on a real site folder: node --import tsx scripts/roundtrip.ts <dir>
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { SourceDoc, isTextBlock, ID_ATTR } from '../src/engine/source.ts';

function walk(dir: string, out: string[] = []): string[] {
  for (const f of readdirSync(dir)) {
    if (f === 'node_modules' || f.startsWith('.')) continue;
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (f.endsWith('.html')) out.push(p);
  }
  return out;
}

let bad = 0;
for (const file of walk(process.argv[2])) {
  const src = readFileSync(file, 'utf8');
  const doc = new SourceDoc(src);
  const els = doc.elements();
  const unsafe = els.filter((e) => !e.safe);
  const blocks = els.filter((e) => isTextBlock(doc, e));
  const problems: string[] = [];
  // 1. Stripping the ids from the annotated copy must give back the exact source.
  const ann = doc.annotated();
  const stripped = ann.replace(new RegExp(` ${ID_ATTR}="\\d+"`, 'g'), '');
  if (stripped !== src) problems.push('annotate/strip is not lossless');
  // 2. Writing every text block's own contents back must change nothing.
  for (const b of blocks) {
    const d = new SourceDoc(src);
    const n = d.all().find((x) => x.start === b.start && x.kind === 'el')!;
    d.setInner(n.id, d.inner(n));
    if (d.text !== src) { problems.push(`no-op setInner changed <${b.tag}> at ${b.start}`); break; }
  }
  // 3. Many edits on one document: offsets must stay exact.
  const d = new SourceDoc(src);
  let expected = src;
  const targets = d.elements().filter((e) => isTextBlock(d, e) && !e.children.some((c) => c.kind === 'el'));
  let k = 0;
  for (const t of targets) {
    const before = d.text.slice(t.innerStart, t.innerEnd);
    const marker = `Edited ${k++} <strong>ok</strong>`;
    const pos = d.get(t.id)!.innerStart;
    expected = d.text.slice(0, pos) + marker + d.text.slice(pos + before.length);
    d.setInner(t.id, marker);
    if (d.text !== expected) { problems.push(`setInner drifted at edit ${k}`); break; }
    if (d.inner(d.get(t.id)!) !== marker) { problems.push(`offsets wrong after edit ${k}`); break; }
  }
  // every node's offsets must still describe well formed slices
  for (const n of d.elements()) {
    if (n.safe && n.startTagEnd > 0 && !d.text.slice(n.start, n.startTagEnd).startsWith('<')) { problems.push(`start tag offset wrong for <${n.tag}> after edits`); break; }
  }
  // 4. Attribute edits.
  const d2 = new SourceDoc(src);
  for (const a of d2.findAll((n) => n.tag === 'a' && n.attrs.has('href') && n.safe && !n.inHead)) {
    const old = d2.attr(a, 'href')!;
    d2.setAttr(a.id, 'href', old + '?x=1&y="2"');
    d2.setAttr(a.id, 'data-test', 'yes');
    d2.setAttr(a.id, 'data-test', null);
    d2.setAttr(a.id, 'href', old);
  }
  const reparsed = new SourceDoc(d2.text);
  if (reparsed.elements().length !== els.length) problems.push('attribute edits changed the element count');
  for (const n of d2.elements()) {
    if (n.safe && n.startTagEnd > 0 && d2.text[n.start] !== '<') { problems.push(`offset wrong for <${n.tag}> after attribute edits`); break; }
  }
  const status = problems.length ? 'FAIL' : 'ok  ';
  if (problems.length) bad++;
  console.log(`${status} ${file.replace(process.argv[2], '')}  elements=${els.length} text-blocks=${blocks.length} unsafe=${unsafe.length}${problems.length ? '  ' + problems.join('; ') : ''}`);
  for (const w of doc.warnings.slice(0, 3)) console.log('     warn: ' + w);
}
console.log(bad ? `${bad} file(s) failed` : 'all files pass');
process.exit(bad ? 1 : 0);
