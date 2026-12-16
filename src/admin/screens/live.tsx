/**
 * The editor for sites built from code. The real page runs in the middle; click any text or picture,
 * change it in the small box, and the change is written to the exact spot in the site's files.
 */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { readIndex } from '../source-index.ts';
import { bindComponents, type BoundComponent } from '../../engine/components.ts';
import { Arrange } from '../arrange.tsx';
import { ComponentPanel, previewComponents } from '../component-panel.tsx';
import { LiveEditor, type Picked, type Piece } from '../editor/live-editor.ts';
import type { SourceEntry } from '../../engine/live-types.ts';
import type { ImpactMap } from '../../engine/impact.ts';
import { otherPages, scopeFor } from '../../engine/impact-scope.ts';
import { ScopeNotice } from '../shared-content.tsx';
import { pageTitle, publicAddress, resolveAsset, whereLabel } from '../lib.ts';
import { aliasFor, editedText, flushEdits, forgetPositions, isLocked, setEdit, setLiveHandlers, syncDrafts, takeStale } from '../live-store.ts';
import { MediaPicker, stageOver } from '../media-lib.tsx';
import { changeCount, flushDrafts, getState, loadSite, toast, unstageFile, useStore } from '../store.ts';
import { Btn, Field, go } from '../ui.tsx';

type Device = 'desktop' | 'tablet' | 'phone';
const WIDTHS: Record<Device, string> = { desktop: '100%', tablet: '820px', phone: '390px' };

const trimmed = (t: string) => t.trim();
/** Keep the spaces the code had around a piece of text, so the words next to it do not run together. */
function withSpaces(original: string, text: string): string {
  return /^\s*/.exec(original)![0] + text.trim() + /\s*$/.exec(original)![0];
}

export function LiveScreen({ url, onPublish }: { url: string; onPublish: () => void }) {
  const boot = useStore((s) => s.boot)!;
  const site = useStore((s) => s.site);
  const drafts = useStore((s) => s.drafts);
  const staged = useStore((s) => s.staged);
  const pending = useStore((s) => changeCount(s));
  const frame = useRef<HTMLIFrameElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const live = useRef<LiveEditor | null>(null);
  const entries = useRef<SourceEntry[]>([]);
  const impact = useRef<ImpactMap | undefined>(undefined);
  const keys = useRef(new Map<string, number>());
  const undo = useRef<{ key: string; prev: string }[]>([]);
  const session = useRef<{ key: string; start: string } | null>(null);
  const beforePick = useRef<Set<string>>(new Set());
  const lastStale = useRef(0);
  const [cur, setCur] = useState(url);
  const [ready, setReady] = useState(false);
  const [indexed, setIndexed] = useState(false);
  const [outside, setOutside] = useState(false);
  const [mode, setMode] = useState<'edit' | 'browse'>('edit');
  const [device, setDevice] = useState<Device>('desktop');
  const [pick, setPick] = useState<Picked | null>(null);
  const [value, setValue] = useState('');
  const [panel, setPanel] = useState<string>('');
  const components = useRef(new Map<string, BoundComponent>());
  const componentFiles = useRef(new Set<string>());
  const [layouts, setLayouts] = useState<string[]>([]);
  const [active, setActive] = useState<string[]>([]);
  const indexRequest = useRef(0);
  const loadedHead = useRef<string | undefined>(undefined);
  const preview = (force = false) => previewComponents(frame.current?.contentDocument ?? null, components.current, force);
  const [dialog, setDialog] = useState<'' | 'image'>('');
  const [, setTick] = useState(0);
  const bump = () => setTick((n) => n + 1);

  const routes = site?.routes?.length ? site.routes : [{ url: '/', file: '' }];
  const mediaPaths = useMemo(() => [...(site?.media || []).map((m) => m.path), ...Object.keys(staged)], [site, staged]);
  const mediaRef = useRef(mediaPaths);
  mediaRef.current = mediaPaths;
  const curRef = useRef(cur);
  curRef.current = cur;
  const routesRef = useRef(routes);
  routesRef.current = routes;

  const keyOf = (e: SourceEntry) => `${e.file}\n${e.start}`;
  const entryAt = (i: number | null | undefined) => (i === null || i === undefined ? null : entries.current[i] || null);
  const textAt = (file: string, start: number) => entryAt(keys.current.get(`${file}\n${start}`))?.text;

  async function loadIndex(refresh = false): Promise<void> {
    const request = ++indexRequest.current;
    try {
      const r = await readIndex(getState().site?.head, refresh);
      if (indexRequest.current !== request) return;
      loadedHead.current = r.head;
      componentFiles.current = new Set(r.components?.map(spec => spec.file));
      components.current = bindComponents(r.components ?? [], r.entries);
      impact.current = r.impact;
      entries.current = r.entries;
      keys.current = new Map(r.entries.map((e, i) => [keyOf(e), i]));
      forgetPositions(componentFiles.current);
      const stuck = await syncDrafts(textAt, true);
      if (stuck.length) toast('A code change touched the same spot as one of your unpublished edits. You will be asked which to keep when you publish.', 'info');
      setIndexed(true);
      live.current?.scan();
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  }

  function endSession(): void {
    const s = session.current;
    session.current = null;
    if (!s) return;
    const e = entryAt(keys.current.get(s.key));
    if (!e) return;
    const now = editedText(e) ?? e.text;
    if (now !== s.start) undo.current.push({ key: s.key, prev: s.start });
    // No reason to wait once the box is closed.
    flushEdits();
  }

  useEffect(() => {
    const f = frame.current!;
    const ed = new LiveEditor(f, {
      entries: () => entries.current,
      editedText: (i) => {
        const e = entries.current[i];
        return e ? editedText(e) : undefined;
      },
      alias: aliasFor,
      excludeFiles: () => {
        const exclude = otherPages(impact.current, f.contentWindow?.location.pathname || curRef.current);
        for (const path of componentFiles.current) exclude.add(path);
        return exclude;
      },
      preferFiles: () => {
        const path = curRef.current.split(/[?#]/)[0].replace(/\/+$/, '') || '/';
        return routesRef.current.filter((r) => r.url === path && r.file).map((r) => r.file);
      },
      pictureFor: (src) => {
        const p = resolveAsset(src, mediaRef.current);
        const st = p ? getState().staged[p] : undefined;
        return st ? st.url : undefined;
      },
      hasComponent: id => components.current.has(id) && components.current.get(id)?.fields[0].type !== 'order',
      openComponent: id => setPanel('component:' + id),
      onComponentReady: () => preview(true),
      onPick: (p) => {
        endSession();
        if (p) setPanel('');
        setPick(p);
        setDialog('');
        const e = p && p.piece ? entryAt(p.piece.entry) : null;
        if (e && p!.kind === 'text') {
          session.current = { key: keyOf(e), start: editedText(e) ?? e.text };
          setValue(trimmed(editedText(e) ?? e.text));
        } else setValue('');
      },
      onLocation: (u) => {
        setCur(u);
        setPanel('');
        setActive([]);
        setLayouts([]);
        setOutside(false);
        history.replaceState(null, '', `#/live/${encodeURIComponent(u)}`);
      },
      onScan: () => {
        const roots = f.contentDocument?.querySelectorAll<HTMLElement>('[data-pagemancer-component]') ?? [];
        const groups = f.contentDocument?.querySelectorAll<HTMLElement>('[data-pagemancer-layout]') ?? [];
        setLayouts([...new Set(Array.from(groups, node => node.dataset.pagemancerLayout!).filter(id => components.current.get(id)?.fields[0].type === 'order'))]);
        setActive([...new Set(Array.from(roots, root => root.dataset.pagemancerComponent!).filter(id => components.current.has(id) && components.current.get(id)?.fields[0].type !== 'order'))]);
        preview();
        setReady(true);
        bump();
      },
    });
    live.current = ed;
    (f as unknown as { editor?: LiveEditor }).editor = ed;
    const onHide = () => {
      if (document.visibilityState === 'hidden') {
        flushEdits();
        flushDrafts();
      }
    };
    document.addEventListener('visibilitychange', onHide);
    const onLoad = () => {
      let ok = false;
      try {
        ok = !!f.contentDocument && !!f.contentWindow && f.contentWindow.location.origin === location.origin;
      } catch {
        ok = false;
      }
      setOutside(!ok);
      if (!ok) setReady(true);
    };
    f.addEventListener('load', onLoad);
    setLiveHandlers(
      () => {
        // The code moved under an edit. Read it again and put the edit back where its words are now.
        const again = Date.now() - lastStale.current < 15000;
        lastStale.current = Date.now();
        loadSite(true)
          .then(() => loadIndex(true))
          .then(() => {
            let lost = 0;
            for (const x of takeStale()) {
              const hits = again ? [] : entries.current.filter((e) => e.file === x.file && e.text === x.was);
              if (hits.length === 1) setEdit(hits[0], x.newText);
              else lost++;
            }
            toast(lost ? 'The site\'s code changed a moment ago. The page was refreshed, so make your last change once more.' : 'The site\'s code changed a moment ago. Your changes were kept.', 'info');
            ed.reload();
          });
      },
      (m) => toast(m, 'error'),
    );
    ed.open(url);
    loadIndex();
    return () => {
      endSession();
      document.removeEventListener('visibilitychange', onHide);
      f.removeEventListener('load', onLoad);
      indexRequest.current++;
      ed.destroy();
      live.current = null;
    };
  }, []);

  // A publish or a code change moves text around in the files, so read the positions again.
  const head = site?.head;
  const firstHead = useRef(true);
  useEffect(() => {
    if (firstHead.current) {
      firstHead.current = false;
      return;
    }
    if (head && loadedHead.current && head !== loadedHead.current) {
      undo.current = [];
      void loadIndex(true);
    }
  }, [head]);

  // Drafts changed somewhere else (published, discarded, combined with a code change): follow them.
  useEffect(() => {
    if (!indexed) return;
    let gone = false;
    syncDrafts(textAt).then(() => !gone && live.current?.scan());
    return () => {
      gone = true;
    };
  }, [drafts]);
  useEffect(() => {
    if (indexed) live.current?.scan();
  }, [staged]);

  useEffect(() => {
    live.current?.setMode(mode);
  }, [mode]);

  const piece: Piece | null = pick ? pick.piece : null;
  const entry = piece ? entryAt(piece.entry) : null;
  const ed = () => live.current!;

  function type(v: string): void {
    setValue(v);
    if (!entry || piece!.entry === null) return;
    // Empty text would leave a hole in the page, so the saved words stay until something is typed.
    const next = v.trim() ? withSpaces(entry.text, v) : entry.text;
    if (!setEdit(entry, next)) {
      toast('This part of the site has a change waiting that has to be published first.', 'info');
      return;
    }
    ed().show(piece!.entry, next);
    bump();
  }

  function setOther(p: Piece | null, v: string): void {
    const e = p ? entryAt(p.entry) : null;
    if (!e || p!.entry === null) return;
    if (!setEdit(e, v)) {
      toast('This part of the site has a change waiting that has to be published first.', 'info');
      return;
    }
    ed().show(p!.entry, v);
    bump();
  }

  function takeBack(): void {
    endSession();
    const last = undo.current.pop();
    if (!last) return;
    const i = keys.current.get(last.key);
    const e = entryAt(i);
    if (!e || i === undefined) return;
    setEdit(e, last.prev);
    ed().show(i, last.prev);
    preview();
    if (entry && keyOf(entry) === last.key) setValue(trimmed(last.prev));
    bump();
  }

  function changeComponent(e: SourceEntry, next: string): void {
    const key = keyOf(e);
    if (session.current?.key !== key) {
      endSession();
      session.current = { key, start: editedText(e) ?? e.text };
    }
    if (!setEdit(e, next)) return toast('Resolve the other change to this section before editing it.', 'info');
    preview();
    bump();
  }

  function close(): void {
    ed().pick(null);
  }

  async function replacePicture(path: string): Promise<void> {
    setDialog('');
    if (!pick || !pick.image) return;
    const srcPiece = ed().attrPiece(pick.image, 'src');
    const srcEntry = srcPiece ? entryAt(srcPiece.entry) : null;
    const address = publicAddress(path);
    if (srcEntry && address && /^\//.test(srcEntry.text)) {
      setOther(srcPiece, address);
      ed().scan();
      return;
    }
    const target = resolveAsset(pick.imageSrc || '', mediaRef.current);
    if (!target) {
      toast('This picture comes from outside the site\'s files, so it cannot be replaced here.', 'info');
      return;
    }
    if (target === path) return;
    const fresh = !beforePick.current.has(path) && !!getState().staged[path];
    if (await stageOver(target, path)) {
      // The upload only served to fill this spot, so it does not need its own place on the site.
      if (fresh) unstageFile(path);
      ed().scan();
      toast('Picture replaced everywhere it is used. Publish when you are ready.');
    }
  }

  async function publishNow(): Promise<void> {
    endSession();
    await flushEdits();
    onPublish();
  }

  function leave(): void {
    flushEdits();
    go('/pages');
  }

  // Where the small box goes: under the picked thing when there is room, above it otherwise.
  let pos: { top: number; left: number; width: number } | null = null;
  if (pick && live.current && stage.current && frame.current) {
    const r = live.current.screenRect(pick);
    const sw = stage.current.clientWidth;
    const sh = stage.current.clientHeight;
    const width = Math.min(400, sw - 16);
    const fx = frame.current.offsetLeft;
    const fy = frame.current.offsetTop;
    let left = Math.max(8, Math.min(fx + r.left, sw - width - 8));
    let top = fy + r.top + r.height + 10;
    const room = 340;
    if (top + room > sh) top = Math.max(8, fy + r.top - room - 6);
    if (top < 8) top = 8;
    if (sw < 560) left = 8;
    pos = { top, left, width };
  }

  const path = cur.split(/[?#]/)[0];
  const selected = panel.startsWith('component:') ? components.current.get(panel.slice(10)) : undefined;
  const arranging = panel === 'arrange' && layouts.length > 0 && mode === 'edit' && (boot.user?.role === 'owner' || boot.editor.structure);
  const stats = live.current?.stats() || { total: 0, editable: 0 };
  const hasDraft = Object.keys(drafts).length + Object.keys(staged).length > 0;
  const linkPiece = pick && pick.link && live.current ? live.current.attrPiece(pick.link, 'href') : null;
  const linkEntry = linkPiece ? entryAt(linkPiece.entry) : null;
  const altPiece = pick && pick.image && live.current ? live.current.attrPiece(pick.image, 'alt') : null;
  const altEntry = altPiece ? entryAt(altPiece.entry) : null;
  const srcEntry = pick?.image ? entryAt(live.current?.attrPiece(pick.image, 'src')?.entry) : null;
  const canReplace = !!pick && !!pick.image && (!!resolveAsset(pick.imageSrc || '', mediaPaths) || !!srcEntry);
  // A large site can have thousands of URLs. Resolve once per file, not per keystroke.
  const scope = useMemo(() => {
    const graph = impact.current;
    const byFile = new Map<string, ReturnType<typeof scopeFor>>();
    return (e: SourceEntry) => {
      if (!byFile.has(e.file)) byFile.set(e.file, scopeFor(e.file, graph, routes));
      return byFile.get(e.file)!;
    };
  }, [impact.current, routes]);
  const where = (e: SourceEntry | null) => (e ? whereLabel(e.hint, e.file) : '');
  const sameOrigin = (a: HTMLAnchorElement) => {
    try {
      return new URL(a.href).origin === location.origin;
    } catch {
      return false;
    }
  };
  const meta = live.current?.meta || { title: null, description: null };
  const edited = (e: SourceEntry | null) => (e ? editedText(e) ?? e.text : '');

  return (
    <div class="ed">
      <div class="ed-bar live">
        <Btn icon="back" label="Back to pages" onClick={leave} />
        <div class="title grow">
          <b>{pageTitle(path)}</b>
          <span>{path}</span>
        </div>
        <select
          class="bar-select hide-sm"
          aria-label="Go to another page"
          value={routes.some((r) => r.url === path) ? path : ''}
          onChange={(e) => {
            const to = e.currentTarget.value;
            if (to) {
              close();
              setReady(false);
              ed().open(to);
            }
          }}
        >
          {routes.some((r) => r.url === path) ? null : <option value="">{pageTitle(path)}</option>}
          {routes.map((r) => (
            <option key={r.url} value={r.url}>{pageTitle(r.url)}</option>
          ))}
        </select>
        <div class="seg">
          <button class={mode === 'edit' ? 'on' : ''} onClick={() => setMode('edit')} title="Click text and pictures to change them">Edit</button>
          <button class={mode === 'browse' ? 'on' : ''} onClick={() => { setMode('browse'); setPanel(''); }} title="Use the site as a visitor would: follow links, open menus">Browse</button>
        </div>
        {layouts.length && mode === 'edit' && (boot.user?.role === 'owner' || boot.editor.structure) ? (
          <Btn class={arranging ? 'on' : 'line'} icon="list" aria-pressed={arranging} onClick={() => {
            close();
            setPanel(arranging ? '' : 'arrange');
          }}>Arrange</Btn>
        ) : null}
        {active.length && mode === 'edit' ? (
          <Btn class={selected ? 'on' : 'line'} onClick={() => {
            close();
            setPanel(selected || panel === 'components' ? '' : active.length === 1 ? 'component:' + active[0] : 'components');
          }}>{active.length === 1 ? components.current.get(active[0])?.label : 'Components'}</Btn>
        ) : null}
        <div class="row hide-sm" style="gap:2px">
          {(['desktop', 'tablet', 'phone'] as Device[]).map((d) => (
            <Btn key={d} icon={d} label={`${d[0].toUpperCase()}${d.slice(1)} size`} class={device === d ? 'on' : ''} onClick={() => setDevice(d)} />
          ))}
        </div>
        <span class="sep hide-sm" />
        <Btn icon="undo" label="Undo" disabled={!undo.current.length && !session.current} onClick={takeBack} />
        <Btn icon="sliders" label="Page name on Google" class={panel === 'settings' ? 'on' : ''} onClick={() => setPanel(panel === 'settings' ? '' : 'settings')}>
          <span class="hide-sm">Google</span>
        </Btn>
        <span class={`status hide-sm ${hasDraft ? '' : 'saved'}`}>
          <span class="dot" />
          {hasDraft ? 'Unpublished changes' : 'Matches the live site'}
        </span>
        <Btn kind="go" disabled={pending === 0} onClick={publishNow}>
          Publish{pending ? ` (${pending})` : ''}
        </Btn>
      </div>

      <div class="ed-body">
        <div ref={stage} class={`ed-stage ${device !== 'desktop' ? 'device' : ''}`}>
          <iframe ref={frame} class="ed-frame" title="Page being edited" style={`width:${WIDTHS[device]}`} />
          {!ready || !indexed ? (
            <div class="ed-load">
              <div class="col" style="align-items:center">
                <span class="spin" />
                Opening the page
              </div>
            </div>
          ) : null}
          {outside ? (
            <div class="ed-load">
              <div class="col" style="align-items:center;max-width:360px;text-align:center">
                <b>This page couldn’t open in the editor</b>
                <span class="muted">The page may block previews or belong to another site.</span>
                <Btn kind="primary" onClick={() => { setOutside(false); setReady(false); ed().open(cur); }}>Back to the site</Btn>
              </div>
            </div>
          ) : null}

          {pick && pos && mode === 'edit' ? (
            <div class="live-pop" style={`top:${pos.top}px;left:${pos.left}px;width:${pos.width}px;${stage.current!.clientWidth >= 560 ? 'max-height:calc(100% - ' + (pos.top + 8) + 'px)' : ''}`}>
              {pick.kind === 'image' ? (
                <>
                  <div class="head">
                    <b>Picture</b>
                    <Btn kind="quiet" size="sm" icon="x" label="Close" onClick={close} />
                  </div>
                  {canReplace ? (
                    <>
                      {srcEntry && /^\//.test(srcEntry.text)
                        ? <ScopeNotice scope={scope(srcEntry)} label="Picture" />
                        : <div class="banner">Replacing this file changes every page that uses it.</div>}
                      <Btn kind="primary" icon="swap" onClick={() => { beforePick.current = new Set(Object.keys(getState().staged)); setDialog('image'); }}>Replace this picture</Btn>
                    </>
                  ) : (
                    <p class="small muted">This picture comes from outside the site's files, so it cannot be replaced here.</p>
                  )}
                  {altEntry ? (
                    <Field label="Description" hint="Read aloud to people who cannot see the picture, and used by Google.">
                      {altEntry.file !== srcEntry?.file ? <ScopeNotice scope={scope(altEntry)} /> : null}
                      <input class="input" value={edited(altEntry)} onInput={(e) => setOther(altPiece, e.currentTarget.value)} />
                    </Field>
                  ) : null}
                </>
              ) : entry ? (
                <>
                  <div class="head">
                    <b>{piece!.attr === 'placeholder' ? 'Hint inside the box' : piece!.attr ? 'Label' : 'Text'}</b>
                    <span class="small muted clip grow" title={entry.file}>{where(entry)}</span>
                    <Btn kind="quiet" size="sm" icon="x" label="Close" onClick={close} />
                  </div>
                  <ScopeNotice scope={scope(entry)} />
                  <textarea
                    class="input"
                    rows={Math.min(8, Math.max(2, Math.ceil(value.length / 44)))}
                    value={value}
                    ref={(el) => {
                      if (el && session.current && document.activeElement !== el && !el.dataset.f) {
                        el.dataset.f = '1';
                        el.focus();
                        el.select();
                      }
                    }}
                    key={session.current?.key}
                    onInput={(e) => type(e.currentTarget.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        close();
                      }
                      if (e.key === 'Escape') close();
                    }}
                  />
                  {!value.trim() ? <p class="small muted">Type the new words. To take this text away completely, ask for a change.</p> : null}
                </>
              ) : piece && piece.candidates.length ? (
                <>
                  <div class="head">
                    <b>Which one is this?</b>
                    <Btn kind="quiet" size="sm" icon="x" label="Close" onClick={close} />
                  </div>
                  <p class="small muted">These words appear in {piece.candidates.length} places. Choose the one you want to change. If you’re unsure, ask for a change.</p>
                  <div class="list" style="flex:none">
                    {piece.candidates.map((c) => {
                      const e = entries.current[c];
                      return (
                        <div class="item" key={c} style="padding:10px">
                          <div class="grow" style="min-width:0">
                            <b class="clip" style="display:block">{whereLabel(e.hint, e.file)}</b>
                            <ScopeNotice scope={scope(e)} />
                          </div>
                          <Btn size="sm" onClick={() => {
                            ed().choose(piece, c);
                            ed().pick({ ...pick });
                          }}>Choose</Btn>
                        </div>
                      );
                    })}
                  </div>
                  <a class="btn" href="#/requests">Ask for a change</a>
                </>
              ) : (
                <>
                  <div class="head">
                    <b>This cannot be changed here</b>
                    <Btn kind="quiet" size="sm" icon="x" label="Close" onClick={close} />
                  </div>
                  <p class="small muted">These words are not written in the site's own files. They may come from another service, or the site puts them together as it loads.</p>
                  <a class="btn" href="#/requests">Ask for a change</a>
                </>
              )}
              {linkEntry ? (
                <Field label="Where this link goes">
                  {linkEntry.file !== entry?.file ? <ScopeNotice scope={scope(linkEntry)} label="Link" /> : null}
                  <input class="input" value={edited(linkEntry)} onInput={(e) => setOther(linkPiece, e.currentTarget.value)} />
                </Field>
              ) : null}
              <div class="row" style="justify-content:space-between">
                {pick.link && sameOrigin(pick.link) ? (
                  <Btn size="sm" icon="external" onClick={() => { const to = pick.link!.href; close(); ed().go(to); }}>Open this link</Btn>
                ) : <span />}
                {entry || pick.kind === 'image' ? <Btn size="sm" kind="primary" icon="check" onClick={close}>Done</Btn> : null}
              </div>
            </div>
          ) : null}

          {ready && indexed && !outside && !pick && !arranging ? (
            <div class="ed-hint">
              {mode === 'browse'
                ? 'Browsing. Switch to Edit to change what you see.'
                : stats.total && stats.editable < stats.total
                  ? `Click any text or picture to change it · ${stats.editable} of ${stats.total} pieces of text can be changed here`
                  : 'Click any text or picture to change it'}
            </div>
          ) : null}
        </div>

        {arranging && frame.current ? (
          <Arrange frame={frame.current} layouts={layouts.flatMap(id => components.current.get(id) ?? [])}
            change={(entry, text) => { endSession(); changeComponent(entry, text); endSession(); bump(); }}
            close={() => setPanel('')} />
        ) : null}
        {selected ? <ComponentPanel key={selected.id} component={selected} change={changeComponent} finish={endSession}
          close={() => { endSession(); setPanel(''); }} /> : null}
        {panel === 'components' ? (
          <aside class="ed-panel">
            <header><h2>Components</h2><Btn label="Close" icon="x" onClick={() => setPanel('')} /></header>
            <div class="content">{active.map(id => <Btn key={id} onClick={() => setPanel('component:' + id)}>
              {components.current.get(id)?.label}
            </Btn>)}</div>
          </aside>
        ) : null}
        {panel === 'settings' ? (
          <aside class="ed-panel">
            <header>
              <h2>This page on Google</h2>
              <Btn kind="quiet" size="sm" icon="x" label="Close" onClick={() => setPanel('')} />
            </header>
            <div class="content">
              {(['title', 'description'] as const).map((k) => {
                const p = meta[k];
                const e = p ? entryAt(p.entry) : null;
                const label = k === 'title' ? 'Page name' : 'Summary';
                const hint = k === 'title' ? 'Shown in the browser tab and as the blue link on Google.' : 'The lines under the link on Google.';
                if (!e) {
                  return (
                    <Field key={k} label={label} hint={p ? 'The site puts this together on its own, so it cannot be changed here.' : 'This page does not have one yet. Ask for a change to add it.'}>
                      <input class="input" disabled value={p ? p.original : ''} />
                    </Field>
                  );
                }
                const v = edited(e);
                return (
                  <Field key={k} label={label} hint={hint} count={v.length} max={k === 'title' ? 60 : 160}>
                    <ScopeNotice scope={scope(e)} />
                    {k === 'title' ? (
                      <input class="input" value={v} onInput={(ev) => ev.currentTarget.value.trim() && setOther(p, ev.currentTarget.value)} />
                    ) : (
                      <textarea class="input" rows={4} value={v} onInput={(ev) => ev.currentTarget.value.trim() && setOther(p, ev.currentTarget.value)} />
                    )}
                  </Field>
                );
              })}
            </div>
          </aside>
        ) : null}
      </div>

      {dialog === 'image' ? <MediaPicker onClose={() => setDialog('')} onPick={(p) => replacePicture(p)} /> : null}
    </div>
  );
}

void isLocked;
