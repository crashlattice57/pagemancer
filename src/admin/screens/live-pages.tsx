/** The pages of a site built from code: every address the site serves, each one click away from editing. */
import { useMemo, useState } from 'preact/hooks';
import { onSite, pageAddress } from '../../engine/discovery.ts';
import { BASE } from '../api.ts';
import { pageTitle } from '../lib.ts';
import { loadSite, useStore } from '../store.ts';
import { Btn, Icon, Thumb, go } from '../ui.tsx';

function open(url: string): void {
  go(`/live/${encodeURIComponent(url)}`);
}

const pageSize = 12;
const home = [{ url: '/', file: '' }];

function searchable(value: string): string {
  return value.toLowerCase().replace(/[\s/_-]+/g, ' ').trim();
}

export function LivePagesScreen() {
  const site = useStore((s) => s.site);
  const loading = useStore((s) => s.siteLoading);
  const findingPages = useStore((s) => s.findingPages);
  const boot = useStore((s) => s.boot)!;
  const [q, setQ] = useState('');
  const [page, setPage] = useState(0);
  const [address, setAddress] = useState('');
  const routes = site?.routes?.length ? site.routes : home;
  const filtered = useMemo(() => {
    const words = searchable(q).split(' ');
    if (!words[0]) return routes;
    return routes.filter(({ url }) => {
      const text = searchable(pageTitle(url) + ' ' + decodeURI(url));
      return words.every((word) => text.includes(word));
    });
  }, [routes, q]);

  if (!site) {
    return (
      <div class="empty">
        {loading ? <span class="spin" /> : <><h2>The site could not be loaded</h2><Btn kind="primary" onClick={() => loadSite()}>Try again</Btn></>}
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
            {findingPages ? ' Checking the sitemap…' : ' Choose a page to edit its text or pictures.'}
          </p>
        </div>
        <div class="row" style="max-width:100%">
          <input type="search" class="input search" aria-label="Search pages" placeholder="Search pages" value={q}
            onInput={(e) => { setPage(0); setQ(e.currentTarget.value); }} style="max-width:260px;min-width:0" />
          <Btn size="sm" busy={loading || findingPages} onClick={() => { setPage(0); void loadSite(); }}>Refresh</Btn>
        </div>
      </div>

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
                <button class="tap" style="position:absolute;inset:0;background:transparent;border:0;cursor:pointer" aria-label={`Edit ${pageTitle(r.url)}`} onClick={() => open(r.url)} />
              </div>
              <div class="meta" style="display:flex;align-items:center;gap:8px;padding:10px 12px">
                <div class="grow" style="min-width:0">
                  <b class="clip" style="display:block">{pageTitle(r.url)}</b>
                  <span class="small muted clip" style="display:block">{r.url}</span>
                </div>
                <a class="btn sm icon" href={(boot.liveUrl || '') + r.url} target="_blank" rel="noopener" aria-label="View this page" title="View this page"><Icon name="external" size={16} /></a>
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
          <Btn kind="primary" icon="pencil" disabled={!typed}>Edit this page</Btn>
          {invalid && <p class="small error-text" style="flex-basis:100%">Enter the address of a public page on this site.</p>}
        </form>
      </div>
    </>
  );
}
