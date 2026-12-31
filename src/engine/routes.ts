/**
 * Works out which addresses a framework site serves, from its file names alone. Covers the
 * file-based routing of Next.js, Astro, SvelteKit, Nuxt, Remix / React Router and Gatsby.
 * Addresses with a variable part (a blog post by id) are left out: those are found by reading
 * the site map or by browsing the site.
 */

export interface Route {
  /** Address on the site, such as "/" or "/about". */
  url: string;
  /** Source file that makes the page. */
  file: string;
  /** What the page calls itself, when that is known. Without it the page is named after its address. */
  title?: string;
}

const PAGE_EXT = /\.(tsx|jsx|ts|js|mdx|md|astro|vue|svelte|html)$/i;

function clean(segments: string[]): string | null {
  const out: string[] = [];
  for (const s of segments) {
    if (!s) continue;
    if (/^\(.*\)$/.test(s)) continue; // route groups: (marketing)
    if (s.startsWith('@')) return null; // parallel route slots
    if (s.startsWith('_')) return null; // private folders
    if (/[[\]$:*]/.test(s)) return null; // variable parts
    out.push(s);
  }
  return '/' + out.join('/');
}

/**
 * `router` says the site names its pages in its own code, as a Vite site with React Router does. There a folder
 * called pages is only a habit, and the file names in it are not addresses.
 */
export function routesFromFiles(files: string[], router = false): Route[] {
  const found = new Map<string, string>();
  const add = (url: string | null, file: string) => {
    if (url === null) return;
    const u = url.length > 1 ? url.replace(/\/+$/, '') : url;
    if (!found.has(u)) found.set(u, file);
  };
  for (const file of files) {
    if (!PAGE_EXT.test(file) || /(^|\/)node_modules\//.test(file)) continue;
    let m: RegExpExecArray | null;

    // Next.js app router: app/about/page.tsx
    if ((m = /^(?:src\/)?app\/(.*?)\/?page\.(tsx|jsx|ts|js|mdx|md)$/.exec(file))) {
      add(clean(m[1].split('/')), file);
      continue;
    }
    // SvelteKit: src/routes/about/+page.svelte
    if ((m = /^src\/routes\/(.*?)\/?\+page\.(svelte|md|svx)$/.exec(file)) || (m = /^src\/routes\/(.*?)\/?\+page\.svelte$/.exec(file))) {
      add(clean(m[1].split('/')), file);
      continue;
    }
    // Remix and React Router: app/routes/about.tsx, app/routes/blog.posts.tsx, app/routes/_index.tsx
    if ((m = /^app\/routes\/(.+)\.(tsx|jsx|ts|js|mdx)$/.exec(file))) {
      const name = m[1].replace(/\/(route|index)$/, '');
      if (name.includes('/')) continue;
      const parts = name.split('.').filter((p) => p !== '_index' && p !== 'index');
      if (parts.some((p) => p.startsWith('$') || p.startsWith('_') || p.includes('[') || p.startsWith('api'))) {
        if (!(parts.length && parts.every((p) => !p.startsWith('$') && !p.includes('[')) && parts[0].startsWith('_') && parts.length > 1)) continue;
        add(clean(parts.slice(1)), file);
        continue;
      }
      add(clean(parts.map((p) => p.replace(/_$/, ''))), file);
      continue;
    }
    // Pages folders: Next.js pages router, Astro, Nuxt, Gatsby
    if ((m = /^(?:src\/|app\/)?pages\/(.+)\.(tsx|jsx|ts|js|mdx|md|astro|vue|html)$/.exec(file))) {
      if (router) continue;
      const parts = m[1].split('/');
      if (parts[0] === 'api') continue;
      const last = parts[parts.length - 1];
      if (/^_(app|document|error)$/.test(last) || /^(404|500)$/.test(last)) continue;
      if (last === 'index') parts.pop();
      add(clean(parts), file);
      continue;
    }
    // A single-page app: its one HTML file is the home page.
    if (file === 'index.html') add('/', file);
  }
  return [...found.entries()].map(([url, file]) => ({ url, file })).sort((a, b) => (a.url === '/' ? -1 : b.url === '/' ? 1 : a.url.localeCompare(b.url)));
}

/**
 * Astro content collections: a template such as src/pages/blog/[...slug].astro makes one page for
 * each file in src/content/blog. Lists those pages when the folder of the template and the folder
 * of the collection share a name, which is how Astro's own starters are laid out. Only file names
 * that Astro uses unchanged as the address are listed. The rest can still be opened by address.
 */
export function collectionRoutes(files: string[]): Route[] {
  const out = new Map<string, Route>();
  for (const page of files) {
    const m = /^src\/pages\/((?:[a-z0-9][a-z0-9_-]*\/)*)([a-z0-9][a-z0-9_-]*)\/\[(\.\.\.)?[A-Za-z_]\w*\]\.astro$/.exec(page);
    if (!m) continue;
    const [, above, name, rest] = m;
    const folder = `src/content/${name}/`;
    for (const file of files) {
      if (!file.startsWith(folder)) continue;
      const id = /^((?:[a-z0-9][a-z0-9_-]*\/)*[a-z0-9][a-z0-9_-]*)\.(?:md|mdx)$/.exec(file.slice(folder.length))?.[1].replace(/(^|\/)index$/, '');
      if (!id || (!rest && id.includes('/'))) continue;
      const url = `/${above}${name}/${id}`;
      if (!out.has(url)) out.set(url, { url, file });
    }
  }
  return [...out.values()].sort((a, b) => a.url.localeCompare(b.url));
}
