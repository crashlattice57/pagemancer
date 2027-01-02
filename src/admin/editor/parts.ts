/**
 * Shows a copied, moved or removed part on the running page, before it is published. The page was made
 * by the site's own code, so nothing here can ask for a new render: the elements themselves are copied,
 * moved or hidden, and every piece of text keeps a note of which entry in the code it stands for.
 */
import type { Block, BlockOp, Owned, Span } from '../../engine/blocks.ts';

export interface PartStep {
  file: string;
  /** Wording changed before this step, by entry. */
  texts: [number, string][];
  /** Where the part was in the file. */
  at: [number, number];
  op: BlockOp;
  block: Pick<Block, 'kind' | 'tag' | 'cls' | 'span' | 'prev' | 'next' | 'own' | 'others'>;
  /** For the publish list: what was done, to what. */
  label: string;
  words: string;
  when: number;
}

/** The entry a piece of the page stands for. */
export interface Pin {
  file: string;
  ord: number;
  /** What the entry said when the piece was last in step with it. */
  text: string;
  lead: string;
  trail: string;
  wrapped?: boolean;
  /** A number, the way the page first wrote it. */
  number?: string;
  /** A number, or words with something filled in beside them: read from the page again once no part is being changed. */
  loose?: boolean;
  /** One sentence shown in several pieces: which of them this is, and what each of them said. */
  join?: { at: number; shown: string[] };
}

export type Pins = Map<Node, Map<string, Pin>>;

const inside = (owned: Owned, home: string, pin: Pin) =>
  pin.file === home ? owned.spans.some(([a, b]) => pin.ord >= a && pin.ord < b) : owned.files.includes(pin.file);

/** Where an entry ends up after a step, or null when it is gone. */
export function moved(ord: number, op: BlockOp, [a, b]: Span, other?: Span): number | null {
  const n = b - a;
  if (op === 'copy') return ord >= b ? ord + n : ord;
  if (op === 'remove') return ord < a ? ord : ord < b ? null : ord - n;
  if (!other) return ord;
  const [first, second] = op === 'up' ? [other, [a, b] as Span] : [[a, b] as Span, other];
  const [p, q, r, s] = [...first, ...second];
  if (ord < p || ord >= s) return ord;
  if (ord < q) return ord + (s - q);
  if (ord >= r) return ord - (r - p);
  return ord - (q - p) + (s - r);
}

export interface Run {
  parent: Element;
  roots: Element[];
}

/** The elements a part made on the page. More than one run when the page shows the same part in several places. */
export function locate(pins: Pins, step: Pick<PartStep, 'file' | 'block'>, body: Element): Run[] {
  const { file, block } = step;
  const mine: Element[] = [];
  const near = new Set<Element>();
  for (const [node, list] of pins) {
    if (!node.isConnected) continue;
    const el = node.nodeType === 3 ? node.parentElement : (node as Element);
    if (!el || !body.contains(el) || el.closest('[data-sa-gone]')) continue;
    for (const pin of list.values()) {
      const own = inside(block.own, file, pin);
      const other = inside(block.others, file, pin);
      if (own && !other) mine.push(el);
      else if (other && !own) for (let e: Element | null = el; e && e !== body.parentElement; e = e.parentElement) near.add(e);
    }
  }
  if (!mine.length) return [];
  const roots = new Set<Element>();
  if (near.size) {
    for (let el of mine) {
      if (near.has(el)) continue;
      while (el.parentElement && el.parentElement !== body && !near.has(el.parentElement)) el = el.parentElement;
      if (el.parentElement) roots.add(el);
    }
  } else {
    // Nothing beside it on this page: take the smallest element around all of it, then its own tag if that is known.
    let el = mine[0];
    while (el.parentElement && !mine.every((m) => el.contains(m))) el = el.parentElement;
    if (el === body) return [];
    const wanted = (e: Element) => (block.tag && /^[a-z]/.test(block.tag) ? e.tagName.toLowerCase() === block.tag && (!block.cls || e.getAttribute('class') === block.cls) : /^(?:LI|ARTICLE|TR|DETAILS|SECTION)$/.test(e.tagName));
    for (let e: Element | null = el; e && e !== body; e = e.parentElement) if (wanted(e)) { el = e; break; }
    roots.add(el);
  }
  const runs = new Map<Element, Run>();
  for (const el of body.ownerDocument.querySelectorAll('*')) {
    if (!roots.has(el)) continue;
    const parent = el.parentElement!;
    if (!runs.has(parent)) runs.set(parent, { parent, roots: [] });
    runs.get(parent)!.roots.push(el);
  }
  const all = [...runs.values()];
  // A list can also feed a lone highlight elsewhere on the page. Only change the places that show the list.
  const peers = all.filter((r) => Array.from(r.parent.children).some((c) => near.has(c) && !r.roots.includes(c) && c.tagName === r.roots[0].tagName && c.className === r.roots[0].className));
  return block.kind === 'item' && peers.length ? peers : all;
}

/** Carry out one step on the page. False when the part could not be found there. */
export function perform(pins: Pins, step: PartStep, body: Element, made: { clones: Element[]; hidden: Element[] }): boolean {
  const { file, op, block } = step;
  const runs = locate(pins, step, body);
  const [a, b] = block.span;
  const near = new Set<Element>();
  for (const [node, list] of pins) {
    const el = node.nodeType === 3 ? node.parentElement : (node as Element);
    for (const pin of list.values()) if (inside(block.others, file, pin)) for (let e = el; e && e !== body; e = e.parentElement) near.add(e);
  }
  // Everything already on the page is counted again first, so copies made below start from settled numbers.
  const before = new Map<Pin, number>();
  for (const [node, list] of [...pins]) {
    for (const [attr, pin] of [...list]) {
      if (pin.file !== file) continue;
      before.set(pin, pin.ord);
      const next = moved(pin.ord, op, block.span, op === 'up' ? block.prev : block.next);
      if (next === null) list.delete(attr);
      else pin.ord = next;
    }
    if (!list.size) pins.delete(node);
  }
  for (const { parent, roots } of runs) {
    if (op === 'remove') {
      for (const el of roots) {
        el.setAttribute('data-sa-gone', '');
        (el as HTMLElement).style.setProperty('display', 'none', 'important');
        made.hidden.push(el);
      }
    } else if (op === 'copy') {
      let after: Element = roots[roots.length - 1];
      for (const el of roots) {
        const clone = el.cloneNode(true) as Element;
        const pair = (x: Node, y: Node) => {
          const list = pins.get(x);
          if (list) pins.set(y, new Map([...list].map(([attr, pin]) => {
            const was = before.get(pin);
            return [attr, { ...pin, ord: was !== undefined && was >= a && was < b ? was + (b - a) : pin.ord }];
          })));
          for (let i = 0; i < x.childNodes.length; i++) pair(x.childNodes[i], y.childNodes[i]);
        };
        pair(el, clone);
        after.after(clone);
        after = clone;
        made.clones.push(clone);
      }
    } else {
      let to: Element | null = op === 'up' ? roots[0] : roots[roots.length - 1];
      do to = op === 'up' ? to.previousElementSibling : to.nextElementSibling;
      while (to && (to.hasAttribute('data-sa-gone') || !near.has(to)));
      if (!to) continue;
      const spot = op === 'up' ? to : to.nextSibling;
      for (const el of roots) parent.insertBefore(el, spot);
    }
  }
  return runs.length > 0;
}
