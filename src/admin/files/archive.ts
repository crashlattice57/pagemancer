import { zipSync, type Zippable } from 'fflate';
import { EXTENSIONS, LIMIT, decode, openSource, type Document } from './document.ts';

const maxBytes = 60 * 1024 * 1024;
const maxCount = 2500;
const tooBig = 'Choose a smaller site. We can open up to 2,500 files and 60 MB of unpacked content.';
const broken = 'This ZIP is damaged or uses an unsupported format. Extract it on your device and choose the folder.';
const excluded =
  /(^|\/)(?:\.git|node_modules|\.site-admin-data|\.env(?:\.[^/]*)?|\.ssh|\.npmrc|\.netrc|__MACOSX|\.DS_Store|[^/]+\.(?:pem|key|p12|pfx))(?:\/|$)/i;
export const photo = /\.(?:jpe?g|png|webp|gif)$/i;
const generated = /^(dist|build|_site|out|\.next)(\/|$)/i;
export type Files = Map<string, Uint8Array>;
export interface Site {
  files: Files;
  pages: string[];
  photos: string[];
  ignored: number;
  generatedCount: number;
  originalFolderIsBuild: boolean;
  kind: string;
}
export function safePath(path: string) {
  if (
    path.length > 1024 ||
    /[\\:*?"<>|\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(path) ||
    path
      .split('/')
      .some(
        (p) =>
          !p ||
          p.length > 255 ||
          /[. ]$/.test(p) ||
          /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(p) ||
          ['__proto__', 'constructor', 'prototype'].includes(p),
      )
  ) {
    throw Error('A filename can’t be used safely. Extract the ZIP, check the names and open the folder.');
  }
}
const table = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0);
  return n;
});
function checksum(bytes: Uint8Array) {
  let crc = -1;
  for (const b of bytes) crc = (crc >>> 8) ^ table[(crc ^ b) & 255];
  return (crc ^ -1) >>> 0;
}
type Part = { path: string; size: number; read: () => Promise<Uint8Array> };
// Check all paths and sizes first. A false ZIP size must never allocate more than the limit.
function zipParts(bytes: Uint8Array): Part[] {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const u16 = (i: number) => v.getUint16(i, true),
    u32 = (i: number) => v.getUint32(i, true);
  let end = bytes.length - 22;
  while (
    end >= Math.max(0, bytes.length - 65557) &&
    (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== bytes.length)
  )
    end--;
  if (end < Math.max(0, bytes.length - 65557) || u32(end + 4) || u16(end + 8) !== u16(end + 10)) throw Error(broken);
  const start = u32(end + 16);
  if (start + u32(end + 12) !== end) throw Error(broken);
  const parts: Part[] = [];
  let pos = start;
  for (let i = 0; i < u16(end + 10); i++) {
    if (pos + 46 > end || u32(pos) !== 0x02014b50) throw Error(broken);
    const flags = u16(pos + 8),
      mode = u16(pos + 10),
      crc = u32(pos + 16),
      packed = u32(pos + 20),
      size = u32(pos + 24);
    const offset = u32(pos + 42),
      type = (u32(pos + 38) >>> 16) & 0xf000;
    if (
      flags & 1 ||
      ![0, 8].includes(mode) ||
      ![0, 0x4000, 0x8000].includes(type) ||
      offset + 30 > start ||
      u32(offset) !== 0x04034b50 ||
      u16(offset + 8) !== mode
    )
      throw Error(broken);
    const name = (p: number, len: number) => decode(bytes.slice(p, p + len).buffer);
    const path = name(pos + 46, u16(pos + 28)),
      data = offset + 30 + u16(offset + 26) + u16(offset + 28);
    pos += 46 + u16(pos + 28) + u16(pos + 30) + u16(pos + 32);
    if (data + packed > start || path !== name(offset + 30, u16(offset + 26))) throw Error(broken);
    if (path.endsWith('/') && !size) {
      safePath(path.slice(0, -1));
      continue;
    }
    parts.push({
      path,
      size,
      async read() {
        let result = bytes.subarray(data, data + packed);
        if (mode === 8) {
          const reader = new Blob([result.slice()])
            .stream()
            .pipeThrough(new DecompressionStream('deflate-raw'))
            .getReader();
          result = new Uint8Array(size);
          let written = 0;
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            if (value.length > size - written) {
              await reader.cancel();
              throw Error(broken);
            }
            result.set(value, written);
            written += value.length;
          }
          if (written !== size) throw Error(broken);
        }
        if (result.length !== size || checksum(result) !== crc) throw Error(broken);
        return result;
      },
    });
  }
  if (pos !== end) throw Error(broken);
  return parts;
}
export async function fromZip(bytes: Uint8Array) {
  if (bytes.length > maxBytes + 4 * 1024 * 1024) throw Error(tooBig);
  try {
    return await collect(zipParts(bytes), false, true);
  } catch (e) {
    if (e instanceof RangeError || e instanceof TypeError || e instanceof DOMException) throw Error(broken);
    throw e;
  }
}
export async function fromFolder(files: File[]) {
  const originalFolderIsBuild = generated.test(files[0]?.webkitRelativePath.split('/')[0] || '');
  return collect(
    files.map((file) => ({
      path: file.webkitRelativePath.replace(/^[^/]+\//, '') || file.name,
      size: file.size,
      read: async () => new Uint8Array(await file.arrayBuffer()),
    })),
    originalFolderIsBuild,
  );
}
async function collect(parts: Part[], originalFolderIsBuild = false, zipped = false): Promise<Site> {
  const files: Files = new Map(),
    names = new Set<string>(),
    folders = new Set<string>();
  const included = parts.filter((f) => !excluded.test(f.path));
  const isPage = (path: string) => EXTENSIONS.split(',').some((ext) => path.toLowerCase().endsWith(ext));
  // A ZIP may wrap the project in one directory. Directory picks already
  // strip that level. A nested route like src/pages/build/ is always source.
  const top = included[0]?.path.split('/')[0] || '';
  const wrapped =
    zipped &&
    top &&
    !generated.test(top) &&
    !/^(src|app|pages|routes|content|public|assets|images|static)$/i.test(top) &&
    included.every((f) => f.path.startsWith(top + '/'));
  const output = (f: Part) => generated.test(wrapped ? f.path.slice(top.length + 1) : f.path);
  const generatedCount = included.filter(output).length;
  const notes = /(^|\/)(readme|changelog|license|contributing|agents|claude)\.md$/i;
  const hasSource = included.some((f) => !output(f) && !notes.test(f.path) && isPage(f.path) && f.size <= LIMIT);
  // Keep a standalone export editable. In a mixed project omit generated
  // copies so they cannot outrank source pages or exhaust the file limit.
  const keep = hasSource ? included.filter((f) => !output(f)) : included;
  let total = 0;
  if (keep.length > maxCount) throw Error(tooBig);
  for (const { path, size } of keep) {
    safePath(path);
    const key = path.normalize().toLowerCase();
    const segments = key.split('/');
    const duplicate = 'Two files would use the same name. Rename one and try again.';
    if (names.has(key) || folders.has(key)) throw Error(duplicate);
    names.add(key);
    while (segments.length > 1) {
      segments.pop();
      const parent = segments.join('/');
      if (names.has(parent)) throw Error(duplicate);
      folders.add(parent);
    }
    if ((total += size) > maxBytes) throw Error(tooBig);
  }
  for (const f of keep) files.set(f.path, await f.read());
  const paths = [...files.keys()];
  const rank = (p: string) =>
    (notes.test(p) ? 100 : 0) +
    (/^(.*\/)?(?:index\.html?|page\.[jt]sx|index\.astro|\+page\.svelte)$/i.test(p) ? 0 : 10) +
    p.split('/').length;
  const pages = paths
    .filter((p) => isPage(p) && files.get(p)!.length <= LIMIT)
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  const photos = paths.filter((p) => photo.test(p));
  if (!pages.length)
    throw Error(
      'No editable pages found. Choose a website folder with HTML, Markdown or component files up to 1.5 MB each.',
    );
  const kind = paths.some((p) => p.endsWith('.astro'))
    ? 'Astro'
    : paths.some((p) => p.endsWith('.vue'))
      ? 'Vue'
      : paths.some((p) => p.endsWith('.svelte'))
        ? 'Svelte'
        : paths.some((p) => /\.[jt]sx$/i.test(p))
          ? 'React'
          : pages.some((p) => /\.html?$/i.test(p))
            ? 'HTML'
            : 'Markdown';
  return {
    files,
    pages,
    photos,
    kind,
    ignored: parts.length - included.length,
    generatedCount: hasSource ? generatedCount : 0,
    originalFolderIsBuild: originalFolderIsBuild || (!hasSource && !!generatedCount),
  };
}
export function loadPage(site: Site, path: string): Promise<Document> {
  return openSource(path.split('/').pop()!, decode(site.files.get(path)!.slice().buffer));
}
export function pack(site: Site, changed: Files) {
  const bundle: Zippable = Object.create(null);
  let size = 0;
  for (const [path, bytes] of site.files) {
    const value = changed.get(path) ?? bytes;
    if ((size += value.length) > maxBytes) throw Error(tooBig);
    bundle[path] = value;
  }
  return zipSync(bundle, { level: 0 });
}
