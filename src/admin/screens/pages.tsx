/** Every page of the site as a small live picture, grouped by folder, with the daily jobs on each card. */
import { useMemo, useState } from 'preact/hooks';
import { writeHead } from '../../engine/head.ts';
import { SourceDoc } from '../../engine/source.ts';
import { get, post, type Committed, type PageInfo } from '../api.ts';
import { findIssues, pageName, resolveRef, seoAllowed, siteBase, unreadableSaid } from '../lib.ts';
import { PageSettingsModal } from '../page-settings.tsx';
import { afterCommit, refreshDrafts } from '../publish.ts';
import { discardDraft, dropDraft, loadSite, putDraft, reloadSite, toast, useStore } from '../store.ts';
import { Btn, Confirm, Field, Icon, MenuBtn, Modal, Thumb, go, openPage } from '../ui.tsx';
import { words } from '../wording.ts';

function folderOf(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? '' : path.slice(0, i);
}

function nice(folder: string): string {
  const last = folder.split('/').pop() || folder;
  const words = last.replace(/[-_]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function slugFor(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 70);
}

function openEditor(path: string): void {
  openPage(`/edit/${encodeURIComponent(path)}`);
}

/** One notice above the list of pages, for the pages that are missing from it because they are not saved as UTF-8. */
export function Unreadable({ files }: { files?: string[] }) {
  return files?.length ? <div class="banner" role="status" style="margin-bottom:16px;overflow-wrap:anywhere">{unreadableSaid(files)}</div> : null;
}

/** Start a new page as a copy of an existing one. Nothing reaches the site until it is published. */
export function NewPageDialog({ from, onClose }: { from?: string; onClose: () => void }) {
  const site = useStore((s) => s.site)!;
  const boot = useStore((s) => s.boot)!;
  const drafts = useStore((s) => s.drafts);
  const starts = useMemo(() => {
    const out: { label: string; path: string }[] = [];
    for (const c of boot.collections) {
      const inDir = site.pages.filter((p) => folderOf(p.path) === c.dir.replace(/\/+$/, ''));
      const tpl = (c.template && site.pages.find((p) => p.path === c.template)) || inDir[0];
      if (tpl) out.push({ label: `${c.name}: start from "${pageName(tpl)}"`, path: tpl.path });
    }
    return out;
  }, [site, boot]);
  const [source, setSource] = useState(from || (starts[0] && starts[0].path) || (site.pages.find((p) => p.path !== 'index.html') || site.pages[0])?.path || '');
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const folder = folderOf(source);
  const finalSlug = touched ? slugFor(slug) : slugFor(name);
  const path = `${folder ? folder + '/' : ''}${finalSlug}.html`;
  const taken = !!finalSlug && (site.pages.some((p) => p.path === path) || !!drafts[path]);
  const address = `/${folder ? folder + '/' : ''}${finalSlug}${boot.cleanUrls ? '' : '.html'}`;

  async function create() {
    setError('');
    if (!name.trim()) return setError('Give the page a name.');
    if (!finalSlug) return setError('The address needs at least one letter or number.');
    if (taken) return setError('A page with that address already exists. Change the address.');
    setBusy(true);
    try {
      const src = drafts[source] ? drafts[source].content : (await get<{ content: string }>(`file?path=${encodeURIComponent(source)}`)).content;
      const doc = new SourceDoc(src);
      writeHead(doc, { title: name.trim(), ogTitle: '', description: '', ogDescription: '' });
      putDraft({ path, baseSha: null, baseContent: '', content: doc.text, copyOf: source, updatedAt: Date.now() });
      onClose();
      openEditor(path);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title="New page"
      onClose={onClose}
      dirty={busy || !!name.trim()}
      footer={
        <>
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn kind="primary" busy={busy} onClick={create}>Create and edit</Btn>
        </>
      }
    >
      <Field label="Page name" hint="Shown in the browser tab and on Google. You can change it later.">
        <input class="input" value={name} autoFocus onInput={(e) => setName(e.currentTarget.value)} onKeyDown={(e) => e.key === 'Enter' && create()} />
      </Field>
      <Field label="Start from" hint="The new page begins as a copy, so it keeps the same look. Then you change the words and pictures.">
        <select class="input" value={source} onChange={(e) => setSource(e.currentTarget.value)}>
          {starts.length ? (
            <optgroup label="Ready-made starts">
              {starts.map((s) => <option key={`c-${s.path}`} value={s.path}>{s.label}</option>)}
            </optgroup>
          ) : null}
          <optgroup label="Copy a page">
            {site.pages.map((p) => <option key={p.path} value={p.path}>{pageName(p)} ({p.url})</option>)}
          </optgroup>
        </select>
      </Field>
      <Field label="Address" hint={finalSlug ? `The page will be at ${address}` : 'Filled in from the name.'}>
        <input
          class="input"
          value={touched ? slug : slugFor(name)}
          onInput={(e) => {
            setTouched(true);
            setSlug(e.currentTarget.value);
          }}
        />
      </Field>
      {error ? <p class="error-text" role="alert">{error}</p> : null}
    </Modal>
  );
}

/** Point every link to a page at its new file name, leaving the rest of each link as it was written. */
function repoint(text: string, pagePath: string, target: string, oldSlug: string, newSlug: string): string {
  const clean = target.replace(/\.html?$/i, '');
  return text.replace(/(\bhref\s*=\s*)(["'])([^"']*)\2/gi, (all, pre: string, q: string, v: string) => {
    const cut = v.search(/[?#]/);
    const base = cut < 0 ? v : v.slice(0, cut);
    const r = resolveRef(pagePath, base);
    if (r === null || !(r === target || r === clean || r.replace(/\/$/, '') === clean)) return all;
    const i = base.lastIndexOf(oldSlug);
    if (i < 0) return all;
    return `${pre}${q}${base.slice(0, i)}${newSlug}${base.slice(i + oldSlug.length)}${cut < 0 ? '' : v.slice(cut)}${q}`;
  });
}

/** Give a page a new address. The old one keeps working by sending visitors on. */
function MoveDialog({ p, linking, onClose }: { p: PageInfo; linking: PageInfo[]; onClose: () => void }) {
  const site = useStore((s) => s.site)!;
  const boot = useStore((s) => s.boot)!;
  const drafts = useStore((s) => s.drafts);
  const folder = folderOf(p.path);
  const ext = /\.html?$/i.exec(p.path)?.[0] || '.html';
  const oldSlug = p.path.slice(folder ? folder.length + 1 : 0).replace(/\.html?$/i, '');
  const [slug, setSlug] = useState(oldSlug);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const next = slugFor(slug);
  const path = `${folder ? folder + '/' : ''}${next}${ext}`;
  const url = '/' + (boot.cleanUrls ? path.replace(/\.html?$/i, '') : path);
  const same = next === oldSlug;
  const taken = !same && (site.pages.some((x) => x.path === path) || !!drafts[path]);
  const waiting = !!drafts[p.path];

  async function move() {
    setError('');
    if (!next) return setError('The address needs at least one letter or number.');
    if (same) return setError('That is the address the page already has.');
    if (taken) return setError('Another page already has that address.');
    setBusy(true);
    try {
      const read = async (file: string) => (await get<{ content: string }>(`file?path=${encodeURIComponent(file)}`)).content;
      // The page's own record of its address moves with it.
      const own = (await read(p.path)).replace(/<(?:link\b[^>]*\brel\s*=\s*["']canonical["']|meta\b[^>]*\bproperty\s*=\s*["']og:url["'])[^>]*>/gi, (tag) =>
        tag.replace(new RegExp(`(/)${oldSlug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\.html?)?(?=["'/?#])`, 'i'), `$1${next}$2`),
      );
      const changes: { path: string; content?: string; delete?: boolean; baseSha: string | null }[] = [
        { path, content: repoint(own, path, p.path, oldSlug, next), baseSha: null },
        { path: p.path, delete: true, baseSha: p.sha },
      ];
      for (const other of linking) {
        const before = await read(other.path);
        const after = repoint(before, other.path, p.path, oldSlug, next);
        if (after !== before) changes.push({ path: other.path, content: after, baseSha: other.sha });
      }
      const r = await post<Committed>('publish', { message: `Move "${pageName(p)}" to ${url}`, changes, moved: [{ from: p.path, to: path }] });
      const fresh = await loadSite(true);
      if (fresh) await refreshDrafts(fresh.pages);
      afterCommit(r, words('moved'));
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <Modal
      title="Change address"
      onClose={onClose}
      dirty={busy || !same}
      footer={
        <>
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn kind="primary" busy={busy} disabled={waiting || same || !next || taken} onClick={move}>Change address</Btn>
        </>
      }
    >
      <p class="muted">{pageName(p)} is at <b style="color:var(--ink)">{p.url}</b> today.</p>
      {waiting ? (
        <div class="banner">This page has unpublished changes. Publish or discard them first, then change its address.</div>
      ) : (
        <>
          <Field label="New address" hint={next && !same ? `The page will be at ${url}` : 'Lowercase words with dashes between them work best.'}>
            <input class="input" value={slug} autoFocus onInput={(e) => setSlug(e.currentTarget.value)} onKeyDown={(e) => e.key === 'Enter' && move()} />
          </Field>
          <div class="col" style="gap:8px">
            <div class="row" style="align-items:flex-start"><span class="ic ok" style="width:26px;height:26px;border-radius:8px"><Icon name="check" size={14} /></span><span class="small">{words('oldAddress')}</span></div>
            {linking.length ? (
              <div class="row" style="align-items:flex-start"><span class="ic ok" style="width:26px;height:26px;border-radius:8px"><Icon name="check" size={14} /></span><span class="small">{linking.length} page{linking.length === 1 ? ' links' : 's link'} to it. Those links are updated at the same time.</span></div>
            ) : null}
            <div class="row" style="align-items:flex-start"><span class="ic warn" style="width:26px;height:26px;border-radius:8px"><Icon name="clock" size={14} /></span><span class="small">{words('moveNow')}</span></div>
          </div>
        </>
      )}
      {error ? <p class="error-text" role="alert">{error}</p> : null}
    </Modal>
  );
}

function PageCard({ p, issues, onSettings, onCopy, onMove, onDelete, onDiscard }: { p: PageInfo; issues: number; onSettings: () => void; onCopy: () => void; onMove: () => void; onDelete: () => void; onDiscard: () => void }) {
  const boot = useStore((s) => s.boot)!;
  const draft = useStore((s) => s.drafts[p.path]);
  const owner = boot.user!.role === 'owner';
  const isNew = !!draft && draft.baseSha === null;
  return (
    <div class="card page-card">
      <div style="position:relative">
        <Thumb path={p.path} url={p.url} version={p.sha} />
        <button class="tap" aria-label={`Edit ${pageName(p)}`} onClick={() => openEditor(p.path)} />
      </div>
      <div class="body">
        <div class="t">{pageName(p)}</div>
        <div class="u clip">{p.url}</div>
        <div class="row wrap" style="gap:6px">
          {isNew ? <span class="pill blue">Not published yet</span> : draft ? <span class="pill warn">Unpublished changes</span> : null}
          {p.noindex ? <span class="pill">Hidden from Google</span> : null}
          {issues ? <a class="pill bad" href="#/seo" style="text-decoration:none">{issues} to fix</a> : null}
        </div>
        <div class="acts">
          <Btn size="sm" kind="primary" icon="pencil" onClick={() => openEditor(p.path)}>Edit</Btn>
          <span class="grow" />
          <MenuBtn
            items={[
              isNew ? null : { label: 'View on the site', icon: 'external', run: () => window.open(siteBase(boot) + p.url, '_blank', 'noopener') },
              seoAllowed(boot) ? { label: 'Title and Google settings', icon: 'sliders', run: onSettings } : null,
              boot.editor.pages || owner ? { label: 'Make a copy', icon: 'copy', run: onCopy } : null,
              owner && !isNew && !/(^|\/)index\.html?$/i.test(p.path) ? { label: 'Change address', icon: 'link', run: onMove } : null,
              draft ? { label: isNew ? 'Throw this page away' : 'Discard unpublished changes', icon: 'undo', danger: true, run: onDiscard } : null,
              owner && !isNew ? { label: 'Delete page', icon: 'trash', danger: true, run: onDelete } : null,
            ].filter((x): x is NonNullable<typeof x> => !!x)}
          />
        </div>
      </div>
    </div>
  );
}

export function PagesScreen() {
  const site = useStore((s) => s.site);
  const loading = useStore((s) => s.siteLoading);
  const boot = useStore((s) => s.boot)!;
  const drafts = useStore((s) => s.drafts);
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState<string | boolean>(false);
  const [settings, setSettings] = useState<PageInfo | null>(null);
  const [deleting, setDeleting] = useState<PageInfo | null>(null);
  const [moving, setMoving] = useState<PageInfo | null>(null);
  const [tossing, setTossing] = useState<PageInfo | null>(null);
  const canAdd = boot.user!.role === 'owner' || boot.editor.pages;

  const issueCount = useMemo(() => {
    const m = new Map<string, number>();
    if (site) for (const i of findIssues(site, window.__SA__?.base)) m.set(i.page, (m.get(i.page) || 0) + 1);
    return m;
  }, [site]);

  /** Pages that only exist as drafts so far, shown beside the real ones. */
  const all = useMemo<PageInfo[]>(() => {
    if (!site) return [];
    const extra: PageInfo[] = [];
    for (const d of Object.values(drafts)) {
      if (d.baseSha !== null || site.pages.some((p) => p.path === d.path)) continue;
      const title = /<title[^>]*>([^<]*)<\/title>/i.exec(d.content)?.[1].trim() || d.path;
      const url = '/' + (boot.cleanUrls ? d.path.replace(/\.html?$/, '').replace(/(^|\/)index$/, '$1') : d.path);
      extra.push({ path: d.path, url, sha: '', size: d.content.length, title, description: '', ogTitle: '', ogDescription: '', ogImage: '', canonical: '', noindex: false, h1: '', words: 0, images: [], links: [], warnings: 0 });
    }
    return [...extra, ...site.pages];
  }, [site, drafts]);

  const groups = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const shown = needle ? all.filter((p) => `${p.title} ${p.h1} ${p.url} ${p.description}`.toLowerCase().includes(needle)) : all;
    const by = new Map<string, PageInfo[]>();
    for (const p of shown) {
      const f = folderOf(p.path);
      by.set(f, [...(by.get(f) || []), p]);
    }
    const order = [...by.keys()].sort((a, b) => (a === '' ? -1 : b === '' ? 1 : a.localeCompare(b)));
    return order.map((f) => {
      const col = boot.collections.find((c) => c.dir.replace(/\/+$/, '') === f);
      const pages = by.get(f)!.slice().sort((a, b) => (a.path.endsWith('index.html') ? -1 : b.path.endsWith('index.html') ? 1 : pageName(a).localeCompare(pageName(b))));
      return { folder: f, label: f === '' ? 'Main pages' : col ? col.name : nice(f), pages, template: col ? col.template || pages[0]?.path : pages[0]?.path };
    });
  }, [all, q, boot]);

  const linksTo = (target: PageInfo): PageInfo[] => {
    if (!site) return [];
    const clean = target.path.replace(/\.html?$/, '');
    return site.pages.filter((p) => p.path !== target.path && p.links.some((l) => {
      const r = resolveRef(p.path, l.split('#')[0].split('?')[0]);
      return r !== null && (r === target.path || r === clean || (clean.endsWith('/index') && r.replace(/\/$/, '') === clean.slice(0, -6)));
    }));
  };

  async function remove(p: PageInfo) {
    // A failure is thrown on, so the question stays open and says why.
    const r = await post<Committed>('publish', { message: `Remove the page "${pageName(p)}"`, changes: [{ path: p.path, delete: true, baseSha: p.sha }] });
    dropDraft(p.path);
    await loadSite(true);
    afterCommit(r, 'Page deleted. You can bring it back from History.');
  }

  if (!site) {
    return (
      <div class="empty">
        {loading ? <span class="spin" /> : <><h2>The pages could not be loaded</h2><Btn kind="primary" onClick={() => reloadSite()}>Try again</Btn></>}
      </div>
    );
  }

  return (
    <>
      <div class="page-head">
        <div>
          <h1>Pages</h1>
          <p>{site.pages.length} page{site.pages.length === 1 ? '' : 's'} on the site. Pick one to change its words and pictures.</p>
        </div>
        <div class="row wrap">
          <input class="input search" style="width:min(260px,60vw)" placeholder="Find a page" value={q} onInput={(e) => setQ(e.currentTarget.value)} aria-label="Find a page" />
          {canAdd ? <Btn kind="primary" icon="plus" onClick={() => setAdding(true)}>New page</Btn> : null}
        </div>
      </div>

      <Unreadable files={site.unreadable} />

      {!groups.length ? (
        <div class="card empty">
          <h2>No page matches "{q}"</h2>
          <p>Try part of the page title or its address.</p>
          <Btn onClick={() => setQ('')}>Show all pages</Btn>
        </div>
      ) : null}

      {groups.map((g) => (
        <section key={g.folder} class="col" style="gap:12px">
          <div class="row between">
            <h2>
              {g.label} <span class="muted" style="font-weight:500">{g.pages.length}</span>
            </h2>
            {canAdd && g.folder !== '' && g.template ? (
              <Btn size="sm" icon="plus" onClick={() => setAdding(g.template!)}>Add to {g.label.toLowerCase()}</Btn>
            ) : null}
          </div>
          <div class="grid pages">
            {g.pages.map((p) => (
              <PageCard key={p.path} p={p} issues={issueCount.get(p.path) || 0} onSettings={() => setSettings(p)} onCopy={() => setAdding(p.path)} onMove={() => setMoving(p)} onDelete={() => setDeleting(p)} onDiscard={() => setTossing(p)} />
            ))}
          </div>
        </section>
      ))}

      {adding ? <NewPageDialog from={typeof adding === 'string' ? adding : undefined} onClose={() => setAdding(false)} /> : null}
      {moving ? <MoveDialog p={moving} linking={linksTo(moving)} onClose={() => setMoving(null)} /> : null}
      {settings ? <PageSettingsModal path={settings.path} url={settings.url} onClose={() => setSettings(null)} /> : null}
      {tossing ? (
        <Confirm
          title="Throw away these changes?"
          danger
          yes="Throw away"
          body={words('throwAway')}
          onClose={() => setTossing(null)}
          onYes={() => {
            const isNew = drafts[tossing.path]?.baseSha === null;
            discardDraft(tossing.path);
            toast(isNew ? 'Page thrown away.' : 'Changes discarded.');
          }}
        />
      ) : null}
      {deleting ? (
        <Confirm
          title={`Delete "${pageName(deleting)}"?`}
          danger
          yes="Delete page"
          onYes={() => remove(deleting)}
          onClose={() => setDeleting(null)}
          body={(() => {
            const from = linksTo(deleting);
            return (
              <div class="col">
                <p>{words('pageOff')}</p>
                {from.length ? (
                  <div class="row" style="align-items:flex-start;color:var(--warn)">
                    <Icon name="alert" />
                    <span>
                      {from.length} page{from.length === 1 ? ' links' : 's link'} to it ({from.slice(0, 3).map(pageName).join(', ')}{from.length > 3 ? ` and ${from.length - 3} more` : ''}). Those links will stop working.
                    </span>
                  </div>
                ) : null}
              </div>
            );
          })()}
        />
      ) : null}
    </>
  );
}
