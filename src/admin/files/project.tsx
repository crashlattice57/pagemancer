import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Hosting } from './hosting.tsx';
import { hostingPaths, webRoot } from './delivery.ts';
import { preview } from './preview.ts';
import { indexFile } from '../../engine/live-index.ts';
import { exportPage, type Document } from './document.ts';
import { loadPage, pack, type Site, type Files } from './archive.ts';
import { changedFiles, changesAfter, pagesIn, together, wordingAfter, type Edit, type Step } from './steps.ts';
import { pagesWith, repeats, squash, type Repeats } from './repeats.ts';

type Props = { site: Site; close: () => void; save: (name: string, data: BlobPart) => void };
function format(path: string) {
  return path.split('.').pop()!.toLowerCase().replace(/^jpg$/, 'jpeg');
}
function Photo({ bytes, path }: { bytes: Uint8Array; path: string }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const url = URL.createObjectURL(new Blob([bytes.slice()], { type: 'image/' + format(path) }));
    setUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [bytes, path]);
  return (
    <>
      {url && <img src={url} alt="" loading="lazy" />}
      <span>{path}</span>
    </>
  );
}
function references(doc: Document, path: string, site: Site) {
  const refs = new Map<number, string>();
  for (const e of indexFile({ path, content: doc.source!.content })) {
    if (e.attr !== 'src' || !e.text || /^(?:[a-z]+:|\/\/)/i.test(e.text)) continue;
    try {
      const target = decodeURIComponent(new URL(e.text, 'https://local.invalid/' + path).pathname.slice(1));
      const matches = site.photos.filter((p) => p === target || p.endsWith('/' + target));
      if (matches.length === 1) refs.set(e.start, matches[0]);
    } catch {
      /* Computed paths remain available in Pictures. */
    }
  }
  return refs;
}
export function Project({ site, close, save }: Props) {
  const [path, setPath] = useState(site.pages[0]);
  const [docs, setDocs] = useState(new Map<string, Document>());
  const [history, setHistory] = useState<Step[]>([]);
  const [pos, setPos] = useState(0);
  const [saved, setSaved] = useState<Step>();
  const [step, setStep] = useState<'page' | 'pictures' | 'review'>('page');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [search, setSearch] = useState('');
  const [matches, setMatches] = useState<string[]>([]);
  const [searching, setSearching] = useState(false);
  const [index, setIndex] = useState<number>();
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [hosting, setHosting] = useState<Files>();
  const [layout, setLayout] = useState('');
  const [count, setCount] = useState(40);
  const [checked, setChecked] = useState(new Set<string>());
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const picture = useRef('');
  const beside = useRef<HTMLDivElement>(null);
  const doc = docs.get(path);
  const refs = useMemo(() => (doc ? references(doc, path, site) : new Map<number, string>()), [doc, path, site]);
  const changes = useMemo(() => changesAfter(history.slice(0, pos), docs, site.files), [history, pos, docs, site]);
  const changed = [...changes.values()];
  const wording = useMemo(() => wordingAfter(changes.values(), docs), [changes, docs]);
  const feedback = /^(?:Edit |Picture replaced|Changed )/.test(notice);
  const dirty = history[pos - 1] !== saved || (index !== undefined && draft !== values(path)[index]);
  function values(p: string) {
    return wording.get(p) || docs.get(p)!.values;
  }
  function updated() {
    return changedFiles(changed, docs);
  }
  const words = doc ? values(path) : [];
  // The last edit, while its old words may still be somewhere else.
  const last = history[pos - 1];
  const first = last?.was !== undefined ? last.edits[0] : undefined;
  const offer = first && 'index' in first ? { ...first, was: last.was! } : undefined;
  const field = index === undefined ? offer : { path, index, was: words[index] };
  const lookFor = field && JSON.stringify([field.was, docs.get(field.path)!.values[field.index]]);
  const ready = !!lookFor && checked.has(lookFor);
  const elsewhere = useMemo(() => {
    if (!field || !ready) return;
    const now = index === undefined ? offer!.text : undefined;
    const look = (was: string) => ({ was, ...repeats(site.pages, docs, wording, field, was, now) });
    const found = look(field.was);
    if (found.same.length || now === undefined) return found;
    // Pages that were never changed can still have the words this field started with.
    const original = look(docs.get(field.path)!.values[field.index]);
    return original.same.length ? original : found;
  }, [lookFor, ready, field?.path, field?.index, index, offer?.text, docs, wording, site]);
  useEffect(() => {
    if (!lookFor || ready) return;
    let current = true;
    const list = (JSON.parse(lookFor) as string[]).map(squash);
    void pagesWith(site, list, docs, () => current).then((found) => {
      if (!current) return;
      if (found.size) setDocs((d) => new Map([...found, ...d]));
      setChecked((c) => new Set(c).add(lookFor));
    });
    return () => {
      current = false;
    };
  }, [lookFor, ready, site]);
  useEffect(() => {
    if (index === undefined && feedback) beside.current?.scrollIntoView({ block: 'nearest' });
  }, [index, ready, last]);
  useEffect(() => {
    if (doc) return;
    let current = true;
    loadPage(site, path)
      .then((next) => {
        if (current) setDocs((d) => new Map(d).set(path, next));
      })
      .catch(() => {
        if (current) setError('No editable wording on this page. Choose another page or open Pictures.');
      });
    return () => {
      current = false;
    };
  }, [path, doc]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  useEffect(() => {
    if (index !== undefined) {
      dialog.current?.showModal();
      dialog.current?.querySelector('textarea')?.focus();
    }
  }, [index]);
  async function showLayout() {
    setBusy(true);
    reset();
    try {
      setLayout(await preview(site, path, exportPage(doc!, words), updated()));
      window.scrollTo(0, 0);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Preview unavailable.');
    } finally {
      setBusy(false);
    }
  }
  function reset() {
    setError('');
    setNotice('');
  }
  function jump(view: typeof step) {
    reset();
    setStep(view);
    setSearch('');
    setCount(40);
    window.scrollTo(0, 0);
  }
  function edit(change: Edit, was?: string) {
    reset();
    setHistory([...history.slice(0, pos), { edits: [change], was }]);
    setPos(pos + 1);
  }
  function changeToo(places: Repeats['same']) {
    const step = together(last, places);
    const pages = pagesIn(step);
    reset();
    setHistory([...history.slice(0, pos - 1), step]);
    setNotice(
      'Changed ' +
        (pages > 1 ? 'on ' + pages + ' pages' : 'in ' + step.edits.length + ' places on this page') +
        '. Undo takes it all back.',
    );
    focusRow(offer!.index);
  }
  function focusRow(i: number) {
    requestAnimationFrame(() => {
      const row = document.querySelector<HTMLButtonElement>('[data-word="' + i + '"]');
      row?.focus({ preventScroll: true });
      (beside.current || row)?.scrollIntoView({ block: 'nearest' });
    });
  }
  const stepNotice = (what: string, step: Step) =>
    setNotice('Edit ' + what + (pagesIn(step) > 1 ? ' on ' + pagesIn(step) + ' pages.' : '.'));
  function replace(p: string) {
    picture.current = p;
    input.current!.accept = 'image/' + format(p);
    input.current!.value = '';
    input.current!.click();
  }
  async function readPhoto(file: File) {
    const p = picture.current;
    reset();
    setBusy(true);
    try {
      if (format(file.name) !== format(p) || file.size > 8 * 1024 * 1024 || file.type !== 'image/' + format(p)) {
        throw Error(
          'Choose a ' + format(p).toUpperCase() + ' image up to 8 MB. The file type needs to match the original.',
        );
      }
      const image = await createImageBitmap(file, { resizeWidth: 100 });
      image.close();
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (
        history.slice(0, pos).flatMap((s) => s.edits).reduce((n, c) => n + ('bytes' in c ? c.bytes.length : 0), 0) + bytes.length >
        64 * 1024 * 1024
      )
        throw Error('Download your edits and open the new ZIP before replacing more pictures.');
      edit({ path: p, bytes });
      setNotice('Picture replaced everywhere this file is used.');
    } catch (e) {
      setError(
        e instanceof Error && !(e instanceof DOMException)
          ? e.message
          : 'That image couldn’t be read. Choose another picture.',
      );
      window.scrollTo(0, 0);
    } finally {
      setBusy(false);
    }
  }
  function download(original: boolean) {
    reset();
    try {
      const data = pack(site, original ? new Map() : updated());
      save(original ? 'original-site.zip' : 'edited-site.zip', data.slice().buffer);
      if (!original) setSaved(history[pos - 1]);
      setNotice(
        original
          ? 'Check Downloads for original-site.zip. Open it here to start again.'
          : 'Check Downloads for edited-site.zip. Open it here to check your changes. Your live website hasn’t changed.',
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Check the edits and try again.');
    }
    window.scrollTo(0, 0);
  }
  function tile(p: string) {
    const change = changes.get(JSON.stringify([p, null]));
    return (
      <button class="photo" disabled={busy} onClick={() => replace(p)}>
        <Photo path={p} bytes={change && 'bytes' in change ? change.bytes : site.files.get(p)!} />
        <b>Replace picture</b>
      </button>
    );
  }
  const match = (s: string) => s.toLowerCase().includes(search.trim().toLowerCase());
  const rows = [
    ...(doc?.lines || []).map((l, i) => ({ at: doc!.source!.entries[i].start, i, p: '', label: l.label })),
    ...[...refs].map(([at, p]) => ({ at, p, i: -1, label: 'Picture' })),
  ]
    .sort((a, b) => a.at - b.at)
    .filter((r) => match(r.label + ' ' + (r.p || words[r.i])));
  const photos = site.photos.filter(match);
  const title = (p: string) => (/^(?:[^/]+\/)?index\.html?$/i.test(p) ? 'Home · ' + p : p);
  function alsoOn(places: Repeats['same']) {
    const here = places.filter((p) => p.path === field!.path).length;
    const pages = [...new Set(places.map((p) => p.path))].filter((p) => p !== field!.path);
    const names = pages.slice(0, 6).map(title).join(', ') + (pages.length > 6 ? ' and ' + (pages.length - 6) + ' more' : '');
    const nearby = here ? 'in ' + here + ' other ' + (here === 1 ? 'place' : 'places') + ' on this page' : '';
    const others = pages.length ? 'on ' + pages.length + ' other ' + (pages.length === 1 ? 'page' : 'pages') : '';
    return (
      'These words are also ' + [nearby, others].filter(Boolean).join(', and ') + (names ? ': ' + names : '') + '.'
    );
  }
  function besideRow() {
    if (!ready)
      return (
        <p class="beside" role="status">
          Looking for these words on your other pages…
        </p>
      );
    const { same, other, was } = elsewhere!;
    if (!same.length && !other.length) return;
    return (
      <div class="beside" ref={beside}>
        {!!same.length && (
          <div role="status">
            <del>{was}</del>
            <p>{alsoOn(same)}</p>
          </div>
        )}
        {!!same.length && (
          <button class="primary" disabled={busy} onClick={() => changeToo(same)}>
            Change them too
          </button>
        )}
        {!!other.length && (
          <details>
            <summary>Other text with the old words stays as it is ({other.length})</summary>
            <ul>
              {other.slice(0, 30).map((p) => (
                <li>
                  <b>
                    {title(p.path)} · {docs.get(p.path)!.lines[p.index].label}
                  </b>
                  {values(p.path)[p.index]}
                </li>
              ))}
              {other.length > 30 && <li>And {other.length - 30} more. Use Find words across pages to see them.</li>}
            </ul>
          </details>
        )}
      </div>
    );
  }
  useEffect(() => {
    setMatches([]);
    if (!search.trim() || step !== 'page') {
      setSearching(false);
      return;
    }
    let active = true;
    setSearching(true);
    const timer = setTimeout(async () => {
      const found: string[] = [];
      let tick = performance.now();
      for (const p of site.pages) {
        if (!active) return;
        if (p === path) continue;
        try {
          const list = docs.has(p) ? values(p) : (await loadPage(site, p)).values;
          if (list.some(match)) found.push(p);
        } catch {
          /* A page can have no editable text. */
        }
        if (performance.now() - tick > 35) {
          await new Promise((done) => setTimeout(done, 0));
          tick = performance.now();
        }
      }
      if (active) {
        setMatches(found);
        setSearching(false);
      }
    }, 200);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [path, step, search, history, pos, docs]);
  function prepare() {
    reset();
    try {
      const edits = updated();
      hostingPaths(site, edits);
      setHosting(edits);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Check your edits and try again.');
    }
    window.scrollTo(0, 0);
  }
  if (hosting)
    return (
      <Hosting
        site={site}
        edits={hosting}
        save={save}
        back={() => {
          setHosting(undefined);
          window.scrollTo(0, 0);
        }}
        done={() => setSaved(history[pos - 1])}
      />
    );
  if (layout)
    return (
      <main class="project">
        <div class="name">
          <h1>Page preview</h1>
          <button class="primary" onClick={() => setLayout('')}>
            Back to editing
          </button>
        </div>
        <p>
          {path} · Local text, pictures and basic styles. Scripts, links and external content are off. Some styles may
          look different on your site.
        </p>
        <iframe sandbox="" title="Edited page preview" srcDoc={layout} />
      </main>
    );
  return (
    <main class="project">
      <div class="name">
        <div>
          <div class="eyebrow">
            {site.kind} · {site.pages.length} {site.pages.length === 1 ? 'page' : 'pages'} · {site.photos.length}{' '}
            {site.photos.length === 1 ? 'picture' : 'pictures'}
          </div>
          <h1>
            {step === 'review' ? 'Review your changes' : step === 'pictures' ? 'Choose a picture' : 'Edit your website'}
          </h1>
        </div>
        <button
          disabled={busy}
          onClick={() => {
            if (!dirty || confirm('Close without downloading the latest edits?')) close();
          }}
        >
          Close site
        </button>
      </div>
      <div class="tools">
        <button
          disabled={busy || !pos}
          onClick={() => {
            setPos(pos - 1);
            reset();
            stepNotice('undone', last);
          }}
        >
          Undo
        </button>
        <button
          disabled={busy || pos === history.length}
          onClick={() => {
            setPos(pos + 1);
            reset();
            stepNotice('restored', history[pos]);
          }}
        >
          Redo
        </button>
        <button class="primary" disabled={busy} onClick={() => jump(step === 'review' ? 'page' : 'review')}>
          {step === 'review' ? 'Keep editing' : 'Review & save (' + changed.length + ')'}
        </button>
        {feedback && (
          <span class="feedback" role="status">
            {notice}
          </span>
        )}
      </div>
      {error && (
        <p class="error" role="alert">
          {error}
        </p>
      )}
      {((notice && !feedback) || busy) && (
        <p role="status" class="message">
          {busy ? 'Opening…' : notice}
        </p>
      )}
      {site.generatedCount > 0 && (
        <p class="caution">
          We opened the source pages and left {site.generatedCount} files in build folders out of both downloads. Keep
          your full original. Use your usual build and publishing steps to put the edits online.
        </p>
      )}
      {site.originalFolderIsBuild && (
        <p class="caution">
          This looks like a generated copy. The next build could erase your edits. Open the original project folder if
          you have it.
        </p>
      )}
      {site.ignored > 0 && (
        <p class="caution">
          We left out {site.ignored} files from both downloads, including local settings, dependency folders or private
          keys. Keep your original folder.
        </p>
      )}
      <input
        type="file"
        hidden
        ref={input}
        aria-label="Choose replacement picture"
        onChange={(e) => {
          const f = e.currentTarget.files?.[0];
          if (f) void readPhoto(f);
        }}
      />
      {step === 'review' ? (
        <>
          <p>
            Check each change below. A website download is a working copy. It can include private files. Keep it off
            public servers and share only the files you intend to share.
          </p>
          {changed.some((c) => 'bytes' in c) && (
            <p class="caution">
              Replacing a picture keeps its old description. Check the Image description on each page that uses it
              before you publish.
            </p>
          )}
          <div class="actions">
            <button class="primary" disabled={!changed.length} onClick={() => download(false)}>
              Download edited website
            </button>
            <button onClick={() => download(true)}>Download original backup</button>
          </div>
          {changed.length > 0 && webRoot(site) !== undefined && (
            <div class="message">
              <h2>Already have a hosting file manager?</h2>
              <p>Check for newer edits and get just the files you need to replace, plus a way to undo the change.</p>
              <button onClick={prepare}>Prepare hosting update</button>
            </div>
          )}
          <details>
            <summary>How do I put this online?</summary>
            <p>
              On a phone, open Downloads in your Files app. Select edited-site.zip and extract it. If you need to switch
              to a computer, move the ZIP privately and open it there.
            </p>
            <p>
              Keep your original folder. Extract the new ZIP in a separate folder and check the pages. If a developer
              manages your site, send them only the changed files listed below. A ZIP may contain private files.
            </p>
            <p>
              {site.kind === 'HTML'
                ? 'For a plain HTML site, replace the changed files at the same paths in your hosting account. Check your site in a new tab.'
                : 'For a site built from code, use the same build and publishing steps you used for the original site.'}{' '}
              To undo a published change, put back the originals and publish again.
            </p>
          </details>
          <div class="lines">
            {!changed.length && <p>No changes yet. Choose Keep editing to change text or pictures.</p>}
            {changed.map((c) => (
              <article class="change">
                <div>
                  <small>{c.path}</small>
                  {'text' in c ? (
                    <>
                      <del>{docs.get(c.path)!.values[c.index]}</del>
                      {c.text}
                    </>
                  ) : (
                    <div class="images">
                      <div>
                        Before
                        <Photo bytes={site.files.get(c.path)!} path={c.path} />
                      </div>
                      <div>
                        After
                        <Photo bytes={c.bytes} path={c.path} />
                      </div>
                    </div>
                  )}
                </div>
                <button
                  onClick={() =>
                    edit(
                      'text' in c
                        ? { ...c, text: docs.get(c.path)!.values[c.index] }
                        : { path: c.path, bytes: site.files.get(c.path)! },
                    )
                  }
                >
                  Revert
                </button>
              </article>
            ))}
          </div>
        </>
      ) : (
        <>
          <div class="switch">
            <button disabled={busy} aria-pressed={step === 'page'} onClick={() => jump('page')}>
              Pages
            </button>
            <button disabled={busy} aria-pressed={step === 'pictures'} onClick={() => jump('pictures')}>
              Pictures
            </button>
            {step === 'page' && doc && /\.html?$/i.test(path) && (
              <button disabled={busy} onClick={showLayout}>
                Preview page
              </button>
            )}
          </div>
          {step === 'page' ? (
            <>
              <label>
                Choose a page
                <select
                  value={path}
                  onChange={(e) => {
                    setPath(e.currentTarget.value);
                    jump('page');
                  }}
                >
                  {site.pages.map((p) => (
                    <option value={p}>{title(p)}</option>
                  ))}
                </select>
              </label>
              <p>
                Select the words or a picture to change them. You’ll see the content in file order. Scripts and words
                from other files stay out of this list. Choose Review &amp; save to download your website.
              </p>
            </>
          ) : (
            <p>
              Choose a replacement of the same type, up to 8 MB. Every page that uses the picture will show the new one.
              PNG, JPEG, GIF and WebP are supported.
            </p>
          )}
          <input
            type="search"
            aria-label={step === 'pictures' ? 'Find a picture' : 'Find words across pages'}
            placeholder={step === 'pictures' ? 'Find a picture' : 'Find words across pages'}
            value={search}
            onInput={(e) => {
              setSearch(e.currentTarget.value);
              setCount(40);
            }}
          />
          {searching && <p role="status">Searching other pages…</p>}
          {!!matches.length && (
            <div class="more">
              <p>Also found on</p>
              {matches.slice(0, count).map((p) => (
                <button
                  key={p}
                  onClick={() => {
                    reset();
                    setPath(p);
                    setCount(40);
                  }}
                >
                  {title(p)}
                </button>
              ))}
              {matches.length > count && <button onClick={() => setCount(count + 40)}>More results</button>}
            </div>
          )}
          {step === 'page' ? (
            <div class="lines outline">
              {rows.slice(0, count).map(({ i, p, label }) =>
                p ? (
                  tile(p)
                ) : (
                  <>
                    <button
                      class="word"
                      disabled={busy}
                      data-label={label}
                      data-word={i}
                      onClick={() => {
                        setDraft(words[i]);
                        setIndex(i);
                      }}
                    >
                      <small>
                        {label}
                        {doc!.values[i] !== words[i] ? ' · Edited' : ''}
                      </small>
                      {words[i]}
                    </button>
                    {index === undefined && offer?.path === path && offer.index === i && besideRow()}
                  </>
                ),
              )}
              {!rows.length && (
                <p>
                  {doc
                    ? 'No matches on this page. Try another page or a shorter search.'
                    : error
                      ? 'Try another page.'
                      : 'Opening your page…'}
                </p>
              )}
            </div>
          ) : (
            <div class="images">
              {photos.slice(0, count).map(tile)}
              {!photos.length && (
                <p>{site.photos.length ? 'No matching pictures.' : 'No supported pictures in this folder.'}</p>
              )}
            </div>
          )}
          {(step === 'page' ? rows : photos).length > count && (
            <button onClick={() => setCount(count + 40)}>Show more</button>
          )}
        </>
      )}
      <dialog ref={dialog} aria-labelledby="edit-title" onCancel={() => setIndex(undefined)}>
        {index !== undefined && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (words[index] !== draft.trim()) {
                edit({ path, index, text: draft.trim() }, words[index]);
                setSearch('');
                setCount(Math.max(count, index + refs.size + 1));
                setNotice('Edit applied.');
                focusRow(index);
              }
              dialog.current?.close();
              setIndex(undefined);
            }}
          >
            <h2 id="edit-title">Edit wording</h2>
            <label>
              New wording
              <textarea
                maxLength={12000}
                rows={4}
                aria-describedby={elsewhere?.same.length ? 'elsewhere' : undefined}
                value={draft}
                onInput={(e) => setDraft(e.currentTarget.value)}
              />
            </label>
            {!!elsewhere?.same.length && (
              <p class="message" id="elsewhere">
                {alsoOn(elsewhere.same)} Apply your edit, then you can change them too.
              </p>
            )}
            <div class="actions">
              <button class="primary" disabled={!draft.trim()}>
                Apply edit
              </button>
              <button
                type="button"
                onClick={() => {
                  dialog.current?.close();
                  setIndex(undefined);
                }}
              >
                Cancel
              </button>
            </div>
          </form>
        )}
      </dialog>
    </main>
  );
}
