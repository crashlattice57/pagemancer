import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { post, type Committed, type MediaInfo, type Site } from '../api.ts';
import { mediaUsage, pageName, publicAddress } from '../lib.ts';
import { fileUrl, prepareImage, stageUploads } from '../media-lib.tsx';
import { afterCommit } from '../publish.ts';
import { getState, loadSite, reloadSite, stageFile, toast, unstageFile, useStore } from '../store.ts';
import { Btn, Confirm, Icon, Modal, bytes, copyText, go } from '../ui.tsx';
import { words } from '../wording.ts';

const fileName = (path: string) => path.split('/').pop()!;
const fileType = (path: string) => path.split('.').pop()!.toUpperCase().replace(/^JPEG$/, 'JPG');
const usageLabel = (n: number) => n ? `Used on ${n} page${n === 1 ? '' : 's'}` : 'Not used';

// Sharing images saved by page settings use the full public address.
function usageFor(site: Site, liveUrl: string) {
  const origin = (liveUrl || location.origin).replace(/\/$/, '');
  const local = (ref: string) => ref.startsWith(origin + '/') ? ref.slice(origin.length) : ref;
  return mediaUsage({ ...site, pages: site.pages.map((p) => ({
    ...p, ogImage: local(p.ogImage), links: p.links.map(local),
    images: p.images.map((im) => ({ ...im, src: local(im.src) })),
  })) });
}

async function replaceFile(path: string, file: File) {
  if (file.size > 20 * 1024 * 1024) throw new Error('Choose a file no larger than 20 MB.');
  // The server serves the file type indicated by its original address.
  if (fileType(path) !== fileType(file.name)) throw new Error(`Choose a ${fileType(path)} file to keep this address.`);
  const { blob } = await prepareImage(file);
  const data = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < data.length; i += 0x8000) binary += String.fromCharCode(...data.subarray(i, i + 0x8000));
  const previous = getState().staged[path];
  stageFile(path, { base64: btoa(binary), url: URL.createObjectURL(blob), size: blob.size });
  if (previous) URL.revokeObjectURL(previous.url);
}

function FileDetails({ file, pages, canEdit, onClose }: {
  file: MediaInfo;
  pages: { path: string; name: string }[];
  canEdit: boolean;
  onClose: () => void;
}) {
  const { path, image, size, sha } = file;
  const name = fileName(path);
  const pending = useStore((s) => s.staged[path]);
  /** The address visitors use: a site built from code serves its public folder from the top. */
  const address = useStore((s) => (s.boot?.mode === 'source' && publicAddress(path)) || '/' + path);
  const [dimensions, setDimensions] = useState('');
  const [busy, setBusy] = useState('');
  const [confirm, setConfirm] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  async function replace(f: File) {
    setBusy('replace');
    try {
      await replaceFile(path, f);
      toast('Replacement saved. Publish to update every page that uses this file.');
      onClose();
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy('');
    }
  }

  async function remove() {
    // A failure is thrown on, so the question stays open and says why.
    const r = await post<Committed>('publish', { message: `Delete ${name}`, changes: [{ path, delete: true, baseSha: sha }] });
    if (pending) unstageFile(path);
    const site = await loadSite(true);
    afterCommit(r, 'File deleted. You can bring it back from History.');
    if (!site) toast('Couldn’t refresh the file list. Reload the page to see your changes.', 'error');
    onClose();
  }

  async function copy() {
    setBusy('copy');
    try {
      if (!await copyText(address)) throw new Error();
      toast('Address copied.');
    } catch {
      toast('Couldn’t copy the address. Select the file address and copy it.', 'error');
    } finally {
      setBusy('');
    }
  }

  if (confirm) return (
    <Confirm title="Delete this file?" danger yes="Delete" onClose={() => setConfirm(false)} onYes={remove}
      body={<div class="col" style="overflow-wrap:anywhere">
        <p>This deletes <b>{name}</b> {words('fileOff')} You can bring it back from History.{pending && ' It also removes the unpublished replacement.'}</p>
        {pages.length > 0 && <>
          <p>{words('fileUsed')}</p>
          <ul style="margin:0;padding-left:20px">{pages.map((p) => <li key={p.path}>{p.name}</li>)}</ul>
        </>}
      </div>}
    />
  );

  return (
    <Modal title="File details" onClose={() => { if (!busy) onClose(); }}>
      <div class="card" style="display:grid;place-items:center;background:var(--soft);min-height:125px;flex:none;overflow:hidden">
        {image ? <img src={fileUrl(path)} alt={name} style="max-height:36vh;object-fit:contain" onLoad={(e) => {
          const img = e.currentTarget;
          setDimensions(`${img.naturalWidth} × ${img.naturalHeight} pixels`);
        }} /> : <h2>{fileType(path)}</h2>}
      </div>
      <div style="overflow-wrap:anywhere">
        <h2>{name}</h2>
        <p class="small muted">{address}</p>
        <div class="row wrap small num">
          {bytes(size)}{dimensions && <span>{dimensions}</span>}
          {pending && <span class="pill warn">Not published yet</span>}
        </div>
      </div>
      <div>
        <h3>{usageLabel(pages.length)}</h3>
        {pages.map((p) => <a key={p.path} class="row" style="min-height:38px;overflow-wrap:anywhere" href={`#/edit/${encodeURIComponent(p.path)}`}>{p.name}</a>)}
      </div>
      {canEdit && <p class="small muted">Choose another {fileType(path)} file to keep this address. Every page that uses it will update when you publish.</p>}
      <div class="row wrap">
        <Btn icon="copy" busy={busy === 'copy'} disabled={!!busy} onClick={copy}>Copy address</Btn>
        {canEdit && <>
          <input type="file" class="hide" ref={input} accept={fileType(path) === 'JPG' ? '.jpg,.jpeg' : '.' + fileType(path).toLowerCase()} onChange={(e) => {
            const f = e.currentTarget.files?.[0];
            e.currentTarget.value = '';
            if (f) void replace(f);
          }} />
          <Btn icon="swap" busy={busy === 'replace'} disabled={!!busy} onClick={() => input.current?.click()}>Replace with a new file</Btn>
          {sha && <Btn kind="danger" icon="trash" disabled={!!busy} onClick={() => setConfirm(true)}>Delete</Btn>}
          {pending && <Btn disabled={!!busy} onClick={() => { unstageFile(path); onClose(); }}>Discard this upload</Btn>}
        </>}
      </div>
    </Modal>
  );
}

export function MediaScreen() {
  const { site, siteLoading, boot, staged } = useStore((s) => s);
  const canEdit = boot?.user?.role === 'owner' || !!boot?.editor.media;
  const input = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('All');
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const usage = useMemo(() => site && usageFor(site, boot?.publicUrl || boot?.liveUrl || ''), [site, boot?.publicUrl, boot?.liveUrl]);
  const files = useMemo(() => {
    const saved = new Map(site?.media.map((m) => [m.path, m]));
    const fresh = Object.entries(staged).reverse().map(([path, f]) => ({
      path, size: f.size, image: /\.(png|jpe?g|webp|gif|avif|svg|ico)$/i.test(path), sha: saved.get(path)?.sha || '',
    }));
    return [...fresh, ...(site?.media || []).filter((m) => !staged[m.path])];
  }, [site, staged]);
  const images = files.filter((f) => f.image).length;
  const unused = files.filter((f) => !usage?.has(f.path)).length;
  const q = search.trim().toLowerCase();
  const visible = files.filter((f) => f.path.toLowerCase().includes(q) &&
    (filter === 'All' || (filter === 'Images' ? f.image : filter === 'Other files' ? !f.image : !usage?.has(f.path))));
  const current = files.find((f) => f.path === selected);

  function reset() {
    setFilter('All');
    setSearch('');
  }

  async function upload(incoming: File[]) {
    if (!incoming.length || busy || !canEdit || !site) return;
    setBusy(true);
    try {
      const added = await stageUploads(incoming);
      if (added.length) {
        reset();
        window.scrollTo(0, 0);
        toast('Upload saved. Publish when you’re ready.');
      }
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    function drag(e: DragEvent) {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      const allowed = canEdit && site && !busy && !selected && !document.querySelector('.scrim');
      e.dataTransfer.dropEffect = allowed ? 'copy' : 'none';
      setOver(!!allowed);
    }
    function leave(e: DragEvent) {
      if (!e.relatedTarget) setOver(false);
    }
    function drop(e: DragEvent) {
      e.preventDefault();
      setOver(false);
      if (!selected && !document.querySelector('.scrim')) void upload(Array.from(e.dataTransfer?.files || []));
    }
    window.addEventListener('dragover', drag);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragover', drag);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  }, [canEdit, site, busy, selected]);

  const uploadButton = <Btn kind="primary" icon="upload" disabled={!site} busy={busy} onClick={() => input.current?.click()}>Upload</Btn>;
  return (
    <>
      <div class="page-head">
        <div>
          <h1>Images and files</h1>
          <p class="num">{site ? `${images} image${images === 1 ? '' : 's'}, ${files.length - images} other file${files.length - images === 1 ? '' : 's'}, ${unused} not used on any page` : 'See where your site uses each file.'}</p>
        </div>
        <div class="row">
          {canEdit && <>
            <input class="hide" ref={input} type="file" multiple onChange={(e) => {
              void upload(Array.from(e.currentTarget.files || []));
              e.currentTarget.value = '';
            }} />
            {uploadButton}
          </>}
        </div>
      </div>
      {!site ? <div class="empty">{siteLoading ? <span class="spin" /> : <>
        <h2>Couldn’t load your files</h2><p>Try loading your site again.</p>
        <Btn onClick={() => reloadSite()}>Try again</Btn>
      </>}</div> : <>
        {canEdit && <div class={over ? 'drop over' : 'drop'} style={over ? 'position:fixed;inset:12px;z-index:80;display:grid;place-items:center;pointer-events:none' : 'padding:12px'}>
          <span class="row" style="justify-content:center"><Icon name="upload" />{over ? 'Drop files to upload' : 'Drop files anywhere on this screen'}</span>
        </div>}
        <div class="row wrap between">
          <input type="search" class="input search grow" style="flex-basis:210px;max-width:380px" placeholder="Search by file name" aria-label="Search by file name" value={search} onInput={(e) => setSearch(e.currentTarget.value)} />
          <div class="row wrap" style="gap:6px">
            {['All', 'Images', 'Other files', 'Not used'].map((f) => (
              <Btn key={f} style="padding:0 10px" kind={filter === f ? 'primary' : ''} aria-pressed={filter === f} onClick={() => setFilter(f)}>{f}</Btn>
            ))}
          </div>
        </div>
        {visible.length ? <div class="grid media" style="align-items:start">
          {visible.map((f) => (
            <div key={f.path} class="card tile">
              <button type="button" style="padding:0;border:0;text-align:left;background:none;width:100%;display:block;cursor:pointer" onClick={() => setSelected(f.path)}>
                <div class="pic">{f.image ? <img loading="lazy" alt="" src={fileUrl(f.path)} /> : <b>{fileType(f.path)}</b>}</div>
                <div class="meta">
                  <b class="clip">{fileName(f.path)}</b>
                  <div class="muted num">{bytes(f.size)}</div>
                  <div>{usageLabel(usage?.get(f.path)?.length || 0)}</div>
                  {staged[f.path] && <span class="pill warn" style="margin-top:6px">Not published yet</span>}
                </div>
              </button>
              {staged[f.path] && <Btn kind="quiet" block onClick={() => unstageFile(f.path)}>Discard this upload</Btn>}
            </div>
          ))}
        </div> : <div class="card empty">
          {files.length ? <>
            <h2>No matching files</h2><p>Try another name or show all files.</p><Btn onClick={reset}>Show all files</Btn>
          </> : <>
            <h2>No files yet</h2><p>{canEdit ? 'Upload a picture or document to use on your site.' : 'Ask the site owner to add a picture or document.'}</p>
            {canEdit ? uploadButton : <Btn onClick={() => go('/requests')}>Ask for a change</Btn>}
          </>}
        </div>}
        {current && <FileDetails key={current.path} file={current} canEdit={canEdit} onClose={() => setSelected('')}
          pages={site.pages.filter((p) => usage?.get(current.path)?.includes(p.path)).map((p) => ({ path: p.path, name: pageName(p) }))} />}
      </>}
    </>
  );
}
