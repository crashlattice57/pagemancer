/** What people are told when words can't be changed, in the editor, in a request, in a note for a coding agent and by `doctor`. */
import type { PageWhy, Why } from './why.ts';

const spot = (w: Why) => (w.file ? w.file + (w.line ? `, line ${w.line}` : '') : '');
const list = (names: string[]) => (names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1]);

/** One or two sentences on one piece of wording. */
export function sayWhy(w: Why, services: string[] = []): string {
  const at = spot(w);
  switch (w.why) {
    case 'pieces':
      return `The site's code joins these words together from pieces${at ? ` in ${at}` : ''}.`;
    case 'part':
      return `These words are part of a longer text in ${at}: “${w.says}”`;
    case 'changed':
      return `The site changes how these words are written before it shows them. In ${at}, they are “${w.says}”.`;
    case 'older':
      return `The files say something slightly different: “${w.says}” (${at}). This page may be from a newer or older version of the site.`;
    case 'folder':
      return `These words are in ${at}. Pagemancer isn't set to read that ${w.file?.includes('/') ? 'folder' : 'file'}.`;
    case 'file':
      return `These words are in ${at}. Pagemancer can't change words in this kind of file yet.`;
    case 'code':
      return `These words are in ${at}, written in a way Pagemancer leaves alone so the page doesn't break.`;
    case 'number':
      return at ? `This is a number the site fills in. The same number is in ${at}.` : 'This is a number, a date or a sign that the site fills in by itself.';
    case 'owner':
      return 'Only an owner can change this one. That goes for prices and other numbers, and for some sentences the code puts together.';
    case 'none':
      return `These words aren't in the files this page is made from. ${services.length ? `This site uses ${list(services)}, so they may be kept there.` : 'They may come from a database or another service.'}`;
  }
}

/** What is going on with the whole page, and what to do about it. */
export function sayPage(p: PageWhy, counts: { total: number; editable: number }): { title: string; text: string; fix: string } {
  const places = list(p.places ?? []);
  switch (p.cause) {
    case 'missing':
      return { title: 'Your site has no page at this address', text: 'It answered “not found”, so there are no words of yours here to change.', fix: 'Check the address, or choose another page.' };
    case 'copy':
      return { title: 'Your site has this page twice', text: `This address shows ${p.places![0]}, a finished page that was left behind. Your site's code makes the same page from ${p.places![1]}.`, fix: `Remove or rename ${p.places![0]}, then open this page again.` };
    case 'older':
      return {
        title: 'This page and the files are two versions of your site',
        text: p.example?.apart ? `The page says “${p.example.page}”, which isn't in the files. ${p.example.file} says “${p.example.says}”, which isn't on the page.`
          : p.example ? `For example, the page says “${p.example.page}” and ${p.example.file} says “${p.example.says}”.` : 'Many of the words are almost the same, but not quite.',
        fix: 'Bring the files up to date with the site you see here, then open this page again.',
      };
    case 'folder':
      return { title: "Many of this page's words are in files Pagemancer isn't set to read", text: `They are in ${places}.`, fix: 'Add that to "sourceDirs" in site-admin.config.json, then start Pagemancer again.' };
    case 'file':
      return { title: "Many of this page's words are in files Pagemancer can't change yet", text: `They are in ${places}.`, fix: 'Ask for a change, or have them changed in those files.' };
    case 'pieces':
      return { title: "The site's code puts many of this page's words together", text: places ? `The pieces are in ${places}.` : 'They are not written out as whole sentences in the files.', fix: 'A developer or a coding agent can write them out as plain sentences. After that you can change them here.' };
    case 'service':
      return { title: "Many of this page's words aren't in the site's files", text: `This site uses ${list(p.services!)}, so they are probably kept there.`, fix: 'Change them there, and the page follows.' };
    case 'unknown':
      return { title: "Many of this page's words aren't in the site's files", text: 'They may come from a database or another service. Or these are the files of another site.', fix: 'Check that Pagemancer runs in the folder of the site you see here.' };
    case 'mixed':
      return { title: `${counts.editable} of ${counts.total} pieces of text on this page can be changed here`, text: 'There is more than one reason for the rest.', fix: 'Click any words to see why they can’t be.' };
  }
}

export interface FixedText extends Partial<Why> {
  text: string;
}

const cut = (text: string, most: number) => (text.length > most ? text.slice(0, most - 1) + '…' : text);
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

/** The request form, filled in with what is known. The person adds what it should say. */
export function requestText(words: string, why?: Why, services: string[] = []): string {
  return `The words “${cut(oneLine(words), 600)}” should say:\n\n\n\n${why ? `What Pagemancer found: ${sayWhy(why, services)}` : ''}`.trimEnd();
}

/** The same for a whole page. */
export function requestPage(cause: PageWhy, counts: { total: number; editable: number }): string {
  const said = sayPage(cause, counts);
  return `I would like to change:\n\n\n\nWhat Pagemancer found: ${said.title}. ${said.text}`;
}

/** A note to paste into a coding agent, which can change the files this editor can't. */
export function agentText(o: { page: string; fixed: FixedText[]; cause?: PageWhy | null; services?: string[]; counts?: { total: number; editable: number } }): string {
  const one = o.fixed.length === 1 && !o.cause;
  const out = [`I edit this website's words with Pagemancer, which changes text in the site's own files. ${one ? 'This text' : 'Some text'} on the page ${o.page} can't be changed with it.`, ''];
  if (o.cause && o.counts) {
    const said = sayPage(o.cause, o.counts);
    out.push(`What it found: ${said.title}. ${said.text}`, `What it suggests: ${said.fix}`, '');
  }
  if (o.fixed.length) {
    out.push(one ? 'The text:' : 'The text, with what was found for each:');
    for (const f of o.fixed.slice(0, 40)) out.push(`- “${cut(oneLine(f.text), 300)}”${f.why ? `\n  ${sayWhy(f as Why, o.services)}` : ''}`);
    if (o.fixed.length > 40) out.push(`- and ${o.fixed.length - 40} more`);
    out.push('');
  }
  out.push(
    'Please find where this text really comes from, and check what was found before you rely on it.',
    "Where it is in this project's files, write each sentence out as one plain piece of text (between tags, or as one string), so Pagemancer can find it. Keep the page looking and working exactly as it does now, and change no wording.",
    'Where it comes from a database or another service, change nothing and tell me where I can edit it.',
  );
  return out.join('\n');
}
