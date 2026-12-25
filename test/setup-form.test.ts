/** The first screen a new person meets asks only for what the link from the start command could not bring. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { isValidElement, toChildArray } from 'preact';
import { asks, sameComputer, setupLink, usableEmail } from '../src/admin/setup-link.ts';
import { validEmail } from '../src/server/auth.ts';

// The admin's code expects a browser to be there when it loads.
Object.assign(globalThis, { window: globalThis, location: { href: 'http://localhost:4700/pagemancer', origin: 'http://localhost:4700', hash: '' } });
const { SetupForm } = await import('../src/admin/screens/setup-form.tsx');

type Ask = ReturnType<typeof asks>;
const link = (who: Record<string, string>) => setupLink(`#/setup/the-setup-code?${new URLSearchParams(who)}`);

/** What a person sees: the labels, the words and which field the cursor starts in. */
function screen(from: ReturnType<typeof link>, more: { ask?: Ask; stays?: boolean; error?: string } = {}) {
  const seen = { labels: [] as string[], words: '', start: [] as string[], hidden: [] as string[], change: null as null | (() => void) };
  const walk = (node: unknown): void => {
    for (const c of toChildArray(node as never)) {
      if (!isValidElement(c)) {
        seen.words += String(c);
        continue;
      }
      const props = c.props as Record<string, any>;
      if (props.label) seen.labels.push(props.label);
      if (c.type === 'input') {
        if (props.class === 'hide') seen.hidden.push(props.value);
        else if (props.autofocus) seen.start.push(props.autocomplete);
      }
      if (props.children === 'Change') seen.change = props.onClick;
      // The line above the fields is a small component of its own.
      if (typeof c.type === 'function' && props.ask) walk((c.type as (p: unknown) => unknown)(props));
      else walk(props.children);
    }
  };
  const nothing = () => undefined;
  walk(SetupForm({
    v: { code: '', name: '', email: '', password: '', ...from }, ask: more.ask || asks(from), stays: more.stays ?? true, busy: false, error: more.error || '',
    onValue: nothing, onChange: nothing, onSubmit: nothing,
  }));
  return seen;
}

test('with a name and an email from Git, the first screen asks for a password and nothing else', () => {
  const s = screen(link({ name: 'Jane Doe', email: 'jane@example.com' }));
  assert.deepEqual(s.labels, ['Password']);
  assert.match(s.words, /You will publish as Jane Doe \(jane@example\.com\), from your Git settings\./);
  assert.match(s.words, /The account stays on this computer\. Nothing is sent anywhere\./);
  assert.deepEqual(s.start, ['new-password']);
  assert.deepEqual(s.hidden, ['jane@example.com'], 'a password manager still learns which account the password is for');
  assert.ok(s.change);
});

test('Change shows the name and the email, to be changed', () => {
  const s = screen(link({ name: 'Jane Doe', email: 'jane@example.com' }), { ask: ['name', 'email'] });
  assert.deepEqual(s.labels, ['Your name', 'Email', 'Password']);
  assert.match(s.words, /Each publish is signed with this name and email, like a Git commit\./);
  assert.equal(s.change, null);
});

test('only what Git does not have is asked for', () => {
  const email = screen(link({ name: 'Jane Doe', email: '' }));
  assert.deepEqual(email.labels, ['Email', 'Password']);
  assert.match(email.words, /signed with your name, Jane Doe, and your email, like a Git commit\./);
  assert.deepEqual(email.start, ['username']);

  const name = screen(link({ name: '  ', email: 'jane@example.com' }));
  assert.deepEqual(name.labels, ['Your name', 'Password']);
  assert.match(name.words, /signed with your name and your email, jane@example\.com, like a Git commit\./);
  assert.deepEqual(name.start, ['name']);

  const both = screen(link({ name: '', email: '' }));
  assert.deepEqual(both.labels, ['Your name', 'Email', 'Password']);
  assert.match(both.words, /signed with this name and email, like a Git commit\./);
  assert.deepEqual(both.start, ['name']);
});

test('an email from Git that the server would refuse is asked for, never hidden', () => {
  for (const e of ['jane@example.com', 'jane@localhost', 'jane', '', 'a b@example.com', `${'a'.repeat(200)}@example.com`]) assert.equal(usableEmail(e), validEmail(e), e);
  assert.deepEqual(screen(link({ name: 'Jane Doe', email: 'jane@localhost' })).labels, ['Email', 'Password']);
});

test('without a link the form is the one a live site always had', () => {
  const s = screen(null, { stays: true });
  assert.deepEqual(s.labels, ['Setup code', 'Your name', 'Email', 'Password']);
  assert.match(s.words, /^This is the first sign-in for this site\. The setup code came from whoever installed the admin\./);
  assert.doesNotMatch(s.words, /this computer|Git/);
  assert.deepEqual(s.start, ['off']);
  assert.equal(s.change, null);
});

test('only a page open on the computer itself says the account stays there', () => {
  for (const h of ['localhost', '127.0.0.1', '[::1]']) assert.ok(sameComputer(h), h);
  for (const h of ['192.168.1.4', 'example.com', 'localhost.example.com', '127.0.0.1.example.com']) assert.ok(!sameComputer(h), h);
});

test('a link that cannot be read is no link', () => {
  for (const h of ['', '#/', '#/setup/', '#/setup/%E0%A4%A', '#/welcome/abc']) assert.equal(setupLink(h), null, h);
  assert.deepEqual(setupLink('#/setup/a%2Fb'), { code: 'a/b', name: '', email: '' });
});
