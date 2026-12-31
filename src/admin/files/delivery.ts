import { type Files, type Site, pack, photo, safePath } from './archive.ts';

// Hosting updates contain only existing, edited HTML files and pictures.
// The original ZIP's enclosing folder is not itself part of the web root.
export function webRoot(site: Site): string | undefined {
  if (site.kind !== 'HTML' || site.generatedCount || site.originalFolderIsBuild) return;
  const paths = [...site.files.keys()];
  if (paths.some((p) => /(^|\/)(?:package\.json|composer\.json|[^/]+\.(?:php|aspx|jsp|erb))$/i.test(p))) return;
  if (site.files.has('index.html')) return '';
  const top = paths[0]?.split('/')[0];
  if (top && paths.every((p) => p.startsWith(top + '/')) && site.files.has(top + '/index.html')) return top + '/';
}
export function hostingPaths(site: Site, edits: Files): string[] {
  const root = webRoot(site);
  if (root === undefined || !edits.size) throw Error('Open an existing plain HTML site with index.html at the top.');
  return [...edits.keys()].map((path) => {
    const name = path.slice(root.length);
    safePath(name);
    if (
      !path.startsWith(root) ||
      !site.files.has(path) ||
      (!/\.html?$/i.test(name) && !photo.test(name)) ||
      /(^|\/)(?:\.|private(?:\/|$)|pagemancer\/|site-admin\/)/i.test(path)
    ) {
      throw Error('This edit needs the original project. Download a working copy instead.');
    }
    return name;
  });
}
function identical(a: Uint8Array, b: Uint8Array | undefined) {
  return b && a.length === b.length && a.every((n, i) => n === b[i]);
}
export function delivery(site: Site, edits: Files, latest: Site) {
  const paths = hostingPaths(site, edits);
  const root = webRoot(site)!;
  const other = webRoot(latest);
  if (other === undefined) {
    throw Error(
      'Choose a ZIP with index.html at the top of a plain HTML site. For projects with server code or a build step, download a working copy and publish it as usual.',
    );
  }
  if (!identical(site.files.get(root + 'index.html')!, latest.files.get(other + 'index.html'))) {
    throw Error('The home page doesn’t match. Open the latest website copy and make your changes there.');
  }
  const originals: Files = new Map(),
    changes: Files = new Map();
  for (const name of paths) {
    const before = site.files.get(root + name)!;
    if (!identical(before, latest.files.get(other + name))) {
      throw Error(name + ' changed or is missing. Open the latest copy and reapply your edits to keep the newer work.');
    }
    originals.set(name, before);
    changes.set(name, edits.get(root + name)!);
  }
  const subset = { ...site, files: originals };
  return { paths, update: pack(subset, changes), restore: pack(subset, new Map()) };
}
