/** Small shared pieces of the admin interface. */
import type { ButtonHTMLAttributes, ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { BASE, get } from './api.ts';
import { PRODUCT, markSvg } from './brand.ts';
import { ICONS } from './icons.gen.ts';
import { useStore } from './store.ts';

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

export function Modal({ title, onClose, children, footer, wide }: { title: string; onClose: () => void; children: ComponentChildren; footer?: ComponentChildren; wide?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div class="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div class={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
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

export function Confirm({ title, body, yes, danger, onYes, onClose }: { title: string; body: ComponentChildren; yes: string; danger?: boolean; onYes: () => Promise<void> | void; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <>
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn
            kind={danger ? 'danger' : 'primary'}
            busy={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onYes();
                onClose();
              } finally {
                setBusy(false);
              }
            }}
          >
            {yes}
          </Btn>
        </>
      }
    >
      <div>{body}</div>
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
          {t.action ? <button onClick={t.action.run}>{t.action.label}</button> : null}
        </div>
      ))}
    </div>
  );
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
      const found: { rel: string; href: string }[] = [];
      for (const tag of html.match(/<link\b[^>]*>/gi) || []) {
        const rel = /\brel\s*=\s*["']?([^"'>]+)/i.exec(tag)?.[1].toLowerCase() || '';
        const href = /\bhref\s*=\s*["']?([^"'\s>]+)/i.exec(tag)?.[1] || '';
        if (href && /\bicon\b/.test(rel)) found.push({ rel, href });
      }
      const best = found.find((f) => f.rel.includes('apple-touch-icon')) || found[0];
      return new URL(best ? best.href : '/favicon.ico', location.origin + '/').href;
    })
    .catch(() => location.origin + '/favicon.ico');
  return iconLookup;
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
    findSiteIcon().then((u) => !gone && setSrc(u));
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
  const origin = useStore((s) => s.boot?.liveUrl || location.origin);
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

export function Field({ label, hint, children, count, max }: { label: string; hint?: string; children: ComponentChildren; count?: number; max?: number }) {
  return (
    <div class="field">
      <div class="row between">
        <label>{label}</label>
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
