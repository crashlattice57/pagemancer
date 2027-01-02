import { isStylesheet } from '../../engine/theme.ts';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { changedWords, changesBetween, plainText } from '../../engine/merge.ts';
import { ApiError, get, post, type Commit, type Committed } from '../api.ts';
import { designChanges, type DesignChange } from '../dials.ts';
import { codeWords, fileLabel, isWordingFile, pageName } from '../lib.ts';
import { afterCommit } from '../publish.ts';
import { loadSite, toast, useStore } from '../store.ts';
import { Btn, Confirm, Icon, clock, dayLabel, go, initials, pressedHistory } from '../ui.tsx';
import { words } from '../wording.ts';

const batchSize = 40;
type PageChange = {
  path: string;
  words: { was: string; now: string }[];
  more: number;
  layout: number;
  /** For a stylesheet: the design values that changed. */
  design?: DesignChange[];
  /** Nothing in it that can be shown, so it is counted with the other files. */
  skip?: boolean;
  error?: string;
};

async function version(path: string, ref: string, mayBeMissing: boolean) {
  try {
    const f = await get<{ content: string }>(`file?path=${encodeURIComponent(path)}&ref=${encodeURIComponent(ref)}`);
    return f.content;
  } catch (e) {
    if (mayBeMissing && e instanceof ApiError && e.status === 404) return '';
    throw e;
  }
}

async function compare(id: string, { path, status }: Commit['files'][number]): Promise<PageChange> {
  const result: PageChange = { path, words: [], layout: 0, more: 0 };
  try {
    const [before, after] = await Promise.all([
      version(path, id + '^', status !== 'removed'),
      version(path, id, status === 'removed'),
    ]);
    if (isStylesheet(path)) {
      // A stylesheet: show the design values that changed, by name. Anything else in it is code.
      const design = designChanges(path, before, after);
      if (design) result.design = design;
      else result.skip = true;
      return result;
    }
    for (const change of changesBetween(before, after)) {
      if (!/\.html?$/i.test(path)) {
        // A code file: show the wording that changed, never the code around it.
        if (result.words.length < 30) result.words.push(codeWords(change.before, change.after));
        else result.more++;
        continue;
      }
      const was = plainText(change.before);
      const now = plainText(change.after);
      if (was === now) result.layout++;
      else if (result.words.length < 30) result.words.push(changedWords(was, now));
      else result.more++;
    }
  } catch (e) {
    result.error = (e as Error).message;
  }
  return result;
}

function HistoryRow({ entry, name, cache, onUndo, disabled }: {
  entry: Commit;
  name: (path: string) => string;
  cache: Map<string, PageChange[]>;
  onUndo: () => void;
  disabled: boolean;
}) {
  const { id, viaEditor, message, files, date } = entry;
  const author = entry.author || entry.email;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [details, setDetails] = useState<PageChange[] | undefined>(cache.get(id));
  const code = useStore((s) => s.boot?.mode === 'source');

  async function expand() {
    setOpen(true);
    if (cache.has(id)) return;
    setBusy(true);
    try {
      const pages = files.filter((f) => (code ? isWordingFile(f.path) : /\.html?$/i.test(f.path)) || (isStylesheet(f.path) && f.status === 'modified'));
      const results: PageChange[] = [];
      // Keep the number of simultaneous reads small on site-wide changes.
      for (let i = 0; i < pages.length; i += 3) {
        results.push(...await Promise.all(pages.slice(i, i + 3).map((f) => compare(id, f))));
      }
      const failed = results.find((r) => r.error);
      const shown = results.filter((r) => !r.skip || r.error);
      if (failed) toast(failed.error!, 'error');
      else cache.set(id, shown);
      setDetails(shown);
    } finally {
      setBusy(false);
    }
  }

  const otherFiles = files.length - (details?.length || 0);
  return (
    <article class="item" style="align-items:flex-start;overflow-wrap:anywhere">
      <div class={viaEditor ? 'avatar' : 'avatar code'}>{viaEditor ? initials(author) : <Icon name="code" />}</div>
      <div class="col grow">
        <div class="row wrap between">
          <div class="grow" style="flex-basis:270px">
            <b>{message || 'Updated the site'}</b>
            <p class="small muted">{viaEditor ? 'by' : 'Code change by'} {author} at {clock(date)}</p>
          </div>
          <div class="row wrap" style="gap:6px">
            <Btn busy={busy} aria-expanded={open} onClick={() => open ? setOpen(false) : expand()}>{open ? 'Hide changes' : 'See what changed'}</Btn>
            <Btn icon="undo" disabled={disabled} onClick={onUndo}>Undo</Btn>
          </div>
        </div>
        {!!files.length && <div class="row wrap" style="gap:6px">
          {files.slice(0, 4).map((f) => (
            <span key={f.path} class={f.status === 'added' ? 'pill ok' : f.status === 'removed' ? 'pill bad' : 'pill'} style="max-width:100%">
              <span class="clip">{f.status === 'added' ? 'Added ' : f.status === 'removed' ? 'Removed ' : ''}{name(f.path)}</span>
            </span>
          ))}
          {files.length > 4 && <span class="small muted">and {files.length - 4} more</span>}
        </div>}
        {open && (busy ? <div style="text-align:center"><span class="spin" /></div> : details && <>
          {details.map((page) => (
            <section key={page.path} class="col">
              <h3>{name(page.path)}</h3>
              {page.error && <p class="error-text">{page.error}</p>}
              {page.design?.map((x) => (
                <div class="change" key={x.start}><div class="body design-change">
                  <b>{x.name}</b>
                  <span class="was">{x.wasColor ? <i class="sw" style={`background:${x.wasColor}`} /> : null}{x.was}</span>
                  <span class="now">{x.nowColor ? <i class="sw" style={`background:${x.nowColor}`} /> : null}{x.now}</span>
                </div></div>
              ))}
              {page.words.map(({ was, now }, i) => (
                <div class="change" key={i}><div class="body">
                  {was && <div class="was">{was}</div>}
                  {now && <div class="now">{now}</div>}
                </div></div>
              ))}
              {page.more > 0 && <p class="small muted">and {page.more} more</p>}
              {page.layout > 0 && <p class="small muted">{page.layout} layout or code change{page.layout === 1 ? '' : 's'}</p>}
            </section>
          ))}
          {details.some((p) => p.error) && <Btn onClick={() => { pressedHistory(); void expand(); }}>Try again</Btn>}
          {otherFiles > 0 && <p class="small muted">{otherFiles} {otherFiles === 1 ? 'other file changed' : 'other files changed'}.</p>}
          {!files.length && <p class="small muted">There are no page changes to show.</p>}
        </>)}
      </div>
    </article>
  );
}

export function HistoryScreen() {
  const site = useStore((s) => s.site);
  const code = useStore((s) => s.boot?.mode === 'source');
  const names = useMemo(() => new Map(site?.pages.map((p) => [p.path, pageName(p)])), [site]);
  const cache = useRef(new Map<string, PageChange[]>());
  const [entries, setEntries] = useState<Commit[]>([]);
  const [filter, setFilter] = useState('All changes');
  const [loading, setLoading] = useState(true);
  const [more, setMore] = useState(false);
  const [failed, setFailed] = useState(false);
  const [undo, setUndo] = useState<Commit | null>(null);

  async function load(skip: number) {
    setLoading(true);
    setFailed(false);
    try {
      const { commits } = await get<{ commits: Commit[] }>(`history?limit=${batchSize}&skip=${skip}`);
      setEntries((prev) => skip ? [...prev, ...commits] : commits);
      setMore(commits.length === batchSize);
    } catch (e) {
      setFailed(true);
      toast((e as Error).message, 'error');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(0); }, []);

  async function revert(entry: Commit) {
    // A failure is thrown on, so the question stays open and says why.
    const r = await post<Committed>('revert', { id: entry.id });
    setFilter('All changes');
    setEntries([]);
    setMore(false);
    const [, site] = await Promise.all([load(0), loadSite(true)]);
    afterCommit(r, words('undone'));
    if (!site) toast('Couldn’t refresh the pages. Reload to see the latest version.', 'error');
  }

  const days = new Map<string, Commit[]>();
  for (const c of entries) {
    if (filter !== 'All changes' && c.viaEditor !== (filter === 'From the admin')) continue;
    const date = new Date(c.date);
    const day = dayLabel(c.date) + (date.getFullYear() === new Date().getFullYear() ? '' : `, ${date.getFullYear()}`);
    if (!days.has(day)) days.set(day, []);
    days.get(day)!.push(c);
  }

  return (
    <>
      <div class="page-head">
        <div><h1>History</h1><p>Changes appear newest first. Check what changed before you choose Undo.</p></div>
        <div class="row wrap" style="gap:6px">
          {['All changes', 'From the admin', 'From code'].map((f) => (
            <Btn key={f} style="padding:0 9px" aria-pressed={filter === f} kind={filter === f ? 'primary' : ''} onClick={() => setFilter(f)}>{f}</Btn>
          ))}
        </div>
      </div>
      {Array.from(days, ([day, group]) => (
        <section class="col" key={day}>
          <h2 class="group-title">{day}</h2>
          <div class="card list">
            {group.map((c) => (
              <HistoryRow key={c.id} entry={c} cache={cache.current} disabled={loading}
                name={(path) => names.get(path) || (isStylesheet(path) ? 'Design' : code && isWordingFile(path) && !/\.html?$/i.test(path) ? fileLabel(path) : path.split('/').pop()!)} onUndo={() => setUndo(c)} />
            ))}
          </div>
        </section>
      ))}
      {!days.size && (loading ? <div class="empty"><span class="spin" /></div> : <div class="card empty">
        {failed ? <>
          <h2>Couldn’t load history</h2><p>Try loading your changes again.</p>
          <Btn onClick={() => { pressedHistory(); void load(entries.length); }}>Try again</Btn>
        </> : entries.length ? <>
          <h2>No matching changes</h2><p>Try another filter{more ? ' or look through older changes' : ''}.</p>
          <Btn onClick={() => setFilter('All changes')}>Show all changes</Btn>
        </> : <>
          <h2>No changes yet</h2><p>Published changes will appear here.</p>
          <Btn onClick={() => go('/pages')}>Go to pages</Btn>
        </>}
      </div>)}
      {more && (!failed || days.size > 0) && <div style="text-align:center">
        <Btn busy={loading} onClick={() => load(entries.length)}>Show older changes</Btn>
      </div>}
      {undo && <Confirm title="Undo this change?" yes="Undo" danger onClose={() => setUndo(null)} onYes={() => revert(undo)}
        body={<div class="col" style="overflow-wrap:anywhere">
          <b>{undo.message}</b>
          <p>{words('undo')} Files it added will be removed and files it deleted will be restored. Your unpublished changes will stay as they are.</p>
        </div>} />}
    </>
  );
}
