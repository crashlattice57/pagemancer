import { type Site, type Files, photo } from './archive.ts';

// Build a read-only HTML preview from an inert template. Copy only presentation
// elements and local assets. Never attach an imported node to the editor.
const allowed = new Set(
  'header nav main section article aside footer div span p h1 h2 h3 h4 h5 h6 a strong b i em small ul ol li br hr img figure figcaption blockquote pre code table thead tbody tr th td dl dt dd time mark sup sub button label address details summary'.split(
    ' ',
  ),
);
const attrs = ['id', 'class', 'lang', 'dir', 'alt', 'width', 'height', 'colspan', 'rowspan'];
function local(site: Site, path: string, src: string) {
  if (!src || /^(?:\w+:|\/\/)/.test(src.trim())) return;
  try {
    const ref = decodeURIComponent(new URL(src, 'https://local.invalid/' + path).pathname.slice(1));
    if (site.files.has(ref)) return ref;
    const paths = [...site.files.keys()].filter((p) => p.endsWith('/' + ref));
    if (paths.length === 1) return paths[0];
  } catch {
    return;
  }
}
export async function preview(site: Site, path: string, body: string, updates: Files) {
  const template = document.createElement('template');
  template.innerHTML = body;
  const result = document.createElement('div');
  let remaining = 16 * 1024 * 1024;
  let nodes = 0;
  async function append(node: Node, parent: HTMLElement, level: number) {
    if (++nodes > 25000 || level > 100)
      throw Error('This page is too complex for a preview. Check the wording in Pages.');
    if (node.nodeType === 3) {
      parent.append(node.textContent || '');
      return;
    }
    if (!(node instanceof Element)) return;
    const tag = node.localName;
    if (tag === 'style' || (tag === 'link' && node.getAttribute('rel') === 'stylesheet')) {
      const file = tag === 'link' ? local(site, path, node.getAttribute('href') || '') : undefined;
      const css =
        tag === 'style'
          ? node.textContent || ''
          : file?.endsWith('.css')
            ? new TextDecoder().decode(site.files.get(file))
            : '';
      if (css.length > 500000 || /<\/style|@import|url\s*\(/i.test(css)) return;
      const style = document.createElement('style');
      style.textContent = css;
      parent.append(style);
      return;
    }
    if (!allowed.has(tag)) return;
    const el = document.createElement(tag);
    for (const a of attrs) if (node.hasAttribute(a)) el.setAttribute(a, node.getAttribute(a)!);
    if (tag === 'img') {
      const file = local(site, path, node.getAttribute('src') || '');
      if (file && photo.test(file)) {
        const bytes = updates.get(file) ?? site.files.get(file)!;
        if (bytes.length <= remaining) {
          remaining -= bytes.length;
          const type = 'image/' + file.split('.').pop()!.toLowerCase().replace(/^jpg$/, 'jpeg');
          el.setAttribute(
            'src',
            await new Promise<string>((ok, fail) => {
              const reader = new FileReader();
              reader.onload = () => ok(String(reader.result));
              reader.onerror = () => fail(Error('Picture unavailable.'));
              reader.readAsDataURL(new Blob([bytes.slice()], { type }));
            }),
          );
        }
      }
    }
    parent.append(el);
    for (const child of node.childNodes) await append(child, el, level + 1);
  }
  for (const node of template.content.childNodes) await append(node, result, 0);
  return (
    "<!doctype html><meta charset=\"utf-8\"><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'\"><style>body{overflow-wrap:anywhere}img{max-width:100%}</style>" +
    result.innerHTML
  );
}
