import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { BASE, get, setSignedOutHandler, type Boot, type Site } from './api.ts';
import { seoAllowed, siteBase } from './lib.ts';
import { getState, loadSite, restoreDrafts, setState, toast, unsavedWork, useStore } from './store.ts';
import { markSvg } from './brand.ts';
import { holdSize } from './iphone.ts';
import { Btn, Icon, NotKept, SiteIcon, ProductBadge, Toasts, initials, pressedHistory } from './ui.tsx';
import { signOut } from './session.ts';
import { AuthScreen } from './screens/auth.tsx';
import { OverviewScreen } from './screens/overview.tsx';
import { PagesScreen } from './screens/pages.tsx';
import { EditorScreen } from './screens/editor.tsx';
import { LiveScreen } from './screens/live.tsx';
import { pageFromHash } from './editor/live-editor.ts';
import { LivePagesScreen } from './screens/live-pages.tsx';
import { clearIndex, readIndex } from './source-index.ts';
import { savePending, syncDrafts } from './live-store.ts';
import { LostNotice } from './lost-words.tsx';
import { MediaScreen } from './screens/media.tsx';
import { SeoScreen } from './screens/seo.tsx';
import { HistoryScreen } from './screens/history.tsx';
import { PeopleScreen } from './screens/people.tsx';
import { RequestsScreen } from './screens/requests.tsx';
import { SettingsScreen } from './screens/settings.tsx';
import { PublishDialog } from './screens/publish-dialog.tsx';
import { clearCommitNotice, refreshDrafts } from './publish.ts';
import { words } from './wording.ts';

function useHash(): string {
  const [h, setH] = useState(location.hash.replace(/^#/, '') || '/');
  useEffect(() => {
    const on = () => setH(location.hash.replace(/^#/, '') || '/');
    window.addEventListener('hashchange', on);
    // The address may have changed between the first look at it and this moment.
    on();
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return h;
}

const NAV = [
  { to: '/', label: 'Overview', icon: 'home', hue: '#6c8dff', group: 'Your site' },
  { to: '/pages', label: 'Pages', icon: 'pages', hue: '#8f8bff' },
  { to: '/media', label: 'Images and files', short: 'Images', icon: 'image', hue: '#f472b6' },
  { to: '/seo', label: 'Google and sharing', short: 'Google', icon: 'search', hue: '#22c7ee' },
  { to: '/history', label: 'History', icon: 'history', hue: '#fb923c', group: 'Keeping track' },
  { to: '/people', label: 'People', icon: 'people', hue: '#2dd4bf', owner: true },
  { to: '/requests', label: 'Ask for a change', short: 'Ask', icon: 'chat', hue: '#c084fc' },
  { to: '/settings', label: 'Settings', icon: 'gear', hue: '#94a3b8' },
];

/** White or near-black, whichever reads on the site's own color. */
function inkOn(color: string): string {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim());
  if (!m) return '#ffffff';
  const hex = m[1].length === 3 ? m[1].replace(/./g, '$&$&') : m[1];
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.42 ? '#10131a' : '#ffffff';
}

/** The tab shows the product's mark, so the admin is easy to find among open tabs. */
function setTabIcon(): void {
  const svg = encodeURIComponent(markSvg());
  const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]') || document.head.appendChild(Object.assign(document.createElement('link'), { rel: 'icon' }));
  link.type = 'image/svg+xml';
  link.href = `data:image/svg+xml,${svg}`;
}

function App() {
  const boot = useStore((s) => s.boot);
  const hash = useHash();
  const [failed, setFailed] = useState('');
  const [publishing, setPublishing] = useState(false);
  // Moving to another screen (Back in the browser, a link) closes the publish window, so it never sits over a screen it was not opened on.
  useEffect(() => setPublishing(false), [hash]);
  // Counts work that has not reached a draft yet too, so a first change that could not be saved still shows the way to Publish.
  const pending = useStore((s) => unsavedWork(s));
  const notSent = useStore((s) => !!s.site?.notSent);
  /** Signed out in the middle of work: the sign-in screen says the work is still here. */
  const [keptWork, setKeptWork] = useState(false);

  async function start() {
    clearIndex();
    try {
      const b = await get<Boot>('boot');
      if (b.user) setKeptWork(false);
      if (b.brand.accent) {
        document.documentElement.style.setProperty('--accent', b.brand.accent);
        document.documentElement.style.setProperty('--accent-ink', inkOn(b.brand.accent));
      }
      document.title = `${b.siteName} · Site admin`;
      // Bring back unpublished work before any screen opens, so a page never starts from the published copy by mistake.
      if (b.user) await restoreDrafts();
      setState({ boot: b });
      if (b.user) {
        if (b.mode === 'source') void readIndex().catch(() => undefined);
        const site = await loadSite();
        if (site) {
          const stuck = b.mode === 'source' ? await syncDrafts() : await refreshDrafts(site.pages);
          if (stuck.length) toast(`A code change touched the same spot as your unpublished edits on ${stuck.length} page${stuck.length === 1 ? '' : 's'}. You will be asked which to keep when you publish.`, 'info');
        }
      }
    } catch (e) {
      setFailed((e as Error).message);
    }
  }

  useEffect(() => {
    setTabIcon();
    setSignedOutHandler(() => {
      clearIndex();
      const b = getState().boot;
      if (b && b.user) {
        setKeptWork(unsavedWork() > 0);
        setState({ boot: { ...b, user: null } });
      }
    });
    start();
    // Unpublished changes are kept in this browser, so closing the tab loses nothing and needs no warning.
    // The one exception is a browser that cannot keep them: then leaving would lose the work.
    const leaving = (e: BeforeUnloadEvent) => {
      if (unsavedWork() === 0) return;
      const kept = savePending();
      if (kept && !getState().notKept) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', leaving);
    return () => window.removeEventListener('beforeunload', leaving);
  }, []);

  // While a saved change is still on its way to the live site, ask now and then whether it has arrived.
  useEffect(() => {
    if (!notSent) return clearCommitNotice();
    const timer = window.setInterval(() => {
      get<Site>('site')
        .then((r) => {
          const now = getState().site;
          if (!r.notSent && now?.notSent) setState({ site: { ...now, notSent: false } });
        })
        .catch(() => undefined);
    }, 30_000);
    return () => clearInterval(timer);
  }, [notSent]);

  if (failed) {
    return (
      <div class="auth">
        <div class="box">
          <div class="card">
            <h2>The admin could not start</h2>
            <p class="muted">{failed}</p>
            <Btn kind="primary" onClick={() => location.reload()}>Try again</Btn>
          </div>
        </div>
      </div>
    );
  }
  if (!boot) {
    return (
      <div class="auth">
        <span class="spin" />
      </div>
    );
  }
  if (!boot.user || hash.startsWith('/welcome/')) {
    return (
      <>
        <AuthScreen boot={boot} hash={hash} onDone={start} keptWork={keptWork} />
        <Toasts />
      </>
    );
  }

  const me = boot.user;
  if (hash.startsWith('/edit/')) {
    return (
      <>
        <EditorScreen path={decodeURIComponent(hash.slice(6))} onPublish={() => setPublishing(true)} />
        {publishing ? <PublishDialog onClose={() => setPublishing(false)} /> : null}
        <Toasts />
      </>
    );
  }

  if (hash.startsWith('/live/')) {
    return (
      <>
        <LiveScreen key="live" url={pageFromHash(hash)} publishing={publishing} onPublish={() => setPublishing(true)} />
        {publishing ? <PublishDialog onClose={() => setPublishing(false)} /> : null}
        <Toasts />
      </>
    );
  }

  const code = boot.mode === 'source';
  const route = '/' + (hash.split('/')[1] || '');
  // Titles and summaries of a site built from code are changed on the page itself, in the editor.
  const seo = !code && seoAllowed(boot);
  const items = NAV.filter((n) => (!n.owner || me.role === 'owner') && (seo || n.to !== '/seo'));
  const screen =
    route === '/pages' ? (code ? <LivePagesScreen /> : <PagesScreen />) :
    route === '/media' ? <MediaScreen /> :
    route === '/seo' && seo ? <SeoScreen /> :
    route === '/history' ? <HistoryScreen /> :
    route === '/people' && me.role === 'owner' ? <PeopleScreen /> :
    route === '/requests' ? <RequestsScreen /> :
    route === '/settings' ? <SettingsScreen /> :
    <OverviewScreen onReview={() => setPublishing(true)} />;

  // The five places a phone shows along the bottom, chosen by what they are, not by where they sit in the list.
  const mobile = ['/', '/pages', '/media', '/history', '/settings'].flatMap((to) => items.find((n) => n.to === to) ?? []);
  const siteAddress = siteBase(boot) || location.origin;
  const domain = siteAddress.replace(/^https?:\/\//, '').replace(/\/$/, '');
  return (
    <div class="shell">
      <aside class="side">
        <a class="site-tile" href={siteAddress} target="_blank" rel="noopener" title="Open the site in a new tab">
          <SiteIcon name={boot.siteName} logo={boot.brand.logo} />
          <span class="tx">
            <b>{boot.siteName}</b>
            <span>{domain}</span>
          </span>
          <Icon name="external" size={15} />
        </a>
        <nav class="nav">
          {items.map((n) => (
            <>
              {n.group ? <div key={n.group} class="nav-label">{n.group}</div> : null}
              <a key={n.to} href={`#${n.to}`} class={route === n.to ? 'on' : ''} aria-current={route === n.to ? 'page' : undefined} style={`--h:${n.hue}`} onClick={n.to === '/history' ? pressedHistory : undefined}>
                <Icon name={n.icon} size={20} />
                {n.label}
              </a>
            </>
          ))}
        </nav>
        <div class="side-bottom">
          {pending > 0 ? (
            <div class="side-card">
              <b><span class="dot wait" />{pending} unpublished change{pending === 1 ? '' : 's'}</b>
              <p>{words(pending === 1 ? 'unseenOne' : 'unseenMany')}</p>
              <Btn kind="go" size="sm" block onClick={() => setPublishing(true)}>Review and publish</Btn>
            </div>
          ) : notSent ? (
            <div class="side-live"><span class="dot wait" />{words('waitingToSend')}</div>
          ) : (
            <div class="side-live"><span class="dot live" />{words('upToDate')}</div>
          )}
          <div class="me">
            <span class="avatar">{initials(me.name || me.email)}</span>
            <span class="tx">
              <b>{me.name || me.email}</b>
              <span>{me.role === 'owner' ? 'Owner' : 'Editor'}</span>
            </span>
            <Btn size="sm" icon="logout" label="Sign out" onClick={() => void signOut()} />
          </div>
          <div class="madeby">
            <ProductBadge />
            {boot.brand.name ? (
              <span class="clip">
                Website by{' '}
                {boot.brand.url ? (
                  <a href={boot.brand.url} target="_blank" rel="noopener">{boot.brand.name}</a>
                ) : (
                  boot.brand.name
                )}
              </span>
            ) : null}
          </div>
        </div>
      </aside>
      <header class="topbar">
        <SiteIcon name={boot.siteName} logo={boot.brand.logo} />
        <b>{boot.siteName}</b>
        <a class="btn sm" href={siteAddress} target="_blank" rel="noopener"><Icon name="external" size={15} />View site</a>
      </header>
      <main class="main">
        {pending > 0 ? (
          <div class="pending-bar">
            <span class="dot wait" />
            <span class="grow">
              {pending} unpublished change{pending === 1 ? '' : 's'}. {words(pending === 1 ? 'unseenOne' : 'unseenMany')}
            </span>
            <Btn kind="go" size="sm" onClick={() => setPublishing(true)}>Review and publish</Btn>
          </div>
        ) : notSent ? (
          <div class="pending-bar">
            <span class="dot wait" />
            <span class="grow">{words('waitingToSend')}</span>
          </div>
        ) : null}
        <div class="page" key={route}><NotKept /><LostNotice />{screen}</div>
      </main>
      <nav class="tabbar">
        {mobile.map((n) => (
          <a key={n.to} href={`#${n.to}`} class={route === n.to ? 'on' : ''} onClick={n.to === '/history' ? pressedHistory : undefined}>
            <Icon name={n.icon} size={21} />
            {n.short || n.label}
          </a>
        ))}
      </nav>
      {publishing ? <PublishDialog onClose={() => setPublishing(false)} /> : null}
      <Toasts />
    </div>
  );
}

void BASE;
holdSize();
render(<App />, document.getElementById('app')!);
