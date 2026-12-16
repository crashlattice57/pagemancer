/** Uploading and choosing images. Uploads wait as unpublished changes until the person publishes. */
import { useMemo, useRef, useState } from 'preact/hooks';
import { ApiError, rawUrl } from './api.ts';
import { Said } from './errors.ts';
import { getState, stageFile, toast, useStore } from './store.ts';
import { Btn, Modal, bytes } from './ui.tsx';

const MAX_SIDE = 2400;
const KEEP_AS_IS_BYTES = 1.5 * 1024 * 1024;

export function slugName(name: string): string {
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase().replace('jpeg', 'jpg') : '';
  const stem = (dot > 0 ? name.slice(0, dot) : name)
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return `${stem || 'file'}${ext ? '.' + ext : ''}`;
}

export function uniquePath(dir: string, name: string, taken: Set<string>): string {
  const clean = slugName(name);
  const dot = clean.lastIndexOf('.');
  const stem = dot > 0 ? clean.slice(0, dot) : clean;
  const ext = dot > 0 ? clean.slice(dot) : '';
  const prefix = dir ? `${dir}/` : '';
  let candidate = `${prefix}${clean}`;
  for (let i = 2; taken.has(candidate); i++) candidate = `${prefix}${stem}-${i}${ext}`;
  return candidate;
}

function toBase64(buf: ArrayBuffer): string {
  const bytes8 = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes8.length; i += 0x8000) s += String.fromCharCode(...bytes8.subarray(i, i + 0x8000));
  return btoa(s);
}

export interface Prepared {
  name: string;
  blob: Blob;
  width: number;
  height: number;
  shrunk: boolean;
}

/** Make a photo web-sized. Large photos are scaled down; small files are kept untouched. */
export async function prepareImage(file: File): Promise<Prepared> {
  const untouched: Prepared = { name: file.name, blob: file, width: 0, height: 0, shrunk: false };
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return untouched;
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(file);
  } catch {
    return untouched;
  }
  const { width, height } = bmp;
  const longest = Math.max(width, height);
  if (longest <= MAX_SIDE && file.size <= KEEP_AS_IS_BYTES) {
    bmp.close();
    return { ...untouched, width, height };
  }
  const scale = Math.min(1, MAX_SIDE / longest);
  const w = Math.round(width * scale);
  const h = Math.round(height * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  canvas.getContext('2d')!.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  const type = file.type === 'image/png' ? 'image/png' : file.type;
  const blob: Blob | null = await new Promise((res) => canvas.toBlob(res, type, 0.86));
  if (!blob || blob.size >= file.size) return { ...untouched, width, height };
  return { name: file.name, blob, width: w, height: h, shrunk: true };
}

/** Add files to the unpublished changes. Returns the paths they will have on the site. */
export async function stageUploads(files: File[], dir?: string): Promise<{ path: string; width: number; height: number }[]> {
  const s = getState();
  const folder = dir ?? s.boot?.mediaDir ?? 'images';
  const taken = new Set<string>([...(s.site?.media || []).map((m) => m.path), ...Object.keys(s.staged)]);
  const out: { path: string; width: number; height: number }[] = [];
  for (const file of files) {
    if (file.size > 20 * 1024 * 1024) {
      toast(`"${file.name}" is larger than 20 MB, so it was skipped.`, 'error');
      continue;
    }
    if (!/\.(png|jpe?g|webp|gif|avif|svg|ico|pdf|mp3|mp4|webm)$/i.test(file.name)) {
      toast(`"${file.name}" is not a kind of file the site can use.`, 'error');
      continue;
    }
    const p = await prepareImage(file);
    const path = uniquePath(folder, p.name, taken);
    taken.add(path);
    stageFile(path, { base64: toBase64(await p.blob.arrayBuffer()), url: URL.createObjectURL(p.blob), size: p.blob.size });
    out.push({ path, width: p.width, height: p.height });
  }
  return out;
}

/** Where to load a site file from so it shows even before the site has it. */
export function fileUrl(path: string): string {
  const staged = getState().staged[path];
  return staged ? staged.url : rawUrl(path);
}

export function MediaPicker({ onPick, onClose, title = 'Choose an image' }: { onPick: (path: string, size?: { width: number; height: number }) => void; onClose: () => void; title?: string }) {
  const site = useStore((s) => s.site);
  const staged = useStore((s) => s.staged);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const images = useMemo(() => {
    const live = (site?.media || []).filter((m) => m.image).map((m) => ({ path: m.path, size: m.size, fresh: false }));
    const fresh = Object.entries(staged)
      .filter(([p]) => /\.(png|jpe?g|webp|gif|avif|svg)$/i.test(p))
      .map(([path, f]) => ({ path, size: f.size, fresh: true }));
    const all = [...fresh, ...live.filter((l) => !staged[l.path])];
    const needle = q.trim().toLowerCase();
    return needle ? all.filter((i) => i.path.toLowerCase().includes(needle)) : all;
  }, [site, staged, q]);

  async function upload(files: FileList | null) {
    if (!files || !files.length) return;
    setBusy(true);
    try {
      const done = await stageUploads(Array.from(files));
      if (done.length === 1) onPick(done[0].path, done[0].width ? { width: done[0].width, height: done[0].height } : undefined);
    } catch (e) {
      toast(e instanceof ApiError || e instanceof Said ? e.message : 'That file could not be added. Try again, or choose another file.', 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={title} onClose={onClose} wide>
      <div class="row wrap">
        <input class="input search grow" placeholder="Search by file name" aria-label="Search by file name" value={q} onInput={(e) => setQ(e.currentTarget.value)} style="min-width:180px" />
        <input ref={input} type="file" accept="image/*" class="hide" onChange={(e) => upload(e.currentTarget.files)} />
        <Btn kind="primary" icon="upload" busy={busy} onClick={() => input.current?.click()}>Upload a new image</Btn>
      </div>
      {images.length ? (
        <div class="grid media">
          {images.map((im) => (
            <button key={im.path} class="card tile" style="padding:0;text-align:left;cursor:pointer" onClick={() => onPick(im.path)}>
              <div class="pic">
                <img src={fileUrl(im.path)} alt="" loading="lazy" />
              </div>
              <div class="meta">
                <b class="clip">{im.path.split('/').pop()}</b>
                <span class="muted">{im.fresh ? 'Not published yet' : bytes(im.size)}</span>
              </div>
            </button>
          ))}
        </div>
      ) : (
        <div class="empty">
          <h2>{q ? 'No images match that search' : 'No images yet'}</h2>
          <p>Upload one to use it here.</p>
        </div>
      )}
    </Modal>
  );
}

const TYPES: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

/**
 * Put one picture in the place of another, keeping the old file's name so every page that uses it
 * shows the new one. The picture is converted when the two are different kinds of file.
 */
export async function stageOver(target: string, from: string): Promise<boolean> {
  const ext = (p: string) => p.slice(p.lastIndexOf('.') + 1).toLowerCase();
  const want = ext(target);
  const same = want === ext(from) || (TYPES[want] && TYPES[want] === TYPES[ext(from)]);
  let blob: Blob;
  try {
    const response = await fetch(fileUrl(from));
    if (!response.ok || response.headers.get('content-type')?.startsWith('text/html')) throw new Error();
    blob = await response.blob();
  } catch {
    toast('That picture could not be read. Try again.', 'error');
    return false;
  }
  if (!same) {
    if (!TYPES[want]) {
      toast(`This spot needs a .${want} file. Choose one of those.`, 'error');
      return false;
    }
    try {
      const bmp = await createImageBitmap(blob);
      const canvas = document.createElement('canvas');
      canvas.width = bmp.width;
      canvas.height = bmp.height;
      const ctx = canvas.getContext('2d')!;
      if (TYPES[want] === 'image/jpeg') {
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, bmp.width, bmp.height);
      }
      ctx.drawImage(bmp, 0, 0);
      bmp.close();
      const out: Blob | null = await new Promise((res) => canvas.toBlob(res, TYPES[want], 0.88));
      if (!out) throw new Error('no picture');
      blob = out;
    } catch {
      toast('That picture could not be converted for this spot. Try a JPG or PNG.', 'error');
      return false;
    }
  }
  stageFile(target, { base64: toBase64(await blob.arrayBuffer()), url: URL.createObjectURL(blob), size: blob.size });
  return true;
}
