/**
 * Line diff and three-way merge. Used to show what a publish will change, to let a person leave
 * single changes out, and to combine their edits with a code change that landed meanwhile.
 */

export interface Hunk {
  /** Lines [aStart, aEnd) of the old text are replaced by lines [bStart, bEnd) of the new text. */
  aStart: number;
  aEnd: number;
  bStart: number;
  bEnd: number;
}

/** Split into lines, each keeping its line ending, so joining them gives the text back. */
export function splitLines(s: string): string[] {
  const out = s.match(/[^\n]*\n|[^\n]+$/g);
  return out || [];
}

export function diffLines(a: string[], b: string[]): Hunk[] {
  let pre = 0;
  const n0 = a.length;
  const m0 = b.length;
  while (pre < n0 && pre < m0 && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < n0 - pre && suf < m0 - pre && a[n0 - 1 - suf] === b[m0 - 1 - suf]) suf++;
  const A = a.slice(pre, n0 - suf);
  const B = b.slice(pre, m0 - suf);
  const n = A.length;
  const m = B.length;
  if (!n && !m) return [];
  if (!n || !m) return [{ aStart: pre, aEnd: pre + n, bStart: pre, bEnd: pre + m }];

  // Myers shortest edit script.
  const max = n + m;
  const off = max;
  let v = new Int32Array(2 * max + 2);
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= max && found < 0; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && A[x] === B[y]) {
        x++;
        y++;
      }
      v[off + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
  }
  // Walk back to collect the edits.
  const edits: { x: number; y: number; del: boolean }[] = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    const vv = trace[d];
    const k = x - y;
    const down = k === -d || (k !== d && vv[off + k - 1] < vv[off + k + 1]);
    const pk = down ? k + 1 : k - 1;
    const px = vv[off + pk];
    const py = px - pk;
    while (x > px && y > py) {
      x--;
      y--;
    }
    if (down) edits.push({ x: px, y: py, del: false });
    else edits.push({ x: px, y: py, del: true });
    x = px;
    y = py;
  }
  edits.reverse();
  const hunks: Hunk[] = [];
  for (const e of edits) {
    const aS = e.x + pre;
    const bS = e.y + pre;
    const last = hunks[hunks.length - 1];
    const aE = aS + (e.del ? 1 : 0);
    const bE = bS + (e.del ? 0 : 1);
    if (last && last.aEnd === aS && last.bEnd === bS) {
      last.aEnd = aE;
      last.bEnd = bE;
    } else hunks.push({ aStart: aS, aEnd: aE, bStart: bS, bEnd: bE });
  }
  return hunks;
}

export interface TextChange {
  hunk: Hunk;
  before: string;
  after: string;
}

/**
 * Hunks cut as small as they safely go: when the same number of lines was replaced, each line
 * is its own change, so a person can keep one and leave its neighbour out.
 */
function fineHunks(a: string[], b: string[]): Hunk[] {
  const out: Hunk[] = [];
  for (const h of diffLines(a, b)) {
    const n = h.aEnd - h.aStart;
    if (n > 1 && n === h.bEnd - h.bStart) {
      for (let i = 0; i < n; i++) {
        if (a[h.aStart + i] !== b[h.bStart + i]) out.push({ aStart: h.aStart + i, aEnd: h.aStart + i + 1, bStart: h.bStart + i, bEnd: h.bStart + i + 1 });
      }
    } else out.push(h);
  }
  return out;
}

/** The changes between two versions of a file, each with its old and new lines. */
export function changesBetween(base: string, next: string): TextChange[] {
  const a = splitLines(base);
  const b = splitLines(next);
  return fineHunks(a, b).map((hunk) => ({
    hunk,
    before: a.slice(hunk.aStart, hunk.aEnd).join(''),
    after: b.slice(hunk.bStart, hunk.bEnd).join(''),
  }));
}

/** Rebuild the new text using only the changes marked true. */
export function applySome(base: string, next: string, keep: boolean[]): string {
  const a = splitLines(base);
  const b = splitLines(next);
  const hunks = fineHunks(a, b);
  let out = '';
  let pos = 0;
  hunks.forEach((h, i) => {
    out += a.slice(pos, h.aStart).join('');
    out += keep[i] ? b.slice(h.bStart, h.bEnd).join('') : a.slice(h.aStart, h.aEnd).join('');
    pos = h.aEnd;
  });
  return out + a.slice(pos).join('');
}

/**
 * Two versions of a sentence cut down to the words that differ, with a few words around them,
 * so a small edit in a long paragraph is easy to spot.
 */
export function changedWords(before: string, after: string, context = 7): { was: string; now: string } {
  const a = before.split(/\s+/).filter(Boolean);
  const b = after.split(/\s+/).filter(Boolean);
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let post = 0;
  while (post < a.length - pre && post < b.length - pre && a[a.length - 1 - post] === b[b.length - 1 - post]) post++;
  const cut = (w: string[]): string => {
    const from = Math.max(0, pre - context);
    const to = Math.min(w.length, w.length - post + context);
    const mid = w.slice(from, to);
    const limit = 60;
    const body = mid.length > limit ? [...mid.slice(0, limit), '…'] : mid;
    return `${from > 0 ? '… ' : ''}${body.join(' ')}${to < w.length ? ' …' : ''}`.trim();
  };
  return { was: cut(a), now: cut(b) };
}

export interface Conflict {
  base: string;
  mine: string;
  theirs: string;
}

export interface MergeResult {
  text: string;
  conflicts: Conflict[];
}

/**
 * Combine two sets of changes to the same starting text. Changes to different lines both apply.
 * Where both sides changed the same lines differently, `choices` decides (default: mine) and the
 * spot is reported so a person can pick.
 */
export function merge3(base: string, mine: string, theirs: string, choices: ('mine' | 'theirs')[] = []): MergeResult {
  if (mine === theirs || base === theirs) return { text: mine, conflicts: [] };
  if (base === mine) return { text: theirs, conflicts: [] };
  const a = splitLines(base);
  const m = splitLines(mine);
  const t = splitLines(theirs);
  const hm = diffLines(a, m);
  const ht = diffLines(a, t);
  const conflicts: Conflict[] = [];
  let out = '';
  let pos = 0;
  let i = 0;
  let j = 0;
  const empty = (h: Hunk) => h.aStart === h.aEnd;
  const overlap = (p: Hunk, q: Hunk) =>
    empty(p) || empty(q) ? p.aStart <= q.aEnd && q.aStart <= p.aEnd : p.aStart < q.aEnd && q.aStart < p.aEnd;
  const reaches = (h: Hunk, hi: number) => h.aStart < hi || (empty(h) && h.aStart === hi);
  while (i < hm.length || j < ht.length) {
    const p = hm[i];
    const q = ht[j];
    if (p && (!q || (!overlap(p, q) && p.aStart < q.aStart))) {
      out += a.slice(pos, p.aStart).join('') + m.slice(p.bStart, p.bEnd).join('');
      pos = p.aEnd;
      i++;
      continue;
    }
    if (q && (!p || (!overlap(p, q) && q.aStart < p.aStart))) {
      out += a.slice(pos, q.aStart).join('') + t.slice(q.bStart, q.bEnd).join('');
      pos = q.aEnd;
      j++;
      continue;
    }
    // Overlap: grow the region until no hunk on either side reaches into it.
    let lo = Math.min(p.aStart, q.aStart);
    let hi = Math.max(p.aEnd, q.aEnd);
    let i2 = i + 1;
    let j2 = j + 1;
    for (let grew = true; grew; ) {
      grew = false;
      while (i2 < hm.length && reaches(hm[i2], hi)) {
        hi = Math.max(hi, hm[i2].aEnd);
        i2++;
        grew = true;
      }
      while (j2 < ht.length && reaches(ht[j2], hi)) {
        hi = Math.max(hi, ht[j2].aEnd);
        j2++;
        grew = true;
      }
    }
    const side = (hs: Hunk[], from: number, to: number, lines: string[]): string => {
      let s = '';
      let at = lo;
      for (let k = from; k < to; k++) {
        s += a.slice(at, hs[k].aStart).join('') + lines.slice(hs[k].bStart, hs[k].bEnd).join('');
        at = hs[k].aEnd;
      }
      return s + a.slice(at, hi).join('');
    };
    const mineText = side(hm, i, i2, m);
    const theirText = side(ht, j, j2, t);
    out += a.slice(pos, lo).join('');
    if (mineText === theirText) out += mineText;
    else {
      const pick = choices[conflicts.length] || 'mine';
      conflicts.push({ base: a.slice(lo, hi).join(''), mine: mineText, theirs: theirText });
      out += pick === 'mine' ? mineText : theirText;
    }
    pos = hi;
    i = i2;
    j = j2;
  }
  out += a.slice(pos).join('');
  return { text: out, conflicts };
}

/** Readable words from a piece of HTML, for showing a change to a person. */
export function plainText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&rsquo;|&apos;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}
