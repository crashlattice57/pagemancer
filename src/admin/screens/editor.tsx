/** The full-screen visual editor for one page. */
import { patchLandmark, sharedEdits } from '../../engine/shared.ts';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { ApiError, get, rawUrl } from '../api.ts';
import { say } from '../errors.ts';
import { HtmlEditor, type Selected } from '../editor/html-editor.ts';
import { readHead, writeHead, type HeadFields } from '../../engine/head.ts';
import { seoAllowed } from '../lib.ts';
import { MediaPicker } from '../media-lib.tsx';
import { PageSettingsForm, loadDraft } from '../page-settings.tsx';
import { changeCount, flushDrafts, getState, putDraft, toast, useStore, type Draft } from '../store.ts';
import { Btn, Field, Icon, Modal, NotKept, go } from '../ui.tsx';
import { words } from '../wording.ts';

type Device = 'desktop' | 'tablet' | 'phone';
const WIDTHS: Record<Device, string> = { desktop: '100%', tablet: '820px', phone: '390px' };

export function pageUrlFor(path: string, cleanUrls: boolean): string {
  let p = '/' + path;
  if (/(^|\/)index\.html?$/i.test(path)) p = p.replace(/index\.html?$/i, '');
  else if (cleanUrls) p = p.replace(/\.html?$/i, '');
  return p;
}

/** Make what a person typed into a working link. */
export function normalizeHref(v: string): string {
  const s = v.trim();
  if (!s) return '';
  if (/^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/.test(s)) return `mailto:${s}`;
  if (/^[+(]?\d[\d\s().-]{6,}$/.test(s)) return `tel:${s.replace(/[^\d+]/g, '')}`;
  if (/^www\./i.test(s)) return `https://${s}`;
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/|$)/i.test(s) && !s.includes(' ') && !/\.html?$/i.test(s)) return `https://${s}`;
  return s;
}

const pageCache = new Map<string, string>();

export function EditorScreen({ path, onPublish }: { path: string; onPublish: () => void }) {
  const boot = useStore((s) => s.boot)!;
  const site = useStore((s) => s.site);
  const pending = useStore((s) => changeCount(s));
  const hasDraft = useStore((s) => !!s.drafts[path]);
  const storeDraft = useStore((s) => s.drafts[path]);
  const frame = useRef<HTMLIFrameElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const tools = useRef<HTMLDivElement>(null);
  const ed = useRef<HTMLEditorHandle>({ editor: null, draft: null });
  const sharing = useRef(false);
  const [sharedBusy, setSharedBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [sel, setSel] = useState<Selected | null>(null);
  const [device, setDevice] = useState<Device>('desktop');
  const [panel, setPanel] = useState<'' | 'settings' | 'outline'>('');
  const [dialog, setDialog] = useState<'' | 'link' | 'image' | 'alt'>('');
  const [tick, setTick] = useState(0);
  const [head, setHead] = useState<HeadFields | null>(null);
  const [shared, setShared] = useState<{ tag: string; pages: string[] } | null>(null);
  const sharedState = useRef<Record<string, { origin: string; latest: string; auto: boolean }>>({});
  const me = boot.user!;
  const allowStructure = me.role === 'owner' || boot.editor.structure;
  const url = pageUrlFor(path, boot.cleanUrls);
  const page = site?.pages.find((p) => p.path === path);
  const name = page ? page.h1 || page.title || path : head?.title || path;

  useEffect(() => {
    let dead = false;
    setLoading(true);
    setError('');
    setSel(null);
    setShared(null);
    sharedState.current = {};
    loadDraft(path)
      .then(async (draft) => {
        if (dead || !frame.current) return;
        ed.current.draft = draft;
        const editor = new HtmlEditor(frame.current, draft.content, {
          pagePath: path,
          pageUrl: url,
          allowStructure,
          blockHosts: boot.blockInEditor,
          onChange: (content) => {
            const d = ed.current.draft!;
            ed.current.draft = { ...d, content };
            putDraft(ed.current.draft);
            setHead(readHead(editor.doc));
            setTick((n) => n + 1);
          },
          onSelect: (s) => setSel(s),
          onShared: (part) => onSharedChange(part),
          staged: (p) => getState().staged[p]?.url || null,
          raw: (p) => rawUrl(p),
          onReady: () => setLoading(false),
        });
        ed.current.editor = editor;
        setHead(readHead(editor.doc));
        await editor.render(false);
      })
      .catch((e) => {
        if (!dead) {
          setError((e as Error).message);
          setLoading(false);
        }
      });
    // Closing or switching the tab in the middle of typing keeps what was typed.
    const keep = (ev: Event) => {
      if (ev.type === 'visibilitychange' && document.visibilityState === 'visible') return;
      try {
        ed.current.editor?.commitText();
      } catch {
        /* nothing to keep */
      }
      void flushDrafts();
    };
    document.addEventListener('visibilitychange', keep);
    window.addEventListener('pagehide', keep);
    return () => {
      dead = true;
      document.removeEventListener('visibilitychange', keep);
      window.removeEventListener('pagehide', keep);
      const e = ed.current.editor;
      if (e) {
        try {
          e.commitText();
        } catch {
          /* leaving anyway */
        }
        e.destroy();
      }
      ed.current = { editor: null, draft: null };
    };
  }, [path]);

  /**
   * Publishing can change this page behind the editor's back: it may fold in a code change, or
   * leave nothing unpublished. Follow along, so the next edit builds on what the site holds now.
   */
  const pageSha = page?.sha;
  useEffect(() => {
    const h = ed.current;
    if (!h.editor || !h.draft || loading) return;
    if (storeDraft) {
      if (storeDraft.content !== h.draft.content) h.editor.replace(storeDraft.content);
      h.draft = storeDraft;
      setHead(readHead(h.editor.doc));
      return;
    }
    const clean = h.draft.content === h.draft.baseContent;
    if (h.draft.baseSha === null) return;
    if (clean && (!pageSha || pageSha === h.draft.baseSha)) return;
    if (!pageSha) return;
    let gone = false;
    get<{ content: string; sha: string }>(`file?path=${encodeURIComponent(path)}`)
      .then((f) => {
        if (gone || ed.current.editor !== h.editor || getState().drafts[path]) return;
        if (f.content !== h.editor!.doc.text) h.editor!.replace(f.content);
        h.draft = { path, baseSha: f.sha, baseContent: f.content, content: f.content, updatedAt: Date.now() };
        setHead(readHead(h.editor!.doc));
      })
      .catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [storeDraft, pageSha, loading]);

  // Keep the floating toolbar next to what is selected.
  const pos = useMemo(() => {
    if (!sel || !frame.current || !stage.current) return null;
    const f = frame.current;
    const width = tools.current?.offsetWidth || 320;
    const stageW = stage.current.clientWidth;
    let top = f.offsetTop + sel.rect.top - 48;
    if (top < 6) top = Math.min(f.offsetTop + sel.rect.top + sel.rect.height + 10, stage.current.clientHeight - 50);
    if (top < 6) top = 6;
    const left = Math.max(6, Math.min(f.offsetLeft + sel.rect.left, stageW - width - 6));
    return { top, left };
  }, [sel, device, tick, panel]);

  const editor = () => ed.current.editor!;

  /** Run an editor action from a toolbar button without taking focus away from the text. */
  const act = (fn: () => void) => (e: Event) => {
    e.preventDefault();
    try {
      fn();
    } catch (err) {
      toast(say(err), 'error');
    }
    setTick((n) => n + 1);
  };
  const hold = { onMouseDown: (e: Event) => e.preventDefault() };

  async function contentOf(p: string): Promise<{ content: string; sha: string | null; draft: Draft | null } | null> {
    const d = getState().drafts[p];
    if (d) return { content: d.content, sha: d.baseSha, draft: d };
    const info = getState().site?.pages.find((x) => x.path === p);
    if (!info) return null;
    const key = `${p}@${info.sha}`;
    if (!pageCache.has(key)) {
      const f = await get<{ content: string }>(`file?path=${encodeURIComponent(p)}`);
      pageCache.set(key, f.content);
    }
    return { content: pageCache.get(key)!, sha: info.sha, draft: null };
  }

  /** The same block on another page after the change, or null when that page does not carry it. */
  function sharedResult(content: string, tag: string, st: { origin: string; latest: string }): string | null {
    if (content.split(st.origin).length === 2) return content.replace(st.origin, () => st.latest);
    // Deeper pages often carry the same block with other link paths: carry just the changed lines over.
    return patchLandmark(content, tag, sharedEdits(st.origin, st.latest));
  }

  /** A header, menu or footer was changed. Find the other pages that carry the same one. */
  async function onSharedChange(part: { tag: string; before: string; after: string }) {
    const st = sharedState.current[part.tag] || { origin: part.before, latest: part.before, auto: false };
    st.latest = part.after;
    sharedState.current[part.tag] = st;
    const others = (getState().site?.pages || []).filter((p) => p.path !== path);
    const hits: string[] = [];
    let next = 0;
    await Promise.all(
      Array.from({ length: 6 }, async () => {
        for (;;) {
          const i = next++;
          if (i >= others.length) return;
          try {
            const c = await contentOf(others[i].path);
            if (c && sharedResult(c.content, part.tag, st) !== null) hits.push(others[i].path);
          } catch {
            /* skip pages that cannot be read */
          }
        }
      }),
    );
    if (!hits.length) return;
    if (st.auto) await applyShared(part.tag, hits);
    else setShared({ tag: part.tag, pages: hits });
  }

  async function applyShared(tag: string, pages: string[]) {
    const st = sharedState.current[tag];
    if (!st || sharing.current) return;
    sharing.current = true;
    setSharedBusy(true);
    try {
      // Read every page first, so a page that cannot be read leaves the others as they were.
      const next: Draft[] = [];
      for (const p of pages) {
        const c = await contentOf(p);
        const content = c ? sharedResult(c.content, tag, st) : null;
        if (!c || content === null) continue;
        next.push(c.draft ? { ...c.draft, content } : { path: p, baseSha: c.sha, baseContent: c.content, content, updatedAt: Date.now() });
      }
      for (const d of next) putDraft(d);
      st.origin = st.latest;
      st.auto = true;
      setShared(null);
      if (next.length) toast(`Updated on ${next.length} other page${next.length === 1 ? '' : 's'} too.`);
    } catch (e) {
      toast(e instanceof ApiError ? e.message : 'The other pages could not be updated. Check your connection and try again.', 'error');
    } finally {
      sharing.current = false;
      setSharedBusy(false);
    }
  }

  /** Write a link to another page the way this page already writes them (about.html next to it, or /about). */
  const addressFor = (target: string): string => {
    const links = page?.links || [];
    const relative = links.filter((l) => /^(?![a-z][a-z0-9+.-]*:|\/|#)[^?#]+\.html?([?#]|$)/i.test(l)).length;
    const rooted = links.filter((l) => /^\/(?!\/)/.test(l)).length;
    if (relative > rooted && ed.current.editor) return ed.current.editor.srcFor(target, 'page.html');
    return pageUrlFor(target, boot.cleanUrls);
  };

  function leave() {
    try {
      ed.current.editor?.commitText();
    } catch {
      /* leaving anyway */
    }
    go('/pages');
  }

  const landmarkName = (tag: string) => (tag === 'footer' ? 'footer' : tag === 'nav' ? 'menu' : 'header');
  const outline = panel === 'outline' && ed.current.editor ? ed.current.editor.outline() : [];
  const fmt = sel?.editing && ed.current.editor ? ed.current.editor.formatState() : { bold: false, italic: false };

  return (
    <div class="ed">
      <div class="ed-bar">
        <Btn icon="back" label="Back to pages" onClick={leave} />
        <div class="title grow">
          <b>{name}</b>
          <span>{url}</span>
        </div>
        <div class="row hide-sm" style="gap:2px">
          {(['desktop', 'tablet', 'phone'] as Device[]).map((d) => (
            <Btn key={d} icon={d} label={`${d[0].toUpperCase()}${d.slice(1)} size`} class={device === d ? 'on' : ''} onClick={() => setDevice(d)} />
          ))}
        </div>
        <span class="sep hide-sm" />
        <Btn icon="undo" label="Undo" disabled={!ed.current.editor?.canUndo} onClick={() => { editor().undo(); setTick((n) => n + 1); }} />
        <Btn icon="redo" label="Redo" disabled={!ed.current.editor?.canRedo} onClick={() => { editor().redo(); setTick((n) => n + 1); }} />
        <span class="sep hide-sm" />
        <Btn icon="list" label="Sections of this page" class={`hide-sm ${panel === 'outline' ? 'on' : ''}`} onClick={() => setPanel(panel === 'outline' ? '' : 'outline')} />
        {seoAllowed(boot) ? (
          <Btn icon="sliders" label="Page settings" class={panel === 'settings' ? 'on' : ''} onClick={() => setPanel(panel === 'settings' ? '' : 'settings')}>
            <span class="hide-sm">Page settings</span>
          </Btn>
        ) : null}
        <span class={`status hide-sm ${hasDraft || sel?.editing ? '' : 'saved'}`}>
          <span class="dot" />
          {hasDraft ? 'Unpublished changes' : sel?.editing ? 'Editing' : words('pageMatches')}
        </span>
        <Btn kind="go" disabled={pending === 0 && !sel?.editing} onClick={() => { ed.current.editor?.commitText(); if (changeCount()) onPublish(); else toast('Nothing has changed yet, so there is nothing to publish.', 'info'); }}>
          Publish{pending ? ` (${pending})` : ''}
        </Btn>
      </div>

      <div class="ed-body">
        <div ref={stage} class={`ed-stage ${device !== 'desktop' ? 'device' : ''}`}>
          <iframe ref={frame} class="ed-frame" title="Page being edited" style={`width:${WIDTHS[device]}`} />
          {/* Over the page, under the bar: the bar's buttons and the toolbar beside a selection stay free. */}
          <NotKept floating />
          {loading ? (
            <div class="ed-load">
              <div class="col" style="align-items:center">
                <span class="spin" />
                Opening the page
              </div>
            </div>
          ) : null}
          {error ? (
            <div class="ed-load">
              <div class="col" style="align-items:center;max-width:360px;text-align:center">
                <b>This page could not be opened</b>
                <span class="muted">{error}</span>
                <Btn onClick={leave}>Back to pages</Btn>
              </div>
            </div>
          ) : null}

          {sel && pos && !loading ? (
            <div ref={tools} class="ed-tools" style={`top:${pos.top}px;left:${pos.left}px`} {...hold}>
              <span class="what">{sel.label}</span>
              {sel.editing ? (
                <>
                  <Btn icon="bold" label="Bold" class={fmt.bold ? 'on' : ''} {...hold} onClick={act(() => editor().format('bold'))} />
                  <Btn icon="italic" label="Italic" class={fmt.italic ? 'on' : ''} {...hold} onClick={act(() => editor().format('italic'))} />
                  <Btn
                    icon="link"
                    label={sel.linkId ? 'Change link' : 'Make a link'}
                    {...hold}
                    onClick={act(() => {
                      if (!sel.linkId && !editor().hasRange()) {
                        toast('Highlight the words you want to turn into a link first.', 'info');
                        return;
                      }
                      editor().holdFocus = true;
                      setDialog('link');
                    })}
                  />
                  <span class="sep" />
                  <Btn icon="check" {...hold} onClick={act(() => { editor().commitText(); editor().select(sel.id); })}>Done</Btn>
                </>
              ) : (
                <>
                  {sel.kind === 'text' ? <Btn icon="pencil" onClick={act(() => editor().editSelected())}>Edit text</Btn> : null}
                  {sel.kind === 'image' || sel.kind === 'background' ? <Btn icon="swap" onClick={() => setDialog('image')}>Replace</Btn> : null}
                  {sel.kind === 'image' ? <Btn icon="chat" onClick={() => setDialog('alt')}>Description</Btn> : null}
                  {sel.linkId ? <Btn icon="link" onClick={() => setDialog('link')}>Link</Btn> : null}
                  {sel.canStructure ? (
                    <>
                      <span class="sep" />
                      <Btn icon="up" label="Move up" disabled={!sel.canUp} onClick={act(() => editor().move(-1))} />
                      <Btn icon="down" label="Move down" disabled={!sel.canDown} onClick={act(() => editor().move(1))} />
                      <Btn icon="copy" label="Duplicate" onClick={act(() => editor().duplicate())} />
                      <Btn icon="trash" label="Remove" class="danger" onClick={act(() => editor().remove())} />
                    </>
                  ) : null}
                  {sel.crumbs[0] ? (
                    <>
                      <span class="sep" />
                      <Btn icon="parent" label={`Select the ${sel.crumbs[0].label.toLowerCase()} around this`} onClick={act(() => editor().select(sel.crumbs[0].id))}>
                        {sel.crumbs[0].label}
                      </Btn>
                    </>
                  ) : null}
                </>
              )}
            </div>
          ) : null}

          {shared ? (
            <div class="ed-hint" style="pointer-events:auto;display:flex;align-items:center;gap:12px;white-space:normal;border-radius:12px;padding:10px 12px 10px 16px">
              <span>
                This {landmarkName(shared.tag)} is on {shared.pages.length} other page{shared.pages.length === 1 ? '' : 's'}.
              </span>
              <Btn size="sm" kind="go" busy={sharedBusy} onClick={() => applyShared(shared.tag, shared.pages)}>Update them too</Btn>
              <Btn size="sm" kind="quiet" style="color:#fff" disabled={sharedBusy} onClick={() => setShared(null)}>Only this page</Btn>
            </div>
          ) : !sel && !loading && !error ? (
            <div class="ed-hint">Click any text or picture to change it</div>
          ) : null}
        </div>

        {panel ? (
          <aside class="ed-panel">
            <header>
              <h2>{panel === 'settings' ? 'Page settings' : 'Sections of this page'}</h2>
              <Btn kind="quiet" size="sm" icon="x" label="Close" onClick={() => setPanel('')} />
            </header>
            <div class="content">
              {panel === 'settings' && head ? (
                <PageSettingsForm
                  path={path}
                  url={url}
                  initial={head}
                  onSave={(patch) => {
                    try {
                      editor().apply('Changed page settings', (doc) => writeHead(doc, patch));
                      toast('Saved. Publish when you are ready.');
                    } catch (e) {
                      toast(say(e), 'error');
                    }
                  }}
                />
              ) : null}
              {panel === 'outline' ? (
                outline.length ? (
                  outline.map((o, i) => (
                    <button key={o.id} class="outline-item" onClick={() => editor().scrollTo(o.id)}>
                      <span class="num muted" style="width:18px">{i + 1}</span>
                      <span class="grow" style="min-width:0">
                        <b class="clip" style="display:block">{o.title || o.label}</b>
                        <span>{o.label}</span>
                      </span>
                    </button>
                  ))
                ) : (
                  <p class="muted">This page has no separate sections.</p>
                )
              ) : null}
            </div>
          </aside>
        ) : null}
      </div>

      {dialog === 'link' && sel ? (
        <LinkDialog
          href={sel.href || ''}
          newTab={sel.newTab}
          addressFor={addressFor}
          onClose={() => {
            editor().holdFocus = false;
            setDialog('');
          }}
          onSave={(href, newTab) => {
            const e = editor();
            e.holdFocus = false;
            setDialog('');
            if (sel.linkId) e.setLink(sel.linkId, href, newTab);
            else {
              frame.current?.contentWindow?.focus();
              e.linkSelection(href, newTab);
            }
            setTick((n) => n + 1);
          }}
        />
      ) : null}
      {dialog === 'image' && sel ? (
        <MediaPicker
          onClose={() => setDialog('')}
          onPick={(p, size) => {
            setDialog('');
            try {
              const e = editor();
              e.setImage(sel.id, e.srcFor(p, sel.src), null, size);
              if (sel.kind === 'image' && !sel.alt) toast('Picture replaced. Add a short description so everyone knows what it shows.', 'info', { label: 'Add', run: () => setDialog('alt') });
            } catch (err) {
              toast(say(err), 'error');
            }
          }}
        />
      ) : null}
      {dialog === 'alt' && sel ? (
        <AltDialog
          value={sel.alt || ''}
          onClose={() => setDialog('')}
          onSave={(alt) => {
            setDialog('');
            editor().setAttrs(sel.id, { alt }, 'Changed an image description');
          }}
        />
      ) : null}
    </div>
  );
}

interface HTMLEditorHandle {
  editor: HtmlEditor | null;
  draft: Draft | null;
}

function LinkDialog({ href, newTab, addressFor, onSave, onClose }: { href: string; newTab: boolean; addressFor: (pagePath: string) => string; onSave: (href: string, newTab: boolean) => void; onClose: () => void }) {
  const site = useStore((s) => s.site);
  const [v, setV] = useState(href.replace(/^mailto:/, '').replace(/^tel:/, ''));
  const [tab, setTab] = useState(newTab);
  const final = normalizeHref(v);
  const kind = final.startsWith('mailto:') ? 'Opens an email to this address.' : final.startsWith('tel:') ? 'Starts a phone call on a phone.' : /^https?:/.test(final) ? 'Goes to another website.' : final.startsWith('#') ? 'Jumps to a spot on this page.' : final ? 'Goes to a page on this site.' : '';
  return (
    <Modal
      title="Where should this go?"
      onClose={onClose}
      dirty={final !== normalizeHref(href.replace(/^mailto:/, '').replace(/^tel:/, '')) || tab !== newTab}
      footer={
        <>
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn kind="primary" disabled={!final} onClick={() => onSave(final, tab)}>Save link</Btn>
        </>
      }
    >
      <Field label="Web address, email or phone number" hint={kind}>
        <input class="input" autofocus value={v} placeholder="A web address, an email address or a phone number" onInput={(e) => setV(e.currentTarget.value)} onKeyDown={(e) => e.key === 'Enter' && final && onSave(final, tab)} />
      </Field>
      <Field label="Or pick a page on this site">
        <select class="select" value="" onChange={(e) => e.currentTarget.value && setV(e.currentTarget.value)}>
          <option value="">Choose a page</option>
          {(site?.pages || []).map((p) => (
            <option key={p.path} value={addressFor(p.path)}>{p.h1 || p.title || p.path}</option>
          ))}
        </select>
      </Field>
      <label class="check">
        <input type="checkbox" checked={tab} onChange={(e) => setTab(e.currentTarget.checked)} />
        <span>Open in a new tab</span>
      </label>
    </Modal>
  );
}

function AltDialog({ value, onSave, onClose }: { value: string; onSave: (v: string) => void; onClose: () => void }) {
  const [v, setV] = useState(value);
  return (
    <Modal
      title="Describe this picture"
      onClose={onClose}
      dirty={v !== value}
      footer={
        <>
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn kind="primary" onClick={() => onSave(v.trim())}>Save description</Btn>
        </>
      }
    >
      <Field label="Description" hint="Read aloud to people who cannot see the picture, and used by Google. Leave it empty for pictures that are only decoration.">
        <input class="input" autofocus value={v} placeholder="A team of five around a whiteboard" onInput={(e) => setV(e.currentTarget.value)} onKeyDown={(e) => e.key === 'Enter' && onSave(v.trim())} />
      </Field>
    </Modal>
  );
}

void Icon;
