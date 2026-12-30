/** After a publish on somebody's own computer: the setup line always, and hosted Pagemancer once, only where setup has not been run. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { isValidElement, toChildArray } from 'preact';
import { createFileState, createLocalStorage } from '../src/local.ts';
import { createAdmin } from '../src/index.ts';

Object.assign(globalThis, { window: globalThis, location: { href: 'http://localhost:4700/pagemancer', origin: 'http://localhost:4700', hash: '' } });
const { firstTry, HOSTED, LocalDone } = await import('../src/admin/screens/local-done.tsx');

function screen(hosted: boolean) {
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
  walk(LocalDone({ hosted }));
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
