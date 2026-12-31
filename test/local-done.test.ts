/** After a publish on somebody's own computer: the setup line always, and hosted Pagemancer once, only where setup has not been run. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { isValidElement, toChildArray } from 'preact';
import { createFileState, createLocalStorage } from '../src/local.ts';
import { createAdmin } from '../src/index.ts';
import type { About } from '../src/server/types.ts';

Object.assign(globalThis, { window: globalThis, location: { href: 'http://localhost:4700/pagemancer', origin: 'http://localhost:4700', hash: '' } });
const { firstTry, HOSTED, LocalDone, workedLink } = await import('../src/admin/screens/local-done.tsx');

function screen(hosted: boolean, about?: About) {
  let words = '';
  const links: Record<string, unknown>[] = [];
  const walk = (node: unknown): void => {
    for (const c of toChildArray(node as never)) {
      if (!isValidElement(c)) words += String(c);
      else {
        if (c.type === 'a') links.push(c.props as never);
        walk((c.props as { children?: unknown }).children);
        if (c.type === 'div') words += '\n';
      }
    }
  };
  walk(LocalDone({ hosted, about }));
  return { words, links };
}

const SETUP = 'To let people edit the live site themselves, run npx pagemancer setup\n';

test('the hosted line comes after the setup line, with one link in a new tab', () => {
  const { words, links } = screen(true);
  assert.ok(words.includes(SETUP + 'Or skip the setup: hosted Pagemancer is on the way. Get one email when it opens\n'), words);
  assert.equal(links.length, 1);
  const { href, target, rel } = links[0];
  assert.deepEqual({ href, target, rel }, { href: HOSTED, target: '_blank', rel: 'noopener noreferrer' });
  assert.equal(HOSTED, 'https://pagemancer.com/?from=local-publish#hosted');
});

const ABOUT = { version: '0.9.0', framework: 'Next.js', system: 'macOS', node: '22' };

test('under the hosted line, a link opens a note on GitHub with everything but the person\'s words filled in', () => {
  const { words, links } = screen(true, ABOUT);
  assert.ok(words.includes('Get one email when it opens\nTell us it worked. A short note opens on GitHub, and you read it before you post it.\n'), words);
  assert.deepEqual(links.map(l => l.href), [HOSTED, workedLink(ABOUT)]);
  assert.deepEqual([links[1].target, links[1].rel], ['_blank', 'noopener noreferrer']);
  const note = new URL(workedLink(ABOUT));
  assert.equal(note.origin + note.pathname, 'https://github.com/crashlattice57/pagemancer/issues/new');
  assert.deepEqual([...note.searchParams.keys()], ['title', 'body']);
  assert.equal(note.searchParams.get('title'), 'It worked: Next.js on macOS');
  assert.equal(note.searchParams.get('body'), '**What did you change?**\n\n\n**Anything that was hard?**\n\n\n---\nPagemancer 0.9.0\nSite: Next.js\nComputer: macOS\nNode.js: 22\n');
  assert.equal(screen(false, ABOUT).links.length, 0, 'only together with the hosted line');
});

test('only the signed-in owner of a folder without setup is given what the note says', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pm-about-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  writeFileSync(join(dir, 'index.html'), '<h1>Three Parks</h1>');
  for (const [settings, seen] of [[{ local: true, fresh: true }, ABOUT], [{ local: true }, undefined], [{}, undefined]] as [object, unknown][]) {
    const app = createAdmin({ basePath: '/pagemancer', about: ABOUT, ...settings }, { secret: 's'.repeat(32), setupCode: 'c'.repeat(16) }, { storage: createLocalStorage({ dir }), state: createFileState(mkdtempSync(join(dir, '.data-'))) });
    const ask = (op: string, init: RequestInit = {}) => app.fetch(new Request('http://localhost:4700/pagemancer/api/' + op, { ...init, headers: { 'x-site-admin': '1', ...init.headers } }));
    assert.equal((await (await ask('boot')).json() as { about?: unknown }).about, undefined, 'before signing in');
    const made = await ask('setup', { method: 'POST', body: JSON.stringify({ code: 'c'.repeat(16), name: 'Ada Park', email: 'ada@example.com', password: 'long-enough-1' }) });
    assert.equal(made.status, 200);
    const cookie = made.headers.get('set-cookie')!.split(';')[0];
    assert.deepEqual((await (await ask('boot', { headers: { cookie } })).json() as { about?: unknown }).about, seen);
  }
});

test('without it the window says what it said before', () => {
  const { words, links } = screen(false);
  assert.ok(words.includes(SETUP));
  assert.doesNotMatch(words, /hosted/i);
  assert.equal(links.length, 0);
});

test('only the owner of a folder without setup sees it, and only after the first publish', () => {
  const user = (role: 'owner' | 'editor') => ({ role }) as never;
  assert.equal(firstTry({ user: user('owner') }), false, 'a live site');
  assert.equal(firstTry({ fresh: true, user: user('owner') }), false, 'not on this computer');
  assert.equal(firstTry({ local: true, user: user('owner') }), false, 'setup has been run here');
  assert.equal(firstTry({ local: true, fresh: true, user: user('editor') }), false, 'somebody who was invited');
  assert.equal(firstTry({ local: true, fresh: true, user: user('owner') }), true, 'the first publish');
  assert.equal(firstTry({ local: true, fresh: true, user: user('owner') }), false, 'the second one');
});

test('the editor says a folder is without setup only when it runs on this computer', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pm-fresh-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  writeFileSync(join(dir, 'index.html'), '<h1>Three Parks</h1>');
  const boot = async (settings: Record<string, unknown>) => {
    const app = createAdmin({ basePath: '/pagemancer', ...settings }, { secret: 's'.repeat(32), setupCode: 'c'.repeat(16) }, { storage: createLocalStorage({ dir }), state: createFileState(join(dir, '.data')) });
    return await (await app.fetch(new Request('http://localhost:4700/pagemancer/api/boot'))).json() as { local?: boolean; fresh?: boolean };
  };
  const seen = async (settings: Record<string, unknown>) => (({ local, fresh }) => ({ local, fresh }))(await boot(settings));
  assert.deepEqual(await seen({ local: true, fresh: true }), { local: true, fresh: true });
  assert.deepEqual(await seen({ local: true }), { local: true, fresh: undefined });
  assert.deepEqual(await seen({ fresh: true }), { local: undefined, fresh: undefined });
  assert.deepEqual(await seen({}), { local: undefined, fresh: undefined });
});
