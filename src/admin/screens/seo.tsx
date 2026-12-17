import { useMemo, useState } from 'preact/hooks';
import { BASE, type PageInfo, type Site } from '../api.ts';
import { findIssues, pageName, resolveRef } from '../lib.ts';
import { fileUrl } from '../media-lib.tsx';
import { PageSettingsModal, siteOrigin } from '../page-settings.tsx';
import { reloadSite, useStore } from '../store.ts';
import { Btn, go } from '../ui.tsx';

function summary(site: Site) {
  const titles = new Set<string>();
  const descriptions = new Set<string>();
  const attention = new Set<string>();
  for (const { page, kind } of findIssues(site, BASE)) {
    if (kind === 'no-title' || kind === 'long-title') titles.add(page);
    else if (kind === 'no-description') descriptions.add(page);
    else if (kind !== 'long-description') continue;
    attention.add(page);
  }
  let shown = 0;
  let missingImage = 0;
  for (const p of site.pages) {
    if (!p.noindex) {
      shown++;
      // Match the 60-character guide in the page settings form.
      if (p.title.length > 60) titles.add(p.path);
      if (p.title.length > 60 || p.description.length > 160) attention.add(p.path);
    }
    if (!p.ogImage) {
      missingImage++;
      attention.add(p.path);
    }
  }
  return { shown, titles, descriptions, missingImage, attention };
}

function sharingImage(p: PageInfo) {
  const origin = siteOrigin().replace(/\/$/, '');
  const ref = p.ogImage.startsWith(origin + '/') ? p.ogImage.slice(origin.length) : p.ogImage;
  const path = resolveRef(p.path, ref);
  return path ? fileUrl(path) : ref;
}

export function SeoScreen() {
  const { site, siteLoading, drafts } = useStore((s) => s);
  const [search, setSearch] = useState('');
  const [needs, setNeeds] = useState(false);
  const [editing, setEditing] = useState<PageInfo | null>(null);
  const stats = useMemo(() => site && summary(site), [site]);
  const q = search.trim().toLowerCase();
  const pages = site?.pages.filter((p) => (!needs || stats?.attention.has(p.path)) &&
    (!q || [pageName(p), p.url, p.title, p.description].some((v) => v.toLowerCase().includes(q))));
  const head = (
    <div class="page-head">
      <div><h1>Google and sharing</h1><p>Choose a page to change how it looks on Google and when someone shares it.</p></div>
      <div class="row">
        <Btn aria-pressed={!needs} kind={!needs ? 'primary' : ''} onClick={() => setNeeds(false)}>All pages</Btn>
        <Btn aria-pressed={needs} kind={needs ? 'primary' : ''} onClick={() => setNeeds(true)}>Needs attention</Btn>
      </div>
    </div>
  );
  if (!site || !stats || !pages) return <>{head}<div class="empty">
    {siteLoading ? <span class="spin" /> : <>
      <h2>Couldn’t load the pages</h2><p>Try loading your site again.</p>
      <Btn onClick={() => reloadSite()}>Try again</Btn>
    </>}
  </div></>;

  return (
    <>
      {head}
      <div class="grid stats">
        {[
          ['Pages Google can find', stats.shown, `Of ${site.pages.length} published`],
          ['No description', stats.descriptions.size, 'On pages shown to Google'],
          ['Missing or long titles', stats.titles.size, 'Aim for 60 characters or fewer'],
          ['No sharing image', stats.missingImage, 'Across all pages'],
        ].map(([label, count, hint]) => (
          <div class="card stat" key={label}>
            <div class="k">{label}</div><div class="v">{count}</div><div class="s">{hint}</div>
          </div>
        ))}
      </div>
      <div class="row wrap between">
        <input class="input search" type="search" style="max-width:400px" aria-label="Search pages" placeholder="Search pages" value={search} onInput={(e) => setSearch(e.currentTarget.value)} />
        <span class="small muted num">{pages.length} of {site.pages.length} pages</span>
      </div>
      {pages.length ? (
        <div class="card table-wrap">
          <table class="table" style="table-layout:fixed;overflow-wrap:anywhere">
            <thead><tr>
              <th>Page</th><th>Title</th><th class="opt">Description</th>
              <th class="opt" style="white-space:normal;width:15%">Sharing image</th><th class="opt" style="width:100px">Google</th>
            </tr></thead>
            <tbody>
              {pages.map((p) => (
                <tr class="tap" key={p.path} onClick={() => setEditing(p)}>
                  <td>
                    <button type="button" style="min-height:36px;background:none;padding:0;border:0;cursor:pointer;text-align:left;font-weight:650;overflow-wrap:anywhere;max-width:100%">{pageName(p)}</button>
                    <div class="small muted" style="font-family:var(--mono)">{p.url}</div>
                    {drafts[p.path] && <span class="pill warn">Unpublished</span>}
                  </td>
                  <td>
                    {p.title && <div>{p.title}</div>}
                    <span class={p.title && p.title.length <= 60 ? 'count' : 'pill warn num'}>{p.title ? `${p.title.length} / 60` : 'Missing'}</span>
                  </td>
                  <td class="opt">
                    {p.description ? (
                      <div style="display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden">{p.description}</div>
                    ) : <span class="pill warn">Missing</span>}
                    {p.description.length > 160 && <span class="pill warn num">{p.description.length} / 160</span>}
                  </td>
                  <td class="opt">{p.ogImage ? <img src={sharingImage(p)} alt="Sharing image" loading="lazy" style="width:90px;aspect-ratio:1.91;object-fit:cover;border-radius:6px" /> : <span class="muted">None</span>}</td>
                  <td class="opt"><span class={p.noindex ? 'pill' : 'pill ok'}>{p.noindex ? 'Hidden' : 'Shown'}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div class="card empty">
          {!site.pages.length ? <>
            <h2>No pages yet</h2><p>Publish a page to manage how it appears on Google.</p>
            <Btn onClick={() => go('/pages')}>Go to pages</Btn>
          </> : <>
            <h2>{q ? 'No pages match your search' : 'All caught up'}</h2>
            <p>{q ? 'Try another page name or address.' : 'No pages need attention right now.'}</p>
            <Btn onClick={() => { setSearch(''); setNeeds(false); }}>Show all pages</Btn>
          </>}
        </div>
      )}
      {editing && <PageSettingsModal path={editing.path} url={editing.url} onClose={() => setEditing(null)} />}
    </>
  );
}
