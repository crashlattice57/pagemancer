/**
 * The visual editor for pages written as HTML files. It shows the page inside a frame, lets a
 * person click things to change them, and applies each change to the file's source text.
 */
import { BASE } from '../api.ts';
import { ID_ATTR, SourceDoc, isTextBlock, type SNode } from '../../engine/source.ts';
import { TAPPABLE, clickAfterTap, noHover } from './taps.ts';
import { beginEdit, caretAt, insertPlain, serialize, type EditSession } from './inline.ts';

export type TargetKind = 'text' | 'image' | 'background' | 'block';

export interface Selected {
  id: number;
  kind: TargetKind;
  tag: string;
  label: string;
  /** Position inside the frame's viewport. */
  rect: { top: number; left: number; width: number; height: number };
  editing: boolean;
  /** The link this element is or sits inside, if any. */
  linkId: number | null;
  href: string | null;
  newTab: boolean;
  src: string | null;
  alt: string | null;
  canStructure: boolean;
  canUp: boolean;
  canDown: boolean;
  repeatable: boolean;
  crumbs: { id: number; label: string }[];
}

export interface EditorHost {
  pagePath: string;
  pageUrl: string;
  allowStructure: boolean;
  blockHosts: string[];
  onChange(content: string, what: string): void;
  onSelect(sel: Selected | null): void;
  /** A change was made inside a part of the page that may repeat on other pages. */
  onShared(part: { tag: string; before: string; after: string }): void;
  /** Address to show for a file that is uploaded but not published yet, or null. */
  staged(path: string): string | null;
  /** Address that serves a saved file before the site has caught up. */
  raw(path: string): string;
  onReady(): void;
}

const LANDMARKS = new Set(['header', 'nav', 'footer']);
const LABELS: Record<string, string> = {
  h1: 'Heading', h2: 'Heading', h3: 'Heading', h4: 'Heading', h5: 'Heading', h6: 'Heading', p: 'Text', li: 'List item',
  a: 'Link', button: 'Button', img: 'Image', section: 'Section', header: 'Header', footer: 'Footer', nav: 'Menu', ul: 'List',
  ol: 'List', blockquote: 'Quote', figure: 'Figure', figcaption: 'Caption', article: 'Card', span: 'Text', td: 'Cell', th: 'Cell',
  table: 'Table', form: 'Form', main: 'Page body', aside: 'Side panel', video: 'Video', iframe: 'Embed', label: 'Label', div: 'Block',
  details: 'Dropdown', summary: 'Dropdown title', picture: 'Image', svg: 'Icon', strong: 'Text', em: 'Text', small: 'Text',
};

const FRAME_CSS = `
[data-sa-ui]{all:initial;position:fixed;pointer-events:none;z-index:2147483646;box-sizing:border-box}
[data-sa-ui="hover"]{outline:1.5px dashed rgba(37,99,235,.85);outline-offset:2px;border-radius:3px}
[data-sa-ui="pick"]{outline:2px solid #2563eb;outline-offset:2px;border-radius:3px}
[data-sa-ui="tag"]{font:600 11px/1 system-ui,-apple-system,"Segoe UI",sans-serif;color:#fff;background:#2563eb;padding:4px 6px;border-radius:4px;white-space:nowrap}
[data-sa-editing]{outline:2px solid #2563eb !important;outline-offset:2px !important;border-radius:3px;cursor:text !important;-webkit-user-modify:read-write}
[data-sa-editing]:focus{outline:2px solid #2563eb !important}
html[data-sa-on] a, html[data-sa-on] button{cursor:default}
html[data-sa-on] [data-sa-id]{-webkit-tap-highlight-color:transparent}
html[data-sa-on] *{scroll-behavior:auto !important}
${TAPPABLE}`;

export class HtmlEditor {
  doc: SourceDoc;
  private frame: HTMLIFrameElement;
  private host: EditorHost;
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private session: EditSession | null = null;
  private picked: number | null = null;
  private hoverBox: HTMLElement | null = null;
  private pickBox: HTMLElement | null = null;
  private tagChip: HTMLElement | null = null;
  private renderSeq = 0;
  private raf = 0;
  private cleanup: (() => void)[] = [];
  /** Set while a toolbar button is being pressed, so the text being edited keeps its focus. */
  holdFocus = false;

  constructor(frame: HTMLIFrameElement, content: string, host: EditorHost) {
    this.frame = frame;
    this.host = host;
    this.doc = new SourceDoc(content);
  }

  get idoc(): Document {
    return this.frame.contentDocument!;
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  // ---------------------------------------------------------------- render

  async render(keepScroll = true): Promise<void> {
    const seq = ++this.renderSeq;
    const win = this.frame.contentWindow;
    const scroll = keepScroll && win ? { x: win.scrollX, y: win.scrollY } : null;
    this.detach();
    const html = this.doc.annotated((n, tag) => this.renderCopy(n, tag));
    await new Promise<void>((done) => {
      const onMsg = (e: MessageEvent) => {
        if (e.source !== this.frame.contentWindow || !e.data || e.data.sa !== 'frame-ready') return;
        window.removeEventListener('message', onMsg);
        this.frame.contentWindow!.postMessage({ sa: 'render', url: this.host.pageUrl, html }, location.origin);
        done();
      };
      window.addEventListener('message', onMsg);
      this.frame.src = `${BASE}/?frame=1`;
    });
    // Wait until the page's own markup is in place.
    for (let i = 0; i < 400; i++) {
      if (seq !== this.renderSeq) return;
      const d = this.frame.contentDocument;
      if (d && d.readyState !== 'loading' && d.body && d.querySelector(`[${ID_ATTR}]`)) break;
      await sleep(25);
    }
    if (seq !== this.renderSeq) return;
    this.attach();
    if (scroll) {
      const w = this.frame.contentWindow!;
      w.scrollTo(scroll.x, scroll.y);
      // Pages that lay out late (fonts, images) can undo the first attempt.
      setTimeout(() => seq === this.renderSeq && w.scrollTo(scroll.x, scroll.y), 120);
    }
    this.host.onReady();
  }

  /** Changes made only to the copy shown in the editor, never to the file. */
  private renderCopy(n: SNode, tag: string): string | null {
    if (n.tag === 'script') {
      const src = this.doc.attr(n, 'src') || '';
      if (src && this.host.blockHosts.some((h) => src.includes(h))) return tag.replace(/\ssrc\s*=/i, ' data-sa-src=');
      return null;
    }
    if (n.tag === 'meta' && (this.doc.attr(n, 'http-equiv') || '').toLowerCase() === 'refresh') return tag.replace(/http-equiv/i, 'data-sa-http-equiv');
    return null;
  }

  private attach(): void {
    const d = this.idoc;
    const w = this.frame.contentWindow!;
    d.documentElement.setAttribute('data-sa-on', '');
    const style = d.createElement('style');
    style.setAttribute('data-sa-ui', 'style');
    style.textContent = FRAME_CSS;
    d.head.appendChild(style);
    this.hoverBox = this.box('hover');
    this.pickBox = this.box('pick');
    this.tagChip = this.box('tag');
    this.fixFiles(d.body);

    const on = <K extends keyof DocumentEventMap>(type: K, fn: (e: DocumentEventMap[K]) => void, opts: AddEventListenerOptions = { capture: true }) => {
      d.addEventListener(type, fn as EventListener, opts);
      this.cleanup.push(() => d.removeEventListener(type, fn as EventListener, opts));
    };
    on('mousemove', (e) => noHover(w) || this.onHover(e.target as Element));
    on('mouseleave', () => this.place(this.hoverBox, null));
    on('click', (e) => this.onClick(e));
    this.cleanup.push(clickAfterTap(d, () => true));
    on('keydown', (e) => this.onKey(e));
    on('paste', (e) => this.onPaste(e));
    on('submit', (e) => e.preventDefault());
    on('dragstart', (e) => e.preventDefault());
    on('focusout', (e) => this.onFocusOut(e));
    on('input', () => this.refresh());
    on('selectionchange', () => this.session && this.emit());
    const onScroll = () => this.refresh();
    w.addEventListener('scroll', onScroll, { capture: true, passive: true });
    w.addEventListener('resize', onScroll);
    this.cleanup.push(() => {
      w.removeEventListener('scroll', onScroll, { capture: true } as EventListenerOptions);
      w.removeEventListener('resize', onScroll);
    });
    // If the page navigates away on its own, put the editor copy back.
    const onUnload = () => setTimeout(() => this.render(false), 60);
    w.addEventListener('pagehide', onUnload);
    this.cleanup.push(() => w.removeEventListener('pagehide', onUnload));
  }

  private detach(): void {
    for (const fn of this.cleanup) {
      try {
        fn();
      } catch {
        /* the old document is gone */
      }
    }
    this.cleanup = [];
    this.session = null;
    this.hoverBox = this.pickBox = this.tagChip = null;
  }

  destroy(): void {
    this.renderSeq++;
    this.detach();
  }

  private box(kind: string): HTMLElement {
    const el = this.idoc.createElement('div');
    el.setAttribute('data-sa-ui', kind);
    el.style.display = 'none';
    this.idoc.documentElement.appendChild(el);
    return el;
  }

  /** Show uploaded-but-unpublished files, and fall back to the saved copy when the live site lacks a file. */
  private fixFiles(root: ParentNode): void {
    root.querySelectorAll('img').forEach((img) => {
      const src = img.getAttribute('src');
      if (!src) return;
      const path = this.repoPath(src);
      if (!path) return;
      const staged = this.host.staged(path);
      if (staged) {
        img.removeAttribute('srcset');
        img.src = staged;
        return;
      }
      img.addEventListener(
        'error',
        () => {
          if (!img.dataset.saRetried) {
            img.dataset.saRetried = '1';
            img.src = this.host.raw(path);
          }
        },
        { once: true },
      );
      if (img.complete && img.naturalWidth === 0) img.dispatchEvent(new Event('error'));
    });
    root.querySelectorAll<HTMLElement>('[style*="url("]').forEach((el) => {
      const m = /url\(\s*['"]?([^'")]+)['"]?\s*\)/.exec(el.getAttribute('style') || '');
      const path = m && this.repoPath(m[1]);
      const staged = path && this.host.staged(path);
      if (staged) el.style.backgroundImage = `url("${staged}")`;
    });
  }

  /** Turn an address used in the page into a path inside the site folder, or null for outside files. */
  repoPath(src: string): string | null {
    if (/^(data:|blob:|https?:|\/\/|mailto:|tel:|#)/i.test(src)) {
      try {
        const u = new URL(src, location.origin);
        if (u.origin !== location.origin || /^(data:|blob:)/i.test(src)) return null;
        src = u.pathname;
      } catch {
        return null;
      }
    }
    try {
      const u = new URL(src, `${location.origin}/${this.host.pagePath}`);
      return decodeURIComponent(u.pathname.replace(/^\/+/, ''));
    } catch {
      return null;
    }
  }

  // ---------------------------------------------------------------- picking

  private nodeOf(el: Element | null): { el: HTMLElement; node: SNode } | null {
    let cur: Element | null = el;
    while (cur) {
      const a = cur.closest(`[${ID_ATTR}]`) as HTMLElement | null;
      if (!a) return null;
      const node = this.doc.get(Number(a.getAttribute(ID_ATTR)));
      if (node && node.kind === 'el' && node.safe && !node.foreign && node.tag !== 'html' && node.tag !== 'body') return { el: a, node };
      cur = a.parentElement;
    }
    return null;
  }

  /** What a click on this element should act on. */
  private target(el: Element | null): { el: HTMLElement; node: SNode; kind: TargetKind } | null {
    if (!el || (el as HTMLElement).closest?.('[data-sa-ui]')) return null;
    const hit = this.nodeOf(el);
    if (!hit) return null;
    let { node } = hit;
    if (node.tag === 'img') return { ...hit, kind: 'image' };
    if (node.tag === 'picture') {
      const img = this.doc.find((n) => n.tag === 'img', node);
      if (img) return { el: this.elFor(img.id) || hit.el, node: img, kind: 'image' };
    }
    // The widest run of text around the click.
    let found: SNode | null = null;
    for (let cur: SNode | null = node; cur; cur = cur.parent) {
      if (isTextBlock(this.doc, cur)) found = cur;
      else if (found) break;
    }
    if (found) {
      const fe = this.elFor(found.id, hit.el);
      if (fe) return { el: fe, node: found, kind: 'text' };
    }
    const style = this.doc.attr(node, 'style');
    if (style && /background(-image)?\s*:[^;]*url\(/i.test(style)) return { ...hit, kind: 'background' };
    return { ...hit, kind: 'block' };
  }

  /** The element on screen for a source node (the one nearest to `near` when a script cloned it). */
  private elFor(id: number, near?: Element): HTMLElement | null {
    if (near) {
      const up = near.closest(`[${ID_ATTR}="${id}"]`);
      if (up) return up as HTMLElement;
    }
    return this.idoc.querySelector(`[${ID_ATTR}="${id}"]`);
  }

  private onHover(el: Element): void {
    if (this.session && this.session.el.contains(el)) {
      this.place(this.hoverBox, null);
      return;
    }
    const t = this.target(el);
    this.place(this.hoverBox, t && t.node.id !== this.picked ? t.el : null);
  }

  private place(box: HTMLElement | null, el: Element | null): void {
    if (!box) return;
    if (!el || !el.isConnected) {
      box.style.display = 'none';
      return;
    }
    const r = el.getBoundingClientRect();
    box.style.display = 'block';
    box.style.top = `${r.top}px`;
    box.style.left = `${r.left}px`;
    box.style.width = `${r.width}px`;
    box.style.height = `${r.height}px`;
  }

  private refresh(): void {
    cancelAnimationFrame(this.raf);
    this.raf = requestAnimationFrame(() => {
      const el = this.picked != null ? this.elFor(this.picked, this.session?.el) : null;
      this.place(this.pickBox, this.session ? null : el);
      this.emit();
    });
  }

  private onClick(e: MouseEvent): void {
    const el = e.target as Element;
    if ((el as HTMLElement).closest?.('[data-sa-ui]')) return;
    // Links and buttons never take the person away from the page being edited.
    if (el.closest('a[href], button[type="submit"], input[type="submit"]')) e.preventDefault();
    if (this.session && this.session.el.contains(el)) return;
    const t = this.target(el);
    if (!t) {
      this.select(null);
      return;
    }
    if (t.kind === 'text') this.startText(t.node, t.el, e.clientX, e.clientY);
    else this.select(t.node.id, t.el);
  }

  select(id: number | null, el?: HTMLElement | null): void {
    if (this.session) this.commitText();
    this.picked = id;
    const target = id != null ? el || this.elFor(id) : null;
    this.place(this.pickBox, target);
    this.place(this.hoverBox, null);
    this.emit();
  }

  private emit(): void {
    if (this.picked == null) {
      this.host.onSelect(null);
      return;
    }
    const node = this.doc.get(this.picked);
    const el = this.session ? this.session.el : this.elFor(this.picked);
    if (!node || !el) {
      this.host.onSelect(null);
      return;
    }
    const r = el.getBoundingClientRect();
    const kind: TargetKind = this.session ? 'text' : node.tag === 'img' ? 'image' : isTextBlock(this.doc, node) ? 'text' : /url\(/i.test(this.doc.attr(node, 'style') || '') ? 'background' : 'block';
    let link: SNode | null = null;
    for (let cur: SNode | null = node; cur; cur = cur.parent) {
      if (cur.tag === 'a' && cur.attrs.has('href')) {
        link = cur;
        break;
      }
    }
    if (!link && this.session) {
      // Caret inside a link within the text being edited.
      const sel = this.idoc.getSelection();
      const a = sel && sel.anchorNode ? (sel.anchorNode.nodeType === 1 ? (sel.anchorNode as Element) : sel.anchorNode.parentElement)?.closest('a') : null;
      const idAttr = a && this.session.el.contains(a) ? a.getAttribute(ID_ATTR) : null;
      const ln = idAttr ? this.doc.get(Number(idAttr)) : null;
      if (ln) link = ln;
    }
    const sibs = this.siblings(node);
    const idx = sibs.indexOf(node);
    const structural = this.host.allowStructure && node.safe && !!node.parent && node.parent.safe && !['html', 'body', 'head'].includes(node.tag);
    const crumbs: { id: number; label: string }[] = [];
    for (let cur = node.parent; cur && crumbs.length < 4; cur = cur.parent) {
      if (['html', 'body'].includes(cur.tag) || !cur.safe) break;
      crumbs.push({ id: cur.id, label: this.labelOf(cur) });
    }
    let src: string | null = null;
    if (node.tag === 'img') src = this.doc.attr(node, 'src');
    else if (kind === 'background') {
      const m = /url\(\s*['"]?([^'")]+)['"]?\s*\)/.exec(this.doc.attr(node, 'style') || '');
      src = m ? m[1] : null;
    }
    this.host.onSelect({
      id: node.id,
      kind,
      tag: node.tag,
      label: this.labelOf(node),
      rect: { top: r.top, left: r.left, width: r.width, height: r.height },
      editing: !!this.session,
      linkId: link ? link.id : null,
      href: link ? this.doc.attr(link, 'href') : null,
      newTab: link ? this.doc.attr(link, 'target') === '_blank' : false,
      src,
      alt: node.tag === 'img' ? this.doc.attr(node, 'alt') : null,
      canStructure: structural,
      canUp: structural && idx > 0,
      canDown: structural && idx >= 0 && idx < sibs.length - 1,
      repeatable: this.isRepeatable(node),
      crumbs,
    });
  }

  private siblings(node: SNode): SNode[] {
    return (node.parent ? node.parent.children : this.doc.root).filter((c) => c.kind === 'el' && !['script', 'style', 'link', 'meta'].includes(c.tag));
  }

  private isRepeatable(node: SNode): boolean {
    const sig = (n: SNode) => `${n.tag}.${this.doc.attr(n, 'class') || ''}`;
    return this.siblings(node).filter((s) => sig(s) === sig(node)).length > 1;
  }

  labelOf(node: SNode): string {
    const cls = (this.doc.attr(node, 'class') || '').toLowerCase();
    if (node.tag === 'a' && /\b(btn|button|cta)\b/.test(cls)) return 'Button';
    if (node.tag === 'div' || node.tag === 'article' || node.tag === 'li') {
      if (/card/.test(cls)) return 'Card';
      if (/\b(faq|accordion)/.test(cls)) return 'Question';
      if (/testimonial|review|quote/.test(cls)) return 'Testimonial';
      if (/hero/.test(cls)) return 'Hero';
      if (/\b(grid|row|columns?|list)\b/.test(cls)) return 'Group';
      if (/step/.test(cls)) return 'Step';
      if (/\b(stat|metric)/.test(cls)) return 'Number';
    }
    return LABELS[node.tag] || 'Block';
  }

  // ---------------------------------------------------------------- text

  private startText(node: SNode, el: HTMLElement, x: number, y: number): void {
    if (this.session) this.commitText();
    this.picked = node.id;
    const scrollY = this.frame.contentWindow!.scrollY;
    this.session = beginEdit(this.doc, node, el);
    el.setAttribute('contenteditable', 'true');
    el.setAttribute('data-sa-editing', '');
    el.setAttribute('spellcheck', 'true');
    this.place(this.pickBox, null);
    this.place(this.hoverBox, null);
    el.focus({ preventScroll: true });
    this.frame.contentWindow!.scrollTo(this.frame.contentWindow!.scrollX, scrollY);
    caretAt(this.idoc, x, y);
    this.emit();
  }

  /** Start typing in the selected text (used by the keyboard and by the toolbar). */
  editSelected(): void {
    if (this.picked == null || this.session) return;
    const node = this.doc.get(this.picked);
    const el = this.elFor(this.picked);
    if (!node || !el || !isTextBlock(this.doc, node)) return;
    const r = el.getBoundingClientRect();
    this.startText(node, el, r.left + 4, r.top + Math.min(12, r.height / 2));
  }

  /** Write the text being edited back to the source. Returns true when something changed. */
  commitText(): boolean {
    const s = this.session;
    if (!s) return false;
    this.session = null;
    const next = serialize(s);
    s.el.removeAttribute('contenteditable');
    s.el.removeAttribute('data-sa-editing');
    s.el.removeAttribute('spellcheck');
    let changed = false;
    if (next !== s.before) {
      const shared = this.sharedBefore(s.node);
      this.snapshot();
      this.doc.setInner(s.node.id, next);
      changed = true;
      this.host.onChange(this.doc.text, 'Changed text');
      this.sharedAfter(shared);
    }
    // Show exactly what was saved, everywhere this element appears.
    const html = this.doc.annotatedInner(s.node);
    this.idoc.querySelectorAll(`[${ID_ATTR}="${s.node.id}"]`).forEach((e) => {
      e.innerHTML = html;
      this.fixFiles(e);
    });
    this.refresh();
    return changed;
  }

  cancelText(): void {
    const s = this.session;
    if (!s) return;
    this.session = null;
    s.el.removeAttribute('contenteditable');
    s.el.removeAttribute('data-sa-editing');
    s.el.innerHTML = this.doc.annotatedInner(s.node);
    this.fixFiles(s.el);
    this.refresh();
  }

  private onFocusOut(e: FocusEvent): void {
    if (!this.session || this.holdFocus) return;
    const to = e.relatedTarget as Node | null;
    if (to && this.session.el.contains(to)) return;
    // Give a toolbar press the chance to claim the focus first.
    setTimeout(() => {
      if (!this.session || this.holdFocus) return;
      if (this.idoc.activeElement === this.session.el && this.frame.ownerDocument.activeElement === this.frame) return;
      this.commitText();
      this.emit();
    }, 80);
  }

  private onKey(e: KeyboardEvent): void {
    const mod = e.metaKey || e.ctrlKey;
    if (this.session) {
      if (e.key === 'Escape') {
        e.preventDefault();
        this.commitText();
        this.emit();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const single = ['a', 'button', 'label', 'summary'].includes(this.session.node.tag);
        if (single && !e.shiftKey) {
          this.commitText();
          this.emit();
        } else {
          insertPlain(this.idoc, '\n');
          this.refresh();
        }
      } else if (mod && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        this.format('bold');
      } else if (mod && e.key.toLowerCase() === 'i') {
        e.preventDefault();
        this.format('italic');
      }
      return;
    }
    if (mod && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) this.redo();
      else this.undo();
    } else if (e.key === 'Escape') this.select(null);
    else if (e.key === 'Enter' && this.picked != null) {
      e.preventDefault();
      this.editSelected();
    }
  }

  private onPaste(e: ClipboardEvent): void {
    if (!this.session) return;
    e.preventDefault();
    const text = e.clipboardData ? e.clipboardData.getData('text/plain') : '';
    if (text) insertPlain(this.idoc, text);
    this.refresh();
  }

  format(cmd: 'bold' | 'italic'): void {
    if (!this.session) return;
    this.idoc.execCommand(cmd, false);
    this.refresh();
  }

  /** Is the caret inside bold or italic text right now? */
  formatState(): { bold: boolean; italic: boolean } {
    if (!this.session) return { bold: false, italic: false };
    // Only words marked bold or italic inside this text count. A heading that is heavy by design does not.
    const inside = (tags: string[]): boolean => {
      const sel = this.idoc.getSelection();
      let n: Node | null = sel && sel.anchorNode;
      while (n && n !== this.session!.el) {
        if (n.nodeType === 1 && tags.includes((n as Element).tagName.toLowerCase())) return true;
        n = n.parentNode;
      }
      return false;
    };
    return { bold: inside(['b', 'strong']), italic: inside(['i', 'em']) };
  }

  /** True when some words are highlighted in the text being edited. */
  hasRange(): boolean {
    const sel = this.session ? this.idoc.getSelection() : null;
    return !!sel && !sel.isCollapsed;
  }

  /** Turn the highlighted words into a link. */
  linkSelection(href: string, newTab: boolean): void {
    if (!this.session) return;
    this.idoc.execCommand('createLink', false, href);
    const sel = this.idoc.getSelection();
    const a = sel && sel.anchorNode ? (sel.anchorNode.nodeType === 1 ? (sel.anchorNode as Element) : sel.anchorNode.parentElement)?.closest('a') : null;
    if (a && newTab) a.setAttribute('target', '_blank');
    this.commitText();
    this.emit();
  }

  // ---------------------------------------------------------------- changes

  private snapshot(): void {
    this.undoStack.push(this.doc.text);
    if (this.undoStack.length > 200) this.undoStack.shift();
    this.redoStack = [];
  }

  private landmarkOf(node: SNode): SNode | null {
    for (let cur: SNode | null = node; cur; cur = cur.parent) if (LANDMARKS.has(cur.tag)) return cur;
    return null;
  }

  private sharedBefore(node: SNode): { start: number; tag: string; before: string } | null {
    const lm = this.landmarkOf(node);
    return lm ? { start: lm.start, tag: lm.tag, before: this.doc.slice(lm) } : null;
  }

  private sharedAfter(s: { start: number; tag: string; before: string } | null): void {
    if (!s) return;
    const lm = this.doc.elementAt(s.start);
    if (!lm || lm.tag !== s.tag) return;
    const after = this.doc.slice(lm);
    if (after !== s.before) this.host.onShared({ tag: s.tag, before: s.before, after });
  }

  /** Change in place (no redraw): attributes. */
  setAttrs(id: number, attrs: Record<string, string | null>, what: string): void {
    if (this.session) this.commitText();
    const node = this.doc.get(id);
    if (!node) return;
    const shared = this.sharedBefore(node);
    this.snapshot();
    for (const [k, v] of Object.entries(attrs)) this.doc.setAttr(id, k, v);
    this.idoc.querySelectorAll(`[${ID_ATTR}="${id}"]`).forEach((el) => {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === null) el.removeAttribute(k);
        else el.setAttribute(k, v);
      }
      if (el.parentElement) this.fixFiles(el.parentElement);
    });
    this.host.onChange(this.doc.text, what);
    this.sharedAfter(shared);
    this.refresh();
  }

  setLink(id: number, href: string, newTab: boolean): void {
    const node = this.doc.get(id);
    if (!node) return;
    const attrs: Record<string, string | null> = { href };
    if (newTab) {
      attrs.target = '_blank';
      if (!/noopener/.test(this.doc.attr(node, 'rel') || '')) attrs.rel = 'noopener';
    } else if (node.attrs.has('target')) attrs.target = null;
    this.setAttrs(id, attrs, 'Changed a link');
  }

  /** Point an image at a different file. `src` is written the way the page already writes addresses. */
  setImage(id: number, src: string, alt: string | null, size?: { width: number; height: number }): void {
    const node = this.doc.get(id);
    if (!node) return;
    if (node.tag !== 'img') {
      const style = this.doc.attr(node, 'style') || '';
      this.setAttrs(id, { style: style.replace(/url\(\s*['"]?[^'")]+['"]?\s*\)/i, `url('${src}')`) }, 'Replaced a background image');
      return;
    }
    const attrs: Record<string, string | null> = { src };
    if (node.attrs.has('srcset')) attrs.srcset = null;
    if (node.attrs.has('sizes')) attrs.sizes = null;
    if (alt !== null) attrs.alt = alt;
    if (size && node.attrs.has('width') && node.attrs.has('height')) {
      const w = Number(this.doc.attr(node, 'width'));
      if (w > 0 && size.width > 0) attrs.height = String(Math.round((w * size.height) / size.width));
    }
    // Other sizes of the old picture inside a <picture> would win over the new file.
    const pic = node.parent && node.parent.tag === 'picture' ? node.parent : null;
    this.setAttrs(id, attrs, 'Replaced an image');
    if (pic) {
      const sources = pic.children.filter((c) => c.kind === 'el' && c.tag === 'source');
      if (sources.length) {
        const start = node.start;
        for (const s of sources.reverse()) this.doc.remove(s.id);
        this.undoStack.pop();
        this.host.onChange(this.doc.text, 'Replaced an image');
        this.redraw(this.doc.elementAt(this.doc.text.indexOf('<img', Math.max(0, start - 2000)))?.start ?? -1);
      }
    }
  }

  /** How the page writes addresses for a file in the site folder (matching what is already there). */
  srcFor(path: string, like: string | null): string {
    if (!like || like.startsWith('/') || /^(https?:)?\/\//i.test(like) || like.startsWith('data:')) return '/' + path;
    const from = this.host.pagePath.split('/').slice(0, -1);
    const to = path.split('/');
    let i = 0;
    while (i < from.length && i < to.length - 1 && from[i] === to[i]) i++;
    return '../'.repeat(from.length - i) + to.slice(i).join('/');
  }

  private structural(what: string, fn: (node: SNode) => void): void {
    if (this.session) this.commitText();
    if (this.picked == null) return;
    const node = this.doc.get(this.picked);
    if (!node) return;
    const shared = this.sharedBefore(node.parent || node);
    this.snapshot();
    try {
      fn(node);
    } catch (e) {
      this.undoStack.pop();
      throw e;
    }
    this.host.onChange(this.doc.text, what);
    this.sharedAfter(shared);
    this.redraw(this.doc.lastStart);
  }

  private async redraw(selectStart: number): Promise<void> {
    this.picked = null;
    await this.render(true);
    const n = selectStart >= 0 ? this.doc.elementAt(selectStart) : undefined;
    if (n) this.select(n.id);
    else this.host.onSelect(null);
  }

  duplicate(): void {
    this.structural('Duplicated a block', (n) => this.doc.duplicate(n.id));
  }

  remove(): void {
    this.structural('Removed a block', (n) => {
      this.doc.remove(n.id);
      this.doc.lastStart = -1;
    });
  }

  move(dir: -1 | 1): void {
    this.structural(dir < 0 ? 'Moved a block up' : 'Moved a block down', (n) => {
      const sibs = this.siblings(n);
      const other = sibs[sibs.indexOf(n) + dir];
      if (!other) throw new Error('It is already at the edge.');
      this.doc.move(n.id, other.id, dir < 0 ? 'before' : 'after');
    });
  }

  /** Apply a change made outside the canvas (page settings) and keep undo working. */
  apply(what: string, fn: (doc: SourceDoc) => void): void {
    if (this.session) this.commitText();
    this.snapshot();
    try {
      fn(this.doc);
    } catch (e) {
      this.undoStack.pop();
      throw e;
    }
    this.host.onChange(this.doc.text, what);
  }

  undo(): void {
    if (this.session) {
      if (this.commitText()) {
        /* the edit in progress became the newest step, undo it below */
      }
    }
    const prev = this.undoStack.pop();
    if (prev === undefined) return;
    this.redoStack.push(this.doc.text);
    this.doc.load(prev);
    this.host.onChange(this.doc.text, 'Undo');
    this.redraw(-1);
  }

  redo(): void {
    if (this.session) this.commitText();
    const next = this.redoStack.pop();
    if (next === undefined) return;
    this.undoStack.push(this.doc.text);
    this.doc.load(next);
    this.host.onChange(this.doc.text, 'Redo');
    this.redraw(-1);
  }

  /** Replace the whole document (a merge brought in a code change). */
  /** The page changed outside this editor (a publish combined it with a code change). Start again from that text. */
  replace(content: string): void {
    if (this.session) this.cancelText();
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    this.doc.load(content);
    this.redraw(-1);
  }

  reset(content: string): void {
    if (this.session) this.cancelText();
    this.snapshot();
    this.doc.load(content);
    this.redraw(-1);
  }

  /** Top-level parts of the page, for the outline. */
  outline(): { id: number; label: string; title: string }[] {
    const body = this.doc.find((e) => e.tag === 'body');
    if (!body) return [];
    const out: { id: number; label: string; title: string }[] = [];
    const visit = (list: SNode[], depth: number) => {
      for (const n of list) {
        if (n.kind !== 'el' || ['script', 'style', 'noscript', 'link', 'template'].includes(n.tag)) continue;
        if ((n.tag === 'main' || (n.tag === 'div' && depth === 0 && n.children.filter((c) => c.kind === 'el').length > 2 && !this.doc.find((e) => /^h[1-6]$/.test(e.tag), n))) && depth < 2) {
          visit(n.children, depth + 1);
          continue;
        }
        if (n.tag === 'main') {
          visit(n.children, depth + 1);
          continue;
        }
        const heading = this.doc.find((e) => /^h[1-6]$/.test(e.tag), n);
        const title = heading ? this.doc.inner(heading).replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').trim() : '';
        out.push({ id: n.id, label: this.labelOf(n), title: title.slice(0, 70) });
      }
    };
    visit(body.children, 0);
    return out;
  }

  scrollTo(id: number): void {
    const el = this.elFor(id);
    if (!el) return;
    el.scrollIntoView({ block: 'start', behavior: 'smooth' });
    setTimeout(() => this.select(id), 350);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
