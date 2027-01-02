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
import { DesignSession } from '../design-session.ts';
import { followKeyboard } from '../keyboard.ts';
import { DesignStrip } from '../design-strip.tsx';
import { isStylesheet } from '../../engine/theme.ts';
import type { PartStep } from '../editor/parts.ts';
import type { Block, BlockOp } from '../../engine/blocks.ts';
import { post, syncing, syncOnPress } from '../api.ts';
import type { SourceEntry } from '../../engine/live-types.ts';
import type { TemplateWords } from '../../engine/template-words.ts';
import type { ImpactMap } from '../../engine/impact.ts';
import { otherFiles, otherPages, pageFiles, scopeFor, shownScope } from '../../engine/impact-scope.ts';
import { postPages, postsFor, type KnownRoute } from '../../engine/posts.ts';
import { ScopeNotice } from '../shared-content.tsx';
import { publicAddress, resolveAsset, routeTitle, seoAllowed, whereLabel } from '../lib.ts';
import { say } from '../errors.ts';
import { aliasFor, editedText, editsIn, flushEdits, forgetPositions, hasStale, holdWording, isLocked, oneAtATime, putStaleBack, renamed, restoreDraft, setEdit, setLiveHandlers, settleShape, stuckTrouble, syncDrafts } from '../live-store.ts';
import { LostNotice } from '../lost-words.tsx';
import { MediaPicker, stageOver } from '../media-lib.tsx';
import { flushDrafts, getState, loadSite, setState, toast, unsavedWork, unstageFile, useStore, type Draft, type NewPage } from '../store.ts';
import { Btn, Field, NotKept, Trouble, go } from '../ui.tsx';
import { words } from '../wording.ts';
import { unseenWords, type PageReport } from '../../engine/why.ts';
import { sayWhy } from '../../engine/why-words.ts';
import { plainNumber } from '../../engine/plain-number.ts';
import { FixedPanel, NextSteps, PageNotice, type Known } from '../why-notes.tsx';

type Device = 'desktop' | 'tablet' | 'phone';
const WIDTHS: Record<Device, string> = { desktop: '100%', tablet: '820px', phone: '390px' };

const trimmed = (t: string) => t.trim();
/** Keep the spaces the code had around a piece of text, so the words next to it do not run together. */
function withSpaces(original: string, text: string): string {
  return /^\s*/.exec(original)![0] + text.trim() + /\s*$/.exec(original)![0];
}

/** Says which template holds the words that were clicked. */
function TemplateNote({ from: { file, placed, header } }: { from: TemplateWords }) {
  const kind = !file || /\.(?:njk|liquid|html?|md)$/i.test(file) ? 'words in Nunjucks or Liquid templates' : 'words in this kind of template';
  if (file && header) {
    return (
      <p class="small muted" style="overflow-wrap:anywhere">
        These words are in the settings at the top of <b>{file}</b>. Pagemancer can't change those yet. Ask your developer, or send a request with <b>Ask for a change</b>.
      </p>
    );
  }
  return (
    <p class="small muted" style="overflow-wrap:anywhere">
      {file ? placed ? <>These words are put on the page by <b>{file}</b>. </> : <>These words are in <b>{file}</b>. </>
        : 'These words come from one of the site\'s templates, or are added as the page loads. '}
      Pagemancer can't change {kind} yet. Ask your developer, or send a request with <b>Ask for a change</b>.
    </p>
  );
}

export function LiveScreen({ url, publishing, onPublish }: { url: string; publishing: boolean; onPublish: () => void }) {
  const boot = useStore((s) => s.boot)!;
  const site = useStore((s) => s.site);
  const findingPages = useStore((s) => s.findingPages);
  const opened = useStore((s) => s.opened);
  const drafts = useStore((s) => s.drafts);
  const staged = useStore((s) => s.staged);
  // Counts wording that has not reached its draft yet, so a first change that could not be saved still leads to Publish.
  const pending = useStore((s) => unsavedWork(s));
  const unsaved = useStore((s) => s.live);
  const frame = useRef<HTMLIFrameElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  useEffect(() => (stage.current ? followKeyboard(stage.current) : undefined), []);
  const live = useRef<LiveEditor | null>(null);
  const entries = useRef<SourceEntry[]>([]);
  const impact = useRef<ImpactMap | undefined>(undefined);
  const keys = useRef(new Map<string, number>());
  const undo = useRef<({ key: string; prev: string } | { file: string; draft: Draft | undefined })[]>([]);
  /** Entries as the site has them, and the same list with unpublished part changes laid over it. */
  const published = useRef<SourceEntry[]>([]);
  const shaped = useRef(new Map<string, SourceEntry[]>());
  const beforeParts = useRef<SourceEntry[]>([]);
  const places = useRef<{ now: number[]; before: number[]; byFile: Map<string, number[]> }>({ now: [], before: [], byFile: new Map() });
  /** The unpublished page being edited, shown on top of the page it was copied from. */
  const standing = useRef<(NewPage & { path: string }) | null>(null);
  const [parts, setParts] = useState<{ list: Block[]; at: number } | null>(null);
  const [partBusy, setPartBusy] = useState(false);
  /** The file whose part is being moved, copied or removed right now. It takes no wording until that is done. */
  const moving = useRef('');
  const WAIT_FOR_PART = 'This part of the page is being changed. Wait a moment, then try again.';
  const partAsk = useRef(0);
  const skipCache = useRef<{ graph: ImpactMap | undefined; url: string; routes: unknown; exclude: Set<string> } | null>(null);
  const session = useRef<{ key: string; start: string } | null>(null);
  const beforePick = useRef<Set<string>>(new Set());
  const lastStale = useRef(0);
  const [cur, setCur] = useState(url);
  const [ready, setReady] = useState(false);
  /** The next page waits for the site's files to be brought up to date. What the frame holds until then is not the page that was asked for. */
  const waiting = useRef(false);
  const [indexed, setIndexed] = useState(false);
  const indexedOnce = useRef(false);
  const [loadFailed, setLoadFailed] = useState(false);
  /** A page name or summary that was emptied: 'blank' while it is empty, 'back' once the old words returned. */
  const [metaNote, setMetaNote] = useState<Record<string, 'blank' | 'back' | undefined>>({});
  const [outside, setOutside] = useState(false);
  const [mode, setMode] = useState<'edit' | 'browse' | 'design'>('edit');
  /** Colors, fonts, sizes and timings being tried on the page, and the page's own motion. */
  const design = useRef<DesignSession | null>(null);
  const [still, setStill] = useState(false);
  /** Only an owner can publish a change to the design, so only an owner is shown the dials. */
  const canDesign = boot.user?.role === 'owner';
  const [device, setDevice] = useState<Device>('desktop');
  const [pick, setPick] = useState<Picked | null>(null);
  /** Where words that can't be changed here come from. undefined while that is being looked up, null on a site without templates. */
  const [origin, setOrigin] = useState<TemplateWords | null | undefined>(null);
  const templates = useRef(false);
  /** Why words on this page can't be changed, by what they say. */
  const [known, setKnown] = useState<Known | null>(null);
  const knownRef = useRef<Known | null>(null);
  knownRef.current = known;
  const [looking, setLooking] = useState('');
  const asked = useRef({ url: '', key: '', times: 0, at: 0, timer: 0 });
  /** Pages whose notice was closed. */
  const [quiet, setQuiet] = useState<string[]>([]);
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
  const discards = useStore((s) => s.discards);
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
  /** Every address known to be a page, with the posts that were opened by address. */
  const addresses = useMemo((): KnownRoute[] => [...routes, ...opened], [site?.routes, opened]);
  const addressesRef = useRef(addresses);
  addressesRef.current = addresses;
  const pathOf = (u: string) => u.split(/[?#]/)[0].replace(/\/+$/, '') || '/';

  const keyOf = (e: SourceEntry) => `${e.file}\n${e.start}`;
  const entryAt = (i: number | null | undefined) => (i === null || i === undefined ? null : entries.current[i] || null);
  const textAt = (file: string, start: number) => entryAt(keys.current.get(`${file}\n${start}`))?.text;

  /** Lay unpublished part changes, and the page being made, over what the site has. */
  function layer(): void {
    const drafts = getState().drafts;
    const page = standing.current;
    const hidden = new Set(page ? Object.keys(page.stands) : []);
    const build = (pick: (path: string, d: Draft) => SourceEntry[] | undefined) => {
      const over = new Map<string, SourceEntry[]>();
      for (const d of Object.values(drafts)) {
        if (d.page && d.path !== page?.path) continue;
        const list = pick(d.path, d);
        if (list) over.set(d.path, list);
      }
      return [...published.current.filter((e) => !hidden.has(e.file) && !over.has(e.file)), ...[...over.values()].flat()];
    };
    entries.current = build((path, d) => (d.shape !== undefined ? shaped.current.get(path) : undefined));
    beforeParts.current = build((path, d) => (d.page ? shaped.current.get(path + '\nplain') : undefined));
    const count = (list: SourceEntry[]) => {
      const seen = new Map<string, number>();
      return list.map((e) => {
        const n = seen.get(e.file) ?? 0;
        seen.set(e.file, n + 1);
        return n;
      });
    };
    const byFile = new Map<string, number[]>();
    entries.current.forEach((e, i) => (byFile.has(e.file) ? byFile.get(e.file)!.push(i) : byFile.set(e.file, [i])));
    places.current = { now: count(entries.current), before: count(beforeParts.current), byFile };
    keys.current = new Map(entries.current.map((e, i) => [keyOf(e), i]));
  }

  const entriesOf = (path: string, content: string) =>
    post<{ entries: SourceEntry[] }>('source/entries', { path, changed: { [path]: content } }).then((r) => r.entries);

  /** Read the entries of every file whose parts have changed. */
  async function loadShapes(): Promise<void> {
    const next = new Map<string, SourceEntry[]>();
    await Promise.all(Object.values(getState().drafts).filter((d) => d.shape !== undefined).map(async (d) => {
      next.set(d.path, await entriesOf(d.path, d.shape!));
      if (d.page) next.set(d.path + '\nplain', d.page.plain === d.shape ? next.get(d.path)! : await entriesOf(d.path, d.page.plain));
    }));
    shaped.current = next;
  }

  const steps = (): PartStep[] => Object.values(getState().drafts)
    .filter((d) => d.steps?.length && (!d.page || d.path === standing.current?.path))
    .flatMap((d) => d.steps!)
    .sort((a, b) => a.when - b.when);

  function standFor(to: string): NewPage | null {
    const url = to.split(/[?#]/)[0].replace(/\/+$/, '') || '/';
    const d = Object.values(getState().drafts).find((x) => x.page?.to === url);
    standing.current = d ? { ...d.page!, path: d.path } : null;
    return standing.current;
  }

  /** Read the code the page is made from. 'overtaken' means a newer reading started meanwhile and this one was dropped. */
  async function loadIndex(refresh = false): Promise<'read' | 'overtaken' | 'failed'> {
    const request = ++indexRequest.current;
    try {
      const r = await readIndex(getState().site?.head, refresh);
      if (indexRequest.current !== request) return 'overtaken';
      loadedHead.current = r.head;
      componentFiles.current = new Set(r.components?.map(spec => spec.file));
      components.current = bindComponents(r.components ?? [], r.entries);
      impact.current = r.impact;
      templates.current = !!r.templates;
      published.current = r.entries;
      await loadShapes();
      if (indexRequest.current !== request) return 'overtaken';
      layer();
      live.current?.unpin();
      forgetPositions(componentFiles.current);
      const stuck = await syncDrafts(textAt, true);
      if (stuck.length) toast('A code change touched the same spot as one of your unpublished edits. You will be asked which to keep when you publish.', 'info');
      indexedOnce.current = true;
      setLoadFailed(false);
      setIndexed(true);
      live.current?.scan();
      return indexRequest.current === request ? 'read' : 'overtaken';
    } catch (e) {
      if (indexRequest.current !== request) return 'overtaken';
      // The first read failing leaves nothing to edit, so the page says so instead of spinning for ever.
      if (!indexedOnce.current) setLoadFailed(true);
      else toast(say(e), 'error');
      return 'failed';
    }
  }

  /** Find out why the words on this page that can't be changed can't be. Said before anybody runs into it. */
  function lookInto(now = false): void {
    const a = asked.current;
    clearTimeout(a.timer);
    const wait = now ? 0 : Math.max(700, a.at + 5000 - Date.now());
    a.timer = window.setTimeout(async () => {
      const ed = live.current;
      if (!ed || !indexedOnce.current || waiting.current) return;
      const url = standing.current?.from ?? pathOf(curRef.current);
      if (a.url !== url) Object.assign(a, { url, key: '', times: 0 });
      const texts = [...new Set(ed.fixed().map((t) => t.replace(/\s+/g, ' ')))].filter(Boolean).slice(0, 300);
      const status = ed.status();
      const key = [status, loadedHead.current, ...texts].join('\n');
      const gone = status === 404 || status === 410;
      // A page that writes its words letter by letter is a new page every moment. It is asked about a few times, not for ever.
      if (key === a.key || (a.times >= 6 && !now)) return;
      a.key = key;
      if (!texts.length && !gone) return setKnown(null);
      a.times++;
      a.at = Date.now();
      try {
        const own = pageFiles(impact.current, routesRef.current, url)?.own;
        const r = await post<PageReport>('source/why', { texts, url, status, ...ed.stats(true), ...(own && unseenWords(entries.current, own, ed.used())) });
        if (a.key !== key || live.current !== ed) return;
        setKnown({ ...r, url, words: new Map(texts.flatMap((t, i) => (r.reasons[i] ? [[t, r.reasons[i]] as const] : []))) });
      } catch {
        // The page can be worked on without this. The next reading of it asks again.
        if (a.key === key) a.key = '';
      }
    }, wait);
  }

  /** Words that were clicked before the page as a whole was looked into are looked into by themselves. */
  async function lookAt(text: string): Promise<void> {
    const ed = live.current;
    const words = text.replace(/\s+/g, ' ').trim();
    const url = standing.current?.from ?? pathOf(curRef.current);
    if (!ed || !words || (knownRef.current?.url === url && knownRef.current.words.has(words))) return;
    setLooking(words);
    try {
      const r = await post<PageReport>('source/why', { texts: [words], url, status: ed.status(), ...ed.stats(true) });
      if (live.current === ed && r.reasons[0]) setKnown((k) => {
        const same = k?.url === url ? k : null;
        return same?.words.has(words) ? same : { reasons: [], page: same?.page ?? null, services: r.services, url, words: new Map([...(same?.words ?? []), [words, r.reasons[0]]]) };
      });
    } catch {
      // The general answer is shown.
    }
    setLooking((w) => (w === words ? '' : w));
  }

  function endSession(): void {
    const s = session.current;
    session.current = null;
    if (!s) return;
    const e = entryAt(keys.current.get(s.key));
    if (!e) return;
    if (editedText(e) === undefined && s.start === e.text) return;
    const now = editedText(e) ?? e.text;
    if (now !== s.start) undo.current.push({ key: s.key, prev: s.start });
    // No reason to wait once the box is closed.
    flushEdits();
  }

  useEffect(() => {
    const f = frame.current!;
    const looks = new DesignSession();
    design.current = looks;
    if (canDesign) void looks.load();
    const onPick = (p: Picked | null, asked = false): void => {
      endSession();
      partAsk.current++;
      setParts(null);
      ed.outline([]);
      if (p) setPanel('');
      setPick(p);
      setDialog('');
      setOrigin(null);
      const url = pathOf(curRef.current);
      const e = p && p.piece ? entryAt(p.piece.entry) : null;
      const homes = e && !e.header && !standing.current ? postPages(impact.current, addressesRef.current).of.get(e.file) : undefined;
      const away = !!homes && !homes.includes(url);
      if (p?.kind === 'text' && p.piece && p.piece.entry === null && !p.piece.candidates.length) void lookAt(p.piece.original);
      const words = templates.current && p?.kind === 'text' ? p.piece : null;
      // The heading of another page, matched by a link to it. The link may get its words from somewhere else.
      const elsewhere = away && !!words && !asked;
      if (words && (elsewhere || (words.entry === null && !words.candidates.length))) {
        if (elsewhere) setPick({ ...p!, piece: { ...words, entry: null, candidates: [] } });
        setOrigin(undefined);
        const done = (found: TemplateWords) => {
          if (ed.current() !== p) return;
          if (elsewhere && (!found.file || found.placed)) return onPick(p, true);
          setOrigin(found);
        };
        post<TemplateWords>('source/words', { text: words.original, attr: words.attr, url: standing.current?.from ?? url, around: ed.around(words) }).then(done, () => done({}));
        if (elsewhere) return setValue('');
      }
      if (e && away) setState({ opened: [...getState().opened, { url, file: e.file, shows: true }] });
      if (e && p!.kind === 'text') {
        session.current = { key: keyOf(e), start: editedText(e) ?? e.text };
        setValue(trimmed(editedText(e) ?? e.text));
      } else setValue('');
    };
    const ed: LiveEditor = new LiveEditor(f, {
      entries: () => entries.current,
      editedText: (i) => {
        const e = entries.current[i];
        return e ? editedText(e) : undefined;
      },
      alias: aliasFor,
      renamed,
      excludeFiles: () => {
        const page = standing.current;
        const url = page?.to || f.contentWindow?.location.pathname || curRef.current;
        const was = skipCache.current;
        if (was?.graph !== impact.current || was?.url !== url || was?.routes !== routesRef.current) {
          const exclude = otherPages(impact.current, url);
          for (const path of otherFiles(impact.current, routesRef.current, page?.from ?? url)) exclude.add(path);
          skipCache.current = { graph: impact.current, url, routes: routesRef.current, exclude };
        }
        const exclude = new Set(skipCache.current!.exclude);
        for (const path of componentFiles.current) exclude.add(path);
        return exclude;
      },
      wordsOnly: () => boot.user?.role !== 'owner',
      preferFiles: () => {
        if (standing.current) return [standing.current.path];
        const path = curRef.current.split(/[?#]/)[0].replace(/\/+$/, '') || '/';
        return routesRef.current.filter((r) => r.url === path && r.file).map((r) => r.file);
      },
      posts: () => postsFor(impact.current, addressesRef.current, pathOf(curRef.current), standing.current?.path),
      pictureFor: (src) => {
        const p = resolveAsset(src, mediaRef.current);
        const st = p ? getState().staged[p] : undefined;
        return st ? st.url : undefined;
      },
      hasComponent: id => components.current.has(id) && components.current.get(id)?.fields[0].type !== 'order',
      openComponent: id => setPanel('component:' + id),
      onComponentReady: () => preview(true),
      steps,
      entriesBefore: () => beforeParts.current,
      place: (i, before) => {
        const e = (before ? beforeParts : entries).current[i];
        return e ? { file: e.file, ord: places.current[before ? 'before' : 'now'][i] } : null;
      },
      entryFor: (file, ord) => places.current.byFile.get(file)?.[ord],
      frameFor: (to) => {
        const was = standing.current;
        const page = standFor(to);
        if (was || page) layer();
        return page ? page.from : to;
      },
      before: () => {
        const sync = syncing();
        waiting.current = !!sync;
        return sync && sync.then(() => {
          waiting.current = false;
        });
      },
      onPick: (p) => onPick(p),
      onDocument: (doc) => looks.attach(doc),
      onTap: (el) => ed.mark(el, looks.tap(el).label),
      onLocation: (u) => {
        looks.moved();
        const page = standing.current;
        if (page && (u.split(/[?#]/)[0].replace(/\/+$/, '') || '/') === page.from) u = page.to;
        else if (page) {
          standing.current = null;
          layer();
        }
        setCur(u);
        setPanel('');
        setActive([]);
        setLayouts([]);
        setOutside(false);
        setKnown(null);
        history.replaceState(null, '', `#/live/${encodeURIComponent(u)}`);
      },
      onScan: () => {
        const roots = f.contentDocument?.querySelectorAll<HTMLElement>('[data-pagemancer-component]') ?? [];
        const groups = f.contentDocument?.querySelectorAll<HTMLElement>('[data-pagemancer-layout]') ?? [];
        setLayouts([...new Set(Array.from(groups, node => node.dataset.pagemancerLayout!).filter(id => components.current.get(id)?.fields[0].type === 'order'))]);
        setActive([...new Set(Array.from(roots, root => root.dataset.pagemancerComponent!).filter(id => components.current.has(id) && components.current.get(id)?.fields[0].type !== 'order'))]);
        preview();
        looks.noticed();
        lookInto();
        if (!waiting.current) setReady(true);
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
      if (waiting.current) return;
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
    // The code moved under an edit. Read it again and put the edit back where its words are now.
    // Until that has worked the edit stays kept, also when this screen is closed first: the next time it opens it goes on.
    let retry: number | undefined;
    const putBack = async () => {
      await loadSite(true);
      let how: 'read' | 'overtaken' | 'failed' = 'overtaken';
      // The new version of the site starts a reading of its own, which can overtake this one. A few times, not for ever.
      for (let reads = 0; reads < 4 && how === 'overtaken' && live.current === ed; reads++) how = await loadIndex(true);
      if (live.current !== ed || !hasStale()) return;
      if (how !== 'read') {
        clearTimeout(retry);
        retry = window.setTimeout(() => live.current === ed && hasStale() && recover(), 10_000);
        return;
      }
      const again = Date.now() - lastStale.current < 15000;
      lastStale.current = Date.now();
      // What could not be put back is shown by the notice that stays, with the words in it.
      if (!putStaleBack(entries.current, again)) toast('The site\'s code changed a moment ago. Your changes were kept.', 'info');
      ed.reload();
    };
    // One at a time: two files that meet a code change together are put back by the same reading.
    const recover = oneAtATime(putBack);
    setLiveHandlers(
      recover,
      // Said once. After that the chip in the bar, or the note beside the change, is what stays, so nothing is left
      // on screen once the change is saved or thrown away.
      (m, _file, state) => toast(m, state === 'stuck' ? 'error' : 'info', undefined, false),
    );
    ed.open(url);
    // A change can have met a code change while no page was open to put it back on. It was kept, and this is where it goes back.
    // The code is read after the same wait as the page, never from what was read before the press.
    void loadIndex(waiting.current).then(() => {
      if (live.current === ed && hasStale()) recover();
    });
    return () => {
      endSession();
      document.removeEventListener('visibilitychange', onHide);
      f.removeEventListener('load', onLoad);
      indexRequest.current++;
      ed.destroy();
      live.current = null;
      void looks.flush();
      looks.destroy();
      design.current = null;
    };
  }, []);

  // Knowing which file makes which page settles words that appear on several of them.
  useEffect(() => {
    if (indexed) live.current?.scan();
  }, [site?.routes]);

  // A post no list of pages names is a page all the same. The review has to know that too.
  useEffect(() => {
    const url = pathOf(cur);
    if (!indexed || standing.current || addresses.some((r) => r.url === url && !r.shows) || !postsFor(impact.current, addresses, url).own) return;
    setState({ opened: [...getState().opened, { url, file: '' }] });
  }, [indexed, cur, addresses]);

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
    // A publish or a code change can move or change the site's design values too.
    if (canDesign) void design.current?.load();
  }, [head]);

  // Design values waiting to be published stay on the page, whoever changed the waiting work and wherever.
  useEffect(() => {
    design.current?.sync();
  }, [drafts, discards]);

  // Drafts changed somewhere else (published, discarded, combined with a code change): follow them.
  useEffect(() => {
    if (!indexed) return;
    if (standing.current && !drafts[standing.current.path]) {
      // Let the owner read how it went first.
      if (publishing) return;
      // Published or thrown away. The frame still holds the page it was copied from, and the site may need minutes to build the new one.
      standing.current = null;
      return go('/pages');
    }
    let gone = false;
    syncDrafts(textAt).then(() => !gone && live.current?.scan());
    return () => {
      gone = true;
    };
  }, [drafts, publishing]);
  useEffect(() => {
    if (indexed) live.current?.scan();
  }, [staged]);

  // Work that was thrown away is taken off the page by loading it fresh.
  const firstDiscard = useRef(true);
  useEffect(() => {
    if (firstDiscard.current) {
      firstDiscard.current = false;
      return;
    }
    undo.current = [];
    close();
    void loadIndex().then(() => (standing.current && !getState().drafts[standing.current.path] ? go('/pages') : live.current?.reload()));
  }, [discards]);

  useEffect(() => {
    live.current?.setMode(mode === 'browse' ? 'browse' : 'edit');
    live.current?.setDesign(mode === 'design');
    design.current?.setOpen(mode === 'design');
  }, [mode]);

  // Another width shows other parts of the page, so the dials are worked out again.
  const firstDevice = useRef(true);
  useEffect(() => {
    if (firstDevice.current) firstDevice.current = false;
    else design.current?.moved();
  }, [device]);

  function holdStill(on: boolean): void {
    setStill(on);
    if (on) design.current?.motion.hold();
    else design.current?.motion.release();
    live.current?.setStill(on);
  }

  const piece: Piece | null = pick ? pick.piece : null;
  const entry = piece ? entryAt(piece.entry) : null;
  const ed = () => live.current!;

  function type(v: string): void {
    setValue(v);
    if (!entry || piece!.entry === null) return;
    // Empty text would leave a hole in the page, so the saved words stay until something is typed.
    const next = entry.kind === 'number' ? plainNumber(v) ?? entry.text : v.trim() ? withSpaces(entry.text, v) : entry.text;
    if (!setEdit(entry, next)) {
      toast(moving.current === entry.file ? WAIT_FOR_PART : 'This part of the site has a change waiting that has to be published first.', 'info');
      return;
    }
    ed().show(piece!.entry, next);
    bump();
  }

  function setOther(p: Piece | null, v: string): void {
    const e = p ? entryAt(p.entry) : null;
    if (!e || p!.entry === null) return;
    if (!setEdit(e, v)) {
      toast(moving.current === e.file ? WAIT_FOR_PART : 'This part of the site has a change waiting that has to be published first.', 'info');
      return;
    }
    ed().show(p!.entry, v);
    bump();
  }

  function takeBack(): void {
    // Undo waits for a part that is being changed: what it would take back is about to be replaced.
    if (moving.current) return;
    endSession();
    const last = undo.current.pop();
    if (!last) return;
    if ('file' in last) {
      close();
      restoreDraft(last.file, last.draft);
      void loadIndex().then(() => live.current?.reload());
      bump();
      return;
    }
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
    if (!setEdit(e, next)) {
      toast(moving.current === e.file ? WAIT_FOR_PART : 'Publish the change waiting on this section first, then edit it.', 'info');
      return;
    }
    preview();
    bump();
  }

  function close(): void {
    ed().pick(null);
  }

  const mayMove = !!boot.parts && (boot.user?.role === 'owner' || boot.editor.structure);

  /** Unpublished versions of the code files, so the server answers about what is on the screen. */
  const unpublished = () => Object.fromEntries(Object.values(getState().drafts).filter((d) => !/\.html?$/i.test(d.path) && !isStylesheet(d.path)).map((d) => [d.path, d.content]));

  /** Find what can be copied, moved or removed around the thing that was clicked. */
  async function findParts(p: Picked, entry: number): Promise<void> {
    const ask = ++partAsk.current;
    const el = p.image ?? (p.piece!.node.nodeType === 3 ? p.piece!.node.parentElement! : (p.piece!.node as Element));
    try {
      await flushEdits();
      const changed = unpublished();
      const prefer = standing.current ? [standing.current.path] : routesRef.current.filter((r) => r.url === (curRef.current.split(/[?#]/)[0].replace(/\/+$/, '') || '/') && r.file).map((r) => r.file);
      const around = async (i: number) => {
        const at = entries.current[i];
        if (!at || isLocked(at.file)) return [];
        const r = await post<{ blocks: Block[] }>('source/blocks', { path: at.file, entry: places.current.now[i], changed, prefer });
        return r.blocks.filter((b) => !isLocked(b.file));
      };
      const list = await around(entry);
      if (partAsk.current !== ask) return;
      // Show what is known already. The larger parts around it join the list as they are found.
      const show = () => {
        setParts((was) => ({ list: [...list], at: was?.at ?? 0 }));
      };
      if (list.length) {
        show();
        ed().outline(ed().partRoots(list[0].file, list[0]));
      }
      let skip = list.length ? ed().partRoots(list[list.length - 1].file, list[list.length - 1]) : [];
      for (const o of ed().outer(el, skip.length ? skip : [el])) {
        for (const b of await around(o.entry)) {
          if (partAsk.current !== ask) return;
          if (list.some((x) => x.file === b.file && x.start === b.start)) continue;
          const roots = ed().partRoots(b.file, b);
          if (roots.some((r) => r.contains(el)) && !skip.some((s) => roots.some((r) => s !== r && s.contains(r)))) {
            list.push(b);
            skip = roots;
            show();
            if (list.length === 1) ed().outline(roots);
          }
        }
      }
    } catch {
      /* the words can still be changed */
    }
  }

  useEffect(() => {
    if (!pick || !mayMove || mode !== 'edit') return;
    const entry = pick.piece?.entry ?? (pick.image ? ed().attrPiece(pick.image, 'src')?.entry : null);
    if (entry !== null && entry !== undefined) void findParts(pick, entry);
  }, [pick]);

  function choosePart(at: number): void {
    if (!parts) return;
    const b = parts.list[at];
    setParts({ ...parts, at });
    ed().outline(ed().partRoots(b.file, b));
  }

  async function changePart(op: BlockOp): Promise<void> {
    const b = parts?.list[parts.at];
    if (!b || partBusy) return;
    setPartBusy(true);
    // From here until the site has answered, the file takes no wording: it would be worked out from
    // the file as it was before the part changed, and lost or written back over the change.
    const release = holdWording(b.file);
    moving.current = b.file;
    try {
      endSession();
      // Moving parts rewrites the file from its saved draft, so wording that is not saved yet would be lost.
      const saved = await flushEdits();
      if (saved.stuck.includes(b.file)) {
        toast(say(stuckTrouble(b.file)), 'error');
        return;
      }
      if (saved.waiting.includes(b.file)) {
        toast('Some changes are not saved yet. Check your connection, then try again.', 'info');
        return;
      }
      const draft = getState().drafts[b.file];
      const now = entries.current.filter((e) => e.file === b.file);
      const texts = editsIn(b.file, now);
      const r = await post<{ content: string; base: string; sha: string | null; entries: SourceEntry[] }>('source/block', { path: b.file, changed: unpublished(), start: b.start, end: b.end, op });
      const said = new Map(texts);
      const words = now.slice(...b.span).map((e, i) => said.get(b.span[0] + i) ?? e.text).filter((t, i) => !/^(?:href|src|to)$/.test(now[b.span[0] + i].attr || '') && /\s|^[A-Z]/.test(t)).slice(0, 3).join(' · ');
      const step: PartStep = {
        file: b.file, texts, at: [b.start, b.end], op, when: Date.now(), label: b.label, words: words.slice(0, 160),
        block: { kind: b.kind, tag: b.tag, cls: b.cls, span: b.span, prev: b.prev, next: b.next, own: b.own, others: b.others },
      };
      undo.current = undo.current.filter((u) => 'file' in u || !u.key.startsWith(b.file + '\n'));
      undo.current.push({ file: b.file, draft });
      const shown = ed().step(step);
      settleShape({ ...draft, path: b.file, baseSha: r.sha, baseContent: r.base, content: r.content, shape: r.content, steps: [...(draft?.steps ?? []), step], updatedAt: Date.now() });
      shaped.current.set(b.file, r.entries);
      layer();
      ed().scan();
      ed().pick(null);
      const name = b.label.toLowerCase();
      const done = op === 'copy' ? `Copied. Click the new ${name} to change its words.` : op === 'remove' ? `${b.label} removed.` : `${b.label} moved.`;
      toast(shown ? done : `${done} It will show here after you publish.`, 'ok', { label: 'Undo', run: takeBack });
      bump();
    } catch (e) {
      toast(say(e), 'error');
    } finally {
      release();
      moving.current = '';
      setPartBusy(false);
    }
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
    // A dial let go of a moment ago is part of what is reviewed.
    await design.current?.flush();
    onPublish();
  }

  function leave(): void {
    flushEdits();
    void design.current?.flush();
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
  const hasDraft = pending > 0;
  const notice = !!known?.page && mode === 'edit' && ready && indexed && !outside && !pick && panel !== 'fixed' && !quiet.includes(known.url);
  const picked = piece?.original.replace(/\s+/g, ' ').trim() ?? '';
  const why = piece?.ownerOnly ? { why: 'owner' as const } : known?.words.get(picked);
  const linkPiece = pick && pick.link && live.current ? live.current.attrPiece(pick.link, 'href') : null;
  const linkEntry = linkPiece ? entryAt(linkPiece.entry) : null;
  const altPiece = pick && pick.image && live.current ? live.current.attrPiece(pick.image, 'alt') : null;
  const altEntry = altPiece ? entryAt(altPiece.entry) : null;
  const srcEntry = pick?.image ? entryAt(live.current?.attrPiece(pick.image, 'src')?.entry) : null;
  /** The file behind what is open in the small box, when the site refused a change to it. */
  const refused = [entry, srcEntry, altEntry, linkEntry].find((e) => e && unsaved.stuck[e.file])?.file;
  const canReplace = !!pick && !!pick.image && (!!resolveAsset(pick.imageSrc || '', mediaPaths) || !!srcEntry);
  // A page that was made here and is not published yet is a page too.
  const pagesKnown = { finding: findingPages, count: (site?.routes?.length ?? 0) + Object.values(drafts).filter((d) => d.page).length };
  // A large site can have thousands of URLs. Resolve once per file, not per keystroke.
  const scope = useMemo(() => {
    const graph = impact.current;
    const byFile = new Map<string, ReturnType<typeof scopeFor>>();
    return (e: SourceEntry) => {
      if (standing.current?.path === e.file) return { kind: 'page' as const, pages: [standing.current.to], generated: false };
      // On a site with one page, and no more being looked for, there is no other page a change could reach.
      const key = e.header ? e.file + '\nheader' : e.file;
      if (!byFile.has(key)) byFile.set(key, shownScope(scopeFor(e.file, graph, addresses, !e.header), pagesKnown));
      const found = byFile.get(key)!;
      // The text of a post, seen on a page that is not the post's own: it is on both.
      return found.kind === 'page' && graph?.[e.file]?.post !== undefined && !found.pages.includes(pathOf(cur)) ? { ...found, kind: 'unknown' as const } : found;
    };
  }, [impact.current, cur, addresses, pagesKnown.finding, pagesKnown.count]);
  const where = (e: SourceEntry | null) => (e ? whereLabel(e.hint, e.file, e.attr) : '');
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
    <div class={`ed ${mode === 'design' ? 'design' : ''}`}>
      <div class="ed-bar live">
        <Btn icon="back" label="Back to pages" onClick={leave} />
        <div class="title grow">
          <b>{routeTitle(path, routes)}</b>
          <span>{path}</span>
        </div>
        <select
          class="bar-select hide-sm"
          aria-label="Go to another page"
          value={routes.some((r) => r.url === path) ? path : ''}
          onChange={(e) => {
            const to = e.currentTarget.value;
            if (to) {
              // Choosing a page is a press, so what a developer changed in the site's files is brought in.
              void syncOnPress();
              close();
              setReady(false);
              ed().open(to);
              // The page is loaded after that, so the code it is made from is read again too when it has changed.
              if (waiting.current) void loadSite(true);
            }
          }}
        >
          {routes.some((r) => r.url === path) ? null : <option value="">{routeTitle(path)}{standing.current ? ' (not published)' : ''}</option>}
          {routes.map((r) => (
            <option key={r.url} value={r.url}>{routeTitle(r.url, [r])}</option>
          ))}
        </select>
        <div class="seg">
          <button class={mode === 'edit' ? 'on' : ''} onClick={() => setMode('edit')} title="Click text and pictures to change them">Edit</button>
          <button class={mode === 'browse' ? 'on' : ''} onClick={() => { setMode('browse'); setPanel(''); }} title={words('browse')}>Browse</button>
          {canDesign ? (
            <button class={mode === 'design' ? 'on' : ''} onClick={() => { close(); setPanel(''); setMode('design'); }} title="Change colors, fonts, sizes and motion on the page">Design</button>
          ) : null}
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
          }}>{active.length === 1 ? components.current.get(active[0])?.label : 'Editable sections'}</Btn>
        ) : null}
        <div class="row hide-sm" style="gap:2px">
          {(['desktop', 'tablet', 'phone'] as Device[]).map((d) => (
            <Btn key={d} icon={d} label={`${d[0].toUpperCase()}${d.slice(1)} size`} class={device === d ? 'on' : ''} onClick={() => setDevice(d)} />
          ))}
        </div>
        <span class="sep hide-sm" />
        <Btn icon="undo" label="Undo" disabled={!undo.current.length && !session.current} onClick={takeBack} />
        <button type="button" class="still" role="switch" aria-checked={still} title="Stop the page's own motion while you work on it" onClick={() => holdStill(!still)}>
          Hold still
          <i />
        </button>
        {seoAllowed(boot) ? (
          <Btn icon="sliders" label="Page name on Google" class={panel === 'settings' ? 'on' : ''} onClick={() => setPanel(panel === 'settings' ? '' : 'settings')}>
            <span class="hide-sm">Google</span>
          </Btn>
        ) : null}
        {unsaved.waiting.length ? <span class="wait-chip" role="status">Not saved yet. Trying again.</span> : null}
        <span class={`status hide-sm ${hasDraft ? '' : 'saved'}`}>
          <span class="dot" />
          {hasDraft ? 'Unpublished changes' : words('matches')}
        </span>
        <Btn kind="go" disabled={pending === 0} onClick={publishNow}>
          Publish{pending ? ` (${pending})` : ''}
        </Btn>
      </div>

      <div class="ed-body">
        <div ref={stage} class={`ed-stage ${device !== 'desktop' ? 'device' : ''}`}>
          <iframe ref={frame} class="ed-frame" title="Page being edited" style={`width:${WIDTHS[device]}`} />
          <div class="ed-notes">
            <NotKept />
            <LostNotice />
            {notice ? <PageNotice known={known!} counts={stats} page={path} owner={boot.user?.role === 'owner'} onShow={() => { close(); setPanel('fixed'); }} onClose={() => setQuiet([...quiet, known!.url])} /> : null}
          </div>
          {loadFailed && !indexed ? (
            <div class="ed-load">
              <div class="col" style="align-items:center;max-width:360px;text-align:center">
                <b>This page could not be opened.</b>
                <span class="muted">Check your connection and try again.</span>
                <div class="row" style="gap:8px;justify-content:center">
                  <Btn kind="primary" onClick={() => { void syncOnPress(); setLoadFailed(false); setReady(false); ed().open(cur); void loadIndex(waiting.current); }}>Try again</Btn>
                  <Btn onClick={leave}>Back to pages</Btn>
                </div>
              </div>
            </div>
          ) : !ready || !indexed ? (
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
                    <Field label="Description" for="sa-live-alt" hint="Read aloud to people who cannot see the picture, and used by Google.">
                      {altEntry.file !== srcEntry?.file ? <ScopeNotice scope={scope(altEntry)} /> : null}
                      <input id="sa-live-alt" class="input" value={edited(altEntry)} onInput={(e) => setOther(altPiece, e.currentTarget.value)} />
                    </Field>
                  ) : null}
                </>
              ) : pick.kind === 'other' ? (
                <>
                  <div class="head">
                    <b>{pick.other!.what === 'embed' ? 'This comes from another website' : pick.other!.what === 'page' ? 'This is a page inside the page' : pick.other!.what === 'drawing' ? 'This is a drawing' : 'This is a code sample'}</b>
                    <Btn kind="quiet" size="sm" icon="x" label="Close" onClick={close} />
                  </div>
                  <p class="small muted" style="overflow-wrap:anywhere">
                    {pick.other!.what === 'embed' ? <>{pick.other!.from ? <><b>{pick.other!.from}</b> shows it here. </> : null}Change what it says over there.</>
                      : pick.other!.what === 'page' ? 'Open it on its own to change its words.'
                      : pick.other!.what === 'drawing' ? "The words in it are part of the picture, so they can't be changed by clicking."
                      : "Pagemancer leaves code samples as they are, so a slip can't break them."}
                  </p>
                  {pick.other!.what === 'page' ? <Btn size="sm" icon="external" onClick={() => { const to = pick.other!.from!; close(); ed().go(to); }}>Open that page</Btn>
                    : <NextSteps page={path} owner={boot.user?.role === 'owner'} text={pick.other!.what === 'embed' ? `the part shown by ${pick.other!.from || 'another website'}` : (pick.other!.el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 300)} />}
                </>
              ) : entry ? (
                <>
                  <div class="head">
                    <b>{piece!.attr === 'placeholder' ? 'Hint inside the box' : piece!.attr ? 'Label' : 'Text'}</b>
                    <span class="small muted clip grow">{where(entry)}</span>
                    <Btn kind="quiet" size="sm" icon="x" label="Close" onClick={close} />
                  </div>
                  <ScopeNotice scope={scope(entry)} />
                  <textarea
                    class="input"
                    aria-label={piece!.attr === 'placeholder' ? 'Hint inside the box' : piece!.attr ? 'Label' : 'Text'}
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
                  {entry.kind === 'number' ? <p class="small muted">{plainNumber(value) === null && value.trim() ? <b role="alert">Use digits only, like 24.99. </b> : null}This is a number the site works with, so it can't hold words.</p> : null}
                  {piece!.joined ? <p class="small muted">Some of this sentence is a link or looks different. Keep those words the same if you want to keep that.</p> : null}
                  {piece!.filled ? <p class="small muted">The site fills in the rest of this sentence by itself.</p> : null}
                  {!value.trim() ? <p class="small muted">Type the new words. {parts ? 'To take it away, use the remove button below.' : 'To take this text away completely, ask for a change.'}</p> : null}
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
                            <b class="clip" style="display:block">{whereLabel(e.hint, e.file, e.attr)}</b>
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
                  {piece?.ownerOnly && why ? <p class="small muted">{sayWhy(why)}</p>
                    : origin === undefined || (!origin?.file && !why && looking === picked) ? <p class="small muted" role="status">Looking for the file these words come from…</p>
                    : origin?.file ? <TemplateNote from={origin} />
                    : why ? <p class="small muted" style="overflow-wrap:anywhere">{sayWhy(why, known?.services)}</p>
                    : origin ? <TemplateNote from={origin} />
                    : <p class="small muted">These words are not written in the site's own files. They may come from another service, or the site puts them together as it loads.</p>}
                  {piece ? <NextSteps page={path} text={piece.original} why={why} services={known?.services} owner={boot.user?.role === 'owner'} /> : null}
                </>
              )}
              {linkEntry ? (
                <Field label="Where this link goes" for="sa-live-link">
                  {linkEntry.file !== entry?.file ? <ScopeNotice scope={scope(linkEntry)} label="Link" /> : null}
                  <input id="sa-live-link" class="input" value={edited(linkEntry)} onInput={(e) => setOther(linkPiece, e.currentTarget.value)} />
                </Field>
              ) : null}
              {/* The site said no to a change here. It is kept, and these are the two ways on. */}
              {refused ? <Trouble error={stuckTrouble(refused)} onAct={close} /> : null}
              {parts ? (
                <div class="parts">
                  <div class="row between">
                    {parts.list.length > 1 ? (
                      <select class="input" aria-label="Part of the page to change" value={String(parts.at)} onChange={(e) => choosePart(Number(e.currentTarget.value))}>
                        {parts.list.map((b, i) => <option key={i} value={String(i)}>{i && b.label === parts.list[i - 1].label ? `Larger ${b.label.toLowerCase()}` : b.label} ({b.index + 1} of {b.count})</option>)}
                      </select>
                    ) : <b class="small">{parts.list[0].label} <span class="muted">({parts.list[0].index + 1} of {parts.list[0].count})</span></b>}
                    <div class="row" style="gap:2px">
                      <Btn size="sm" icon="up" label="Move earlier" disabled={partBusy || !parts.list[parts.at].index} onClick={() => changePart('up')} />
                      <Btn size="sm" icon="down" label="Move later" disabled={partBusy || parts.list[parts.at].index === parts.list[parts.at].count - 1} onClick={() => changePart('down')} />
                      <Btn size="sm" icon="copy" label={parts.list[parts.at].fixedWords ? 'This section always says the same thing, so a copy could not be changed on its own' : 'Copy'} disabled={partBusy || parts.list[parts.at].fixedWords} onClick={() => changePart('copy')} />
                      <Btn size="sm" icon="trash" class="danger" label="Remove" disabled={partBusy} onClick={() => changePart('remove')} />
                    </div>
                  </div>
                </div>
              ) : null}
              <div class={`row last ${entry || pick.kind === 'image' ? 'stay' : ''}`}>
                {pick.link && sameOrigin(pick.link) ? (
                  <Btn size="sm" icon="external" onClick={() => { const to = pick.link!.href; close(); ed().go(to); }}>Open this link</Btn>
                ) : <span />}
                {entry || pick.kind === 'image' ? <Btn size="sm" kind="primary" icon="check" onClick={close}>Done</Btn> : null}
              </div>
            </div>
          ) : null}

          {ready && indexed && !outside && !pick && !arranging && mode !== 'design' ? (
            <div class="ed-hint">
              {mode === 'browse' ? 'Browsing. Switch to Edit to change what you see.' : 'Click any text or picture to change it'}
              {mode !== 'browse' && stats.total && stats.editable < stats.total ? (
                <> · <button type="button" onClick={() => setPanel('fixed')}>{stats.editable} of {stats.total} pieces of text can be changed here</button></>
              ) : null}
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
        {panel === 'fixed' && live.current ? (
          <FixedPanel pieces={live.current.fixedPieces()} known={known} counts={stats} page={path} owner={boot.user?.role === 'owner'}
            onPick={(p) => ed().reveal(p)} onClose={() => setPanel('')} />
        ) : null}
        {panel === 'components' ? (
          <aside class="ed-panel">
            <header><h2>Editable sections</h2><Btn label="Close" icon="x" onClick={() => setPanel('')} /></header>
            <div class="content">{active.map(id => <Btn key={id} onClick={() => setPanel('component:' + id)}>
              {components.current.get(id)?.label}
            </Btn>)}</div>
          </aside>
        ) : null}
        {panel === 'settings' && seoAllowed(boot) ? (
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
                // An emptied box shows empty while it is being typed in, and takes its old words back when it is left.
                const note = metaNote[k];
                const v = note === 'blank' ? '' : edited(e);
                const needs = k === 'title' ? 'A page needs a name.' : 'A page needs a summary.';
                const typed = (text: string) => {
                  if (!text.trim()) return setMetaNote({ ...metaNote, [k]: 'blank' });
                  if (note) setMetaNote({ ...metaNote, [k]: undefined });
                  setOther(p, text);
                };
                const left = () => {
                  if (note === 'blank') setMetaNote({ ...metaNote, [k]: 'back' });
                };
                const id = `sa-live-${k}`;
                return (
                  <Field key={k} label={label} for={id} hint={note ? needs : hint} count={v.length} max={k === 'title' ? 60 : 160}>
                    <ScopeNotice scope={scope(e)} />
                    {k === 'title' ? (
                      <input id={id} class="input" value={v} onInput={(ev) => typed(ev.currentTarget.value)} onBlur={left} />
                    ) : (
                      <textarea id={id} class="input" rows={4} value={v} onInput={(ev) => typed(ev.currentTarget.value)} onBlur={left} />
                    )}
                  </Field>
                );
              })}
            </div>
          </aside>
        ) : null}
      </div>

      {mode === 'design' && design.current ? <DesignStrip session={design.current} holding={still} onClose={() => setMode('edit')} /> : null}

      {dialog === 'image' ? <MediaPicker onClose={() => setDialog('')} onPick={(p) => replacePicture(p)} /> : null}
    </div>
  );
}

void isLocked;
