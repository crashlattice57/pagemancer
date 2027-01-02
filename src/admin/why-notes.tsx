/** What is shown about words on a page that can't be changed here: on the page as a whole, on one piece, and as a list. */
import type { PageReport, Why } from '../engine/why.ts';
import { agentText, requestPage, requestText, sayPage, sayWhy } from '../engine/why-words.ts';
import { askFor } from './ask.ts';
import type { Piece } from './editor/live-editor.ts';
import { toast } from './store.ts';
import { Btn, copyText } from './ui.tsx';

export type Known = PageReport & { url: string; words: Map<string, Why> };
export interface Counts {
  total: number;
  editable: number;
}

const wordsOf = (p: Piece) => p.original.replace(/\s+/g, ' ').trim();

async function copyNote(text: string): Promise<void> {
  if (await copyText(text)) toast('Copied. Paste it into your coding agent.');
  else toast('That could not be copied. Try again.', 'error');
}

/** The page itself can't be edited much. Said once, over the page, with what to do. */
export function PageNotice({ known, counts, page, owner, onShow, onClose }: { known: Known; counts: Counts; page: string; owner: boolean; onShow: () => void; onClose: () => void }) {
  const said = sayPage(known.page!, counts);
  const fixed = [...known.words].map(([text, why]) => ({ text, ...why }));
  return (
    <div class="why-page" role="status">
      <div class="head">
        <b>{said.title}</b>
        <Btn kind="quiet" size="sm" icon="x" label="Close" onClick={onClose} />
      </div>
      <p>{said.text}{owner ? <> <b>{said.fix}</b></> : null}</p>
      <div class="row wrap" style="gap:6px">
        {owner ? <Btn size="sm" kind="primary" icon="copy" onClick={() => void copyNote(agentText({ page, fixed, cause: known.page, services: known.services, counts }))}>Copy for your coding agent</Btn>
          : <Btn size="sm" kind="primary" onClick={() => askFor(page, requestPage(known.page!, counts))}>Ask for a change</Btn>}
        {fixed.length ? <Btn size="sm" onClick={onShow}>Show the words</Btn> : null}
      </div>
    </div>
  );
}

/** Two ways on from words that can't be changed here. */
export function NextSteps({ page, text, why, services, owner }: { page: string; text: string; why?: Why; services?: string[]; owner: boolean }) {
  return (
    <div class="row wrap" style="gap:6px">
      <Btn size="sm" kind={owner ? '' : 'primary'} onClick={() => askFor(page, requestText(text, why, services))}>Ask for a change</Btn>
      {owner ? <Btn size="sm" icon="copy" onClick={() => void copyNote(agentText({ page, fixed: [{ text, ...why }], services }))}>Copy for your coding agent</Btn> : null}
    </div>
  );
}

const GROUPS: [string, Why['why'][]][] = [
  ['In the files, but not as one plain sentence', ['pieces', 'part', 'changed', 'code']],
  ['In files Pagemancer does not read or change', ['folder', 'file']],
  ['The files say something slightly different', ['older']],
  ["Not in the site's files", ['none']],
  ['Only an owner can change these', ['owner']],
  ['Numbers and signs', ['number']],
];

/** Every piece of wording on the page that can't be changed here, by reason. */
export function FixedPanel({ pieces, known, counts, page, owner, onPick, onClose }: { pieces: Piece[]; known: Known | null; counts: Counts; page: string; owner: boolean; onPick: (p: Piece) => void; onClose: () => void }) {
  const seen = new Set<string>();
  const list = pieces.flatMap((piece) => {
    const text = wordsOf(piece);
    if (!text || seen.has(text)) return [];
    seen.add(text);
    return [{ piece, text, why: piece.ownerOnly ? { why: 'owner' as const } : known?.words.get(text) }];
  });
  return (
    <aside class="ed-panel why-list">
      <header>
        <h2>Words you can't change here</h2>
        <Btn kind="quiet" size="sm" icon="x" label="Close" onClick={onClose} />
      </header>
      <div class="content">
        <p class="small muted">{counts.editable} of {counts.total} pieces of text on this page can be changed. {list.length ? 'These are the rest.' : 'There is nothing left over.'}</p>
        {owner && list.length ? <Btn icon="copy" onClick={() => void copyNote(agentText({ page, fixed: list.map(({ text, why }) => ({ text, ...why })), cause: known?.page, services: known?.services, counts }))}>Copy the list for your coding agent</Btn> : null}
        {GROUPS.map(([title, kinds]) => {
          const mine = list.filter(({ why }) => kinds.includes(why?.why ?? 'none'));
          return mine.length ? (
            <section key={title}>
              <h3>{title} <span class="muted">({mine.length})</span></h3>
              {mine.slice(0, 60).map(({ piece, text, why }) => (
                <button key={text} type="button" class="why-item" onClick={() => onPick(piece)}>
                  <b>{text}</b>
                  {why ? <span>{sayWhy(why, known?.services)}</span> : null}
                </button>
              ))}
              {mine.length > 60 ? <p class="small muted">And {mine.length - 60} more.</p> : null}
            </section>
          ) : null;
        })}
      </div>
    </aside>
  );
}
