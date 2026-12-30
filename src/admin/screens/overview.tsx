/** The first screen: the site as it looks now, what is waiting, what changed lately, and the daily jobs one press away. */
import { useEffect, useMemo, useState } from 'preact/hooks';
import { get, type Commit } from '../api.ts';
import { ISSUE_LABEL, fileLabel, findIssues, pageName, siteBase, type IssueKind } from '../lib.ts';
import { onlyLists, reloadSite, unsavedWork, useStore } from '../store.ts';
import { BrowserFrame, Btn, Icon, Thumb, bytes, go, initials, openPage, pressedHistory, timeAgo } from '../ui.tsx';
import { NewPageDialog } from './pages.tsx';
import { words } from '../wording.ts';

function edit(path: string): void {
  openPage(`/edit/${encodeURIComponent(path)}`);
}

function editLive(url: string): void {
  openPage(`/live/${encodeURIComponent(url)}`);
}

const DAY = 86400000;

/** Changes over time: one bar a week (or a day, while the site's history is still short), split by where the change came from. */
function ActivityChart({ commits }: { commits: Commit[] }) {
  const data = useMemo(() => {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const times = commits.map((c) => new Date(c.date).getTime()).filter((t) => !Number.isNaN(t));
    const oldest = times.length ? Math.min(...times) : today;
    const daily = today - oldest < 14 * DAY;
    const size = daily ? DAY : 7 * DAY;
    const count = daily ? 14 : 12;
    // Weeks run Monday to Sunday and the last bar is the current one.
    const end = daily ? today + DAY : today + (7 - ((now.getDay() + 6) % 7)) * DAY;
    let start = end - count * size;
    // Only the newest hundred changes are read, so on a busy site the chart starts where those begin.
    if (commits.length >= 100 && oldest > start) start = end - Math.floor((end - oldest) / size) * size;
    const bars = Array.from({ length: Math.max(1, Math.round((end - start) / size)) }, (_, i) => ({ from: start + i * size, admin: 0, code: 0 }));
    for (const c of commits) {
      const t = new Date(c.date).getTime();
      const i = Math.floor((t - start) / size);
      if (i < 0 || i >= bars.length) continue;
      if (c.viaEditor) bars[i].admin++;
      else bars[i].code++;
    }
    const total = bars.reduce((n, b) => n + b.admin + b.code, 0);
    const top = Math.max(1, ...bars.map((b) => b.admin + b.code));
    // A round number at the top of the plot, so the one gridline has a clean label.
    const max = top <= 4 ? 4 : top <= 10 ? Math.ceil(top / 2) * 2 : Math.ceil(top / 5) * 5;
    return { bars, total, max, daily, admin: bars.reduce((n, b) => n + b.admin, 0), code: bars.reduce((n, b) => n + b.code, 0) };
  }, [commits]);
  const { bars, total, max, daily } = data;
  const day = (t: number) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const label = (b: { from: number }, i: number) => (daily ? (i === bars.length - 1 ? 'Today' : day(b.from)) : i === bars.length - 1 ? 'This week' : `Week of ${day(b.from)}`);
  const span = daily ? `the last ${bars.length} days` : `the last ${bars.length} weeks`;
  return (
    <div class="chart">
      <div class="chart-top">
        <div class="v">
          {total}
          <small>change{total === 1 ? '' : 's'} in {span}</small>
        </div>
        <div class="legend">
          <span><i />From the admin</span>
          <span><i class="code" />From code</span>
        </div>
      </div>
      <div class="chart-plot" role="img" aria-label={`${total} changes in ${span}: ${data.admin} from the admin, ${data.code} from code.`}>
        <span class="rule" style="top:8%"><em>{max}</em></span>
        <span class="rule" style="top:54%"><em>{max / 2}</em></span>
        {bars.map((b, i) => {
          const n = b.admin + b.code;
          return (
            <div key={b.from} class={`chart-col ${i < 2 ? 'left' : i > bars.length - 3 ? 'right' : ''}`} tabIndex={n ? 0 : -1}>
              {b.code ? <i class="code" style={`height:${(b.code / max) * 92}%`} /> : null}
              {b.admin ? <i style={`height:${(b.admin / max) * 92}%`} /> : null}
              <div class="chart-tip">
                <b>{label(b, i)}</b>
                {n ? null : <span>No changes</span>}
                {b.admin ? <span><i />{b.admin} from the admin</span> : null}
                {b.code ? <span><i class="code" />{b.code} from code</span> : null}
              </div>
            </div>
          );
        })}
      </div>
      <div class="chart-x">
        <span>{day(bars[0].from)}</span>
        {bars.length > 6 ? <span>{day(bars[Math.floor(bars.length / 2)].from)}</span> : null}
        <span>{daily ? 'Today' : 'This week'}</span>
      </div>
    </div>
  );
}

function greeting(): string {
  const h = new Date().getHours();
  return h < 5 ? 'Good evening' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
}

export function OverviewScreen({ onReview }: { onReview: () => void }) {
  const site = useStore((s) => s.site);
  const loading = useStore((s) => s.siteLoading);
  const boot = useStore((s) => s.boot)!;
  const drafts = useStore((s) => s.drafts);
  const staged = useStore((s) => s.staged);
  const pending = useStore((s) => unsavedWork(s));
  /** Wording that has not reached a draft yet, so it has no row of its own below. */
  const unsaved = useStore((s) => s.live.unsaved.filter((f) => !s.drafts[f] || onlyLists(s.drafts[f])).length);
  const [commits, setCommits] = useState<Commit[] | null>(null);
  /** The list of changes could not be read. That is not the same as a site nobody has changed yet. */
  const [failed, setFailed] = useState(false);
  const [again, setAgain] = useState(0);
  const [adding, setAdding] = useState<string | boolean>(false);
  const me = boot.user!;
  const owner = me.role === 'owner';

  useEffect(() => {
    if (!site) return;
    let gone = false;
    setFailed(false);
    get<{ commits: Commit[] }>('history?limit=100')
      .then((r) => !gone && setCommits(r.commits))
      .catch(() => {
        if (gone) return;
        setCommits([]);
        setFailed(true);
      });
    return () => {
      gone = true;
    };
  }, [site?.head, again]);

  const issues = useMemo(() => (site ? findIssues(site, window.__SA__?.base) : []), [site]);
  const byKind = useMemo(() => {
    const m = new Map<IssueKind, { pages: Set<string>; count: number }>();
    for (const i of issues) {
      const cur = m.get(i.kind) || { pages: new Set<string>(), count: 0 };
      cur.pages.add(i.page);
      cur.count += i.count;
      m.set(i.kind, cur);
    }
    return [...m.entries()].sort((a, b) => b[1].pages.size - a[1].pages.size);
  }, [issues]);

  if (!site) {
    return (
      <div class="empty">
        {loading ? <span class="spin" /> : <><h2>The site could not be loaded</h2><Btn kind="primary" onClick={() => reloadSite()}>Try again</Btn></>}
      </div>
    );
  }

  /** Built from code: pages are the addresses the site serves, and wording is changed on the running page. */
  const code = boot.mode === 'source';
  const routes = site.routes && site.routes.length ? site.routes : [{ url: '/', file: '' }];
  const homeUrl = (routes.find((r) => r.url === '/') || routes[0]).url;
  const home = code ? { path: '', url: homeUrl, sha: site.head } : site.pages.find((p) => p.path === 'index.html') || site.pages[0];
  const openHome = () => (code ? editLive(homeUrl) : home && edit(home.path));
  const images = site.media.filter((m) => m.image);
  const weight = site.media.reduce((n, m) => n + m.size, 0);
  const last = commits && commits[0];
  const notSent = !!site.notSent;
  /** The page a changed code file makes, when it makes exactly one. */
  const pageOf = (path: string) => routes.find((r) => r.file === path)?.url;
  const nameOf = (path: string) => {
    const p = site.pages.find((x) => x.path === path);
    return p ? pageName(p) : code && !/\.html?$/i.test(path) ? fileLabel(path) : path.split('/').pop() || path;
  };
  const first = (me.name || '').trim().split(/\s+/)[0];
  const canAdd = (!code || !!boot.parts) && (owner || boot.editor.pages);
  const collection = boot.collections.find((c) => site.pages.some((p) => p.path.startsWith(c.dir.replace(/\/+$/, '') + '/')));
  const collectionStart = collection ? collection.template || site.pages.find((p) => p.path.startsWith(collection.dir.replace(/\/+$/, '') + '/'))!.path : '';

  const address = (siteBase(boot) || location.origin).replace(/^https?:\/\//, '').replace(/\/$/, '');
  const fixPages = new Set(issues.map((i) => i.page)).size;
  const addNew = () => setAdding(collection ? collectionStart : true);

  return (
    <>
      <div class="hero">
        <div style="min-width:0">
          <div class="eyebrow">
            <span class={`dot ${pending ? 'wait' : 'live'}`} />
            {pending ? `${pending} unpublished change${pending === 1 ? '' : 's'}` : words('status')}
            <span class="bar" />
            <a href={siteBase(boot) || '/'} target="_blank" rel="noopener">{address}</a>
          </div>
          <h1>{first ? `${greeting()}, ${first}` : boot.siteName}</h1>
          {boot.local ? <p>Publish saves changes on this computer. Push or deploy them separately to update your website.</p> : null}
          <p>
            {last
              ? `Last changed ${timeAgo(last.date)}${last.viaEditor ? ` by ${last.author || last.email}` : ' by a code update'}.`
              : failed
                ? 'The list of changes could not be loaded.'
                : 'Nothing has been changed here yet. Open a page and click what you want to change.'}
          </p>
        </div>
        <div class="row wrap">
          {canAdd ? <Btn icon="plus" onClick={code ? () => go('/pages/new') : addNew}>{collection ? `New in ${collection.name.toLowerCase()}` : 'New page'}</Btn> : null}
          {home ? <Btn kind="primary" icon="pencil" onClick={openHome}>Edit the home page</Btn> : null}
        </div>
      </div>

      <div class="grid stats">
        <a class="card stat" href="#/pages" style="text-decoration:none;color:inherit">
          <span class="ic indigo"><Icon name="pages" size={18} /></span>
          <div class="k">Pages</div>
          <div class="v">{code ? routes.length : site.pages.length}</div>
          <div class="s">{code ? 'Open one and click what you want to change' : `${site.pages.reduce((n, p) => n + p.words, 0).toLocaleString()} words in all`}</div>
        </a>
        <a class="card stat" href="#/media" style="text-decoration:none;color:inherit">
          <span class="ic pink"><Icon name="image" size={18} /></span>
          <div class="k">Images and files</div>
          <div class="v">{site.media.length}</div>
          <div class="s">{images.length} image{images.length === 1 ? '' : 's'}, {bytes(weight)}</div>
        </a>
        <button type="button" class="card stat" onClick={onReview}>
          <span class={`ic ${pending || notSent ? 'warn' : 'ok'}`}><Icon name={pending || notSent ? 'clock' : 'check'} size={18} /></span>
          <div class="k">Waiting to publish</div>
          <div class="v">{pending}</div>
          <div class="s">{pending ? words('unseen') : notSent ? words('waitingToSend') : words('allPublished')}</div>
        </button>
        {code ? (
          <a class="card stat" href="#/history" style="text-decoration:none;color:inherit" onClick={pressedHistory}>
            <span class="ic orange"><Icon name="history" size={18} /></span>
            <div class="k">Last change</div>
            <div class="v word">{last ? timeAgo(last.date) : failed ? 'Not loaded' : 'None yet'}</div>
            <div class="s clip">{last ? (last.viaEditor ? `By ${last.author || last.email}` : 'A code update') : failed ? 'The list of changes could not be loaded.' : 'Your first edit will show up here'}</div>
          </a>
        ) : (
          <a class="card stat" href="#/seo" style="text-decoration:none;color:inherit">
            <span class={`ic ${issues.length ? 'bad' : 'ok'}`}><Icon name={issues.length ? 'alert' : 'check'} size={18} /></span>
            <div class="k">Things to fix</div>
            <div class="v">{issues.length}</div>
            <div class="s">{issues.length ? `On ${fixPages} page${fixPages === 1 ? '' : 's'}` : 'Titles, links and images look good'}</div>
          </a>
        )}
      </div>

      <div class="grid two">
        <div class="col" style="gap:16px">
          {home ? (
            <div class="card">
              <div class="card-head plain">
                <div>
                  <h2>Your site right now</h2>
                  <span class="small muted">{!code && drafts[home.path] ? 'Showing your unpublished changes' : words('homeNow')}</span>
                </div>
                <div class="row">
                  <a class="btn sm" href={siteBase(boot) + home.url} target="_blank" rel="noopener"><Icon name="external" size={16} />View</a>
                  <Btn size="sm" kind="primary" icon="pencil" onClick={openHome}>Edit</Btn>
                </div>
              </div>
              <div style="padding:0 16px 16px">
                <BrowserFrame address={address + (home.url === '/' ? '' : home.url)}>
                  <Thumb path={home.path} url={home.url} version={home.sha} fromSite={code} tall />
                  <button class="tap" aria-label="Edit the home page" onClick={openHome} />
                </BrowserFrame>
              </div>
            </div>
          ) : null}

          <div class="card">
            <div class="card-head plain">
              <h2>Changes over time</h2>
              <a class="btn sm quiet" href="#/history" onClick={pressedHistory}>All history<Icon name="arrow" size={15} /></a>
            </div>
            {commits === null ? (
              <div class="empty"><span class="spin" /></div>
            ) : failed ? (
              <div class="empty">
                <p>The list of changes could not be loaded.</p>
                <Btn onClick={() => { pressedHistory(); setCommits(null); setAgain((n) => n + 1); }}>Try again</Btn>
              </div>
            ) : !commits.length ? (
              <div class="empty"><p>Nothing has been changed yet. Your first edit will show up here.</p></div>
            ) : (
              <>
                <ActivityChart commits={commits} />
                <div class="list" style="border-top:1px solid var(--line)">
                  {commits.slice(0, 5).map((c) => {
                    const pages = c.files.filter((f) => /\.html?$/i.test(f.path));
                    const target = pages.find((f) => f.status !== 'removed' && site.pages.some((p) => p.path === f.path));
                    const row = (
                      <>
                        <span class={`avatar ${c.viaEditor ? '' : 'code'}`}>{c.viaEditor ? initials(c.author || c.email) : <Icon name="code" size={16} />}</span>
                        <div class="grow">
                          <div class="clip" style="font-weight:560">{c.message.split('\n')[0]}</div>
                          <div class="small muted clip">
                            {c.viaEditor ? c.author || c.email : 'Code update'} · {timeAgo(c.date)}
                            {pages.length ? ` · ${pages.slice(0, 2).map((f) => nameOf(f.path)).join(', ')}${pages.length > 2 ? ` and ${pages.length - 2} more` : ''}` : ''}
                          </div>
                        </div>
                      </>
                    );
                    return target
                      ? <button type="button" key={c.id} class="item tap" onClick={() => edit(target.path)}>{row}</button>
                      : <div key={c.id} class="item">{row}</div>;
                  })}
                </div>
              </>
            )}
          </div>
        </div>

        <div class="col" style="gap:16px">
          {pending ? (
            <div class="card">
              <div class="card-head">
                <h2>Waiting to publish</h2>
                <span class="pill warn">{pending}</span>
              </div>
              <div class="list">
                {Object.values(drafts).filter((d) => !onlyLists(d)).slice(0, 6).map((d) => (
                  <button type="button" key={d.path} class="item tap" onClick={() => (d.page ? editLive(d.page.to) : code && !/\.html?$/i.test(d.path) ? (pageOf(d.path) ? editLive(pageOf(d.path)!) : go('/pages')) : edit(d.path))}>
                    <span class="ic warn"><Icon name="pages" size={18} /></span>
                    <div class="grow">
                      <div class="clip" style="font-weight:560">{d.page ? d.page.title : nameOf(d.path)}</div>
                      <div class="small muted">{d.baseSha === null ? 'New page' : d.steps?.length ? 'Parts and wording changed' : code ? 'Wording changed' : 'Edited'} {timeAgo(new Date(d.updatedAt).toISOString())}</div>
                    </div>
                    <Icon name="pencil" size={16} />
                  </button>
                ))}
                {unsaved ? (
                  <button type="button" class="item tap" onClick={onReview}>
                    <span class="ic warn"><Icon name="clock" size={18} /></span>
                    <div class="grow" style="font-weight:560">{unsaved} change{unsaved === 1 ? '' : 's'} not saved yet</div>
                  </button>
                ) : null}
                {Object.keys(staged).length ? (
                  <a class="item tap" href="#/media" style="text-decoration:none;color:inherit">
                    <span class="ic warn"><Icon name="image" size={18} /></span>
                    <div class="grow" style="font-weight:560">{Object.keys(staged).length} new file{Object.keys(staged).length === 1 ? '' : 's'}</div>
                  </a>
                ) : null}
              </div>
            </div>
          ) : null}

          <div class="card">
            <div class="card-head plain">
              <h2>Quick actions</h2>
            </div>
            <div class="actions">
              <a class="action" href="#/pages">
                <span class="ic accent"><Icon name="pencil" size={20} /></span>
                <span class="grow"><b>Change words or pictures</b><small>Open a page and click what you want to change</small></span>
                <Icon name="arrow" size={16} />
              </a>
              {canAdd ? (
                <button class="action" onClick={code ? () => go('/pages/new') : addNew}>
                  <span class="ic indigo"><Icon name="plus" size={20} /></span>
                  <span><b>{collection ? `Add to ${collection.name.toLowerCase()}` : 'Add a page'}</b><small>Starts as a copy, so it keeps the same look</small></span>
                </button>
              ) : null}
              <a class="action" href="#/media">
                <span class="ic pink"><Icon name="upload" size={20} /></span>
                <span><b>Upload images</b><small>Large photos are made web-sized for you</small></span>
              </a>
              <a class="action" href="#/history" onClick={pressedHistory}>
                <span class="ic orange"><Icon name="undo" size={20} /></span>
                <span><b>Undo a change</b><small>Every publish is kept and can be taken back</small></span>
              </a>
              {owner ? (
                <a class="action" href="#/people">
                  <span class="ic teal"><Icon name="people" size={20} /></span>
                  <span><b>Invite someone</b><small>Give a teammate their own sign-in</small></span>
                </a>
              ) : null}
              {/* On a phone this is the way to the requests, which have no tab of their own. */}
              <a class="action" href="#/requests">
                <span class="ic purple"><Icon name="chat" size={20} /></span>
                <span><b>Ask for a change</b><small>For anything you cannot change yourself</small></span>
              </a>
            </div>
          </div>

          {code ? null : (
            <div class="card">
              <div class="card-head">
                <h2>Needs attention</h2>
                {issues.length ? <a class="btn sm quiet" href="#/seo">Fix them<Icon name="arrow" size={15} /></a> : null}
              </div>
              {!byKind.length ? (
                <div class="item"><span class="ic ok"><Icon name="check" size={18} /></span><span class="small muted">Every page has a title, a description and working links.</span></div>
              ) : (
                <div class="list">
                  {byKind.slice(0, 5).map(([kind, v]) => (
                    <a key={kind} class="item tap" href="#/seo" style="text-decoration:none;color:inherit">
                      <div class="grow">
                        <div style="font-weight:560">{ISSUE_LABEL[kind]}</div>
                        <div class="small muted">{v.pages.size} page{v.pages.size === 1 ? '' : 's'}</div>
                      </div>
                      <span class="pill bad">{v.count}</span>
                    </a>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {adding ? <NewPageDialog from={typeof adding === 'string' ? adding : undefined} onClose={() => setAdding(false)} /> : null}
    </>
  );
}
