/**
 * The admin's own promises about unpublished work, run without a browser: a wording change that
 * could not be saved is kept and tried again, throwing work away is final, and publishing never
 * sends half of something.
 */
import assert from 'node:assert/strict';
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
    'Your change is saved, but it could not be sent to the live site yet. It will be sent again in a moment. If this message stays, ask your developer to check the site\'s connection.', 'info', true,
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
  const file = (n: string) => ({ base64: n, url: `blob:${n}`, size: 1 });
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
  assert.deepEqual(state.getState().staged, { 'media/kept.png': newer }, 'the newer upload stays and the one that was sent is cleared');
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
