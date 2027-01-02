/**
 * The admin's own promises about unpublished work, run without a browser: a wording change that
 * could not be saved is kept and tried again, throwing work away is final, and publishing never
 * sends half of something.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import type { SourceEntry } from '../src/engine/live-types.ts';

// ---------------------------------------------------------------- a browser, as far as the admin needs one

const store = new Map<string, string>();
const browser = { refuseStorage: false, refuseDatabase: false, kept: new Map<string, unknown>() };
const define = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });

define('window', globalThis);
(globalThis as unknown as { __SA__: unknown }).__SA__ = { base: '/pagemancer', api: '/pagemancer/api' };
define('location', { host: 'site.test', href: 'http://site.test/pagemancer/', origin: 'http://site.test', hash: '' });
define('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => {
    if (browser.refuseStorage) throw new Error('storage is full');
    store.set(k, v);
  },
  removeItem: (k: string) => {
    if (browser.refuseStorage) throw new Error('storage is full');
    store.delete(k);
  },
});
const database = {
  createObjectStore: () => undefined,
  close: () => undefined,
  transaction: () => {
    const tx: { oncomplete?: () => void; objectStore: () => unknown } = {
      objectStore: () => ({
        put: (value: unknown, key: string) => {
          browser.kept.set(key, value);
          queueMicrotask(() => tx.oncomplete?.());
        },
        get: (key: string) => {
          const r: { result?: unknown; onsuccess?: () => void } = {};
          queueMicrotask(() => {
            r.result = browser.kept.get(key);
            r.onsuccess?.();
          });
          return r;
        },
      }),
    };
    return tx;
  },
};
define('indexedDB', {
  open: () => {
    const r: { result?: unknown; error?: unknown; onsuccess?: () => void; onerror?: () => void; onupgradeneeded?: () => void } = {};
    queueMicrotask(() => {
      if (browser.refuseDatabase) {
        r.error = new Error('no database here');
        r.onerror?.();
      } else {
        r.result = database;
        r.onsuccess?.();
      }
    });
    return r;
  },
});

/** The site's answers. Throw to be offline; return a status and a body otherwise. */
type Answer = { status?: number; body?: unknown } | Promise<{ status?: number; body?: unknown }>;
const net = {
  calls: [] as { path: string; body: any }[],
  answer: (_path: string, _body: any): Answer => ({ body: {} }),
};
const offline = (): never => {
  throw new TypeError('fetch failed');
};
define('fetch', async (url: string, init?: { body?: string }) => {
  const path = String(url).replace('/pagemancer/api/', '');
  const body = init?.body ? JSON.parse(init.body) : undefined;
  net.calls.push({ path, body });
  const a = await net.answer(path, body);
  return new Response(JSON.stringify(a.body ?? {}), { status: a.status ?? 200, headers: { 'content-type': 'application/json' } });
});

const live = await import('../src/admin/live-store.ts');
const state = await import('../src/admin/store.ts');
const pub = await import('../src/admin/publish.ts');
const pages = await import('../src/admin/new-page.ts');
const { Said } = await import('../src/admin/errors.ts');
const ui = await import('../src/admin/ui.tsx');

const PENDING = 'sa-live-pending:site.test/pagemancer';
const pendingFiles = () => Object.keys(JSON.parse(store.get(PENDING) || '{}'));
const used = new Set<string>();
const entry = (file: string, text = 'Hello', start = 10): SourceEntry => {
  used.add(file);
  return { file, start, end: start + text.length, text } as unknown as SourceEntry;
};
const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));
/** The version Git and the site give a file with these bytes. */
const gitId = (text: string) => createHash('sha1').update(`blob ${Buffer.byteLength(text)}\0${text}`).digest('hex');
const saved = (content: (body: any) => string = (b) => `saved:${b.edits.map((e: any) => e.newText).join('|')}`) =>
  (path: string, body: any): Answer => (path === 'source/apply' ? { body: { base: 'published', sha: 'sha-1', content: content(body) } } : { body: {} });
const refused = (path: string): Answer => (path === 'source/apply' ? { status: 404, body: { error: 'File not found.' } } : { body: {} });
const said: { message: string; file: string; state: string }[] = [];

/** Each test starts with nothing unpublished and a site that answers. */
function fresh(): void {
  for (const f of [...used, ...Object.keys(state.getState().drafts)]) live.invalidateLive(f);
  used.clear();
  browser.refuseStorage = false;
  browser.refuseDatabase = false;
  state.setState({ drafts: {}, staged: {}, toasts: [], site: null, boot: null });
  for (const w of state.getState().lost) live.discardLost(w.id);
  state.onDiscard(live.invalidateLive);
  live.savePending();
  net.calls = [];
  net.answer = () => ({ body: {} });
  said.length = 0;
  live.setLiveHandlers(() => undefined, (message, file, s) => said.push({ message, file, state: s }));
}
const draft = (path: string, more: Record<string, unknown> = {}) =>
  state.putDraft({ path, baseSha: 'sha-0', baseContent: 'published', content: `draft of ${path}`, updatedAt: 1, ...more } as never);
const newPage = (main: string, to: string, files: string[]) =>
  draft(main, { baseSha: null, baseContent: '', shape: 'plain', copyOf: 'src/pages/Home.tsx', page: { from: '/', to, title: `Page ${to}`, day: '2026-12-16', stands: {}, plain: 'plain', files } });

test.afterEach(() => fresh());

// ---------------------------------------------------------------- B2: saves that fail

test('what happens to a failed save depends only on the answer and how often it has failed', () => {
  const table: [number, number, unknown][] = [
    [0, 1, { state: 'waiting', delay: 4000 }],
    [0, 2, { state: 'waiting', delay: 8000 }],
    [0, 3, { state: 'waiting', delay: 16000 }],
    [0, 4, { state: 'waiting', delay: 30000 }],
    [0, 40, { state: 'waiting', delay: 30000 }],
    [408, 1, { state: 'waiting', delay: 4000 }],
    [429, 2, { state: 'waiting', delay: 8000 }],
    [500, 1, { state: 'waiting', delay: 4000 }],
    [503, 3, { state: 'waiting', delay: 16000 }],
    [401, 1, { state: 'waiting', delay: null }],
    [401, 9, { state: 'waiting', delay: null }],
    [409, 1, { state: 'stale' }],
    [400, 1, { state: 'stuck' }],
    [403, 1, { state: 'stuck' }],
    [404, 1, { state: 'stuck' }],
    [422, 5, { state: 'stuck' }],
  ];
  for (const [status, attempt, want] of table) assert.deepEqual(live.nextSave(status, attempt), want, `${status} on try ${attempt}`);
});

test('a save that fails is kept, said once, tried again, and then lands', async () => {
  fresh();
  const e = entry('src/Retry.tsx');
  net.answer = offline;
  assert.equal(live.setEdit(e, 'Hello there'), true);
  assert.deepEqual(await live.flushEdits(), { waiting: ['src/Retry.tsx'], stuck: [] });
  assert.equal(live.editedText(e), 'Hello there', 'the page still shows the words, so they must still be held');
  assert.deepEqual(pendingFiles(), ['src/Retry.tsx'], 'the copy kept in the browser holds the failed change');
  assert.deepEqual(state.getState().live, { unsaved: ['src/Retry.tsx'], waiting: ['src/Retry.tsx'], stuck: {} });
  assert.equal(state.unsavedWork(), 1, 'a first change that never reached the site still counts as work');
  assert.equal(said.length, 1);
  assert.equal(said[0].state, 'waiting');

  assert.deepEqual((await live.flushEdits()).waiting, ['src/Retry.tsx']);
  assert.equal(said.length, 1, 'later tries say nothing more');

  net.answer = saved();
  assert.deepEqual(await live.flushEdits(), { waiting: [], stuck: [] });
  assert.equal(state.getState().drafts['src/Retry.tsx'].content, 'saved:Hello there');
  assert.deepEqual(state.getState().live, { unsaved: [], waiting: [], stuck: {} });
  assert.deepEqual(pendingFiles(), []);
});

test('a refusal is not a connection problem: the change is kept with the site\'s reason and nothing is retried', async () => {
  fresh();
  const e = entry('src/Gone.tsx');
  net.answer = refused;
  live.setEdit(e, 'Hello again');
  assert.deepEqual(await live.flushEdits(), { waiting: [], stuck: ['src/Gone.tsx'] });
  assert.deepEqual(state.getState().live.stuck, { 'src/Gone.tsx': 'File not found.' });
  assert.deepEqual(said, [{ message: 'This change can\'t be saved: File not found.', file: 'src/Gone.tsx', state: 'stuck' }]);
  const asked = net.calls.length;
  await live.flushEdits();
  await tick();
  assert.equal(net.calls.length, asked, 'a refused change is not sent again on its own');
  const trouble = live.stuckTrouble('src/Gone.tsx');
  assert.deepEqual(trouble.actions.map((a) => a.label), ['Throw this change away', 'Ask for a change']);
  await trouble.actions[0].run();
  assert.equal(live.editedText(e), undefined);
  assert.equal(state.unsavedWork(), 0);
});

test('being signed out keeps the change without a notice, and the next sign-in saves it', async () => {
  fresh();
  const e = entry('src/SignedOut.tsx');
  net.answer = (path) => (path === 'source/apply' ? { status: 401, body: { error: 'Sign in to continue.' } } : { body: {} });
  live.setEdit(e, 'Hello friend');
  assert.deepEqual((await live.flushEdits()).waiting, ['src/SignedOut.tsx']);
  assert.equal(said.length, 0, 'the sign-in screen says it');
  net.answer = saved();
  await live.syncDrafts();
  await tick();
  assert.deepEqual(await live.flushEdits(), { waiting: [], stuck: [] });
  assert.equal(state.getState().drafts['src/SignedOut.tsx'].content, 'saved:Hello friend');
});

test('throwing a change away while its save is on the way leaves no draft when the answer arrives', async () => {
  fresh();
  const e = entry('src/InFlight.tsx');
  let answer!: (a: { body: unknown }) => void;
  net.answer = (path) => (path === 'source/apply' ? new Promise((ok) => (answer = ok)) : { body: {} });
  live.setEdit(e, 'Hello you');
  const flushed = live.flushEdits();
  await tick();
  assert.equal(net.calls.filter((c) => c.path === 'source/apply').length, 1, 'the save is on its way');
  state.discardDraft('src/InFlight.tsx');
  answer({ body: { base: 'published', sha: 'sha-1', content: 'saved:Hello you' } });
  await flushed;
  await tick();
  assert.equal(state.getState().drafts['src/InFlight.tsx'], undefined, 'the late answer must not bring the draft back');
  assert.equal(live.editedText(e), undefined);
  assert.equal(state.unsavedWork(), 0);
  assert.deepEqual(pendingFiles(), []);
});

test('throwing a change away with no connection leaves nothing to try again', async () => {
  fresh();
  const e = entry('src/Offline.tsx');
  net.answer = offline;
  live.setEdit(e, 'Hello offline');
  await live.flushEdits();
  state.discardDraft('src/Offline.tsx');
  const asked = net.calls.length;
  assert.deepEqual(await live.flushEdits(), { waiting: [], stuck: [] });
  await tick();
  assert.equal(net.calls.length, asked);
  assert.deepEqual(pendingFiles(), []);
  assert.deepEqual(state.getState().live, { unsaved: [], waiting: [], stuck: {} });
});

// ---------------------------------------------------------------- B2: publishing

test('publishing sends nothing while a change is still waiting to be saved', async () => {
  fresh();
  draft('about.html');
  const e = entry('src/Waiting.tsx');
  net.answer = offline;
  live.setEdit(e, 'Hello wait');
  const before = state.getState().drafts;
  const r = await pub.publish('A note');
  assert.equal(r.ok, false);
  assert.equal(r.notSaved, true);
  assert.equal(r.error, 'Some changes are not saved yet. Check your connection, then publish again.');
  assert.equal(net.calls.some((c) => c.path === 'publish'), false);
  assert.equal(state.getState().drafts, before, 'no draft was cleared');
  assert.equal(live.editedText(e), 'Hello wait');
});

for (const which of ['main', 'list'] as const) {
  test(`a new page whose ${which === 'main' ? 'own file' : 'list of pages'} was refused stays out whole, and other changes still publish`, async () => {
    fresh();
    const main = `src/pages/New-${which}.tsx`;
    const list = `src/App-${which}.tsx`;
    const bad = which === 'main' ? main : list;
    net.answer = (path, body) => (path === 'source/apply' ? (body.path === bad ? { status: 404, body: { error: 'File not found.' } } : saved()(path, body)) : { body: { commit: 'c1' } });
    // The change was refused before the page was made: a list of new pages takes no wording of its own.
    live.setEdit(entry(bad), 'Hello refused');
    assert.deepEqual((await live.flushEdits()).stuck, [bad]);
    newPage(main, '/new', [main, list]);
    draft(list, { listsPages: true });
    draft('src/Other.tsx');
    const r = await pub.publish('A note');
    assert.equal(r.ok, true);
    const sent = net.calls.find((c) => c.path === 'publish')!.body;
    assert.deepEqual(sent.changes.map((c: { path: string }) => c.path), ['src/Other.tsx']);
    assert.deepEqual(sent.pages, [], 'the new page is not announced either');
    assert.deepEqual([...(r.leftOut || [])].sort(), [list, main].sort());
    assert.deepEqual(Object.keys(state.getState().drafts).sort(), [list, main].sort(), 'only what was sent is cleared');
  });
}

test('when every change left is one the site refused, nothing is sent and the message says so', async () => {
  fresh();
  net.answer = refused;
  live.setEdit(entry('src/OnlyRefused.tsx'), 'Hello no');
  const r = await pub.publish('A note');
  assert.equal(r.ok, false);
  assert.equal(r.error, 'Nothing was published. The changes that are left can\'t be saved.');
  assert.equal(net.calls.some((c) => c.path === 'publish'), false);
});

// ---------------------------------------------------------------- B3: reading the drafts again

test('reading everything again leaves a change that could not be saved exactly as it is', async () => {
  fresh();
  draft('src/HasDraft.tsx');
  const a = entry('src/HasDraft.tsx');
  const b = entry('src/NoDraft.tsx', 'Welcome');
  net.answer = refused;
  live.setEdit(a, 'Hello kept');
  live.setEdit(b, 'Welcome kept');
  assert.deepEqual((await live.flushEdits()).stuck.sort(), ['src/HasDraft.tsx', 'src/NoDraft.tsx']);
  const pending = store.get(PENDING);
  const drafts = state.getState().drafts;
  net.calls = [];
  net.answer = (path) => (path === 'source/diff' ? { body: { base: 'published', sha: 'sha-0', edits: [] } } : { body: {} });

  await live.syncDrafts(() => 'Hello', true);

  assert.deepEqual(net.calls, [], 'the site is not asked about a file whose change is not saved');
  assert.equal(live.editedText(a), 'Hello kept');
  assert.equal(live.editedText(b), 'Welcome kept', 'a change with no draft is not mistaken for a published one');
  assert.equal(live.aliasFor('Welcome'), undefined);
  assert.equal(store.get(PENDING), pending);
  assert.equal(state.getState().drafts, drafts);
  assert.deepEqual(Object.keys(state.getState().live.stuck).sort(), ['src/HasDraft.tsx', 'src/NoDraft.tsx']);
});

for (const moved of [false, true]) {
  test(`a draft thrown away while it is being read again does not come back${moved ? ', also when the code changed meanwhile' : ''}`, async () => {
    fresh();
    const file = `src/Reread-${moved}.tsx`;
    draft(file);
    const e = entry(file);
    const body = { base: 'published', sha: moved ? 'sha-9' : 'sha-0', edits: [{ start: 10, end: 15, newText: 'Hello back' }] };
    let answer: ((a: { body: unknown }) => void) | undefined;
    // The first question is held back. Any later one is answered at once.
    net.answer = (path) => (path === 'source/diff' && !answer ? new Promise((ok) => (answer = ok)) : { body: path === 'source/diff' ? body : {} });
    const reading = live.syncDrafts(() => 'Hello', true);
    await tick();
    assert.equal(net.calls.filter((c) => c.path === 'source/diff').length, 1, 'the site is being asked about the draft');
    state.discardDraft(file);
    answer!({ body });
    await reading;
    await tick();
    assert.equal(live.editedText(e), undefined, 'the late answer must not bring the wording back');
    assert.equal(live.editCount(), 0);
    assert.equal(state.getState().drafts[file], undefined, 'nor the draft');
    assert.equal(net.calls.filter((c) => c.path === 'source/diff').length, 1, 'and nothing more is asked about it');
    assert.deepEqual(pendingFiles(), []);
    assert.equal(state.unsavedWork(), 0);
  });
}

// ---------------------------------------------------------------- B2/B5: throwing a new page away

const copied = (body: any, list: string) => ({
  page: {
    main: `src/pages${body.to}.tsx`, from: body.from, to: body.to, title: body.title, day: '2026-12-16', stands: {}, plain: 'plain',
    files: [
      { path: `src/pages${body.to}.tsx`, content: 'page', isNew: true, base: '', sha: null },
      { path: list, content: `${body.changed[list] ?? 'published'}+${body.to}`, isNew: false, base: 'published', sha: 'sha-1' },
    ],
  },
});

test('a new page thrown away while its list of pages is being saved does not come back', async () => {
  fresh();
  const [main, list] = ['src/pages/one-a.tsx', 'src/App-a.tsx'];
  let answer!: (a: { body: unknown }) => void;
  net.answer = (path) => (path === 'source/apply' ? new Promise((ok) => (answer = ok)) : { body: {} });
  live.setEdit(entry(list), 'Hello list');
  const flushed = live.flushEdits();
  await tick();
  // The page is made while that save is still on its way.
  newPage(main, '/one-a', [main, list]);
  draft(list, { listsPages: true });
  await pages.discardPage(main);
  assert.deepEqual(state.getState().drafts, {});
  answer({ body: { base: 'published', sha: 'sha-1', content: 'saved late' } });
  await flushed;
  await tick();
  assert.deepEqual(state.getState().drafts, {}, 'the late answer must not bring the list back');
  assert.deepEqual(state.getState().live, { unsaved: [], waiting: [], stuck: {} });
  assert.deepEqual(pendingFiles(), []);
});

test('two new pages share a list: throwing one away keeps the other page in the list', async () => {
  fresh();
  const [one, two, list] = ['src/pages/one-b.tsx', 'src/pages/two-b.tsx', 'src/App-b.tsx'];
  newPage(one, '/one-b', [one, list]);
  newPage(two, '/two-b', [two, list]);
  draft(list, { listsPages: true, content: 'published+/one-b+/two-b' });
  net.answer = (path, body) => (path === 'source/page-copy' ? { body: copied(body, list) } : { body: {} });

  await pages.discardPage(one);

  const copy = net.calls.find((c) => c.path === 'source/page-copy')!.body;
  assert.equal(copy.to, '/two-b');
  assert.equal(copy.changed[list], undefined, 'the list is written again from what is published');
  const drafts = state.getState().drafts;
  assert.deepEqual(Object.keys(drafts).sort(), [list, two].sort());
  assert.equal(drafts[list].content, 'published+/two-b');
  assert.equal(drafts[list].listsPages, true);
  assert.deepEqual(state.getState().live, { unsaved: [], waiting: [], stuck: {} });
});

for (const why of ['no connection', 'refused'] as const) {
  test(`throwing a new page away is refused, with nothing changed, while a list another page needs holds wording that cannot be saved (${why})`, async () => {
    fresh();
    const [one, two, list] = [`src/pages/one-c-${why}.tsx`, `src/pages/two-c-${why}.tsx`, `src/App-c-${why}.tsx`];
    const e = entry(list);
    // The wording was typed before the pages were made and never reached the site.
    net.answer = why === 'refused' ? refused : offline;
    live.setEdit(e, 'Hello stays');
    await live.flushEdits();
    newPage(one, '/one-c', [one, list]);
    newPage(two, '/two-c', [two, list]);
    draft(list, { listsPages: true });
    const before = state.getState().drafts;
    const reason = why === 'refused' ? 'File not found.' : 'This part of the site has a change waiting that has to be published first.';
    // The reason is the file's own, with the two ways out, never the connection sentence.
    await assert.rejects(pages.discardPage(one), (err: Error) => {
      assert.ok(err instanceof Said);
      assert.equal(err.message, `This change can't be saved: ${reason}`);
      assert.deepEqual(err.actions.map((a) => a.label), ['Throw this change away', 'Ask for a change']);
      return true;
    });
    assert.equal(state.getState().drafts, before);
    assert.equal(live.editedText(e), 'Hello stays');
    assert.equal(net.calls.some((c) => c.path === 'source/page-copy'), false);
  });
}

test('a new page that shares nothing can be thrown away with no connection, whatever state its files are in', async () => {
  fresh();
  const [main, list] = ['src/pages/one-d.tsx', 'src/App-d.tsx'];
  newPage(main, '/one-d', [main, list]);
  draft(list, { listsPages: true });
  net.answer = offline;
  live.setEdit(entry(main), 'Hello gone');
  await live.flushEdits();
  const asked = net.calls.length;
  await pages.discardPage(main);
  await tick();
  assert.deepEqual(state.getState().drafts, {});
  assert.equal(net.calls.length, asked, 'nothing is asked of the site and nothing is tried again');
  assert.deepEqual(state.getState().live, { unsaved: [], waiting: [], stuck: {} });
  assert.deepEqual(pendingFiles(), []);
});

test('two new pages share a list: throwing away its unsaved wording keeps both pages and the saved list', async () => {
  fresh();
  const [one, two, list] = ['src/pages/one-e.tsx', 'src/pages/two-e.tsx', 'src/App-e.tsx'];
  const typed = entry(list);
  const earlier = entry(list, 'Welcome', 40);
  // The site cannot be reached for saving. What it holds for the saved list can still be read.
  net.answer = (path) => (path === 'source/diff' ? { body: { base: 'published', sha: 'sha-0', edits: [{ start: 40, end: 47, newText: 'Welcome back' }] } } : offline());
  // Typed before the pages were made, and still not saved when they were.
  live.setEdit(typed, 'Hello unsaved');
  assert.deepEqual((await live.flushEdits()).waiting, [list]);
  assert.deepEqual(pendingFiles(), [list]);
  newPage(one, '/one-e', [one, list]);
  newPage(two, '/two-e', [two, list]);
  draft(list, { listsPages: true, content: 'published+/one-e+/two-e' });
  const before = state.getState().drafts;

  await pages.discardUnsavedIn(list);
  await tick();

  assert.equal(state.getState().drafts, before, 'both pages and the saved list are untouched');
  assert.equal(live.editedText(typed), undefined, 'the unsaved wording is gone');
  assert.equal(live.editedText(earlier), 'Welcome back', 'what the saved list holds is still there');
  assert.deepEqual(state.getState().live, { unsaved: [], waiting: [], stuck: {} });
  assert.deepEqual(pendingFiles(), []);
  assert.equal(net.calls.some((c) => c.path === 'source/page-copy'), false);
  const asked = net.calls.length;
  assert.deepEqual(await live.flushEdits(), { waiting: [], stuck: [] });
  await tick();
  assert.equal(net.calls.length, asked, 'nothing is tried again');
  assert.deepEqual(pub.leftOut(state.getState().drafts, []), new Map(), 'and both pages can still be published');
});

test('unsaved wording in a list that was never saved: throwing it away takes the one new page that needs the list with it', async () => {
  fresh();
  const [main, list] = ['src/pages/one-f.tsx', 'src/App-f.tsx'];
  newPage(main, '/one-f', [main, list]);
  draft('src/Other-f.tsx');
  net.answer = offline;
  live.setEdit(entry(list), 'Hello lost');
  await live.flushEdits();
  await pages.discardUnsavedIn(list);
  await tick();
  assert.deepEqual(Object.keys(state.getState().drafts), ['src/Other-f.tsx']);
  assert.deepEqual(state.getState().live, { unsaved: [], waiting: [], stuck: {} });
  assert.deepEqual(pendingFiles(), []);
});

test('a new page with a missing part stays out whole and is named, and other changes still publish', async () => {
  fresh();
  const [one, two, list, other] = ['src/pages/one-g.tsx', 'src/pages/two-g.tsx', 'src/App-g.tsx', 'src/Nav-g.tsx'];
  // The first page's list of pages is gone. The second page is whole, but shares another list with the first.
  newPage(one, '/one-g', [one, list, other]);
  newPage(two, '/two-g', [two, other]);
  draft(other, { listsPages: true });
  draft('src/Other-g.tsx');
  net.answer = (path) => ({ body: path === 'publish' ? { commit: 'c1' } : {} });
  const r = await pub.publish('A note');
  assert.equal(r.ok, true);
  const sent = net.calls.find((c) => c.path === 'publish')!.body;
  assert.deepEqual(sent.changes.map((c: { path: string }) => c.path), ['src/Other-g.tsx']);
  assert.deepEqual(sent.pages, [], 'a page with a missing part is not announced');
  assert.deepEqual(r.incomplete, ['Page /one-g']);
  assert.deepEqual([...(r.leftOut || [])].sort(), [list, other, one, two].sort());
  assert.deepEqual(Object.keys(state.getState().drafts).sort(), [other, one, two].sort(), 'only what was sent is cleared');

  const again = await pub.publish('A note');
  assert.equal(again.ok, false);
  assert.equal(again.error, 'Nothing was published. Part of the new page "Page /one-g" is missing. Throw that page away and make it again.');
  assert.equal(net.calls.filter((c) => c.path === 'publish').length, 1);
});

// ---------------------------------------------------------------- B6: a browser that cannot keep work

test('the notice that work cannot be kept shows when the small storage fails although the database works', async () => {
  fresh();
  assert.equal(state.getState().notKept, false);
  browser.refuseStorage = true;
  net.answer = offline;
  live.setEdit(entry('src/Private.tsx'), 'Hello private');
  assert.equal(state.getState().notKept, true);
  await state.flushDrafts();
  assert.equal(state.getState().notKept, true, 'a working database does not hide the failing storage');
  assert.equal(live.savePending(), false);
  browser.refuseStorage = false;
  assert.equal(live.savePending(), true);
  assert.equal(state.getState().notKept, false);

  browser.refuseDatabase = true;
  await state.flushDrafts();
  assert.equal(state.getState().notKept, true, 'and the other way round');
  browser.refuseDatabase = false;
  await state.flushDrafts();
  assert.equal(state.getState().notKept, false);
});

// ---------------------------------------------------------------- 0.8.2 B5: wording in the file that becomes the list of a new page

const ROUTER = "import About from './About';\n\nexport const title = 'Three Parks';\nexport const phone = '555 0100';\n\nexport const routes = [\n  { path: '/about', component: About },\n];\n";
const WORDED = ROUTER.replace('Three Parks', 'Three Parks and a lake');
/** What the site answers for a copy: the list as it was sent, or as it is published, with one route more. */
const withRoute = (list: string, to: string) => list.replace('];', `  { path: '${to}', component: Page },\n];`);
const copying = (list: string, sha = 'sha-0') => (path: string, body: any): Answer =>
  path !== 'source/page-copy' ? { body: {} } : { body: { page: {
    main: `src/pages${body.to}.tsx`, from: body.from, to: body.to, title: body.title, day: '2026-12-16', stands: {}, plain: 'plain',
    files: [
      { path: `src/pages${body.to}.tsx`, content: 'page', isNew: true, base: '', sha: null },
      { path: list, content: withRoute(body.changed[list] ?? ROUTER, body.to), isNew: false, base: ROUTER, sha },
    ],
  } } };

test('making a new page keeps the wording that waits in the file it is listed in, through a second page and after both are thrown away', async () => {
  fresh();
  const list = 'src/App-k.tsx';
  draft(list, { baseContent: ROUTER, content: WORDED });
  net.answer = copying(list);

  await pages.makePage('/about', '/winter', 'Winter');
  assert.equal(state.getState().drafts[list].content, withRoute(WORDED, '/winter'), 'the wording and the new page are both there');
  assert.equal(net.calls.find((c) => c.path === 'source/page-copy')!.body.changed[list], undefined, 'the site makes the same copy again from what is published');
  assert.equal(state.changeCount(), 2, 'the wording is still counted and shown as a change of its own');

  await pages.makePage('/about', '/spring', 'Spring');
  const both = withRoute(withRoute(WORDED, '/winter'), '/spring');
  assert.equal(state.getState().drafts[list].content, both);
  assert.equal(net.calls.filter((c) => c.path === 'source/page-copy')[1].body.changed[list], withRoute(ROUTER, '/winter'), 'the first page is sent along, the wording is not');

  await pages.discardPage('src/pages/winter.tsx');
  assert.equal(state.getState().drafts[list].content, withRoute(WORDED, '/spring'));
  await pages.discardPage('src/pages/spring.tsx');
  assert.deepEqual(Object.keys(state.getState().drafts), [list]);
  assert.equal(state.getState().drafts[list].content, WORDED, 'the wording outlives the pages');
  assert.equal(state.getState().drafts[list].listsPages, undefined);
});

test('wording typed a moment before a new page is made is saved first and kept', async () => {
  fresh();
  const list = 'src/App-l.tsx';
  net.answer = (path, body) => (path === 'source/apply' ? { body: { base: ROUTER, sha: 'sha-0', content: WORDED } } : copying(list)(path, body));
  live.setEdit(entry(list, 'Three Parks'), 'Three Parks and a lake');
  await pages.makePage('/about', '/winter', 'Winter');
  assert.equal(state.getState().drafts[list].content, withRoute(WORDED, '/winter'));
  assert.deepEqual(state.getState().live, { unsaved: [], waiting: [], stuck: {} });
});

test('throwing away only the wording in the list of a new page keeps the page', async () => {
  fresh();
  const list = 'src/App-m.tsx';
  draft(list, { baseContent: ROUTER, content: WORDED });
  net.answer = copying(list);
  await pages.makePage('/about', '/winter', 'Winter');
  state.discardDraft(list);
  assert.equal(state.getState().drafts[list].content, withRoute(ROUTER, '/winter'));
  assert.equal(state.changeCount(), 1);
  assert.deepEqual(pub.incompletePages(state.getState().drafts), []);
});

test('a code change that lands later is brought into the wording and the list of a new page alike', async () => {
  fresh();
  const list = 'src/App-n.tsx';
  draft(list, { baseContent: ROUTER, content: WORDED });
  net.answer = copying(list);
  await pages.makePage('/about', '/winter', 'Winter');
  const theirs = ROUTER.replace('555 0100', '555 0199');
  assert.deepEqual(pub.rebase(state.getState().drafts[list], theirs, 'sha-9'), []);
  await pages.discardPage('src/pages/winter.tsx');
  const d = state.getState().drafts[list];
  assert.deepEqual([d.baseSha, d.content], ['sha-9', WORDED.replace('555 0100', '555 0199')]);
});

for (const [why, more, sha] of [
  ['touches the same lines as the new page', { content: ROUTER.replace('/about', '/about-us') }, 'sha-0'],
  ['also moves a part', { content: WORDED, shape: WORDED, steps: [{ at: [0, 1], op: 'copy', texts: [] }] }, 'sha-0'],
  ['started from an older version', { content: WORDED }, 'sha-9'],
] as const) {
  test(`a new page is refused, with nothing changed, when the waiting change in its list ${why}`, async () => {
    fresh();
    const list = 'src/ParkRoutes.tsx';
    draft(list, { baseContent: ROUTER, ...more });
    const before = state.getState().drafts;
    net.answer = copying(list, sha);
    await assert.rejects(pages.makePage('/about', '/winter', 'Winter'), { message: 'Publish or discard your changes to Park Routes first, then add the page.' });
    assert.equal(state.getState().drafts, before);
  });
}

// ---------------------------------------------------------------- A5: saved, but not on the live site yet

test('a change that is saved but not sent is said as it is, for both reasons, and never as a plain success', () => {
  fresh();
  const site = { pages: [], media: [], routes: [] } as never;
  state.setState({ site });
  assert.equal(pub.afterCommit({}, 'Page deleted.'), true);
  assert.deepEqual(state.getState().toasts.map((t) => [t.text, t.kind, !!t.sticky]), [['Page deleted.', 'ok', false]]);
  assert.equal(state.getState().site!.notSent, undefined);

  state.setState({ toasts: [] });
  assert.equal(pub.afterCommit({ notSent: 'conflict' }, 'Page deleted.'), false);
  assert.equal(state.getState().site!.notSent, true);
  assert.deepEqual(state.getState().toasts.map((t) => [t.text, t.kind, !!t.sticky]), [[
    'Your change is saved, but it is not on the live site yet because a developer changed the same part of the page. Ask your developer to bring the two together.', 'info', true,
  ]]);

  assert.equal(pub.afterCommit({ notSent: 'unreachable' }, 'Page deleted.'), false);
  assert.deepEqual(state.getState().toasts.map((t) => [t.text, t.kind, !!t.sticky]), [[
    'Your change is saved, but it could not be sent to the live site yet. It will be sent the next time you open a page or History here. If this message stays, ask your developer to check the site\'s connection.', 'info', true,
  ]], 'one standing notice, not a pile');

  pub.clearCommitNotice();
  assert.deepEqual(state.getState().toasts, []);
});

test('publishing treats "saved but not sent" as published: the drafts are cleared and the reason is handed on', async () => {
  fresh();
  draft('about.html');
  net.answer = (path) => (path === 'publish' ? { body: { commit: 'c1', notSent: 'unreachable' } } : { body: {} });
  const r = await pub.publish('A note');
  assert.equal(r.ok, true);
  assert.equal(r.notSent, 'unreachable');
  assert.deepEqual(r.published, ['about.html']);
  assert.deepEqual(state.getState().drafts, {});
});

// ---------------------------------------------------------------- a list of new pages never loses a page

for (const count of [1, 2]) {
  test(`wording typed into a list that holds ${count === 1 ? 'one new page' : 'two new pages'} is turned away, and the list publishes whole`, async () => {
    fresh();
    const list = `src/App-h${count}.tsx`;
    const mains = ['one', 'two'].slice(0, count).map((n) => `src/pages/${n}-h${count}.tsx`);
    const routes = `published${mains.map((_, i) => `+/page-${i}`).join('')}`;
    mains.forEach((m, i) => newPage(m, `/page-${i}`, [m, list]));
    draft(list, { listsPages: true, content: routes });
    const before = state.getState().drafts[list];
    net.answer = (path, body) => (path === 'publish' ? { body: { commit: 'c1' } } : saved()(path, body));
    const e = entry(list);

    assert.equal(live.isLocked(list), true);
    assert.equal(live.setEdit(e, 'Hello wiped'), false, 'the screen says it has to be published first');
    assert.deepEqual(await live.flushEdits(), { waiting: [], stuck: [] });
    assert.equal(net.calls.some((c) => c.path === 'source/apply'), false, 'nothing is worked out from the published file');
    assert.equal(state.getState().drafts[list], before, 'the list is untouched');

    const r = await pub.publish('A note');
    assert.equal(r.ok, true);
    const sent = net.calls.find((c) => c.path === 'publish')!.body;
    assert.equal(sent.changes.find((c: { path: string }) => c.path === list).content, routes, 'every new page is still in the list that goes out');
    assert.equal(sent.pages.length, count);
  });
}

test('a new page added to a file while its wording is being saved keeps its place in the list', async () => {
  fresh();
  const [main, list] = ['src/pages/one-i.tsx', 'src/App-i.tsx'];
  const e = entry(list);
  let answer!: (a: { body: unknown }) => void;
  net.answer = (path) => (path === 'source/apply' ? new Promise((ok) => (answer = ok)) : { body: path === 'publish' ? { commit: 'c1' } : {} });
  live.setEdit(e, 'Hello early');
  const flushed = live.flushEdits();
  await tick();
  newPage(main, '/one-i', [main, list]);
  draft(list, { listsPages: true, content: 'published+/one-i' });
  const made = state.getState().drafts[list];
  answer({ body: { base: 'published', sha: 'sha-1', content: 'saved:Hello early' } });
  assert.deepEqual(await flushed, { waiting: [], stuck: [list] });

  assert.equal(state.getState().drafts[list], made, 'the late answer does not replace the list');
  assert.equal(live.editedText(e), 'Hello early', 'and the wording is kept, not dropped');
  const reason = 'This part of the site has a change waiting that has to be published first.';
  assert.deepEqual(state.getState().live.stuck, { [list]: reason });
  assert.deepEqual(said, [{ message: `This change can't be saved: ${reason}`, file: list, state: 'stuck' }]);

  // The page waits for that decision, so it never goes out without its place in the list.
  const held = await pub.publish('A note');
  assert.equal(held.ok, false);
  assert.equal(net.calls.some((c) => c.path === 'publish'), false);
  assert.equal(net.calls.filter((c) => c.path === 'source/apply').length, 1, 'and the wording is not sent again');

  await live.stuckTrouble(list).actions[0].run();
  const r = await pub.publish('A note');
  assert.equal(r.ok, true);
  const sent = net.calls.find((c) => c.path === 'publish')!.body;
  assert.equal(sent.changes.find((c: { path: string }) => c.path === list).content, 'published+/one-i');
});

test('wording typed and taken back just before a new page is added does not remove the list', async () => {
  fresh();
  const [main, list] = ['src/pages/one-j.tsx', 'src/App-j.tsx'];
  const e = entry(list);
  live.setEdit(e, 'Hello and back');
  live.setEdit(e, 'Hello');
  newPage(main, '/one-j', [main, list]);
  draft(list, { listsPages: true, content: 'published+/one-j' });
  const made = state.getState().drafts[list];
  assert.deepEqual(await live.flushEdits(), { waiting: [], stuck: [] });
  assert.equal(state.getState().drafts[list], made);
  assert.deepEqual(pub.incompletePages(state.getState().drafts), []);
});

// ---------------------------------------------------------------- what stays behind after a publish

const signedIn = () => state.setState({ boot: { user: { email: 'owner@site.test' }, mode: 'static' } as never });
/** A site that takes the publish and then holds `now` for the page. */
const siteWith = (now: string, sha = 'sha-9') => (path: string): Answer =>
  path === 'publish' ? { body: { commit: 'c1' } }
    : path === 'site' ? { body: { pages: [{ path: 'about.html', url: '/about.html', sha }], media: [], routes: [] } }
      : path.startsWith('file?') ? { body: { path: 'about.html', sha, content: now } }
        : { body: {} };
const BASE = 'one\ntwo\nthree\nfour\nfive\n';
const FULL = 'ONE\ntwo\nthree\nfour\nFIVE\n';
const SENT = 'ONE\ntwo\nthree\nfour\nfive\n';

test('a change left out of a publish is carried onto what the site holds now, a developer\'s change included', async () => {
  fresh();
  signedIn();
  draft('about.html', { baseContent: BASE, content: FULL });
  // The site combined the publish with a developer's change to another line of the same page.
  const now = 'ONE\ntwo\nDEV\nfour\nfive\n';
  net.answer = siteWith(now);
  const r = await pub.publish('A note', undefined, () => SENT);
  assert.equal(r.ok, true);
  assert.equal(net.calls.find((c) => c.path === 'publish')!.body.changes[0].content, SENT);
  const kept = state.getState().drafts['about.html'];
  assert.equal(kept.baseSha, 'sha-9');
  assert.equal(kept.baseContent, now, 'the kept change starts from what the site really holds');
  assert.equal(kept.content, 'ONE\ntwo\nDEV\nfour\nFIVE\n', 'and holds the developer\'s change and the one left out');
  assert.deepEqual(r.merged, ['about.html']);
});

test('a change left out of a publish stays as it was when the site holds exactly what was sent', async () => {
  fresh();
  signedIn();
  draft('about.html', { baseContent: BASE, content: FULL });
  net.answer = siteWith(SENT);
  const r = await pub.publish('A note', undefined, () => SENT);
  assert.equal(r.ok, true);
  const kept = state.getState().drafts['about.html'];
  assert.deepEqual([kept.baseSha, kept.baseContent, kept.content], ['sha-9', SENT, FULL]);
  assert.deepEqual(r.merged, []);
  assert.deepEqual(state.getState().toasts, []);
});

test('a change left out of a publish that meets a developer\'s change in the same spot is kept for a choice, and said', async () => {
  fresh();
  signedIn();
  draft('about.html', { baseContent: BASE, content: FULL });
  const now = 'ONE\ntwo\nthree\nfour\nDEV\n';
  net.answer = siteWith(now);
  const r = await pub.publish('A note', undefined, () => SENT);
  assert.equal(r.ok, true);
  const kept = state.getState().drafts['about.html'];
  assert.equal(kept.content, FULL, 'the change that was left out is not lost');
  assert.equal(kept.baseContent, SENT);
  assert.equal(kept.baseSha, 'sha-0', 'it does not claim to start from the site\'s version, so the next publish is stopped');
  assert.deepEqual(state.getState().toasts.map((t) => t.text), ['A code change touched the same spot as one of your unpublished edits. You will be asked which to keep when you publish.']);

  // The next publish is turned back by the site, and the person is asked which version to keep.
  net.answer = (path) => (path === 'publish' ? { status: 409, body: { error: 'This page changed.', conflicts: [{ path: 'about.html', sha: 'sha-9', content: now }] } } : { body: {} });
  const again = await pub.publish('A note');
  assert.equal(again.ok, false);
  assert.deepEqual(again.needChoice?.map((n) => [n.path, n.conflicts.length]), [['about.html', 1]]);
  assert.equal(state.getState().drafts['about.html'].content, FULL);
});

test('work changed while a publish is on its way is newer than what was sent, so it stays', async () => {
  fresh();
  signedIn();
  draft('about.html', { baseContent: 'a\nb\nc\n', content: 'A\nb\nc\n' });
  const file = (n: string) => ({ base64: btoa(n), url: `blob:${n}`, size: 1 });
  state.stageFile('media/kept.png', file('first'));
  state.stageFile('media/sent.png', file('only'));
  let answer!: (a: { body: unknown }) => void;
  const after = siteWith('A\nb\nc\n', 'sha-2');
  net.answer = (path) => (path === 'publish' ? new Promise((ok) => (answer = ok)) : after(path));
  const going = pub.publish('A note');
  await tick();
  assert.equal(net.calls.filter((c) => c.path === 'publish').length, 1, 'the publish is on its way');

  state.putDraft({ path: 'about.html', baseSha: 'sha-0', baseContent: 'a\nb\nc\n', content: 'A\nb\nC\n', updatedAt: 2 });
  const newer = file('second');
  state.stageFile('media/kept.png', newer);
  answer({ body: { commit: 'c1' } });
  const r = await going;

  assert.equal(r.ok, true);
  const kept = state.getState().drafts['about.html'];
  assert.ok(kept, 'the newer change is still there');
  assert.deepEqual([kept.baseSha, kept.baseContent, kept.content], ['sha-2', 'A\nb\nc\n', 'A\nb\nC\n'], 'on top of what was just published');
  assert.deepEqual(state.getState().staged, { 'media/kept.png': { ...newer, replaces: gitId('first') } }, 'the newer upload stays, now in place of the one that went out, and the one that was sent is cleared');
});

// ---------------------------------------------------------------- third inspection: what a partial publish keeps

/** Hold back the answers to one kind of request until `go` is called. */
function holdBack(prefix: string, after: (path: string) => Answer): () => void {
  let go!: () => void;
  const held = new Promise<void>((ok) => (go = ok));
  net.answer = (path) => (path.startsWith(prefix) ? held.then(() => after(path)) : after(path));
  return go;
}
const asked = async (prefix: string) => {
  for (let i = 0; i < 200 && !net.calls.some((c) => c.path.startsWith(prefix)); i++) await tick(2);
  assert.ok(net.calls.some((c) => c.path.startsWith(prefix)), `the site is being asked for ${prefix}`);
};
const about = () => {
  const d = state.getState().drafts['about.html'];
  return d ? [d.baseSha, d.baseContent, d.content] : undefined;
};

test('a change left out of a publish is kept in this browser before the site is read again', async () => {
  fresh();
  signedIn();
  draft('about.html', { baseContent: BASE, content: FULL });
  const go = holdBack('site', siteWith(SENT));
  const going = pub.publish('A note', undefined, () => SENT);
  await asked('site');

  // The tab could be closed right now. The change that was switched off must already be safe.
  assert.deepEqual(about(), ['sha-0', SENT, FULL], 'it is in the list of unpublished changes');
  const inBrowser = (browser.kept.get('site.test/pagemancer') as { drafts: Record<string, { content: string }> }).drafts['about.html'];
  assert.equal(inBrowser?.content, FULL, 'and written to the browser\'s storage');

  go();
  assert.equal((await going).ok, true);
  assert.deepEqual(about(), ['sha-9', SENT, FULL], 'once the page is read it starts from what the site holds');
});

test('a second edit made while the published page is being read is not overwritten by the earlier one', async () => {
  fresh();
  signedIn();
  draft('about.html', { baseContent: BASE, content: FULL });
  const now = 'ONE\ntwo\nDEV\nfour\nfive\n';
  const go = holdBack('file?', siteWith(now));
  const going = pub.publish('A note', undefined, () => SENT);
  await asked('file?');
  state.putDraft({ ...state.getState().drafts['about.html'], content: 'ONE!\ntwo\nthree\nfour\nFIVE\n' });
  go();
  assert.equal((await going).ok, true);
  assert.deepEqual(about(), ['sha-9', now, 'ONE!\ntwo\nDEV\nfour\nFIVE\n'], 'the newer edit is kept, on top of what the site holds');
});

test('a change thrown away while the published page is being read does not come back', async () => {
  fresh();
  signedIn();
  draft('about.html', { baseContent: BASE, content: FULL });
  const go = holdBack('file?', siteWith(SENT));
  const going = pub.publish('A note', undefined, () => SENT);
  await asked('file?');
  state.discardDraft('about.html');
  go();
  assert.equal((await going).ok, true);
  await tick();
  assert.equal(state.getState().drafts['about.html'], undefined);
  assert.equal(state.unsavedWork(), 0);
});

for (const why of ['cannot be read', 'comes back unreadable'] as const) {
  test(`after a partial publish, a page that ${why} keeps the change that was left out and says the next publish will ask`, async () => {
    fresh();
    signedIn();
    draft('about.html', { baseContent: BASE, content: FULL });
    const site = siteWith(SENT);
    net.answer = (path) => (path.startsWith('file?') ? (why === 'cannot be read' ? { status: 500, body: { error: 'The site could not do that just now.' } } : { body: { path: 'about.html' } }) : site(path));
    const r = await pub.publish('A note', undefined, () => SENT);
    assert.equal(r.ok, true);
    assert.deepEqual(about(), ['sha-0', SENT, FULL], 'the change stays, on the version it started from');
    assert.deepEqual(state.getState().toasts.map((t) => t.text), ['A code change touched the same spot as one of your unpublished edits. You will be asked which to keep when you publish.']);
  });
}

// ---------------------------------------------------------------- third inspection: moving a part while wording is being saved

test('a part moved while a wording save is on its way is not undone when that save answers', async () => {
  fresh();
  const file = 'src/Shape.tsx';
  draft(file, { content: 'before the move' });
  const e = entry(file);
  let answer!: (a: { body: unknown }) => void;
  net.answer = (path) => (path === 'source/apply' ? new Promise((ok) => (answer = ok)) : { body: {} });
  live.setEdit(e, 'Hello late');
  const flushed = live.flushEdits();
  await tick();
  assert.equal(net.calls.filter((c) => c.path === 'source/apply').length, 1, 'the wording save is on its way');

  // The site answers the move first.
  const step = { file, texts: [], at: [0, 5], op: 'up', when: 1, label: 'Section', words: '' };
  live.settleShape({ path: file, baseSha: 'sha-1', baseContent: 'published', content: 'after the move', shape: 'after the move', steps: [step], updatedAt: 2 } as never);
  const moved = state.getState().drafts[file];
  answer({ body: { base: 'published', sha: 'sha-1', content: 'saved:Hello late' } });
  await flushed;
  await tick();

  assert.equal(state.getState().drafts[file], moved, 'the late answer does not put the old version back');
  assert.equal(moved.content, 'after the move');
  assert.equal(moved.steps?.length, 1, 'and the move is still recorded');
  assert.equal(live.editedText(e), undefined);
  assert.deepEqual(state.getState().live, { unsaved: [], waiting: [], stuck: {} });
  assert.deepEqual(pendingFiles(), []);
});

test('a file takes no wording while one of its parts is being moved, and takes it again afterwards', async () => {
  fresh();
  const file = 'src/Held.tsx';
  const e = entry(file);
  net.answer = saved();
  const release = live.holdWording(file);
  assert.equal(live.setEdit(e, 'Hello held'), false);
  assert.equal(live.setEdit(entry('src/Free.tsx'), 'Hello free'), true, 'other files are not held');
  await live.flushEdits();
  assert.deepEqual(net.calls.filter((c) => c.path === 'source/apply').map((c) => c.body.path), ['src/Free.tsx']);
  release();
  assert.equal(live.setEdit(e, 'Hello held'), true);
});

// ---------------------------------------------------------------- third inspection: the press on Publish

const view = () => ({ drafts: state.getState().drafts, staged: state.getState().staged, site: state.getState().site });
const none = () => [] as string[];

test('one press on Publish goes through when wording typed a moment ago is saved by that press', async () => {
  fresh();
  draft('src/Other-p.tsx');
  net.answer = (path, body) => (path === 'publish' ? { body: { commit: 'c1' } } : saved()(path, body));
  live.setEdit(entry('src/Typed-p.tsx'), 'Hello now');
  const shown = view();

  const step = await pub.saveForPublish(shown, {}, none);

  assert.notEqual(state.getState().drafts, shown.drafts, 'the save changed the list that was open');
  assert.deepEqual(step, { go: true, off: {} }, 'and that does not stop the publish');
  const r = await pub.publish('A note');
  assert.equal(r.ok, true);
  assert.deepEqual(net.calls.find((c) => c.path === 'publish')!.body.changes.map((c: { path: string }) => c.path).sort(), ['src/Other-p.tsx', 'src/Typed-p.tsx']);
});

test('a press on Publish is stopped when the list was changed somewhere else, before or during the save', async () => {
  fresh();
  draft('src/Other-q.tsx');
  net.answer = saved();
  const stale = view();
  draft('src/Elsewhere-q.tsx');
  live.setEdit(entry('src/Typed-q.tsx'), 'Hello q');
  assert.deepEqual(await pub.saveForPublish(stale, {}, none), { go: false, why: 'changed' });
  assert.equal(net.calls.length, 0, 'nothing is saved or sent for a list that is out of date');

  let answer!: (a: { body: unknown }) => void;
  net.answer = (path) => (path === 'source/apply' ? new Promise((ok) => (answer = ok)) : { body: {} });
  const pressing = pub.saveForPublish(view(), {}, none);
  await asked('source/apply');
  draft('src/Elsewhere-q2.tsx');
  answer({ body: { base: 'published', sha: 'sha-1', content: 'saved:Hello q' } });
  assert.deepEqual(await pressing, { go: false, why: 'changed' });
});

test('a press on Publish waits when a change cannot be saved yet, and asks for the tick again when the save adds a shared change', async () => {
  fresh();
  draft('src/Other-r.tsx');
  net.answer = offline;
  live.setEdit(entry('src/Shared-r.tsx'), 'Hello r');
  assert.deepEqual(await pub.saveForPublish(view(), {}, none), { go: false, why: 'unsaved' });

  net.answer = saved();
  const shared = (drafts: Record<string, unknown>) => Object.keys(drafts).filter((p) => p.includes('Shared'));
  assert.deepEqual(await pub.saveForPublish(view(), {}, shared), { go: false, why: 'confirm' });
  // Ticked for what is listed now: the next press goes through.
  assert.deepEqual(await pub.saveForPublish(view(), {}, shared), { go: true, off: {} });
});

test('a change that was switched off stays switched off when the save moves it down the list', async () => {
  fresh();
  const file = 'src/Rows-s.tsx';
  const base = 'a\nb\nc\nd\ne\nf\ng\n';
  draft(file, { baseContent: base, content: 'a\nb\nC\nd\ne\nF\ng\n' });
  const off = { [`${file}#1`]: true };
  // The save adds a change above the two that were listed.
  net.answer = (path) => (path === 'source/apply' ? { body: { base, sha: 'sha-0', content: 'A\nb\nC\nd\ne\nF\ng\n' } } : { body: {} });
  live.setEdit(entry(file, 'a', 0), 'A');
  assert.deepEqual(await pub.saveForPublish(view(), off, none), { go: true, off: { [`${file}#2`]: true } });

  // When the switched-off change itself was typed over, the list has to be looked at again.
  net.answer = (path) => (path === 'source/apply' ? { body: { base, sha: 'sha-0', content: 'A\nb\nC\nd\ne\nFF\ng\n' } } : { body: {} });
  live.setEdit(entry(file, 'F', 10), 'FF');
  assert.deepEqual(await pub.saveForPublish(view(), { [`${file}#2`]: true }, none), { go: false, why: 'changed' });
});

// ---------------------------------------------------------------- third inspection: a refused change under "Not saved yet"

test('a refused change in a list that was never saved: throwing it away from the review list asks first and takes the one new page with it', async () => {
  fresh();
  const [main, list] = ['src/pages/one-k.tsx', 'src/App-k.tsx'];
  net.answer = refused;
  live.setEdit(entry(list), 'Hello refused');
  assert.deepEqual((await live.flushEdits()).stuck, [list]);
  newPage(main, '/one-k', [main, list]);
  draft('src/Other-k.tsx');
  const before = state.getState().drafts;

  const asks: boolean[] = [];
  const trouble = pages.stuckInReview(list, (unsavedOnly: boolean) => asks.push(unsavedOnly));
  assert.equal(trouble.message, 'This change can\'t be saved: File not found.');
  assert.deepEqual(trouble.actions.map((a) => a.label), ['Throw this change away', 'Ask for a change']);
  await trouble.actions[0].run();
  assert.deepEqual(asks, [true], 'the page goes with it, so the person is asked first');
  assert.equal(state.getState().drafts, before, 'and nothing is thrown away until they say yes');

  await pages.discardUnsavedIn(list);
  await tick();
  assert.deepEqual(Object.keys(state.getState().drafts), ['src/Other-k.tsx'], 'the new page is not left behind with a part missing');
  assert.deepEqual(state.getState().live, { unsaved: [], waiting: [], stuck: {} });
  assert.deepEqual(pendingFiles(), []);
  assert.deepEqual(pub.incompletePages(state.getState().drafts), []);

  // A refused change in a file no new page needs is not a list of pages: the whole of it goes.
  live.setEdit(entry('src/Plain-k.tsx'), 'Hello plain');
  await live.flushEdits();
  await pages.stuckInReview('src/Plain-k.tsx', (unsavedOnly: boolean) => asks.push(unsavedOnly)).actions[0].run();
  assert.deepEqual(asks, [true, false]);
});

// ---------------------------------------------------------------- B11: where focus goes when a dialog opens

test('a dialog on a touch screen takes focus itself, also when a field is marked to start in', () => {
  const field = (auto: boolean) => ({ hasAttribute: (n: string) => auto && n === 'autofocus' });
  const [plain, marked] = [field(false), field(true)];
  assert.equal(ui.openingFocus([plain, marked], false), marked, 'with a mouse: the marked field');
  assert.equal(ui.openingFocus([plain], false), plain, 'else the first field');
  assert.equal(ui.openingFocus([], false), undefined, 'else the dialog');
  assert.equal(ui.openingFocus([plain, marked], true), undefined, 'on a touch screen: the dialog, so the keyboard stays closed');
  assert.equal(ui.openingFocus([plain], true), undefined);
});

// ---------------------------------------------------------------- 0.8.2 R2: wording that met a code change

const moved = (path: string): Answer => (path === 'source/apply' ? { status: 409, body: { error: 'This file changed since you opened it.' } } : { body: {} });
const applies = () => net.calls.filter((c) => c.path === 'source/apply').length;

test('wording that met a code change stays in this browser and counts as unsaved until it is put back', async () => {
  fresh();
  const file = 'src/Moved.tsx';
  let asked = 0;
  live.setLiveHandlers(() => asked++, () => undefined);
  net.answer = moved;
  live.setEdit(entry(file), 'Hello moved');
  const first = await live.flushEdits();

  assert.equal(asked, 1, 'the editor is asked to read the code again');
  assert.deepEqual(JSON.parse(store.get(PENDING) || '{}'), { [file]: [[10, { end: 15, newText: 'Hello moved', was: 'Hello', moved: 'waiting' }]] }, 'closing the tab now loses nothing');
  assert.deepEqual(state.getState().live, { unsaved: [file], waiting: [file], stuck: {} });
  assert.equal(state.unsavedWork(), 1, 'it counts as unsaved work');
  assert.deepEqual(first, { waiting: [file], stuck: [] });
  assert.deepEqual(live.staleFiles(), [file]);
  assert.equal(live.hasStale(), true);

  // Nothing goes out around it, and it is not sent again as it is.
  draft('about.html');
  const r = await pub.publish('A note');
  assert.deepEqual([r.ok, r.notSaved, r.error], [false, true, pub.CODE_MOVED]);
  assert.equal(net.calls.some((c) => c.path === 'publish'), false);
  assert.equal(applies(), 1, 'the same positions are not tried on the new code');
  assert.equal(asked, 1);

  // The editor has read the code again and puts the change back where its words are now.
  net.answer = saved();
  assert.equal(live.putStaleBack([entry(file, 'Hello', 40)], false), 0, 'nothing is left over');
  assert.deepEqual(pendingFiles(), [file], 'still kept while it is on its way');
  const after = await live.flushEdits();
  assert.deepEqual(after, { waiting: [], stuck: [] });
  assert.equal(state.getState().drafts[file].content, 'saved:Hello moved');
  assert.deepEqual(state.getState().live, { unsaved: [], waiting: [], stuck: {} });
  assert.deepEqual(pendingFiles(), []);
  assert.equal(live.hasStale(), false);
});

test('moving a part does not wipe wording that waits to be put back, and throwing the change away does', async () => {
  fresh();
  const file = 'src/MovedPart.tsx';
  live.setLiveHandlers(() => undefined, () => undefined);
  net.answer = moved;
  live.setEdit(entry(file), 'Hello kept');
  await live.flushEdits();

  const step = { file, texts: [], at: [0, 5], op: 'up', when: 1, label: 'Section', words: '' };
  live.settleShape({ path: file, baseSha: 'sha-1', baseContent: 'published', content: 'after the move', shape: 'after the move', steps: [step], updatedAt: 2 } as never);
  assert.deepEqual(pendingFiles(), [file], 'the browser still holds it after the move');
  assert.deepEqual(state.getState().live.unsaved, [file]);
  // Taking the move back does not wipe it either.
  live.restoreDraft(file, undefined);
  assert.deepEqual(pendingFiles(), [file]);
  net.answer = saved();
  assert.equal(live.putStaleBack([entry(file, 'Hello', 40)], false), 0, 'and it is put back afterwards');
  await live.flushEdits();
  assert.equal(state.getState().drafts[file].content, 'saved:Hello kept');
  assert.deepEqual(pendingFiles(), []);
  state.dropDraft(file);
  live.invalidateLive(file);
  net.answer = moved;

  // The person throws it away instead: it is gone from memory, from the count and from the browser.
  live.setEdit(entry(file), 'Hello gone');
  await live.flushEdits();
  assert.deepEqual(pendingFiles(), [file]);
  await live.discardUnsaved(file);
  assert.equal(live.hasStale(), false);
  assert.deepEqual(pendingFiles(), []);
  assert.deepEqual(state.getState().live, { unsaved: [], waiting: [], stuck: {} });

  const other = 'src/MovedDraft.tsx';
  live.setEdit(entry(other), 'Hello gone too');
  await live.flushEdits();
  state.discardDraft(other);
  assert.equal(live.hasStale(), false, 'the Discard in the review list takes it too');
  assert.equal(state.unsavedWork(), 0);
});

/** Type one change, have it meet a code change, and end up with it waiting to be put back. */
async function conflicted(file: string, text: string): Promise<void> {
  net.answer = moved;
  live.setEdit(entry(file), text);
  await live.flushEdits();
  assert.equal(live.hasStale(), true);
}
/** The same admin after the browser was closed and opened again: only what is in the store is left. */
let opened = 0;
async function reopened(): Promise<typeof live> {
  const kept = store.get(PENDING)!;
  for (const w of state.getState().lost) live.discardLost(w.id);
  for (const f of used) live.invalidateLive(f);
  store.set(PENDING, kept);
  const again = (await import(`../src/admin/live-store.ts?opened=${++opened}`)) as typeof live;
  await again.syncDrafts();
  return again;
}

for (const [why, places, again] of [
  ['its old words are nowhere on the page any more', [], false],
  ['its old words are now in two places', [40, 90], false],
  ['it met a second code change right after it was put back', [40], true],
] as [string, number[], boolean][]) {
  test(`a wording change is kept as a standing notice when ${why}`, async () => {
    fresh();
    const file = 'src/pages/Parks.tsx';
    await conflicted(file, 'Hello typed');
    const entries = places.map((at) => entry(file, 'Hello', at));
    assert.equal(live.putStaleBack(entries, again), 1);

    const shown = () => state.getState().lost.map((w) => [w.file, w.words]);
    assert.deepEqual(shown(), [[file, 'Hello typed']], 'the words they typed and where they were');
    assert.equal(state.unsavedWork(), 1, 'it still counts as unsaved work');
    assert.deepEqual(state.getState().live, { unsaved: [file], waiting: [], stuck: {} }, 'and nothing claims it is being tried again');
    assert.deepEqual(pendingFiles(), [file]);
    assert.equal(live.hasStale(), false, 'it is not tried again by itself');

    // It does not hold up other work, and nothing but its own Discard takes it away.
    draft('about.html');
    net.answer = (path) => (path === 'publish' ? { body: { commit: 'c1' } } : { body: {} });
    assert.equal((await pub.publish('A note')).ok, true);
    state.discardDraft(file);
    await live.discardUnsaved(file);
    assert.deepEqual(shown(), [[file, 'Hello typed']]);

    // Closed and opened again: the notice is back, and the words are not sent to the old place.
    net.calls = [];
    const later = await reopened();
    assert.deepEqual(shown(), [[file, 'Hello typed']], 'still there after the browser was closed');
    assert.equal(state.unsavedWork(), 1);
    await tick(30);
    assert.equal(applies(), 0);

    later.discardLost(state.getState().lost[0].id);
    assert.deepEqual([shown(), pendingFiles(), state.unsavedWork()], [[], [], 0], 'Discard takes it from the screen, the count and the browser');
  });
}

test('a wording change that met a code change is put back after the browser was closed before that could happen', async () => {
  fresh();
  const file = 'src/Reopened.tsx';
  await conflicted(file, 'Hello later');
  net.calls = [];
  const later = await reopened();
  assert.equal(later.hasStale(), true, 'it waits to be put back, as before');
  assert.deepEqual(state.getState().live, { unsaved: [file], waiting: [file], stuck: {} });
  await tick(30);
  assert.equal(applies(), 0, 'the old place is not tried on the new code');

  net.answer = saved();
  assert.equal(later.putStaleBack([entry(file, 'Hello', 40)], false), 0);
  await later.flushEdits();
  assert.deepEqual(net.calls.find((c) => c.path === 'source/apply')?.body.edits, [{ start: 40, end: 45, newText: 'Hello later', was: 'Hello' }]);
  assert.equal(state.getState().drafts[file].content, 'saved:Hello later');
  assert.deepEqual([pendingFiles(), state.getState().lost], [[], []]);
});

test('two changes to the same words never end up over each other when only one place is left', async () => {
  fresh();
  const file = 'src/Twice.tsx';
  net.answer = moved;
  live.setEdit(entry(file, 'More', 10), 'More parks');
  live.setEdit(entry(file, 'More', 60), 'More trails');
  await live.flushEdits();
  assert.equal(live.putStaleBack([entry(file, 'More', 40)], false), 2);
  assert.deepEqual(state.getState().lost.map((w) => w.words), ['More parks', 'More trails']);
});

for (const saves of [false, true]) {
  test(`words typed again in the same place while older ones wait to be put back are the ones that stay${saves ? ', also once they are saved and read back' : ''}`, async () => {
    fresh();
    const file = 'src/Again.tsx';
    const now = entry(file, 'Hello', 40);
    await conflicted(file, 'Hello older');
    net.answer = (path, body) => (path === 'source/diff' ? { body: { base: 'published', sha: 'sha-1', edits: [{ start: 40, end: 45, newText: 'Hello newer' }] } } : saved()(path, body));
    // The code has been read again, and the person types before the older words are back.
    assert.equal(live.setEdit(now, 'Hello newer'), true);
    if (saves) {
      await live.flushEdits();
      await live.syncDrafts(() => 'Hello', true);
      assert.ok(net.calls.some((c) => c.path === 'source/diff'), 'the edit is read back from its draft');
    }
    assert.equal(live.putStaleBack([now], false), 1);
    assert.equal(live.editedText(now), 'Hello newer', 'the newer words are not replaced');
    assert.deepEqual(state.getState().lost.map((w) => [w.file, w.words]), [[file, 'Hello older']], 'and the older ones are kept in the notice');
    await live.flushEdits();
    assert.equal(state.getState().drafts[file].content, 'saved:Hello newer');
    assert.deepEqual(state.getState().lost.map((w) => w.words), ['Hello older']);
  });
}

test('words that met a code change still take the place of older ones their draft already held', async () => {
  fresh();
  const file = 'src/Draft-first.tsx';
  const now = entry(file, 'Hello', 40);
  net.answer = saved();
  live.setEdit(entry(file), 'Hello first');
  await live.flushEdits();
  await conflicted(file, 'Hello second');
  net.answer = (path, body) => (path === 'source/diff' ? { body: { base: 'published', sha: 'sha-1', edits: [{ start: 40, end: 45, newText: 'Hello first' }] } } : saved()(path, body));
  await live.syncDrafts(() => 'Hello', true);
  assert.equal(live.editedText(now), 'Hello first');
  assert.equal(live.putStaleBack([now], false), 0);
  assert.equal(live.editedText(now), 'Hello second');
  assert.deepEqual(state.getState().lost, []);
});

// ---------------------------------------------------------------- 0.8.2 R3: what a publish leaves in the browser's store

const KEPT = 'site.test/pagemancer';
const keptNow = () => browser.kept.get(KEPT) as { drafts: Record<string, unknown>; staged: Record<string, { base64: string; size: number; replaces?: string | null }> } | undefined;
const picture = (n: string) => ({ base64: btoa(n), url: `blob:${n}`, size: n.length });

test('a picture added while a publish is on its way is in the browser\'s own copy the moment the publish is done', async () => {
  fresh();
  browser.kept.clear();
  signedIn();
  draft('about.html', { baseContent: 'a\n', content: 'A\n' });
  let answer!: (a: { body: unknown }) => void;
  const after = siteWith('A\n', 'sha-2');
  net.answer = (path) => (path === 'publish' ? new Promise((ok) => (answer = ok)) : after(path));
  const going = pub.publish('A note');
  await tick();
  state.stageFile('media/late.png', picture('late'));
  answer({ body: { commit: 'c1' } });
  const r = await going;

  assert.equal(r.ok, true);
  // No waiting for the short delay that normally comes before a write: the tab may close right now.
  assert.deepEqual(Object.keys(keptNow()?.staged || {}), ['media/late.png']);
  assert.deepEqual(keptNow()?.drafts, {}, 'and what went out is no longer kept as unpublished');
});

// ---------------------------------------------------------------- 0.8.2 R4: a file says which version it replaces

const withMedia = (sha: string) => state.setState({ site: { head: 'h', pages: [], routes: [], hasSitemap: false, media: [{ path: 'images/team.png', sha, size: 3, image: true }] } as never });
const sentFiles = () => (net.calls.find((c) => c.path === 'publish')?.body.changes || []) as Record<string, unknown>[];

test('a file that takes the place of one on the site is published with the version it replaced, and a new file with none', async () => {
  fresh();
  browser.kept.clear();
  withMedia('sha-team');
  state.stageFile('images/team.png', picture('first'));
  state.stageFile('images/new.png', picture('new'));
  assert.equal(state.getState().staged['images/team.png'].replaces, 'sha-team');
  assert.equal(state.getState().staged['images/new.png'].replaces, null);

  // A developer changes the file, and the person picks another picture for the same spot.
  // It still replaces what the site had the first time, so the site will say the file has changed.
  withMedia('sha-developer');
  state.stageFile('images/team.png', picture('second'));
  assert.equal(state.getState().staged['images/team.png'].replaces, 'sha-team');
  await state.flushDrafts();
  assert.equal(keptNow()?.staged['images/team.png'].replaces, 'sha-team', 'the version is kept with the file in the browser');
  assert.equal(keptNow()?.staged['images/new.png'].replaces, null);

  net.answer = (path) => (path === 'publish' ? { body: { commit: 'c1' } } : { body: {} });
  const r = await pub.publish('A note');
  assert.equal(r.ok, true);
  assert.deepEqual(sentFiles(), [
    { path: 'images/team.png', base64: btoa('second'), baseSha: 'sha-team' },
    { path: 'images/new.png', base64: btoa('new') },
  ]);
});

/** A site that holds one picture and refuses a replacement of any version but the present one. */
function oneImage(path: string, text: string) {
  const site = { now: gitId(text), hold: undefined as Promise<void> | undefined, landed: () => undefined as void };
  net.answer = async (p, body) => {
    if (p === 'site') return { body: { head: 'h', pages: [], routes: [], hasSitemap: false, media: [{ path, sha: site.now, size: 3, image: true }] } };
    if (p !== 'publish') return { body: {} };
    await site.hold;
    const [c] = body.changes;
    if ((c.baseSha ?? null) !== site.now) return { status: 409, body: { error: 'Someone else changed these files while you were editing.', conflicts: [{ path, sha: site.now, content: null }] } };
    site.now = gitId(atob(c.base64));
    site.landed();
    return { body: { commit: 'c' } };
  };
  return site;
}

for (const outside of ['no', 'before the site is read again', 'later'] as const) {
  test(`a second replacement of a picture, chosen while the first is being published, ${outside === 'no' ? 'goes out in its turn' : `is refused when someone else changes the picture ${outside}`}`, async () => {
    fresh();
    browser.kept.clear();
    signedIn();
    const path = 'images/team.png';
    const site = oneImage(path, 'original');
    await state.loadSite(true);
    state.stageFile(path, picture('first'));
    let go!: () => void;
    site.hold = new Promise((ok) => (go = ok));
    if (outside === 'before the site is read again') site.landed = () => { site.now = gitId('someone else'); };
    const going = pub.publish('One');
    await tick();
    state.stageFile(path, picture('second'));
    go();
    assert.equal((await going).ok, true);
    site.landed = () => undefined;

    assert.equal(state.getState().staged[path].base64, btoa('second'), 'the newer one is still waiting');
    assert.equal(state.getState().staged[path].replaces, gitId('first'), 'in place of the one that just went out');
    assert.equal(keptNow()?.staged[path].replaces, gitId('first'), 'also in the browser\'s own copy');

    if (outside === 'later') site.now = gitId('someone else');
    const r = await pub.publish('Two');
    if (outside === 'no') {
      assert.equal(r.ok, true);
      assert.equal(site.now, gitId('second'));
      assert.deepEqual(state.getState().staged, {});
    } else {
      assert.equal(r.ok, false);
      assert.match(r.error || '', /was changed by someone else while you were editing/);
      assert.equal(site.now, gitId('someone else'), 'their picture is not overwritten');
      assert.equal(state.getState().staged[path].base64, btoa('second'));
    }
  });
}

test('a file kept by an earlier version, with no record of what it replaces, stays out of a publish until it is picked again', async () => {
  fresh();
  // What 0.8.1 wrote to the browser: the file and its size, nothing about what it replaces.
  // The site no longer has gone.png: a developer may have deleted the picture this one was meant to replace.
  browser.kept.set(KEPT, { drafts: {}, staged: { 'images/team.png': { base64: btoa('old'), size: 3 }, 'images/gone.png': { base64: btoa('gone'), size: 4 } } });
  withMedia('sha-team');
  await state.restoreDrafts();
  const again = () => Object.entries(state.getState().staged).filter(([, f]) => state.pickAgain(f)).map(([path]) => path);
  assert.deepEqual(again(), ['images/team.png', 'images/gone.png'], 'whether the site has the file now or not');

  net.answer = (path) => (path === 'publish' ? { body: { commit: 'c1' } } : { body: {} });
  const first = await pub.publish('A note');
  assert.deepEqual([first.ok, first.error], [false, 'Nothing was published. 2 pictures have to be picked again first.']);
  assert.equal(net.calls.some((c) => c.path === 'publish'), false);

  // A file added since then is recorded as new. It goes out, and the other two stay in the list.
  state.stageFile('images/new.png', picture('new'));
  assert.deepEqual(again(), ['images/team.png', 'images/gone.png']);
  assert.equal((await pub.publish('A note')).ok, true);
  assert.deepEqual(sentFiles(), [{ path: 'images/new.png', base64: btoa('new') }]);
  assert.deepEqual(Object.keys(state.getState().staged), ['images/team.png', 'images/gone.png']);

  // Picked again: now it is known what each replaces.
  net.calls = [];
  withMedia('sha-team');
  state.stageFile('images/team.png', picture('again'));
  state.stageFile('images/gone.png', picture('back'));
  assert.deepEqual(again(), []);
  assert.equal((await pub.publish('A note')).ok, true);
  assert.deepEqual(sentFiles(), [{ path: 'images/team.png', base64: btoa('again'), baseSha: 'sha-team' }, { path: 'images/gone.png', base64: btoa('back') }]);
});

// ---------------------------------------------------------------- 0.8.2 C7: waiting on a developer's own changes

test('a publish that waits on a developer\'s unpushed changes says so, in the site\'s own words when it sends them', async () => {
  fresh();
  state.setState({ site: { pages: [], media: [], routes: [] } as never });
  assert.equal(pub.afterCommit({ notSent: 'developer' }, ''), false);
  assert.deepEqual(state.getState().toasts.map((t) => [t.text, t.kind, !!t.sticky]), [[
    'Saved. Other changes in this folder have not been pushed yet. Ask your developer to push them, and this goes out with them.', 'info', true,
  ]]);
  assert.equal(pub.afterCommit({ notSent: 'developer', reason: 'Two commits by a developer are waiting in this folder. Push them, and this goes out with them.' }, ''), false);
  assert.deepEqual(state.getState().toasts.map((t) => t.text), ['Two commits by a developer are waiting in this folder. Push them, and this goes out with them.'], 'one standing notice, in the place of the old one');
  assert.equal(state.getState().site!.notSent, true);
  pub.clearCommitNotice();

  draft('about.html');
  net.answer = (path) => (path === 'publish' ? { body: { commit: 'c1', notSent: 'developer', reason: 'Push first.' } } : { body: {} });
  const r = await pub.publish('A note');
  assert.deepEqual([r.ok, r.notSent, r.reason], [true, 'developer', 'Push first.'], 'the reason is handed to the screen that shows the notice');
});

// ---------------------------------------------------------------- 0.8.2 S12: only a press brings in a developer's changes

const api = await import('../src/admin/api.ts');
const { readIndex, clearIndex } = await import('../src/admin/source-index.ts');
const syncs = () => net.calls.filter((c) => c.path === 'sync').length;

test('loading the admin and its screens never asks the site to commit or push; a press does, once in 10 seconds, and what is read next waits for it', async (t) => {
  fresh();
  clearIndex();
  const site = (path: string): Answer =>
    path === 'site' ? { body: { head: 'h', pages: [], media: [], routes: [{ url: '/', file: 'src/App.tsx' }], hasSitemap: false } }
      : path === 'source/index' ? { body: { head: 'h', entries: [] } }
        : path.startsWith('history') ? { body: { commits: [] } }
          : { body: {} };
  net.answer = site;
  state.setState({ boot: { user: { id: 'u1', email: 'owner@site.test' }, mode: 'source', sitemap: false, liveUrl: '' } as never });

  // Everything the admin reads when it starts, and when History or a page is opened straight from an address.
  await state.restoreDrafts();
  await state.loadSite();
  await readIndex();
  await live.syncDrafts();
  await api.get('history?limit=100');
  await api.get('history?limit=40&skip=0');
  await readIndex('h', true);
  assert.equal(syncs(), 0, 'none of it asks for a commit or a push');

  // A press: the request goes out at once, and the list that is read next waits for its answer.
  let answer!: (a: { status?: number; body?: unknown }) => void;
  net.answer = (path) => (path === 'sync' ? new Promise((ok) => (answer = ok)) : site(path));
  net.calls = [];
  const pressed = api.syncOnPress();
  const read = state.loadSite(true);
  void api.syncOnPress();
  await tick();
  assert.deepEqual(net.calls.map((c) => c.path), ['sync'], 'asked once, and the reading has not started');
  answer({ body: {} });
  await pressed;
  await read;
  assert.deepEqual(net.calls.map((c) => c.path), ['sync', 'site']);

  // Presses in the next 10 seconds ask nothing more. After that, the next one does.
  net.answer = site;
  await api.syncOnPress();
  await api.syncOnPress();
  assert.equal(syncs(), 1);
  const now = Date.now;
  t.after(() => (Date.now = now));
  Date.now = () => now() + 10_001;
  // The site cannot do it this time. The screen carries on all the same.
  net.answer = (path) => (path === 'sync' ? { status: 500, body: { error: 'Could not reach the remote.' } } : site(path));
  await api.syncOnPress();
  assert.equal(syncs(), 2);
  assert.ok(await state.loadSite(true), 'the list still loads');
  Date.now = () => now() + 20_002;
  net.answer = (path) => (path === 'sync' ? offline() : site(path));
  await api.syncOnPress();
  assert.equal(syncs(), 3);
  assert.ok(await state.loadSite(true));
  assert.deepEqual(state.getState().toasts, [], 'and nothing is said about it');
});

// ---------------------------------------------------------------- 0.8.2 B4: the site's own icon

test('the site tile only asks for an icon the site declares, never for an address nobody declared', () => {
  const base = 'http://site.test/';
  assert.equal(ui.declaredIcon('<html><head><title>Three Parks</title></head><body></body></html>', base), '', 'no icon declared: the tile shows the first letter');
  assert.equal(ui.declaredIcon('', base), '');
  assert.equal(ui.declaredIcon('<link rel="stylesheet" href="/site.css"><link rel="icon" href="/img/mark.svg">', base), 'http://site.test/img/mark.svg');
  assert.equal(ui.declaredIcon('<link rel="icon" href="/a.png"><link rel="apple-touch-icon" href="touch.png">', base), 'http://site.test/touch.png', 'the larger one when both are there');
  assert.equal(ui.declaredIcon('<link rel="shortcut icon" href=favicon.ico>', base), 'http://site.test/favicon.ico', 'a declared one is used, whatever its name');
});

// ---------------------------------------------------------------- 0.8.2 B3 and B6: sentences and links

const lib = await import('../src/admin/lib.ts');

test('an editor on a developer\'s own computer never links to the saved address of the live site', () => {
  assert.equal(lib.siteBase({ local: true, liveUrl: 'https://www.threeparks.example' }), '', 'links stay on this computer');
  assert.equal(lib.siteBase({ local: true, liveUrl: 'http://localhost:4795', publicUrl: 'https://www.threeparks.example' } as never), '');
  assert.equal(lib.siteBase({ liveUrl: 'https://www.threeparks.example' }), 'https://www.threeparks.example', 'everywhere else, as before');
  assert.equal(lib.siteBase({ liveUrl: '' }), '');
});

test('pages that are not saved as UTF-8 are named in one sentence that says what to do', () => {
  assert.equal(lib.unreadableSaid(['about.html', 'contact.html']), '2 pages can\'t be edited here because they aren\'t saved as UTF-8: about.html, contact.html. Save them as UTF-8 and they will appear.');
  assert.equal(lib.unreadableSaid(['about.html']), '1 page can\'t be edited here because it isn\'t saved as UTF-8: about.html. Save it as UTF-8 and it will appear.');
});

// ---------------------------------------------------------------- 0.8.2: where nothing is live, nothing says so

const { WORDS, words } = await import('../src/admin/wording.ts');

test('every sentence about the live site has one for a developer\'s own computer, and the first is unchanged', () => {
  fresh();
  const pairs: Record<keyof typeof WORDS, [string, string]> = {
    publish: ['Publish to the live site', 'Publish'],
    matches: ['Matches the live site', 'Saved on this computer'],
    pageMatches: ['Matches the live page', 'Saved on this computer'],
    upToDate: ['The live site is up to date', 'Your local copy is up to date'],
    allPublished: ['The live site is up to date', 'Saved on this computer'],
    nothingWaiting: ['The live site matches everything you have changed.', 'All your changes are saved on this computer.'],
    status: ['Live', 'On this computer'],
    untilPublish: ['Nothing goes live until you press Publish.', 'Nothing on the site changes until you press Publish.'],
    unseen: ['Visitors do not see these yet', 'Only in this browser until you publish'],
    unseenOne: ['Visitors do not see it yet.', 'It is only in this browser until you publish.'],
    unseenMany: ['Visitors do not see them yet.', 'They are only in this browser until you publish.'],
    homeNow: ['The home page as visitors see it', 'The home page as it is now'],
    panelPreview: ['Preview your changes here. Visitors see them after you publish.', 'Preview your changes here. They become part of the site when you publish.'],
    browse: ['Use the site as a visitor would: follow links, open menus', 'Use the site itself: follow links, open menus'],
    waitingToSend: ['Saved changes are waiting to reach the live site.', 'Saved changes are waiting to be sent.'],
    conflict: [
      'Your change is saved, but it is not on the live site yet because a developer changed the same part of the page. Ask your developer to bring the two together.',
      'Your change is saved on this computer, but it could not be sent because someone else changed the same part of the page. Bring the two together in Git.',
    ],
    unreachable: [
      'Your change is saved, but it could not be sent to the live site yet. It will be sent the next time you open a page or History here. If this message stays, ask your developer to check the site\'s connection.',
      'Your change is saved on this computer, but it could not be sent yet. It will be sent the next time you open a page or History here. If this message stays, check your connection.',
    ],
    throwAway: ['This cannot be undone. Your live site stays as it is.', 'This cannot be undone. What is already published stays as it is.'],
    undo: ['This will undo the change on the live site.', 'This will undo the change in the site on this computer.'],
    undone: ['Undone. It is live as soon as the site finishes updating.', 'Undone. The site on this computer is updated.'],
    pageOff: ['The page comes off the live site right away. You can bring it back from History.', 'The page is removed from the site on this computer right away. You can bring it back from History.'],
    fileOff: ['from the live site right away.', 'from the site on this computer right away.'],
    fileUsed: ['These pages still use the file. Visitors may see a missing picture or a broken link.', 'These pages still use the file. They may show a missing picture or a broken link.'],
    pageGone: ['Visitors who open', 'Anyone who opens'],
    moveNow: ['This goes live as soon as you press the button. It can be undone from History.', 'This is published as soon as you press the button. It can be undone from History.'],
    moved: ['Address changed. The old address now sends visitors to the new one.', 'Address changed. The old address now leads to the new one.'],
    oldAddress: ['The old address sends visitors to the new one, so saved links and Google results keep working.', 'The old address leads to the new one, so saved links and Google results keep working.'],
  };
  assert.deepEqual(WORDS, pairs);
  for (const key of Object.keys(pairs) as (keyof typeof WORDS)[]) {
    assert.doesNotMatch(pairs[key][1], /\blive\b|visitor|rebuil/i, key);
    state.setState({ boot: null });
    assert.equal(words(key), pairs[key][0]);
    state.setState({ boot: { local: false } as never });
    assert.equal(words(key), pairs[key][0]);
    state.setState({ boot: { local: true } as never });
    assert.equal(words(key), pairs[key][1]);
  }
  pub.afterCommit({ notSent: 'unreachable' }, '');
  assert.equal(state.getState().toasts[0].text, pairs.unreachable[1], 'the standing notice follows along');
  pub.clearCommitNotice();
});

test('no screen says "live site", "visitors" or "rebuild" outside that list', async () => {
  // The last steps of a publish that is checked or built on a server. A developer's own computer has its own answer there.
  const elsewhere = [
    'put it on your live site.', 'To let people edit the live site themselves', 'Visitors see the new version now.', 'Visitors will see the changes when the site finishes rebuilding.',
  ];
  const root = new URL('../src/admin/', import.meta.url);
  for (const name of (await readdir(root, { recursive: true })).filter((f) => /\.tsx?$/.test(f) && !/\.gen\.ts$/.test(f) && f !== 'wording.ts')) {
    const text = (await readFile(new URL(name, root), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const hits = text.split('\n').filter((l) => /\blive (?:site|page)\b|\bgoes? live\b|\bis live\b|\bvisitors?\b|\brebuild(?:s|ing)?\b/i.test(l) && !/\brebuilds\b/.test(l) && !elsewhere.some((s) => l.includes(s)) && !l.includes('check the live page from here'));
    assert.deepEqual(hits.map((l) => l.trim()), [], name);
  }
});

// ---------------------------------------------------------------- 0.8.2: a site that cannot be looked at from here

test('after a publish, a page that cannot be checked is told apart from a slow update', async () => {
  fresh();
  net.answer = () => ({ body: { live: false, checked: false, url: '/' } });
  assert.equal(await pub.waitUntilLive('index.html'), 'unchecked');
  assert.equal(net.calls.length, 1, 'asking again would give the same answer');
  assert.equal(pub.UNCHECKED, 'Published. We can\'t check the live page from here, so open it to see the change.');
  net.answer = () => ({ body: { live: false, url: '/' } });
  assert.equal(await pub.waitUntilLive('index.html', undefined, -1), 'slow');
  net.answer = () => ({ body: { live: true, url: '/' } });
  assert.equal(await pub.waitUntilLive('index.html'), 'yes');
});

// ---------------------------------------------------------------- 0.8.2: the last fixes before the release

test('two files that meet a code change at the same moment are both put back, after a few readings of the code and no more', async () => {
  fresh();
  const a = 'src/TogetherA.tsx';
  const b = 'src/TogetherB.tsx';
  // The editing screen's way of reading the code: a newer reading drops the one before it.
  let request = 0;
  let reads = 0;
  const read = async (): Promise<'read' | 'overtaken'> => {
    const mine = ++request;
    reads++;
    await tick(5);
    return request === mine ? 'read' : 'overtaken';
  };
  const pass = async () => {
    let how: 'read' | 'overtaken' = 'overtaken';
    // Stopped here only so that a fault shows as a number and not as a test that never ends.
    while (how === 'overtaken' && reads < 40) how = await read();
    if (how !== 'read' || !live.hasStale()) return;
    net.answer = saved();
    live.putStaleBack([entry(a, 'Hello', 40), entry(b, 'Hello', 40)], false);
  };
  live.setLiveHandlers(live.oneAtATime(pass), () => undefined);
  net.answer = moved;
  live.setEdit(entry(a), 'Hello a');
  live.setEdit(entry(b), 'Hello b');
  await live.flushEdits();
  assert.deepEqual(live.staleFiles().sort(), [a, b], 'both wait to be put back');
  await tick(150);
  const after = await live.flushEdits();

  assert.deepEqual(after, { waiting: [], stuck: [] });
  assert.deepEqual(live.staleFiles(), []);
  assert.deepEqual([state.getState().drafts[a]?.content, state.getState().drafts[b]?.content], ['saved:Hello a', 'saved:Hello b']);
  assert.ok(reads >= 1 && reads <= 3, `the code was read ${reads} times`);
});

test('putting changes back goes round again when it was asked for meanwhile, and stops after a few rounds', async () => {
  let rounds = 0;
  let ask: () => void = () => undefined;
  // Every round asks for another one, as a site that keeps changing would.
  ask = live.oneAtATime(async () => {
    rounds++;
    // Yield while the pass is in flight, without racing a wall-clock timer.
    await Promise.resolve();
    ask();
  });
  ask();
  ask();
  await tick(0);
  assert.equal(rounds, 3);
  // It is not left switched off: the next change starts a new one.
  ask();
  await tick(0);
  assert.equal(rounds, 6);
});

test('the editing screen starts putting changes back through one gate only', async () => {
  const text = await readFile(new URL('../src/admin/screens/live.tsx', import.meta.url), 'utf8');
  assert.equal((text.match(/putBack\(\)/g) || []).length, 0, 'nothing calls it past the gate');
  assert.equal((text.match(/oneAtATime\(putBack\)/g) || []).length, 1);
});

test('a picture added while the site is read again after a publish is in the browser\'s own copy when the publish is done', async () => {
  fresh();
  browser.kept.clear();
  signedIn();
  draft('about.html', { baseContent: 'a\n', content: 'A\n' });
  const after = siteWith('A\n', 'sha-2');
  let reread!: () => void;
  net.answer = (path) => (path === 'site' ? new Promise((ok) => (reread = () => ok(after(path) as { body: unknown }))) : after(path));
  const going = pub.publish('A note');
  await tick();
  assert.equal(net.calls.at(-1)?.path, 'site', 'the publish has landed and the site is being read again');
  assert.deepEqual(keptNow()?.drafts, {}, 'what was kept so far is written already');
  state.stageFile('media/later.png', picture('later'));
  reread();
  const r = await going;

  assert.equal(r.ok, true);
  // Read straight away, without the short delay that normally comes before a write.
  assert.deepEqual(Object.keys(keptNow()?.staged || {}), ['media/later.png']);
});

test('page settings are offered to an owner, and to an editor only when the site lets editors change them', async () => {
  const { seoAllowed } = await import('../src/admin/lib.ts');
  const boot = (role: string, seo: boolean) => ({ user: { role }, editor: { seo } });
  assert.equal(seoAllowed(boot('owner', false)), true);
  assert.equal(seoAllowed(boot('owner', true)), true);
  assert.equal(seoAllowed(boot('editor', true)), true);
  assert.equal(seoAllowed(boot('editor', false)), false);
  assert.equal(seoAllowed({ user: null, editor: { seo: true } }), true);
  assert.equal(seoAllowed(null), false);
  assert.equal(seoAllowed(undefined), false);
  // Every screen with a way into those settings asks the same question.
  for (const name of ['main.tsx', 'page-settings.tsx', 'screens/pages.tsx', 'screens/live.tsx', 'screens/editor.tsx']) {
    const text = await readFile(new URL(`../src/admin/${name}`, import.meta.url), 'utf8');
    assert.match(text, /seoAllowed\(/, name);
  }
});

test('the review shows the words of a line of code without the brace of a value that follows them', async () => {
  const { codeWords } = await import('../src/admin/lib.ts');
  const w = codeWords('            To get started, edit the{" "}', '            Start here today, then edit the{" "}');
  assert.deepEqual(w, { was: 'To get started, edit the', now: 'Start here today, then edit the' });
  assert.deepEqual(codeWords('<p>Salt and butter</p>', '<p>Salt &amp; butter &#123;new&#125;</p>'), { was: 'Salt and butter', now: 'Salt & butter {new}' });
  const mid = codeWords('<p>{count} loaves left{" "}</p>', '<p>{count} loaves to go{" "}</p>');
  assert.deepEqual(mid, { was: '{count} loaves left', now: '{count} loaves to go' });
});
