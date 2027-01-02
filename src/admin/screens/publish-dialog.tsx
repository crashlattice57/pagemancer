/** Review everything that is waiting, leave single changes out, publish, and watch it go live. */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { ImpactMap } from '../../engine/impact.ts';
import { needsSharedNotice, scopeFor, shownScope, type PagesKnown } from '../../engine/impact-scope.ts';
import { get } from '../api.ts';
import { componentValues, type EditableComponent } from '../../engine/components.ts';
import { ScopeNotice } from '../shared-content.tsx';
import { frontmatter } from '../../engine/live-normalize.ts';
import type { Conflict } from '../../engine/merge.ts';
import { applySome, changedWords, changesBetween, plainText } from '../../engine/merge.ts';
import { afterCommit, notSavedSaid, describe, incompleteSaid, leftOut, publish, rebase, saveForPublish, UNCHECKED, waitUntilLive, type PendingConflict } from '../publish.ts';
import { stuckTrouble } from '../live-store.ts';
import { LostNotice } from '../lost-words.tsx';
import { discardDraft, getState, onlyLists, pickAgain, unstageFile, useStore, type Draft } from '../store.ts';
import { discardPage, discardUnsavedIn, inNewPage, stuckInReview } from '../new-page.ts';
import { Btn, Confirm, Field, Modal, Trouble, bytes, openPage } from '../ui.tsx';
import { codeWords, fileLabel, siteBase } from '../lib.ts';
import { pageUrlFor } from './editor.tsx';
import { pageFromHash } from '../editor/live-editor.ts';
import { words } from '../wording.ts';
import { firstTry, LocalDone } from './local-done.tsx';
import { isStylesheet } from '../../engine/theme.ts';
import { designChanges, type DesignChange } from '../dials.ts';

interface Row {
  before: string;
  after: string;
  /** Changes that only touch markup, not words. */
  quiet: boolean;
  /** Design values changed by this row: what each is called, and a color to show beside the old and the new one. */
  design?: DesignChange[];
}

/**
 * The changes to a stylesheet as design values: "Brand color", with what it was and what it is now.
 * One row for each change that can be left out by itself. Null when something other than design
 * values changed, which is then listed the ordinary way.
 */
function designRows(path: string, base: string, content: string): Row[] | null {
  const edits = designChanges(path, base, content);
  if (!edits) return null;
  const lineOf = (at: number) => base.slice(0, at).split('\n').length - 1;
  const rows = changesBetween(base, content).map((c) => {
    const design = edits.filter((e) => lineOf(e.start) >= c.hunk.aStart && lineOf(e.start) < c.hunk.aEnd);
    return { before: design.map((d) => d.was).join(', '), after: design.map((d) => d.now).join(', '), quiet: false, design };
  });
  return rows.every((r) => r.design.length) ? rows : null;
}

function rowsFor(base: string, content: string): Row[] {
  return changesBetween(base, content).map((c) => {
    const before = plainText(c.before);
    const after = plainText(c.after);
    const words = changedWords(before, after);
    return { before: words.was, after: words.now, quiet: before === after };
  });
}

/** The same list for a code file: only the wording that changed, never the code around it. */
function codeRows(base: string, content: string, layout?: EditableComponent): Row[] {
  if (layout && changesBetween(base, content).length === 1) {
    const before = componentValues(layout, base);
    const after = componentValues(layout, content);
    const labels = new Map(layout.fields[0].options!.map(o => [o.value, o.label]));
    const describeOrder = (order: string) => order.split(',').map(id => labels.get(id)).join(' → ');
    if (before && after) return [{ before: describeOrder(before.order), after: describeOrder(after.order), quiet: false }];
  }
  return changesBetween(base, content).map((c) => {
    const w = codeWords(c.before, c.after);
    return { before: w.was, after: w.now, quiet: false };
  });
}

const DID = { copy: 'copied', remove: 'removed', up: 'moved earlier', down: 'moved later' } as const;

/** Parts that were copied, moved or removed, then the wording changed around them. They go out together. */
function partRows(d: Draft): Row[] {
  const rows = (d.steps || []).map((s) => {
    const said = `${s.label} ${DID[s.op]}${s.words ? `: ${s.words}` : ''}`;
    return s.op === 'remove' ? { before: said, after: 'Removed', quiet: false } : { before: '', after: said, quiet: false };
  });
  const early = (d.steps || []).some((s) => s.texts.length) ? [{ before: '', after: 'Wording changed in the same place', quiet: false }] : [];
  return [...rows, ...early, ...codeRows(d.shape!, d.content)];
}

const isCode = (path: string) => !/\.html?$/i.test(path);

/** Whether every single change of a page is switched off, so the page stays out of the publish. */
function allOffIn(d: Draft | undefined, off: Record<string, boolean>): boolean {
  if (!d || d.baseSha === null) return false;
  const n = changesBetween(d.baseContent, d.content).length;
  return n > 0 && Array.from({ length: n }, (_, i) => off[`${d.path}#${i}`]).every(Boolean);
}

/** Whether what goes out leaves the settings at the top of a post alone, such as its title. */
function bodyOnly(d: Draft, off: Record<string, boolean>): boolean {
  const keep = changesBetween(d.baseContent, d.content).map((_, i) => !off[`${d.path}#${i}`]);
  const next = keep.every(Boolean) ? d.content : applySome(d.baseContent, d.content, keep);
  return frontmatter(d.baseContent)?.[1] === frontmatter(next)?.[1];
}

function clip(s: string, n = 260): string {
  return s.length > n ? s.slice(0, n).trimEnd() + '…' : s;
}

export function PublishDialog({ onClose }: { onClose: () => void }) {
  const drafts = useStore((s) => s.drafts);
  const staged = useStore((s) => s.staged);
  const site = useStore((s) => s.site);
  const findingPages = useStore((s) => s.findingPages);
  const opened = useStore((s) => s.opened);
  const boot = useStore((s) => s.boot)!;
  const unsaved = useStore((s) => s.live);
  const [tossing, setTossing] = useState<{ paths: string[]; page: boolean; unsavedOnly?: boolean } | null>(null);
  const [removed, setRemoved] = useState('');
  const [nudge, setNudge] = useState(false);
  const consentBox = useRef<HTMLLabelElement>(null);
  const [off, setOff] = useState<Record<string, boolean>>({});
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [need, setNeed] = useState<PendingConflict[] | null>(null);
  const [choices, setChoices] = useState<Record<string, ('mine' | 'theirs')[]>>({});
  const [done, setDone] = useState<{ path: string | null; live: 'waiting' | 'yes' | 'slow' | 'unchecked' | 'building' | 'local'; merged: string[]; held?: boolean; incomplete?: string[]; commit?: string; hosted?: boolean } | null>(null);
  const [waited, setWaited] = useState(0);
  const [notice, setNotice] = useState('');
  const [impact, setImpact] = useState<ImpactMap | null>(null);
  const checkSource = boot.mode === 'source' && Object.keys(drafts).length > 0 && !done;
  // Review can be opened from the dashboard after a reload. Always ask about the
  // current site, since another page might now import the edited component.
  useEffect(() => {
    if (!checkSource) return;
    let active = true;
    setImpact(null);
    get<{ impact?: ImpactMap }>('source/index?scope=1')
      .then(r => { if (active) setImpact(r.impact || {}); })
      .catch(() => { if (active) setImpact({}); });
    return () => { active = false; };
  }, [checkSource, drafts, site?.head]);

  const pages = site?.pages || [];
  const list = useMemo(
    () =>
      Object.values(drafts)
        .sort((a, b) => a.path.localeCompare(b.path))
        .filter((d) => !onlyLists(d))
        .map((d) => ({ d, rows: d.steps?.length && !d.page ? partRows(d) : (isStylesheet(d.path) && designRows(d.path, d.baseContent, d.content)) || (boot.mode === 'source' && isCode(d.path) ? codeRows(d.baseContent, d.wording ?? d.content, site?.layouts?.find(l => l.file === d.path)) : rowsFor(d.baseContent, d.content)), page: pages.find((p) => p.path === d.path) })),
    [drafts, site],
  );
  /** Pages that carry exactly the same edits (a footer changed everywhere) are shown once. */
  const blocks = useMemo(() => {
    if (boot.mode === 'source') return list.map(item => ({ items: [item] }));
    const bySig = new Map<string, typeof list>();
    for (const item of list) {
      const sig = item.d.baseSha === null ? `new:${item.d.path}` : item.rows.map((r) => `${r.before}\u0001${r.after}\u0001${r.quiet}`).join('\u0002');
      bySig.set(sig, [...(bySig.get(sig) || []), item]);
    }
    const single: { items: typeof list }[] = [];
    const shared: { items: typeof list }[] = [];
    for (const items of bySig.values()) {
      if (items.length >= 3) shared.push({ items });
      else for (const it of items) single.push({ items: [it] });
    }
    return [...single, ...shared];
  }, [list]);
  const files = Object.entries(staged);
  /** Pictures that go out with this publish. One that has to be picked again stays behind. */
  const sending = files.filter(([, f]) => !pickAgain(f)).length;
  /** Files held back because the site refused a change or a new page is missing a part, each with the file that holds it back. */
  const out = useMemo(() => leftOut(drafts, Object.keys(unsaved.stuck)), [drafts, unsaved]);
  /** Wording that has not been saved and has no row of its own above: a first change, or the list a new page is added to. */
  const extras = [...new Set([...Object.keys(unsaved.stuck), ...unsaved.waiting])].filter((f) => !list.some((x) => x.d.path === f)).sort();
  const total = list.length + files.length + extras.length;
  /** Words that could not be put back after a code change. They are shown here too, and do not hold up the rest. */
  const lost = useStore((s) => s.lost.length);
  const checking = checkSource && !impact;
  const addresses = useMemo(() => [...(site?.routes || []), ...opened], [site, opened]);
  const scopeOf = (d: Draft, o: Record<string, boolean>) => scopeFor(d.path, impact || undefined, addresses, bodyOnly(d, o));
  const review = useMemo(() => {
    const scopes = new Map<string, ReturnType<typeof scopeFor>>();
    const replacing = new Set<string>();
    // The list of pages this review was opened with. The publish is judged against the same one.
    // A page that was made here and is not published yet is a page too.
    const known: PagesKnown = { finding: findingPages, count: (site?.routes?.length ?? 0) + list.filter((x) => x.d.page).length };
    if (boot.mode === 'source') {
      for (const { d } of list) if (d.baseSha !== null) scopes.set(d.path, scopeOf(d, off));
      for (const [path, f] of Object.entries(staged)) {
        // A picture that has to be picked again is not published, so there is nothing to confirm for it.
        if (!pickAgain(f) && (!site || site.media.some(m => m.path === path))) replacing.add(path);
      }
    }
    return { scopes, replacing, known };
  }, [boot.mode, list, staged, site, addresses, impact, findingPages, off]);
  const [consent, setConsent] = useState<{ review: typeof review; off: typeof off } | null>(null);
  const needsConsent = !!review.replacing.size || [...review.scopes].some(([path, scope]) => needsSharedNotice(scope, review.known) && !allOff(path));
  const confirmed = consent?.review === review && consent.off === off;
  const nameOf = (path: string) => {
    const p = pages.find((x) => x.path === path);
    if (p) return p.h1 || p.title || path;
    if (boot.mode !== 'source') return path;
    const layout = site?.layouts?.find(l => l.file === path);
    if (layout) return layout.label;
    if (path === 'index.html') return 'Whole site';
    // Colors, fonts and sizes are called what the editor calls them, not by the file they are written in.
    if (isStylesheet(path)) return Object.keys(drafts).some((x) => x !== path && isStylesheet(x)) ? `Design (${fileLabel(path)})` : 'Design';
    const label = fileLabel(path);
    // Two files can share a name ("Parks" the page and "Parks" the list behind it): tell them apart by folder.
    const twins = Object.keys(drafts).filter((x) => x !== path && fileLabel(x) === label).length;
    const folder = path.split('/').slice(-2, -1)[0];
    return twins && folder ? `${label} (${folder})` : label;
  };

  async function run() {
    if (busy || checking) return;
    if (needsConsent && !confirmed) {
      // Say why nothing happened, where the answer is.
      setNudge(true);
      consentBox.current?.scrollIntoView({ block: 'center' });
      return;
    }
    setBusy(true);
    setError('');
    setRemoved('');
    /** Files whose change reaches more than one page: what the tick below the list covers. */
    const shared = (ds: Record<string, Draft>, o: Record<string, boolean>) =>
      boot.mode !== 'source' ? [] : Object.values(ds).filter((d) => !onlyLists(d) && d.baseSha !== null && !allOffIn(d, o) && needsSharedNotice(scopeOf(d, o), review.known)).map((d) => d.path);
    // The list is checked first, then wording typed a moment ago is saved. That save changes the
    // list by itself, which is no reason to stop: what goes out is worked out from the list as it is now.
    const step = await saveForPublish({ drafts, staged, site }, off, shared);
    if (!step.go) {
      setBusy(false);
      if (step.why === 'confirm') {
        // The save added a change that reaches other pages. The tick did not cover it.
        setConsent(null);
        setNudge(true);
      } else setError(step.why === 'unsaved' ? notSavedSaid(getState().live.waiting) : 'This list changed while it was open. Look it over once more, then publish.');
      return;
    }
    const sent = step.off;
    if (sent !== off) setOff(sent);
    const latest = getState().drafts;
    const going = Object.values(latest).filter((d) => !onlyLists(d) && !allOffIn(d, sent)).map((d) => d.path).sort((a, b) => a.localeCompare(b));
    const anyOff = (path: string) => Object.keys(sent).some((k) => sent[k] && k.startsWith(path + '#'));
    // Publish only the changes left switched on. The rest stay here as unpublished changes.
    const r = await publish(note.trim() || describe(going, pages, sending), undefined, (d, attempt) => {
      if (attempt > 0 && boot.mode === 'source') return 'stale';
      if (!anyOff(d.path)) return d.content;
      if (attempt > 0) return 'stale';
      const rows = changesBetween(d.baseContent, d.content);
      const part = applySome(d.baseContent, d.content, rows.map((_, i) => !sent[`${d.path}#${i}`]));
      return part === d.baseContent ? 'skip' : part;
    });
    setBusy(false);
    if (!r.ok) {
      if (r.needChoice) {
        setNeed(r.needChoice);
        return;
      }
      if (r.merged && r.merged.length) setOff({});
      if (r.removed) setRemoved(r.removed);
      setError(r.error === 'There is nothing to publish.' ? 'Every change is switched off. Switch at least one on to publish.' : r.error || 'Publishing did not work. Try again.');
      return;
    }
    setOff({});
    // Saved but not on the live site yet: the notice that stays on screen says so, and this dialog would only say "Published".
    if (!afterCommit(r, '')) return onClose();
    const held = Object.keys(getState().live.stuck).length > 0;
    const incomplete = r.incomplete || [];
    const first = (r.published || []).find((p) => pages.some((x) => x.path === p) || /\.html?$/.test(p)) || null;
    // A site built from code rebuilds itself after a change, and there is no single file to watch for.
    const rebuilds = !r.live && boot.mode === 'source' && (r.published || []).some((p) => latest[p]);
    // On a developer's own computer nothing is live and nothing rebuilds: the change is a commit in the folder.
    if (boot.local) return setDone({ path: first, live: 'local', commit: r.commit, merged: r.merged || [], held, incomplete, hosted: firstTry(boot) });
    setDone({ path: first, live: first ? 'waiting' : rebuilds ? 'building' : 'yes', merged: r.merged || [], held, incomplete });
    if (first) {
      const live = await waitUntilLive(first, setWaited);
      setDone({ path: first, live, merged: r.merged || [], held, incomplete });
    }
  }

  function allOff(path: string): boolean {
    const item = list.find((x) => x.d.path === path);
    if (!item || item.d.baseSha === null || !item.rows.length) return false;
    return item.rows.every((_, i) => off[`${path}#${i}`]);
  }

  function resolve() {
    for (const n of need || []) {
      const d = getState().drafts[n.path];
      if (!d) continue;
      const picks = n.conflicts.map((_, i) => (choices[n.path] && choices[n.path][i]) || 'mine');
      rebase(d, n.theirs, n.theirSha, picks);
    }
    setNeed(null);
    setOff({});
    setChoices({});
    setNotice('Your changes are now combined with the latest code change. Look over the list, then publish.');
  }

  if (done) {
    const open = /^#\/live\//.test(location.hash) ? pageFromHash(location.hash) : '/';
    const address = done.path ? pageUrlFor(done.path, boot.cleanUrls) : open;
    const href = siteBase(boot) + address;
    return (
      <Modal
        title={done.live === 'local' ? 'Saved on this computer' : done.live === 'yes' ? 'Published and live' : 'Changes saved'}
        onClose={onClose}
        footer={
          <>
            <a class="btn" href={href} target="_blank" rel="noopener">{done.live === 'local' ? 'View local page' : 'View the page'}</a>
            <Btn onClick={() => { onClose(); openPage('/history'); }}>History and undo</Btn>
            <Btn kind="primary" onClick={onClose}>Done</Btn>
          </>
        }
      >
        {done.live === 'local' ? (
          <LocalDone hosted={!!done.hosted} commit={done.commit} about={boot.about} />
        ) : done.live === 'waiting' ? (
          <div class="row">
            <span class="spin" />
            <div>
              <b>Your changes are saved. The site is updating.</b>
              <div class="muted small">This usually takes under a minute{waited > 8 ? ` (${waited} seconds so far)` : ''}. You can close this and keep working.</div>
            </div>
          </div>
        ) : done.live === 'yes' ? (
          <div class="row">
            <span class="pill ok"><span class="dot" />Live</span>
            <span>Visitors see the new version now.</span>
          </div>
        ) : done.live === 'building' ? (
          <div>
            <b>Your changes are saved.</b>
            <div class="muted small">Visitors will see the changes when the site finishes rebuilding. You can keep editing.</div>
          </div>
        ) : done.live === 'unchecked' ? (
          <b>{UNCHECKED}</b>
        ) : (
          <div>
            <b>Your changes are saved.</b>
            <div class="muted small">The site is taking longer than usual to update. The new version will show as soon as it finishes; nothing more is needed from you.</div>
          </div>
        )}
        {done.held ? <p class="small muted">The changes that can't be saved were left out. They are still waiting here.</p> : null}
        {done.incomplete?.length ? <p class="small muted">Not everything was published. {incompleteSaid(done.incomplete)}</p> : null}
        {done.merged.length ? <p class="small muted">A code change to {done.merged.map(nameOf).join(', ')} landed while you were editing. It was kept together with your changes.</p> : null}
      </Modal>
    );
  }

  if (need) {
    return (
      <Modal
        title="Choose which version to keep"
        onClose={() => setNeed(null)}
        wide
        footer={
          <>
            <Btn onClick={() => setNeed(null)}>Back</Btn>
            <Btn kind="go" onClick={resolve}>Use these choices</Btn>
          </>
        }
      >
        <p class="muted">The same spot was changed here and in the site's code since you started. Everything else was combined for you.</p>
        {need.map((n) => (
          <div key={n.path} class="col">
            <div class="group-title">{nameOf(n.path)}</div>
            {n.conflicts.map((c: Conflict, i: number) => {
              const pick = (choices[n.path] && choices[n.path][i]) || 'mine';
              const set = (v: 'mine' | 'theirs') => {
                const cur = (choices[n.path] || n.conflicts.map(() => 'mine')).slice() as ('mine' | 'theirs')[];
                cur[i] = v;
                setChoices({ ...choices, [n.path]: cur });
              };
              return (
                <div key={i} class="col" style="gap:8px">
                  <label class={`change ${pick === 'mine' ? '' : 'off'}`} style="cursor:pointer">
                    <input type="radio" name={`${n.path}-${i}`} checked={pick === 'mine'} onChange={() => set('mine')} style="margin-top:3px" />
                    <span class="body"><b>Your version</b><span>{clip(plainText(c.mine)) || 'Removed'}</span></span>
                  </label>
                  <label class={`change ${pick === 'theirs' ? '' : 'off'}`} style="cursor:pointer">
                    <input type="radio" name={`${n.path}-${i}`} checked={pick === 'theirs'} onChange={() => set('theirs')} style="margin-top:3px" />
                    <span class="body"><b>The version from the code change</b><span>{clip(plainText(c.theirs)) || 'Removed'}</span></span>
                  </label>
                </div>
              );
            })}
          </div>
        ))}
      </Modal>
    );
  }

  return (
    <>
    <Modal
      title="Review and publish"
      onClose={() => { if (!busy) onClose(); }}
      dirty={busy || !!note.trim()}
      wide
      footer={
        total ? (
          <>
            {/* Nothing can be changed or left while the publish is on its way: what comes back is matched to what was sent. */}
            <Btn disabled={busy} onClick={onClose}>Keep editing</Btn>
            {/* Never grey without a reason: pressing it before the box is ticked points at the box. */}
            <Btn kind="go" disabled={checking} busy={busy} onClick={run}>{words('publish')}</Btn>
          </>
        ) : (
          <Btn kind="primary" onClick={onClose}>Close</Btn>
        )
      }
    >
      <LostNotice />
      {!total ? lost ? null : (
        <div class="empty">
          <h2>Nothing is waiting</h2>
          <p>{words('nothingWaiting')}</p>
        </div>
      ) : (
        <>
          {notice ? <div class="banner">{notice}</div> : null}
          {boot.local ? <p><b>Only on this computer.</b> Publishing saves your changes in this folder. Your website stays as it is until you deploy.</p> : null}
          <p class="muted">Switch off anything that is not ready. It stays here as an unpublished change.</p>
          {checking ? <div class="row" role="status"><span class="spin" />Checking which pages may change…</div> : null}
          {blocks.map((blk) => {
            const { d, rows } = blk.items[0];
            const paths = blk.items.map((x) => x.d.path);
            const many = paths.length > 1;
            const words = rows.map((r, i) => ({ r, i })).filter((x) => !x.r.quiet);
            const quiet = rows.length - words.length;
            const isOff = (i: number) => paths.every((p) => off[`${p}#${i}`]);
            // Held back by a file that has no unpublished version here: a new page that lost one of its parts.
            const holder = out.get(d.path);
            const missing = holder !== undefined && !drafts[holder] && !unsaved.stuck[holder];
            const toggle = (i: number, on: boolean) => {
              const next = { ...off };
              for (const p of paths) next[`${p}#${i}`] = !on;
              setOff(next);
            };
            return (
              <div key={paths[0]} class="col" style="gap:8px">
                <div class="row between" style="align-items:flex-start">
                  <div style="min-width:0">
                    <div class="group-title" style="margin:6px 0 0">{d.baseSha === null ? `New page: ${d.page ? d.page.title : d.path}` : many ? `The same change on ${paths.length} pages` : nameOf(d.path)}</div>
                    {many ? <div class="small muted">{paths.slice(0, 3).map(nameOf).map((n) => clip(n, 34)).join(', ')}{paths.length > 3 ? ` and ${paths.length - 3} more` : ''}</div> : null}
                  </div>
                  <div class="row" style="gap:6px">
                    {many || boot.mode === 'source' ? null : <Btn size="sm" kind="quiet" disabled={busy} onClick={() => { onClose(); openPage(`/edit/${encodeURIComponent(d.path)}`); }}>Open</Btn>}
                    <Btn size="sm" kind="quiet" class="danger" disabled={busy} onClick={() => setTossing({ paths, page: !!d.page })}>Discard</Btn>
                  </div>
                </div>
                {out.has(d.path) ? (
                  <>
                    <p class="small" style="margin:0"><b>Not included in this publish.</b>{unsaved.stuck[d.path] ? '' : missing ? (d.page?.files.some((f) => !drafts[f]) ? ' Part of this page is missing. Throw it away and make the page again.' : ' A new page that goes with it is missing a part. Throw that page away and make it again.') : d.baseSha === null ? ' A change this page needs can\'t be saved.' : ' A change that goes with it can\'t be saved.'}</p>
                    {unsaved.stuck[d.path] ? <Trouble error={stuckTrouble(d.path)} disabled={busy} /> : null}
                  </>
                ) : unsaved.waiting.includes(d.path) ? <p class="small muted" style="margin:0" role="status">Not saved yet. Trying again.</p> : null}
                {!checking && review.scopes.has(d.path) && !allOff(d.path) ? <ScopeNotice scope={shownScope(review.scopes.get(d.path)!, review.known)} /> : null}
                {d.baseSha === null ? (
                  <div class="change"><span class="body"><span class="now">This page will be added to the site{d.page ? ` at ${d.page.to}` : ''}.</span></span></div>
                ) : (
                  <>
                    {words.slice(0, 40).map(({ r, i }) => (
                      <label key={i} class={`change ${isOff(i) ? 'off' : ''}`} style={d.steps?.length || d.listsPages ? '' : 'cursor:pointer'}>
                        {/* Wording in a file a new page was added to goes out with that page. */}
                        {d.steps?.length || d.listsPages ? null : <input type="checkbox" checked={!isOff(i)} disabled={busy} onChange={(e) => toggle(i, e.currentTarget.checked)} style="margin-top:3px;width:17px;height:17px;accent-color:var(--accent)" />}
                        {r.design ? (
                          <span class="body">
                            {r.design.map((x) => (
                              <span key={x.start} class="design-change">
                                <b>{x.name}</b>
                                <span class="was">{x.wasColor ? <i class="sw" style={`background:${x.wasColor}`} /> : null}{x.was}</span>
                                <span class="now">{x.nowColor ? <i class="sw" style={`background:${x.nowColor}`} /> : null}{x.now}</span>
                              </span>
                            ))}
                          </span>
                        ) : (
                          <span class="body">
                            {r.before ? <span class="was">{r.before}</span> : null}
                            {r.after ? <span class="now">{r.after}</span> : <span class="muted">Removed</span>}
                          </span>
                        )}
                      </label>
                    ))}
                    {words.length > 40 ? <span class="small muted">and {words.length - 40} more changes{many ? '' : ' on this page'}</span> : null}
                    {quiet ? <span class="small muted">{quiet} change{quiet === 1 ? '' : 's'} to pictures, links or layout</span> : null}
                  </>
                )}
              </div>
            );
          })}
          {files.length ? (
            <div class="col" style="gap:8px">
              <div class="group-title">Files</div>
              {files.map(([path, f]) => (
                <div key={path} class="change" style="align-items:center">
                  {/\.(png|jpe?g|webp|gif|avif|svg)$/i.test(path) ? <img src={f.url} alt="" style="width:44px;height:44px;object-fit:cover;border-radius:6px" /> : null}
                  <span class="body"><b class="clip">{path.split('/').pop()}</b><span class="muted small">{bytes(f.size)}</span>
                    {pickAgain(f)
                      ? <span class="banner">Pick this picture again. It was chosen before an update, so we can't tell whether the one on the site has changed since.</span>
                      : review.replacing.has(path) ? <span class="banner">This replaces the file on every page that uses it.</span> : null}
                  </span>
                  <Btn size="sm" kind="quiet" class="danger" disabled={busy} onClick={() => unstageFile(path)}>Discard this upload</Btn>
                </div>
              ))}
            </div>
          ) : null}
          {extras.length ? (
            <div class="col" style="gap:8px">
              <div class="group-title">Not saved yet</div>
              {extras.map((f) => (
                <div key={f} class="col" style="gap:6px">
                  <b>{nameOf(f)}</b>
                  {unsaved.stuck[f] ? (
                    <>
                      <span class="small">Not included in this publish.</span>
                      {/* Throwing it away can take a new page with it, so it asks first, the same way as the Discard below. */}
                      <Trouble error={stuckInReview(f, (unsavedOnly) => setTossing({ paths: [f], page: false, unsavedOnly }))} disabled={busy} />
                    </>
                  ) : (
                    <div class="row between">
                      <span class="small muted" role="status">Not saved yet. Trying again.</span>
                      <Btn size="sm" kind="quiet" class="danger" disabled={busy} onClick={() => setTossing({ paths: [f], page: false, unsavedOnly: inNewPage(f, drafts) })}>Discard</Btn>
                    </div>
                  )}
                </div>
              ))}
            </div>
          ) : null}
          <Field label="Note for the history (optional)">
            <input class="input" value={note} placeholder={describe(list.map((x) => x.d.path), pages, sending)} onInput={(e) => setNote(e.currentTarget.value)} />
          </Field>
          {!checking && needsConsent ? (
            <>
              <label ref={consentBox} class="row banner" style="cursor:pointer;flex:none">
                <input type="checkbox" style="width:18px;height:18px;accent-color:var(--accent);flex:none" checked={confirmed}
                  onChange={e => { setNudge(false); setConsent(e.currentTarget.checked ? { review, off } : null); }} />
                <span>Apply the shared changes everywhere this content appears.</span>
              </label>
              {nudge && !confirmed ? <p class="error-text" role="alert">Tick this box to confirm the shared changes, then publish.</p> : null}
            </>
          ) : null}
          {error ? <p class="error-text" role="alert">{error}</p> : null}
          {removed && drafts[removed] ? (
            <div class="row wrap" style="gap:6px">
              <Btn size="sm" disabled={busy} onClick={() => setTossing({ paths: [removed], page: !!drafts[removed].page })}>Throw away your changes to it</Btn>
              <a class="btn sm" href="#/requests" onClick={onClose}>Ask for a change</a>
            </div>
          ) : null}
        </>
      )}
    </Modal>
    {tossing ? (
      <Confirm title="Throw away these changes?" danger yes="Throw away" body={words('throwAway')}
        onClose={() => setTossing(null)}
        onYes={async () => {
          if (tossing.page) await discardPage(tossing.paths[0]);
          // A list of pages that new pages were added to: only its unsaved wording goes, the saved list stays.
          else if (tossing.unsavedOnly) await discardUnsavedIn(tossing.paths[0]);
          else tossing.paths.forEach(discardDraft);
          setError('');
          setRemoved('');
        }} />
    ) : null}
    </>
  );
}
