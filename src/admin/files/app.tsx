import { Project } from './project.tsx';
import { fromFolder, fromZip, type Site } from './archive.ts';
import { SamplePage } from './sample.tsx';
import { render } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { applySheet, decode, exportPage, EXTENSIONS, LIMIT, openSource, readSheet, SHEET, writeSheet, type Document } from './document.ts';

declare const SAMPLE: string;
type Pick = 'open' | 'match';
type Change = { index: number; was: string; now: string };
const size = 40;

function save(name: string, data: BlobPart) {
  const url = URL.createObjectURL(new Blob([data], { type: 'application/octet-stream' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function App() {
  const [site,setSite]=useState<Site>();
  const folder=useRef<HTMLInputElement>(null);
  const zip=useRef<HTMLInputElement>(null);
  async function project(files:File[], zipped:boolean) {
    if(!files.length) return;
    reset();setBusy(true);
    try {
      if(zipped && files[0].size>64*1024*1024) throw Error('Choose a ZIP smaller than 64 MB.');
      setSite(zipped ? await fromZip(new Uint8Array(await files[0].arrayBuffer())) : await fromFolder(files));
    }catch(e){setError(e instanceof Error ? e.message:'Choose another site.');}
    finally{setBusy(false);top();}
  }
  const [doc, setDoc] = useState<Document>();
  const [values, setValues] = useState<string[]>([]);
  const [past, setPast] = useState<Change[]>([]);
  const [future, setFuture] = useState<Change[]>([]);
  const [edit, setEdit] = useState<number>();
  const [draft, setDraft] = useState('');
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(size);
  const [review, setReview] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<string[]>();
  const [onPage, setOnPage] = useState<boolean>();
  const choose = useRef<HTMLInputElement>(null);
  const picker = useRef<Pick>('open');
  const dialog = useRef<HTMLDialogElement>(null);
  const changes = doc ? values.flatMap((v, i) => v !== doc.lines[i].text ? [i] : []) : [];
  const dirty = (edit !== undefined && draft !== values[edit]) || (saved ? saved.some((v,i) => v !== values[i]) : changes.length > 0);
  const sheet = !!doc && !doc.source;

  async function sample() {
    try { open(await openSource('index.html', SAMPLE)); setOnPage(true); } catch { setError('Couldn’t open the sample. Try a page file.'); }
  }
  useEffect(() => { if (location.hash === '#sample') void sample(); }, []);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  useEffect(() => {
    if (edit === undefined) return;
    dialog.current?.showModal();
    dialog.current?.querySelector('textarea')?.focus();
  }, [edit]);

  function reset() { setError(''); setNotice(''); }
  function top() { window.scrollTo(0, 0); }
  function open(next: Document, compare = false, baseline = next.values) {
    setOnPage(undefined); setDoc(next); setValues(next.values); setSaved(baseline); setQuery(''); setLimit(size);
    setPast([]); setFuture([]); setReview(compare); reset(); top();
    if (compare) setNotice(next.source ? 'The original file matches. Check the wording below before downloading your copy.' :
      'These are proposed changes. Match them with the original page to get an updated copy.');
  }
  function closeFile() {
    if (dirty && !confirm('Close without saving the latest edits?')) return;
    setDoc(undefined); setValues([]); setSaved(undefined); setPast([]); setFuture([]);
    setEdit(undefined); setDraft(''); setQuery(''); setReview(false);
    choose.current!.value = ''; reset(); top();
  }
  function pick(mode: Pick) {
    picker.current = mode;
    const input = choose.current!;
    input.accept = mode === 'open' ? EXTENSIONS + ',' + SHEET : sheet ? EXTENSIONS : SHEET;
    input.value = '';
    input.click();
  }
  async function read(file: File) {
    setBusy(true); reset(); top();
    try {
      const isSheet = file.name.toLowerCase().endsWith(SHEET);
      if (file.size > (isSheet ? LIMIT * 4 : LIMIT)) throw Error('Choose a page up to 1.5 MB or a wording sheet up to 6 MB.');
      const raw = decode(await file.arrayBuffer());
      const next = isSheet ? readSheet(raw) : await openSource(file.name, raw);
      if (picker.current === 'match' && doc) {
        if (isSheet === sheet) throw Error(sheet ? 'Choose the original page file.' : 'Choose a .pagemancer wording sheet.');
        if (!sheet && dirty && !confirm('Replace your unsaved edits with the wording in this sheet?')) return;
        open(sheet ? applySheet(next, { ...doc, values }) : applySheet(doc, next), true, sheet ? saved : next.values);
      } else open(next, isSheet && next.values.some((v,i) => v !== next.lines[i].text));
    } catch (e) { setError(e instanceof Error ? e.message : 'Choose a different page file.'); }
    finally { choose.current!.value = ''; setBusy(false); }
  }
  function change(c: Change, action: 'edit' | 'undo' | 'redo') {
    reset();
    setValues(values.map((v,i) => i === c.index ? action === 'undo' ? c.was : c.now : v));
    setPast(action === 'undo' ? past.slice(0,-1) : [...past.slice(-99), c]);
    setFuture(action === 'undo' ? [...future, c] : action === 'redo' ? future.slice(0,-1) : []);
    if (action !== 'edit') setNotice(action === 'undo' ? 'Edit undone.' : 'Edit restored.');
  }
  function download(words: boolean) {
    if (!doc) return;
    reset();
    try {
      const data = words ? writeSheet(doc, values) : exportPage(doc, values);
      save(words ? doc.name + SHEET : doc.name, data);
      setSaved(values);
      setNotice(words ? (sheet ? 'Return the downloaded sheet to the person who gave it to you. They can review it with the original file.' :
        'Give the sheet to your editor. They can open it here and return their changes. Keep the original page for comparison.') :
        'Your copy is ready. Check it in Downloads. To publish, replace the matching file in your project and deploy it. If someone else publishes, send them the wording sheet.');
    } catch (e) { setError(e instanceof Error ? e.message : 'Couldn’t prepare the download.'); }
    top();
  }
  function showReview(on: boolean) { setReview(on); setQuery(''); setLimit(size); reset(); top(); }
  const reports = <>{busy && <p role="status">Reading the file…</p>}{error && <p class="error" role="alert">{error}</p>}{notice && <p class="message" role="status">{notice}</p>}</>;
  const filtered = doc?.lines.flatMap((l,i) => (review ? values[i] !== l.text :
    (values[i] + ' ' + l.label + ' ' + l.text).toLowerCase().includes(query.trim().toLowerCase())) ? [i] : []) || [];
  if(site) return <Project site={site} save={save} close={()=>{reset();setSite(undefined);top();}}/>;
  return <>
    <input type="file" hidden ref={folder} aria-label="Website folder" multiple {...{webkitdirectory:true}} onChange={e=>{void project(Array.from(e.currentTarget.files||[]),false);e.currentTarget.value='';}} />
    <input type="file" hidden ref={zip} aria-label="Website ZIP" accept=".zip" onChange={e=>{void project(Array.from(e.currentTarget.files||[]),true);e.currentTarget.value='';}} />
    <input type="file" disabled={busy} ref={choose} aria-label="Page or wording sheet" hidden onChange={e => { const f = e.currentTarget.files?.[0]; if (f) void read(f); }} />
    {!doc ? <main class="intro">
      <div class="lead">
        <h1>Edit your website here.</h1>
        <p>Choose your website folder or ZIP. Change the words and pictures, review your edits and download a new copy.</p>
        <div class="actions">
          <button class="primary" disabled={busy} onClick={()=>folder.current?.click()}>Open website folder</button>
          <button disabled={busy} onClick={()=>zip.current?.click()}>Open ZIP</button>
          <button disabled={busy} onClick={sample}>Try a sample page</button>
        </div>
        <div class="actions secondary">
          <button disabled={busy} onClick={() => pick('open')}>Open a file</button>
        </div>
        {reports}
        <p class="muted">Use Open a file for one page or a .pagemancer wording sheet. You can edit a copy without signing in. Publishing requires access to your host.</p>
      </div>
      <aside class="privacy">
        <div class="hat" aria-hidden="true"></div>
        <h2>Your files stay on your device.</h2>
        <p>Your browser may say “Upload” when you pick a folder. Nothing leaves this device. Your original files and website stay unchanged.</p>
        {location.protocol === 'https:' && <a href="/file/index.html" download="Pagemancer.html">Save this editor for offline use</a>}
        <p><a href="https://pagemancer.com/docs/setup/" target="_blank" rel="noreferrer">Setup and publishing help</a></p>
      </aside>
    </main> : <main>
      <div class="name"><div><div class="eyebrow">{sheet ? 'Wording sheet' : 'Page file'}</div><h1>{doc.name}</h1></div>
        <button disabled={busy} onClick={closeFile}>Close file</button>
      </div>
      <div class="tools">
        <button disabled={busy || !past.length} onClick={() => change(past[past.length-1], 'undo')}>Undo</button>
        <button disabled={busy || !future.length} onClick={() => change(future[future.length-1], 'redo')}>Redo</button>
        <button class="primary" disabled={busy || (!review && !changes.length)} onClick={() => showReview(!review)}>{review ? 'Keep editing' : 'Review (' + changes.length + ')'}</button>
      </div>
      {reports}
      {review ? <div class="review">
        <h2>{changes.length === 1 ? 'One change' : changes.length + ' changes'}</h2>
        <p>{sheet ? 'Download the updated wording sheet to return it for publishing.' : 'Download a new copy of the page or share just the wording. Your original stays as it is.'}</p>
        <div class="actions">
          {!sheet && <button class="primary" disabled={busy || !changes.length} onClick={() => download(false)}>Download edited page</button>}
          <button class={sheet ? 'primary' : ''} disabled={busy || !changes.length} onClick={() => download(true)}>{sheet ? 'Download updated sheet' : 'Download wording sheet'}</button>
          {sheet && <button disabled={busy} onClick={() => pick('match')}>Match with original file</button>}
        </div>
      </div> : <>
        {onPage !== undefined && <div class="switch"><button aria-pressed={onPage} onClick={() => setOnPage(true)}>On the page</button><button aria-pressed={!onPage} onClick={() => setOnPage(false)}>As a list</button></div>}
        {onPage ? <p>This is a sample. Click any words and a small box opens to change them. Then choose Review.</p> : <><p>{sheet ? 'Choose a line to edit. Review your changes, then return the updated sheet.' : 'Select a line to edit it. This list skips words stored in scripts, data lists or other files.'}</p>
        <input type="search" aria-label="Find wording" placeholder="Find wording" value={query} onInput={e => { setQuery(e.currentTarget.value); setLimit(size); }} />
        {!sheet && <details><summary>Work with someone else</summary>
          <p>A wording sheet contains this filename, the editable words and your edits. Check the wording before sharing. The other person can open it here without your code.</p>
          <div class="actions"><button disabled={busy} onClick={() => download(true)}>Download wording sheet</button>
          <button disabled={busy} onClick={() => pick('match')}>Review a returned sheet</button></div>
        </details>}</>}
      </>}
      {onPage && !review && doc.source ? <SamplePage doc={doc} values={values} pick={i => { setDraft(values[i]); setEdit(i); }} /> : <><div class="lines">
        {filtered.slice(0,limit).map(i => <article key={i}>
          <button class="line" disabled={busy} onClick={() => { setDraft(values[i]); setEdit(i); }}>
            <small>{doc.lines[i].label} · {i + 1}{!review && doc.lines[i].text !== values[i] ? ' · Edited' : ''}</small>
            {review && <del>{doc.lines[i].text}</del>}
            <span>{values[i]}</span>
          </button>
          {review && <button disabled={busy} onClick={() => change({index:i,was:values[i],now:doc.lines[i].text}, 'edit')}>Revert</button>}
        </article>)}
        {!filtered.length && <p>{review ? 'All changes have been reverted. Choose Keep editing or Redo.' : 'No matching words. Try a shorter search.'}</p>}
      </div>
      {filtered.length > limit && <button onClick={() => setLimit(limit+size)}>Show more</button>}</>}
      <dialog ref={dialog} aria-labelledby="prompt" onCancel={() => setEdit(undefined)}>
        {edit !== undefined && <form onSubmit={e => {
          e.preventDefault();
          if (values[edit] !== draft.trim()) change({index:edit,was:values[edit],now:draft.trim()}, 'edit');
          dialog.current?.close(); setEdit(undefined);
        }}>
          <h2 id="prompt">Edit wording</h2>
          <label>New wording<textarea rows={5} maxLength={12000} value={draft} onInput={e => setDraft(e.currentTarget.value)} /></label>
          <div class="actions"><button class="primary" disabled={!draft.trim()}>Apply edit</button>
          <button type="button" onClick={() => { dialog.current?.close(); setEdit(undefined); }}>Cancel</button></div>
        </form>}
      </dialog>
    </main>}
  </>;
}
// The fonts are inside the file, so they're ready almost at once. Waiting for them keeps the heading from wrapping twice.
const start = () => render(<App />, document.getElementById('app')!);
const fonts = document.fonts && Promise.all(['700 1em Grenze', '1em Inter'].map(f => document.fonts.load(f, 'Edit')));
Promise.race([fonts, new Promise(r => setTimeout(r, 800))]).then(start, start);
