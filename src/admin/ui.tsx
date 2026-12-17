/** Small shared pieces of the admin interface. */
import { cloneElement, isValidElement, toChildArray, type ButtonHTMLAttributes, type ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { BASE, get, syncOnPress } from './api.ts';
import { siteBase } from './lib.ts';
import { PRODUCT, markSvg } from './brand.ts';
import { Said, say, type ErrorAction } from './errors.ts';
import { ICONS } from './icons.gen.ts';
import { dismissToast, useStore } from './store.ts';

export function Icon({ name, size = 18 }: { name: string; size?: number }) {
  return <svg class="i" width={size} height={size} viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" dangerouslySetInnerHTML={{ __html: ICONS[name] || '' }} />;
}

type BtnProps = {
  kind?: 'primary' | 'go' | 'danger' | 'quiet' | '';
  size?: 'sm' | '';
  icon?: string;
  busy?: boolean;
  block?: boolean;
  label?: string;
  class?: string;
  children?: ComponentChildren;
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'size' | 'icon' | 'kind' | 'label' | 'class' | 'disabled' | 'type'> & { disabled?: boolean; type?: 'button' | 'submit' };

export function Btn({ kind = '', size = '', icon, busy, block, label, children, class: cls, ...rest }: BtnProps) {
  const only = icon && !children;
  return (
    <button
      type="button"
      {...rest}
      aria-label={label}
      title={label}
      disabled={rest.disabled || busy}
      class={`btn ${kind} ${size} ${only ? 'icon' : ''} ${block ? 'block' : ''} ${cls || ''}`}
    >
      {busy ? <span class="spin" /> : icon ? <Icon name={icon} size={size === 'sm' ? 16 : 18} /> : null}
      {children}
    </button>
  );
}

/** Open dialogs, oldest first. Only the last one answers the keyboard. */
const openModals: object[] = [];

const FIELD = 'input:not([type=hidden]):not([type=file]):not([type=checkbox]):not([type=radio]):not([disabled]), select:not([disabled]), textarea:not([disabled])';
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([type=hidden]):not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
const shown = (el: HTMLElement) => el.getClientRects().length > 0;

/**
 * Where focus goes when a dialog opens. With a mouse or a keyboard: the field marked to start in,
 * else the first field, else the dialog. On a touch screen always the dialog itself (undefined here),
 * because focus in a field opens the keyboard over a dialog nobody has read yet.
 */
export function openingFocus<T extends { hasAttribute(name: string): boolean }>(fields: T[], touch: boolean): T | undefined {
  if (touch) return undefined;
  return fields.find((f) => f.hasAttribute('autofocus')) || fields[0];
}

/**
 * A dialog over the screen. Focus moves into it when it opens and returns to where it was when it
 * closes, Tab stays inside it, and Escape closes only the dialog on top. Pass `dirty` while it holds
 * something typed or is busy, so a stray click outside does not close it.
 */
export function Modal({ title, onClose, children, footer, wide, dirty }: { title: string; onClose: () => void; children: ComponentChildren; footer?: ComponentChildren; wide?: boolean; dirty?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const me = {};
    openModals.push(me);
    const opener = document.activeElement as HTMLElement | null;
    const el = box.current;
    // A phone would open its keyboard for a field nobody asked for yet, so there the dialog itself takes focus.
    const touch = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
    // The browser may already have put focus in a field marked to start in. On a touch screen it is taken back out.
    if (el && (touch || !el.contains(document.activeElement))) {
      const first = openingFocus(Array.from(el.querySelectorAll<HTMLElement>(FIELD)).filter(shown), touch);
      (first || el).focus({ preventScroll: true });
    }
    // The browser can also act on that mark a moment after the dialog is on screen. Until the person
    // touches the dialog or presses a key, focus that lands in a field by itself goes back to the dialog.
    let handled = !touch || !el;
    const byPerson = () => { handled = true; };
    const bySelf = (e: FocusEvent) => {
      if (!handled && e.target instanceof HTMLElement && e.target.matches(FIELD)) el!.focus({ preventScroll: true });
    };
    // Only for the first moment: after that, focus that arrives without a touch is someone's screen reader or keyboard.
    const settled = handled ? 0 : window.setTimeout(byPerson, 600);
    if (!handled) {
      el!.addEventListener('pointerdown', byPerson, true);
      el!.addEventListener('touchstart', byPerson, { capture: true, passive: true });
      el!.addEventListener('keydown', byPerson, true);
      el!.addEventListener('focusin', bySelf);
    }
    const onKey = (e: KeyboardEvent) => {
      if (openModals[openModals.length - 1] !== me) return;
      if (e.key === 'Escape') return close.current();
      if (e.key !== 'Tab' || !el) return;
      const stops = Array.from(el.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(shown);
      const at = document.activeElement as HTMLElement | null;
      if (!stops.length) {
        e.preventDefault();
        el.focus();
      } else if (!at || !el.contains(at)) {
        e.preventDefault();
        stops[0].focus();
      } else if (e.shiftKey && (at === stops[0] || at === el)) {
        e.preventDefault();
        stops[stops.length - 1].focus();
      } else if (!e.shiftKey && at === stops[stops.length - 1]) {
        e.preventDefault();
        stops[0].focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      clearTimeout(settled);
      el?.removeEventListener('pointerdown', byPerson, true);
      el?.removeEventListener('touchstart', byPerson, true);
      el?.removeEventListener('keydown', byPerson, true);
      el?.removeEventListener('focusin', bySelf);
      const i = openModals.indexOf(me);
      if (i >= 0) openModals.splice(i, 1);
      if (opener && opener.isConnected && typeof opener.focus === 'function') opener.focus({ preventScroll: true });
    };
  }, []);
  return (
    <div class="scrim" onMouseDown={(e) => e.target === e.currentTarget && !dirty && onClose()}>
      <div ref={box} class={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}>
        <header>
          <h2>{title}</h2>
          <Btn kind="quiet" size="sm" icon="x" label="Close" onClick={onClose} />
        </header>
        <div class="content">{children}</div>
        {footer ? <footer>{footer}</footer> : null}
      </div>
    </div>
  );
}

/** What went wrong, in the place it went wrong, with the ways out when there are some. */
export function Trouble({ error, onAct, disabled }: { error: unknown; onAct?: () => void; disabled?: boolean }) {
  if (!error) return null;
  const actions: ErrorAction[] = error instanceof Said ? error.actions : [];
  return (
    <div class="col" style="gap:8px" role="alert">
      <p class="error-text">{typeof error === 'string' ? error : say(error)}</p>
      {actions.length ? (
        <div class="row wrap" style="gap:6px">
          {actions.map((a) => (
            <Btn key={a.label} size="sm" disabled={disabled} onClick={async () => { await a.run(); onAct?.(); }}>{a.label}</Btn>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Ask before something that cannot be taken back. The button shows that it is working, and when the
 * job fails the dialog stays open and says why, so a failure never looks finished.
 */
export function Confirm({ title, body, yes, danger, onYes, onClose }: { title: string; body: ComponentChildren; yes: string; danger?: boolean; onYes: () => Promise<void> | void; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return (
    <Modal
      title={title}
      onClose={() => { if (!busy) onClose(); }}
      dirty={busy}
      footer={
        <>
          <Btn disabled={busy} onClick={onClose}>Cancel</Btn>
          <Btn
            kind={danger ? 'danger' : 'primary'}
            busy={busy}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                await onYes();
              } catch (e) {
                setError(e || new Error());
                setBusy(false);
                return;
              }
              setBusy(false);
              onClose();
            }}
          >
            {yes}
          </Btn>
        </>
      }
    >
      <div>{body}</div>
      <Trouble error={error} onAct={() => setError(null)} />
    </Modal>
  );
}

export function Toasts() {
  const toasts = useStore((s) => s.toasts);
  return (
    <div class="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} class={`toast ${t.kind}`}>
          <Icon name={t.kind === 'error' ? 'alert' : t.kind === 'info' ? 'info' : 'check'} size={17} />
          <span>{t.text}</span>
          {t.action ? <button type="button" onClick={t.action.run}>{t.action.label}</button> : null}
          {t.sticky ? <button type="button" class="x" aria-label="Close" title="Close" onClick={() => dismissToast(t.id)}><Icon name="x" size={14} /></button> : null}
        </div>
      ))}
    </div>
  );
}

/** Shown wherever work is done while this browser cannot keep it. */
export function NotKept({ floating }: { floating?: boolean }) {
  const notKept = useStore((s) => s.notKept);
  if (!notKept) return null;
  return <div class={`banner ${floating ? 'ed-note' : ''}`} role="status">Your changes can't be kept in this browser. Publish before you close this tab.</div>;
}

/** A button that opens a small menu of actions. */
export function MenuBtn({ items, label = 'More', icon = 'more', size = 'sm' as 'sm' | '' }: { items: ({ label: string; icon?: string; danger?: boolean; run: () => void } | null)[]; label?: string; icon?: string; size?: 'sm' | '' }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  return (
    <div ref={ref} style="position:relative">
      <Btn size={size} icon={icon} label={label} onClick={() => setOpen(!open)} />
      {open ? (
        <div class="menu" style="right:0;top:calc(100% + 6px)">
          {items.map((it, i) =>
            it ? (
              <button
                key={i}
                class={it.danger ? 'danger' : ''}
                onClick={() => {
                  setOpen(false);
                  it.run();
                }}
              >
                {it.icon ? <Icon name={it.icon} size={16} /> : null}
                {it.label}
              </button>
            ) : (
              <div key={i} class="sep" />
            ),
          )}
        </div>
      ) : null}
    </div>
  );
}

/** The product's own mark: a line of text with the dots a proofreader puts under words that should stay. */
let marks = 0;

export function ProductMark({ size = 18 }: { size?: number }) {
  const [id] = useState(() => `pm${++marks}`);
  return <span class="mark" style={`width:${size}px;height:${size}px`} aria-hidden="true" dangerouslySetInnerHTML={{ __html: markSvg(id) }} />;
}

export function ProductBadge() {
  return (
    <span class="madewith">
      <ProductMark size={16} />
      {PRODUCT}
    </span>
  );
}

const ICON_KEY = `sa-icon:${BASE}`;
let iconLookup: Promise<string> | null = null;

/** The site's own icon, read from its home page the way a browser tab would. */
function findSiteIcon(): Promise<string> {
  iconLookup ||= fetch(location.origin + '/', { credentials: 'omit' })
    .then((r) => (r.ok ? r.text() : ''))
    .then((html) => {
      return declaredIcon(html, location.origin + '/');
    })
    .catch(() => '');
  return iconLookup;
}

/**
 * The icon a page declares in its head, as a full address. Empty when it declares none: an address
 * nobody declared (such as "/favicon.ico") is never asked for, and the tile shows the site's first letter.
 */
export function declaredIcon(html: string, base: string): string {
  const found: { rel: string; href: string }[] = [];
  for (const tag of html.match(/<link\b[^>]*>/gi) || []) {
    const rel = /\brel\s*=\s*["']?([^"'>]+)/i.exec(tag)?.[1].toLowerCase() || '';
    const href = /\bhref\s*=\s*["']?([^"'\s>]+)/i.exec(tag)?.[1] || '';
    if (href && /\bicon\b/.test(rel)) found.push({ rel, href });
  }
  const best = found.find((f) => f.rel.includes('apple-touch-icon')) || found[0];
  if (!best) return '';
  try {
    return new URL(best.href, base).href;
  } catch {
    return '';
  }
}

/** A square tile with the site's icon, or its first letter when it has none. */
export function SiteIcon({ name, logo }: { name: string; logo?: string }) {
  const [src, setSrc] = useState(() => {
    if (logo) return logo;
    try {
      return localStorage.getItem(ICON_KEY) || '';
    } catch {
      return '';
    }
  });
  const [ok, setOk] = useState(false);
  useEffect(() => {
    if (logo || src) return;
    let gone = false;
    findSiteIcon().then((u) => !gone && u && setSrc(u));
    return () => {
      gone = true;
    };
  }, []);
  return (
    <span class={`site-ico ${ok ? 'has-img' : ''}`}>
      {src ? (
        <img
          src={src}
          alt=""
          class={ok ? '' : 'hide'}
          onLoad={() => {
            setOk(true);
            try {
              if (!logo) localStorage.setItem(ICON_KEY, src);
            } catch {
              /* shown either way */
            }
          }}
          onError={() => {
            setSrc('');
            try {
              localStorage.removeItem(ICON_KEY);
            } catch {
              /* nothing kept */
            }
          }}
        />
      ) : null}
      {ok ? null : (name.trim()[0] || '?')}
    </span>
  );
}

/** A browser window around a picture of the site. */
export function BrowserFrame({ address, children }: { address: string; children: ComponentChildren }) {
  return (
    <div class="browser">
      <div class="browser-bar">
        <span class="browser-dots"><i /><i /><i /></span>
        <span class="browser-url">
          <Icon name="lock" size={12} />
          <span>{address}</span>
        </span>
      </div>
      {children}
    </div>
  );
}

const pageCache = new Map<string, string>();

/** Make a page safe and complete to draw small: assets resolve against the site, and nothing stays hidden waiting for a script. */
function thumbDoc(html: string, baseHref: string): string {
  const base = `<base href="${baseHref.replace(/"/g, '&quot;')}"><style>*,*::before,*::after{animation:none!important;transition:none!important;scroll-behavior:auto!important}html{overflow:hidden!important}</style>`;
  // Nothing runs in the small picture, so leave scripts and embeds out instead of loading them for nothing.
  html = html.replace(/<script\b[\s\S]*?<\/script\s*>/gi, '').replace(/<iframe\b[\s\S]*?<\/iframe\s*>/gi, '');
  // Framework pages often preload whole JS bundles even after their scripts are gone.
  html = html.replace(/<link\b[^>]*>/gi, tag =>
    /\brel\s*=\s*["']?(?:modulepreload|prefetch|preconnect|preload)\b/i.test(tag) ? '' : tag);
  const at = html.search(/<head[^>]*>/i);
  if (at < 0) return base + html;
  const end = html.indexOf('>', at) + 1;
  return html.slice(0, end) + base + html.slice(end);
}

/** The real page, drawn small. Loads only when it scrolls into view. Shows unpublished changes when there are some. */
export function Thumb({ path, url, tall, version, fromSite }: { path: string; url: string; tall?: boolean; version?: string; fromSite?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.2);
  const [show, setShow] = useState(false);
  const [html, setHtml] = useState<string | null>(null);
  /** A page that only draws itself once its scripts run is shown running, since its saved copy is blank. */
  const [running, setRunning] = useState(false);
  const draft = useStore((s) => (fromSite ? undefined : s.drafts[path]?.content));
  const origin = useStore((s) => (s.boot ? siteBase(s.boot) : '') || location.origin);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const size = () => setScale(el.clientWidth / 1280);
    size();
    const ro = new ResizeObserver(size);
    ro.observe(el);
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setShow(true);
          io.disconnect();
        }
      },
      { rootMargin: '200px' },
    );
    io.observe(el);
    return () => {
      ro.disconnect();
      io.disconnect();
    };
  }, []);
  useEffect(() => {
    if (!show) return;
    if (draft !== undefined) {
      setHtml(draft);
      return;
    }
    const key = `${fromSite ? url : path}@${version || ''}`;
    const hit = pageCache.get(key);
    if (hit !== undefined) {
      setHtml(hit);
      return;
    }
    let gone = false;
    if (fromSite) {
      fetch(url, { credentials: 'omit', priority: 'low' })
        .then((r) => (r.ok ? r.text() : ''))
        .then((text) => {
          if (gone) return;
          const body = text.replace(/<script\b[\s\S]*?<\/script\s*>/gi, '').replace(/<head[\s\S]*?<\/head>/i, '').replace(/<[^>]+>/g, ' ');
          if (body.replace(/\s+/g, '').length < 40) setRunning(true);
          else {
            if (pageCache.size > 80) pageCache.clear();
            pageCache.set(key, text);
            setHtml(text);
          }
        })
        .catch(() => undefined);
      return () => {
        gone = true;
      };
    }
    get<{ content: string }>(`file?path=${encodeURIComponent(path)}`)
      .then((f) => {
        if (pageCache.size > 80) pageCache.clear();
        pageCache.set(key, f.content);
        if (!gone) setHtml(f.content);
      })
      .catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [show, path, url, version, draft, fromSite]);
  /** Content that waits for a script to fade in would stay invisible, so show it. */
  const reveal = (e: Event) => {
    try {
      const doc = (e.currentTarget as HTMLIFrameElement).contentDocument;
      const win = doc?.defaultView;
      if (!doc || !win) return;
      let n = 0;
      for (const el of Array.from(doc.body.querySelectorAll<HTMLElement>('*'))) {
        if (++n > 1500) break;
        const cs = win.getComputedStyle(el);
        if (cs.opacity === '0') {
          el.style.setProperty('opacity', '1', 'important');
          el.style.setProperty('transform', 'none', 'important');
        }
      }
    } catch {
      /* drawn as it is */
    }
  };
  return (
    <div ref={box} class={`thumb ${tall ? 'tall' : ''}`}>
      {show && running ? (
        <iframe src={url} loading="lazy" tabIndex={-1} aria-hidden="true" style={`transform:scale(${scale});height:${Math.ceil((box.current?.clientHeight || 160) / scale)}px`} />
      ) : show && html !== null ? (
        <iframe
          srcdoc={thumbDoc(html, (fromSite ? location.origin : origin) + url)}
          onLoad={reveal}
          tabIndex={-1}
          aria-hidden="true"
          sandbox="allow-same-origin"
          style={`transform:scale(${scale});height:${Math.ceil((box.current?.clientHeight || 160) / scale)}px`}
        />
      ) : null}
    </div>
  );
}

let fields = 0;

/**
 * A labelled control. The label is tied to the control, so a click on it lands in the field and a
 * screen reader says its name. A single input, select or textarea gets its id here. When there is
 * more inside (a notice, a button), give the control an id and name it with `for`.
 */
export function Field({ label, hint, children, count, max, for: target }: { label: string; hint?: string; children: ComponentChildren; count?: number; max?: number; for?: string }) {
  const [own] = useState(() => `sa-field-${++fields}`);
  let id = target;
  if (!id) {
    const kids = toChildArray(children);
    const only = kids.length === 1 ? kids[0] : null;
    if (isValidElement(only) && (only.type === 'input' || only.type === 'select' || only.type === 'textarea')) {
      id = ((only.props as { id?: string }).id) || own;
      if (!(only.props as { id?: string }).id) children = cloneElement(only, { id });
    }
  }
  return (
    <div class="field">
      <div class="row between">
        <label for={id}>{label}</label>
        {count !== undefined && max ? <span class={`count ${count > max ? 'over' : ''}`}>{count} / {max}</span> : null}
      </div>
      {children}
      {hint ? <span class="hint">{hint}</span> : null}
    </div>
  );
}

export function timeAgo(iso: string): string {
  if (!iso) return 'never';
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) {
    const h = Math.floor(s / 3600);
    return `${h} hour${h === 1 ? '' : 's'} ago`;
  }
  if (s < 86400 * 7) {
    const d = Math.floor(s / 86400);
    return d === 1 ? 'yesterday' : `${d} days ago`;
  }
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: new Date(iso).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
}

export function dayLabel(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const y = new Date();
  y.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === y.toDateString()) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
}

export function clock(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function initials(nameOrEmail: string): string {
  const s = nameOrEmail.trim();
  if (!s) return '?';
  const parts = s.includes('@') ? [s[0]] : s.split(/\s+/).slice(0, 2).map((p) => p[0]);
  return parts.join('');
}

export function go(hash: string): void {
  location.hash = hash;
}

/**
 * Open a page for editing because the person chose it. What a developer changed in the site's
 * files is brought in first: the editor shows at once that it is opening the page, and reads the
 * page after that. Only for a press: see syncOnPress.
 */
export function openPage(hash: string): void {
  void syncOnPress();
  go(hash);
}

/** A press on a link to History. The list is read after what a developer changed has been brought in. */
export function pressedHistory(): void {
  void syncOnPress();
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const t = document.createElement('textarea');
    t.value = text;
    document.body.appendChild(t);
    t.select();
    const ok = document.execCommand('copy');
    t.remove();
    return ok;
  }
}
