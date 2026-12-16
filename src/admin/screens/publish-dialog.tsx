/** Review everything that is waiting, leave single changes out, publish, and watch it go live. */
import { useEffect, useMemo, useState } from 'preact/hooks';
import type { ImpactMap } from '../../engine/impact.ts';
import { scopeFor } from '../../engine/impact-scope.ts';
import { get } from '../api.ts';
import { componentValues, type EditableComponent } from '../../engine/components.ts';
import { ScopeNotice } from '../shared-content.tsx';
import type { Conflict } from '../../engine/merge.ts';
import { applySome, changedWords, changesBetween, plainText } from '../../engine/merge.ts';
import { describe, publish, rebase, waitUntilLive, type PendingConflict } from '../publish.ts';
import { discardDraft, getState, unstageFile, useStore, type Draft } from '../store.ts';
import { discardPage } from '../new-page.ts';
import { Btn, Modal, bytes, go } from '../ui.tsx';
import { codeWords, fileLabel } from '../lib.ts';
import { pageUrlFor } from './editor.tsx';

interface Row {
  before: string;
  after: string;
  /** Changes that only touch markup, not words. */
  quiet: boolean;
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

function clip(s: string, n = 260): string {
  return s.length > n ? s.slice(0, n).trimEnd() + '…' : s;
}

export function PublishDialog({ onClose }: { onClose: () => void }) {
  const drafts = useStore((s) => s.drafts);
  const staged = useStore((s) => s.staged);
  const site = useStore((s) => s.site);
  const boot = useStore((s) => s.boot)!;
  const [off, setOff] = useState<Record<string, boolean>>({});
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [need, setNeed] = useState<PendingConflict[] | null>(null);
  const [choices, setChoices] = useState<Record<string, ('mine' | 'theirs')[]>>({});
  const [done, setDone] = useState<{ path: string | null; live: 'waiting' | 'yes' | 'slow' | 'building'; merged: string[] } | null>(null);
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
        .filter((d) => !d.listsPages)
        .map((d) => ({ d, rows: d.steps?.length && !d.page ? partRows(d) : boot.mode === 'source' && isCode(d.path) ? codeRows(d.baseContent, d.content, site?.layouts?.find(l => l.file === d.path)) : rowsFor(d.baseContent, d.content), page: pages.find((p) => p.path === d.path) })),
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
  const total = list.length + files.length;
  const checking = checkSource && !impact;
  const review = useMemo(() => {
    const scopes = new Map<string, ReturnType<typeof scopeFor>>();
    const replacing = new Set<string>();
    if (boot.mode === 'source') {
      for (const { d } of list) if (d.baseSha !== null) scopes.set(d.path, scopeFor(d.path, impact || undefined, site?.routes || []));
      for (const path of Object.keys(staged)) {
        if (!site || site.media.some(m => m.path === path)) replacing.add(path);
      }
    }
    return { scopes, replacing };
  }, [boot.mode, list, staged, site, impact]);
  const [consent, setConsent] = useState<{ review: typeof review; off: typeof off } | null>(null);
  const needsConsent = !!review.replacing.size || [...review.scopes].some(([path, scope]) => scope.kind !== 'page' && !allOff(path));
  const confirmed = consent?.review === review && consent.off === off;
  const canPublish = !checking && (!needsConsent || confirmed);
  const nameOf = (path: string) => {
    const p = pages.find((x) => x.path === path);
    if (p) return p.h1 || p.title || path;
    if (boot.mode !== 'source') return path;
    const layout = site?.layouts?.find(l => l.file === path);
    if (layout) return layout.label;
    if (path === 'index.html') return 'Whole site';
    const label = fileLabel(path);
    // Two files can share a name ("Parks" the page and "Parks" the list behind it): tell them apart by folder.
    const twins = Object.keys(drafts).filter((x) => x !== path && fileLabel(x) === label).length;
    const folder = path.split('/').slice(-2, -1)[0];
    return twins && folder ? `${label} (${folder})` : label;
  };

  async function run() {
    if (!canPublish || busy || drafts !== getState().drafts || staged !== getState().staged || site !== getState().site) return;
    setBusy(true);
    setError('');
    const anyOff = (path: string) => Object.keys(off).some((k) => off[k] && k.startsWith(path + '#'));
    // Publish only the changes left switched on. The rest stay here as unpublished changes.
    const r = await publish(note.trim() || describe(list.map((x) => x.d.path).filter((p) => !allOff(p)), pages, files.length), undefined, (d, attempt) => {
      if (attempt > 0 && boot.mode === 'source') return 'stale';
      if (!anyOff(d.path)) return d.content;
      if (attempt > 0) return 'stale';
      const rows = changesBetween(d.baseContent, d.content);
      const part = applySome(d.baseContent, d.content, rows.map((_, i) => !off[`${d.path}#${i}`]));
      return part === d.baseContent ? 'skip' : part;
    });
    setBusy(false);
    if (!r.ok) {
      if (r.needChoice) {
        setNeed(r.needChoice);
        return;
      }
      if (r.merged && r.merged.length) setOff({});
      setError(r.error === 'There is nothing to publish.' ? 'Every change is switched off. Switch at least one on to publish.' : r.error || 'Publishing did not work. Try again.');
      return;
    }
    setOff({});
    const first = (r.published || []).find((p) => pages.some((x) => x.path === p) || /\.html?$/.test(p)) || null;
    // A site built from code rebuilds itself after a change, and there is no single file to watch for.
    const rebuilds = !r.live && boot.mode === 'source' && (r.published || []).some((p) => drafts[p]);
    setDone({ path: first, live: first ? 'waiting' : rebuilds ? 'building' : 'yes', merged: r.merged || [] });
    if (first) {
      const live = await waitUntilLive(first, setWaited);
      setDone({ path: first, live: live ? 'yes' : 'slow', merged: r.merged || [] });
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
    const open = /^#\/live\//.test(location.hash) ? decodeURIComponent(location.hash.slice(7)) : '/';
    const address = done.path ? pageUrlFor(done.path, boot.cleanUrls) : open;
    const href = (boot.liveUrl || '') + address;
    return (
      <Modal
        title={done.live === 'yes' ? 'Published and live' : 'Published'}
        onClose={onClose}
        footer={
          <>
            <a class="btn" href={href} target="_blank" rel="noopener">View the page</a>
            <Btn kind="primary" onClick={onClose}>Done</Btn>
          </>
        }
      >
        {done.live === 'waiting' ? (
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
        ) : (
          <div>
            <b>Your changes are saved.</b>
            <div class="muted small">The site is taking longer than usual to update. The new version will show as soon as it finishes; nothing more is needed from you.</div>
          </div>
        )}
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
    <Modal
      title="Review and publish"
      onClose={onClose}
      wide
      footer={
        total ? (
          <>
            <Btn onClick={onClose}>Keep editing</Btn>
            <Btn kind="go" disabled={!canPublish} busy={busy} onClick={run}>Publish to the live site</Btn>
          </>
        ) : (
          <Btn kind="primary" onClick={onClose}>Close</Btn>
        )
      }
    >
      {!total ? (
        <div class="empty">
          <h2>Nothing is waiting</h2>
          <p>The live site matches everything you have changed.</p>
        </div>
      ) : (
        <>
          {notice ? <div class="banner">{notice}</div> : null}
          <p class="muted">Switch off anything that is not ready. It stays here as an unpublished change.</p>
          {checking ? <div class="row" role="status"><span class="spin" />Checking which pages may change…</div> : null}
          {blocks.map((blk) => {
            const { d, rows } = blk.items[0];
            const paths = blk.items.map((x) => x.d.path);
            const many = paths.length > 1;
            const words = rows.map((r, i) => ({ r, i })).filter((x) => !x.r.quiet);
            const quiet = rows.length - words.length;
            const isOff = (i: number) => paths.every((p) => off[`${p}#${i}`]);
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
                    {many || boot.mode === 'source' ? null : <Btn size="sm" kind="quiet" onClick={() => { onClose(); go(`/edit/${encodeURIComponent(d.path)}`); }}>Open</Btn>}
                    <Btn size="sm" kind="quiet" class="danger" onClick={() => (d.page ? void discardPage(d.path) : paths.forEach(discardDraft))}>Discard</Btn>
                  </div>
                </div>
                {!checking && review.scopes.has(d.path) && !allOff(d.path) ? <ScopeNotice scope={review.scopes.get(d.path)!} /> : null}
                {d.baseSha === null ? (
                  <div class="change"><span class="body"><span class="now">This page will be added to the site{d.page ? ` at ${d.page.to}` : ''}.</span></span></div>
                ) : (
                  <>
                    {words.slice(0, 40).map(({ r, i }) => (
                      <label key={i} class={`change ${isOff(i) ? 'off' : ''}`} style={d.steps?.length ? '' : 'cursor:pointer'}>
                        {d.steps?.length ? null : <input type="checkbox" checked={!isOff(i)} onChange={(e) => toggle(i, e.currentTarget.checked)} style="margin-top:3px;width:17px;height:17px;accent-color:var(--accent)" />}
                        <span class="body">
                          {r.before ? <span class="was">{r.before}</span> : null}
                          {r.after ? <span class="now">{r.after}</span> : <span class="muted">Removed</span>}
                        </span>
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
                    {review.replacing.has(path) ? <span class="banner">This replaces the file on every page that uses it.</span> : null}
                  </span>
                  <Btn size="sm" kind="quiet" class="danger" onClick={() => unstageFile(path)}>Remove</Btn>
                </div>
              ))}
            </div>
          ) : null}
          <div class="field">
            <label>Note for the history (optional)</label>
            <input class="input" value={note} placeholder={describe(list.map((x) => x.d.path), pages, files.length)} onInput={(e) => setNote(e.currentTarget.value)} />
          </div>
          {!checking && needsConsent ? (
            <label class="row banner" style="cursor:pointer;flex:none">
              <input type="checkbox" style="width:18px;height:18px;accent-color:var(--accent);flex:none" checked={confirmed}
                onChange={e => setConsent(e.currentTarget.checked ? { review, off } : null)} />
              <span>Apply the shared changes everywhere this content appears.</span>
            </label>
          ) : null}
          {error ? <p class="error-text" role="alert">{error}</p> : null}
        </>
      )}
    </Modal>
  );
}
