/** The pages of a site built from code: every address the site serves, each one click away from editing. */
import { useEffect, useMemo, useState } from 'preact/hooks';
import { onSite, pageAddress } from '../../engine/discovery.ts';
import { BASE, post, type Committed } from '../api.ts';
import { slugFor } from './pages.tsx';
import { discardPage, makePage } from '../new-page.ts';
import { pageTitle, routeTitle, siteBase } from '../lib.ts';
import { afterCommit } from '../publish.ts';
import { loadSite, reloadSite, useStore } from '../store.ts';
import { Btn, Confirm, Field, Icon, Modal, Thumb, go, openPage } from '../ui.tsx';
import { Unreadable } from './pages.tsx';
import { words } from '../wording.ts';

function open(url: string): void {
  openPage(`/live/${encodeURIComponent(url)}`);
}

const pageSize = 12;
const home = [{ url: '/', file: '' }];

const nameOf = (r: { url: string; title?: string }) => r.title || pageTitle(r.url);

function searchable(value: string): string {
  return value.toLowerCase().replace(/[\s/_-]+/g, ' ').trim();
}

function NewPageDialog({ from, onClose }: { from?: string; onClose: () => void }) {
  const site = useStore((s) => s.site)!;
  const routes = site.routes?.length ? site.routes : home;
  const [source, setSource] = useState(from || (routes.find((r) => r.url !== '/') || routes[0]).url);
  const [prefix, setPrefix] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let on = true;
    setPrefix(null);
    setError('');
    post<{ source: { prefix: string } | null }>('source/page-source', { url: source })
      .then((r) => {
        if (!on) return;
        setPrefix(r.source ? r.source.prefix : '');
        if (!r.source) setError('This page is put together by the site\'s code, so it cannot be copied here. Choose another one.');
      })
      .catch((e) => on && setError((e as Error).message));
    return () => { on = false; };
  }, [source]);
  const tail = (touched ? slug : name).split('/').map(slugFor).filter(Boolean).join('/');
  const address = (prefix || '/') + tail;

  async function create() {
    if (busy || !prefix) return;
    if (!name.trim()) return setError('Give the page a name.');
    if (!tail) return setError('The address needs at least one letter or number.');
    setBusy(true);
    setError('');
    try {
      open(await makePage(source, address, name.trim()));
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <Modal title="New page" onClose={onClose} dirty={busy || !!name.trim()} footer={
      <>
        <Btn onClick={onClose}>Cancel</Btn>
        {/* While the chosen page is being checked the button shows that it is working, instead of sitting grey with no reason. */}
        <Btn kind="primary" busy={busy || (prefix === null && !error)} disabled={!prefix} onClick={create}>Create and edit</Btn>
      </>
    }>
      <Field label="Page name" hint="Becomes the heading of the page. You can change it later.">
        <input class="input" value={name} autoFocus onInput={(e) => setName(e.currentTarget.value)} onKeyDown={(e) => e.key === 'Enter' && create()} />
      </Field>
      <Field label="Start from" hint="The new page begins as a copy, so it keeps the same look. Nobody sees it until you publish.">
        <select class="input" value={source} onChange={(e) => setSource(e.currentTarget.value)}>
          {routes.map((r) => <option key={r.url} value={r.url}>{nameOf(r)} ({r.url})</option>)}
        </select>
      </Field>
      <Field label="Address" hint={tail ? `The page will be at ${address}` : 'Filled in from the name.'}>
        <input class="input" value={touched ? slug : slugFor(name)} onInput={(e) => { setTouched(true); setSlug(e.currentTarget.value); }} />
      </Field>
      {error ? <p class="error-text" role="alert">{error}</p> : null}
    </Modal>
  );
}

function DeletePageDialog({ url, onClose }: { url: string; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const name = useStore((s) => routeTitle(url, s.site?.routes));
  async function remove() {
    setBusy(true);
    setError('');
    try {
      const r = await post<Committed>('source/page-delete', { url });
      await loadSite(true);
      afterCommit(r, 'Page deleted. You can bring it back from History.');
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  return (
    <Modal title={`Delete "${name}"?`} onClose={() => { if (!busy) onClose(); }} dirty={busy} footer={
      <>
        <Btn onClick={onClose}>Keep it</Btn>
        <Btn kind="danger" busy={busy} onClick={remove}>Delete this page</Btn>
      </>
    }>
      <p>{words('pageGone')} {url} will see that the page does not exist. Links to it on other pages stay, so change those too. You can bring the page back from History.</p>
      {error ? <p class="error-text" role="alert">{error}</p> : null}
    </Modal>
  );
}

export function LivePagesScreen() {
  const site = useStore((s) => s.site);
  const loading = useStore((s) => s.siteLoading);
  const findingPages = useStore((s) => s.findingPages);
  const boot = useStore((s) => s.boot)!;
  const [q, setQ] = useState('');
  const [page, setPage] = useState(0);
  const [address, setAddress] = useState('');
  const [adding, setAdding] = useState<string | null>(() => (boot.parts && location.hash === '#/pages/new' ? '' : null));
  const [deleting, setDeleting] = useState('');
  const [tossing, setTossing] = useState('');
  const drafts = useStore((s) => s.drafts);
  const fresh = Object.values(drafts).filter((d) => d.page);
  const owner = boot.user?.role === 'owner';
  const canAdd = !!boot.parts && (owner || boot.editor.pages);
  const routes = site?.routes?.length ? site.routes : home;
  const filtered = useMemo(() => {
    const words = searchable(q).split(' ');
    if (!words[0]) return routes;
    return routes.filter((r) => {
      const text = searchable(nameOf(r) + ' ' + decodeURI(r.url));
      return words.every((word) => text.includes(word));
    });
  }, [routes, q]);

  if (!site) {
    return (
      <div class="empty">
        {loading ? <span class="spin" /> : <><h2>The site could not be loaded</h2><Btn kind="primary" onClick={() => reloadSite()}>Try again</Btn></>}
      </div>
    );
  }
  const pages = Math.ceil(filtered.length / pageSize);
  const current = Math.max(0, Math.min(page, pages - 1));
  const start = current * pageSize;
  const shown = filtered.slice(start, start + pageSize);
  const origin = new URL(location.origin);
  const typed = pageAddress(address, origin, BASE) && onSite(address, origin, BASE);
  const invalid = !!address.trim() && !typed;

  return (
    <>
      <div class="page-head">
        <div>
          <h1>Pages</h1>
          <p role="status">
            {q.trim() ? `${filtered.length} of ` : ''}{routes.length} page{routes.length === 1 ? '' : 's'}.
            {findingPages ? ' Looking for more pages…' : ' Choose a page to edit its text or pictures.'}
          </p>
        </div>
        <div class="row" style="max-width:100%">
          <input type="search" class="input search" aria-label="Search pages" placeholder="Search pages" value={q}
            onInput={(e) => { setPage(0); setQ(e.currentTarget.value); }} style="max-width:260px;min-width:0" />
          <Btn size="sm" busy={loading || findingPages} onClick={() => { setPage(0); void reloadSite(); }}>Refresh</Btn>
          {canAdd ? <Btn kind="primary" icon="plus" onClick={() => setAdding('')}>New page</Btn> : null}
        </div>
      </div>

      <Unreadable files={site.unreadable} />
      {adding !== null ? <NewPageDialog from={adding || undefined} onClose={() => { setAdding(null); if (location.hash === '#/pages/new') go('/pages'); }} /> : null}
      {deleting ? <DeletePageDialog url={deleting} onClose={() => setDeleting('')} /> : null}
      {tossing ? (
        <Confirm title="Throw away these changes?" danger yes="Throw away" body={words('throwAway')}
          onClose={() => setTossing('')} onYes={() => discardPage(tossing)} />
      ) : null}
      {fresh.length ? (
        <div class="card" style="margin-bottom:16px">
          <div class="card-head"><div><h2>Not published yet</h2><span class="small muted">Only you can see these, in this browser.</span></div></div>
          <div class="list">
            {fresh.map((d) => (
              <div class="item" key={d.path}>
                <div class="grow" style="min-width:0">
                  <b class="clip" style="display:block">{d.page!.title}</b>
                  <span class="small muted clip" style="display:block">{d.page!.to}</span>
                </div>
                <Btn size="sm" kind="quiet" class="danger" onClick={() => setTossing(d.path)}>Discard</Btn>
                <Btn size="sm" kind="primary" icon="pencil" onClick={() => open(d.page!.to)}>Edit</Btn>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {pages > 1 && (
        <nav class="row wrap between" aria-label="Browse pages">
          <span class="small muted">{start + 1} to {start + shown.length} of {filtered.length}</span>
          <div class="row" style="gap:6px">
            <Btn size="sm" disabled={!current} onClick={() => setPage(current - 1)}>Previous</Btn>
            <select class="input" style="width:auto;min-width:0;padding:5px 8px;font-size:13px" aria-label="Go to page" value={current}
              onChange={(e) => setPage(Number(e.currentTarget.value))}>
              {Array.from({ length: pages }, (_, i) => <option key={i} value={i}>Page {i + 1}</option>)}
            </select>
            <Btn size="sm" disabled={current === pages - 1} onClick={() => setPage(current + 1)}>Next</Btn>
          </div>
        </nav>
      )}

      {shown.length ? (
        <div class="grid pages">
          {shown.map((r) => (
            <div key={r.url} class="card tile" style="padding:0;overflow:hidden">
              <div style="position:relative">
                <Thumb path="" url={r.url} version={site.head} fromSite />
                <button class="tap" style="position:absolute;inset:0;background:transparent;border:0;cursor:pointer" aria-label={`Edit ${nameOf(r)}`} onClick={() => open(r.url)} />
              </div>
              <div class="meta" style="display:flex;align-items:center;gap:8px;padding:10px 12px">
                <div class="grow" style="min-width:0">
                  <b class="clip" style="display:block">{nameOf(r)}</b>
                  <span class="small muted clip" style="display:block">{r.url}</span>
                </div>
                <a class="btn sm icon" href={siteBase(boot) + r.url} target="_blank" rel="noopener" aria-label="View this page" title="View this page"><Icon name="external" size={16} /></a>
                {canAdd ? <Btn size="sm" icon="copy" label="Start a new page from this one" onClick={() => setAdding(r.url)} /> : null}
                {boot.parts && owner && r.url !== '/' ? <Btn size="sm" icon="trash" label="Delete this page" onClick={() => setDeleting(r.url)} /> : null}
                <Btn size="sm" kind="primary" icon="pencil" onClick={() => open(r.url)}>Edit</Btn>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div class="empty">
          <h2>{findingPages ? 'Looking for more pages…' : 'No pages match that search'}</h2>
          <Btn onClick={() => { setQ(''); setPage(0); }}>Clear search</Btn>
        </div>
      )}

      <div class="card" style="margin-top:16px">
        <div class="card-head">
          <div>
            <h2>Open a page by address</h2>
            <span class="small muted">If a page is missing from the list, paste its address here.</span>
          </div>
        </div>
        <form
          class="row wrap"
          style="padding:0 16px 16px"
          onSubmit={(e) => {
            e.preventDefault();
            if (typed) open(typed.pathname + typed.search);
          }}
        >
          <input class="input grow" style="min-width:200px" aria-label="Page address" aria-invalid={invalid} placeholder="/about" value={address} onInput={(e) => setAddress(e.currentTarget.value)} />
          <Btn type="submit" kind="primary" icon="pencil" disabled={!typed}>Edit this page</Btn>
          {invalid && <p class="small error-text" style="flex-basis:100%">Enter the address of a public page on this site.</p>}
        </form>
      </div>
    </>
  );
}
