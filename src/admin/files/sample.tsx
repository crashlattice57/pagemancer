import { useEffect, useState } from 'preact/hooks';
import type { Site } from './archive.ts';
import { exportPage, type Document } from './document.ts';
import { preview } from './preview.ts';

declare const SAMPLE_CSS: string;
declare const SAMPLE_PICTURE: string;
// Private characters mark each editable phrase on its way through the same writer and preview a real page uses.
const [OPEN, MID, END] = ['\uE000', '\uE001', '\uE002'];
const look = `<style>[data-i]{cursor:text;border-radius:3px;outline:2px dashed transparent;outline-offset:5px;transition:outline-color .12s}
[data-i]:hover,[data-i]:focus{outline:2px solid #3157f5}body{padding:0 4px 20px}.edited{background:#ffe59a}@media(hover:none){[data-i]{cursor:pointer;text-decoration:underline dotted #3157f5aa 2px;text-underline-offset:.2em}}</style>`;

/** The sample page as a visitor would see it. Clicking words opens the same wording form as the list. */
export function SamplePage({ doc, values, pick }: { doc: Document; values: string[]; pick: (i: number) => void }) {
  const [html, setHtml] = useState('');
  useEffect(() => {
    let current = true;
    const marked = values.map((v, i) => (doc.source!.entries[i].kind === 'markup-text' ? OPEN + i + MID + v + END : v));
    const site = { files: new Map([['css/style.css', new TextEncoder().encode(SAMPLE_CSS)]]) } as unknown as Site;
    void preview(site, 'index.html', exportPage(doc, marked), new Map()).then((page) => {
      if (!current) return;
      const words = new RegExp(OPEN + '(\\d+)' + MID + '([^' + END + ']*)' + END, 'g');
      setHtml(
        page.replace(words, (_, i, text) => `<span data-i="${i}" role="button" tabindex="0"${values[i] !== doc.lines[i].text ? ' class="edited"' : ''}>${text}</span>`) + look,
      );
    });
    return () => { current = false; };
  }, [doc, values]);
  function ready(frame: HTMLIFrameElement) {
    const page = frame.contentDocument;
    if (!page?.body.childElementCount) return;
    const fit = () => { frame.style.height = page.body.scrollHeight + 2 + 'px'; };
    for (const img of page.querySelectorAll('img')) { img.onload = fit; img.src = SAMPLE_PICTURE; }
    const choose = (e: Event) => {
      const el = (e.target as Element).closest?.('[data-i]');
      if (el) { e.preventDefault(); pick(Number(el.getAttribute('data-i'))); }
    };
    page.addEventListener('click', choose);
    page.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') choose(e); });
    fit();
    frame.contentWindow!.addEventListener('resize', fit);
  }
  // Same origin lets this window hear the clicks. Without allow-scripts nothing inside the page can run.
  return <iframe class="sample" sandbox="allow-same-origin" title="Sample page. Choose any words to change them." srcDoc={html} onLoad={(e) => ready(e.currentTarget)} />;
}
