/**
 * Reads the wording off a page, in the order a person meets it. The editor runs this on the page in its
 * frame, and `doctor` hands the same function to a browser, so both count exactly the same pieces.
 * It is sent to that browser as text: it may use nothing from outside itself.
 */
export interface PagePiece {
  node: Node;
  /** The attribute that holds the words, or nothing for the text itself. */
  attr?: string;
  shown: string;
  meta?: 'title' | 'description';
  /** Pieces with the same number sit in the same paragraph, heading or button. */
  run: number;
  /** How many elements the piece is inside. */
  depth: number;
}

export function readPage(d: Document, managed?: (el: Element) => boolean): PagePiece[] {
  const skip = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'TEXTAREA', 'IFRAME', 'CODE', 'PRE', 'SVG', 'svg']);
  const attrs = ['alt', 'placeholder', 'title', 'aria-label'];
  // Tags that style some words inside a sentence. Everything else starts a sentence of its own.
  const inline = new Set(['A', 'ABBR', 'B', 'BDI', 'BDO', 'BIG', 'BR', 'CITE', 'DATA', 'DEL', 'DFN', 'EM', 'FONT', 'I', 'INS', 'KBD', 'MARK', 'Q', 'S', 'SAMP', 'SMALL', 'SPAN', 'STRIKE', 'STRONG', 'SUB', 'SUP', 'TIME', 'TT', 'U', 'VAR', 'WBR']);
  const found: PagePiece[] = [];
  let runs = 0;
  for (const el of Array.from(d.head ? d.head.children : [])) {
    const first = el.tagName === 'TITLE' ? el.firstChild : null;
    if (first && first.nodeType === 3 && el.textContent!.trim() && !found.some((f) => f.meta === 'title')) found.push({ node: first, shown: el.textContent!, meta: 'title', run: ++runs, depth: 0 });
  }
  for (const el of Array.from(d.head ? d.head.children : [])) {
    if (el.tagName !== 'META' || el.getAttribute('name') !== 'description' || found.some((f) => f.meta === 'description')) continue;
    if ((el.getAttribute('content') || '').trim()) found.push({ node: el, attr: 'content', shown: el.getAttribute('content')!, meta: 'description', run: ++runs, depth: 0 });
  }
  const walk = (el: Element, run: number, depth: number) => {
    if (managed && managed(el)) {
      // Keep image replacement available inside site-managed components.
      for (const image of Array.from(el.querySelectorAll('img'))) walk(image, ++runs, depth + 1);
      return;
    }
    if (skip.has(el.tagName) || el.hasAttribute('data-sa-ui') || el.hasAttribute('data-sa-gone')) return;
    for (const a of attrs) {
      const v = el.getAttribute(a);
      if (v && v.trim()) found.push({ node: el, attr: a, shown: v, run, depth });
    }
    if (el.tagName === 'A' && el.getAttribute('href')) found.push({ node: el, attr: 'href', shown: el.getAttribute('href')!, run, depth });
    if (el.tagName === 'IMG' && el.getAttribute('src')) found.push({ node: el, attr: 'src', shown: el.getAttribute('src')!, run, depth });
    for (const c of Array.from(el.childNodes)) {
      if (c.nodeType === 3) {
        if ((c as Text).data.trim()) found.push({ node: c, shown: (c as Text).data, run, depth });
      } else if (c.nodeType === 1) {
        const child = c as Element;
        // Animation scripts cut a sentence into boxes that stay on the line.
        const within = inline.has(child.tagName) || /display:\s*inline/i.test(child.getAttribute('style') || '');
        walk(child, within ? run : ++runs, depth + 1);
        if (!within) run = ++runs;
      }
    }
  };
  if (d.body) walk(d.body, ++runs, 1);
  return found;
}
