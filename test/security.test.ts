import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createAdmin, createFileState, createLocalStorage } from '../src/index.ts';
import { indexFile } from '../src/engine/live-index.ts';
import { writeEntry } from '../src/engine/live-write.ts';
import { createBranchState } from '../src/server/state/branch.ts';
import { addsRisk, codeProblem, svgProblem } from '../src/server/guard.ts';

const PASSWORD = 'right-password-1';

async function admin(t: any, files: Record<string, string> = {}, settings: Record<string, unknown> = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'pm-sec-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
  const storage = createLocalStorage({ dir });
  const app = createAdmin({ basePath: '/pagemancer', ...settings }, { secret: randomUUID(), setupCode: 'the-setup-code' },
    { storage, state: createFileState(join(dir, '.private')) });
  const send = (op: string, data: unknown, headers: Record<string, string> = {}) =>
    app.fetch(new Request('https://example.invalid/pagemancer/api/' + op, { method: 'POST', headers: { 'x-site-admin': '1', ...headers }, body: typeof data === 'string' ? data : JSON.stringify(data) }));
  const people = async () => {
    const owner = await app.auth.createOwner('owner@example.invalid', 'Owner', PASSWORD);
    const invite = await app.auth.invite('editor@example.invalid', 'Editor', 'editor');
    return { owner, editor: (await app.auth.useLink(invite.token, randomUUID()))! };
  };
  const as = async (user: any) => ({ authorization: 'Bearer ' + await app.auth.sessionFor(user) });
  return { dir, app, storage, send, people, as };
}

test('wrong passwords lock the account, from one address and from many', async t => {
  const s = await admin(t);
  await s.people();
  const login = (password: string, ip: string, cookie = '') => s.send('login', { email: 'owner@example.invalid', password }, { 'x-forwarded-for': ip, cookie });
  const first = await login(PASSWORD, '9.9.9.9');
  assert.equal(first.status, 200);
  const known = first.headers.getSetCookie().map(c => c.split(';')[0]).find(c => c.includes('_k='))!;
  for (let i = 0; i < 6; i++) assert.equal((await login('wrong-' + i, '1.1.1.1')).status, 401);
  const locked = await login(PASSWORD, '1.1.1.1');
  assert.equal(locked.status, 401);
  assert.match((await locked.json() as any).error, /Too many tries/);
  assert.equal((await login(PASSWORD, '7.7.7.7, 1.1.1.1')).status, 401, 'an address the visitor made up changes nothing');
  assert.equal((await login(PASSWORD, '2.2.2.2')).status, 200);
  await Promise.all(Array.from({ length: 40 }, (_, i) => login('wrong', '3.3.3.' + i)));
  assert.equal((await login(PASSWORD, '4.4.4.4')).status, 401, 'many addresses together are locked too');
  assert.equal((await login(PASSWORD, '4.4.4.4', known)).status, 200, 'a browser the owner used before still gets in');
  assert.equal((await login(PASSWORD, '4.4.4.4', known.replace(/=.*/, '=made-up'))).status, 401);
});

test('the setup code cannot be guessed at will, and signed-out requests stay small', async t => {
  const s = await admin(t);
  const setup = (code: string) => s.send('setup', { code, email: 'a@example.invalid', name: 'A', password: PASSWORD });
  for (let i = 0; i < 20; i++) assert.equal((await setup('guess-' + i)).status, 403);
  assert.equal((await setup('the-setup-code')).status, 429);
  assert.equal((await s.send('login', JSON.stringify({ email: 'x'.repeat(40_000) }))).status, 413);
  assert.equal((await s.send('login', 'null')).status, 400);
  assert.throws(() => createAdmin({}, { secret: 'short', setupCode: 'x' }, { storage: s.storage, state: createFileState(s.dir) }), /too short/);
});

test('an invite link used twice at the same moment works once', async t => {
  const s = await admin(t);
  await s.people();
  const { token } = await s.app.auth.invite('new@example.invalid', 'New', 'editor');
  const used = await Promise.all([s.app.auth.useLink(token, 'first-password-1'), s.app.auth.useLink(token, 'other-password-1')]);
  assert.equal(used.filter(Boolean).length, 1);
});

const PAGE = `import { save } from "./a";
const t = \`Hello\`;
const n = () => 1;
const API_URL = "https://api.example.invalid/leads";
export default () => <main>
  <a href="/a" title={"More"}>Read on</a><b>{"10"}</b>
  <script src="/a.js" /><iframe src={"/map"} title="Map" />
  <div dangerouslySetInnerHTML={{ __html: "<b>Open daily</b>" }} />
</main>;
`;

test('in code, an editor changes wording and nothing else', () => {
  const ok = (from: string, to: string, path = 'app/page.tsx', code = PAGE) => assert.equal(codeProblem(path, code, code.replace(from, to)), null, to);
  const no = (from: string, to: string, path = 'app/page.tsx', code = PAGE) => {
    assert.ok(code.includes(from));
    assert.notEqual(codeProblem(path, code, code.replace(from, () => to)), null, to);
  };
  ok('Read on', 'Keep reading');
  ok('Read on', '');
  ok('"10"', '"9"');
  ok('`Hello`', '`Hello there`');
  ok('"/a"', '"/b"');
  ok('<b>Open daily</b>', '<b>Open on <i>Monday</i></b>');
  no('`Hello`', '`${process.env.SECRET}`');
  no('"./a"', '"https://evil.invalid/x.js"');
  no('() => 1;', '() => 1; globalThis.evil();');
  no('Read on', '{process.env.SECRET}');
  no('"More"', '"More" + evil()');
  no('"More"', '""+evil()+""');
  no('"10"', '"1"+evil()+"0"');
  no('"/a"', '"javascript:evil()"');
  no('"/a"', '"java&#115;cript&#58;evil()"');
  no('"/a.js"', '"https://evil.invalid/x.js"');
  no('"/map"', '"https://evil.invalid/"');
  no('<b>Open daily</b>', '<img src=x onerror=evil()>');
  no('https://api.example.invalid', 'https://evil.invalid');
  no('Read on', 'Read on</a><script>evil()</script><a>');
  assert.notEqual(codeProblem('next.config.mjs', 'export default { a: "One" }', 'export default { a: "Two" }'), null);
  assert.notEqual(codeProblem('vercel.json', '{"a":"/one"}', '{"a":"/two"}'), null);
  assert.equal(indexFile({ path: 'a.ts', content: 'exec("rm one"); fetch("/api/x").then(() => show("Thank you"));' }).map(e => e.text).join(), 'Thank you');

  const mdx = '---\ntitle: One day\n---\n\nHello world\n\nUse `npm run` first.\n';
  ok('Hello world', 'Hi there, world', 'a.mdx', mdx);
  ok('One day', '"Two: days"', 'a.mdx', mdx);
  ok('`npm run`', '`` npm `run` ``', 'a.mdx', mdx);
  no('Hello world', 'export const x = evil()', 'a.mdx', mdx);
  no('Hello world', 'Hello\n\nexport const x = evil()', 'a.mdx', mdx);
  no('Hello world', 'Hello {evil()}', 'a.mdx', mdx);
  no('Hello world', 'Hello <script>evil()</script>', 'a.mdx', mdx);
  no('One day', 'One day\nlayout: ../evil.astro', 'a.mdx', mdx);
  no('One day', '"<script>evil()</script>"', 'a.mdx', mdx);
  ok('Hello', 'Hi', 'a.yaml', 'say: |\n  Hello\n  you\n');
  no('  you', 'you: evil', 'a.yaml', 'say: |\n  Hello\n  you\n');
  ok('Hi', ' Hey', 'a.svelte', '<p title="Map">Hi</p>');
  no('Map', '{evil()}', 'a.svelte', '<p title="Map">Hi</p>');
  no('Hi', '{@html evil()}', 'a.svelte', '<p title="Map">Hi</p>');
  no('Hi', '{{ evil() }}', 'a.vue', '<template><p>Hi</p></template>');
  no('Hi', 'Hi</p><p set:html={evil()}>', 'a.astro', '---\n---\n<p>Hi</p>');
});

test('everything the editor writes itself passes that check', () => {
  const words = ['Plain words', '  spaces  ', 'a: b # c', '- list', 'Tom & Jerry <b>', 'x {y} `z`', '"quoted" \'text\'', 'import taxes', 'one\ntwo', '9', '\\ back', '*star* _under_'];
  const files: Record<string, string> = {
    'p.tsx': '<p title="Map">\n  Hello you\n</p>;\nconst a = "Some text", b = `Other text`, c = \'Third text\';',
    'p.astro': '---\nconst a = "Some text";\n---\n<p title="Map">Hello you</p>',
    'p.vue': '<template><p title="Map">Hello you</p></template>', 'p.svelte': '<p title="Map">Hello you</p>',
    'p.json': '{"a":"Some text"}', 'p.yaml': 'a: Some text\nb: "Other text"\nlist:\n  - First one\n  - \'Second one\'\n',
    'p.md': '---\ntitle: Some text\n---\n\n# Hello you\n\nWords with `code here` in [a link](/there).\n', 'p.mdx': 'Hello you\n\nMore `code here`.\n',
  };
  for (const [path, content] of Object.entries(files)) {
    for (let i = 0; i < indexFile({ path, content }).length; i++) {
      for (const word of words) {
        const entry = indexFile({ path, content })[i];
        if ((entry.attr === 'href' || entry.attr === 'src') && /\s/.test(word)) continue;
        const once = writeEntry(content, entry, word);
        assert.equal(codeProblem(path, content, once), null, `${path}: ${JSON.stringify(entry.text)} to ${JSON.stringify(word)} gave ${JSON.stringify(once)}`);
        const again = indexFile({ path, content: once })[i];
        if (again && again.kind === entry.kind && !(entry.attr === 'href' || entry.attr === 'src')) assert.equal(codeProblem(path, content, writeEntry(once, again, 'Third version')), null, `${path} twice after ${word}`);
      }
    }
  }
});

test('in HTML pages, an editor cannot add or swap anything that runs', () => {
  const page = '<!doctype html><html><head><title>A</title><script type="application/ld+json">{"a":1}</script></head><body><p>Hi</p><a href="/a">x</a><script src="/a.js"></script><form action="/go"><button>Send</button></form></body></html>';
  const ok = (from: string, to: string) => assert.equal(addsRisk(page, page.replace(from, to)), false, to);
  const no = (from: string, to: string) => assert.equal(addsRisk(page, page.replace(from, to)), true, to);
  ok('Hi', 'Hello <b>you</b><img src="/a.png" alt="">');
  ok('{"a":1}', '{"a":2}');
  ok('"/a"', '"https://example.invalid/"');
  no('{"a":1}', 'evil()');
  no('/a.js', 'https://evil.invalid/x.js');
  no('"/go"', '"https://evil.invalid/"');
  no('<button>', '<button formaction="https://evil.invalid/">');
  no('"/a"', '"java&#115;cript:evil()"');
  no('"/a"', '"java&Tab;script:evil()"');
  for (const bad of ['<svg/onload=evil()>', '<img src=x onerror=evil()>', '<svg><a><animate attributeName="href" to="javascript:evil()"/></a></svg>', '<svg><set attributeName=onclick to=evil() /></svg>',
    '<iframe srcdoc="x"></iframe>', '<meta http-equiv="refresh" content="0;url=//evil.invalid">', '<template><script>evil()</script></template>', '<noscript><iframe src="//evil.invalid"></iframe></noscript>',
    '<p x-init="evil()">', '<p @click="evil()">', '<p hx-get="//evil.invalid">', '<math href="javascript:evil()">', '<style>@import "//evil.invalid"</style>', '<!--#exec cmd="ls" -->']) no('Hi', bad);
});

test('an uploaded SVG cannot carry code', () => {
  const svg = (inner: string) => svgProblem(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg">${inner}</svg>`));
  assert.equal(svg('<title>Icon</title><defs><style>.a{fill:red}</style></defs><path class="a" d="M0 0"/><image href="data:image/png;base64,AA"/><animate attributeName="opacity" to="1"/>'), null);
  for (const bad of ['<script>x</script>', '<script/x>x</script>', '<x:script>x</x:script>', '<path/onload="x"/>', '<a href="javascript:x"/>', '<a href="java&#115;cript:x"/>', '<a href="java&#x09;script:x"/>', '<a href="data:text/html,x"/>',
    '<set attributeName="onclick" to="x"/>', '<set attributeName="&#111;nclick" to="x"/>', '<animate attributeName="href" values="#a;javascript:x"/>', '<foreignObject/>']) assert.ok(svg(bad), bad);
  assert.ok(svgProblem(Buffer.from('<!DOCTYPE svg [<!ENTITY x "y">]><svg>&x;</svg>')));
  assert.ok(svgProblem(Buffer.from('<svg/>', 'utf16le')));
  assert.ok(svgProblem(Buffer.from('<?xml version="1.0" encoding="UTF-7"?><svg/>')));
});

test('an editor cannot bring back a script the owner removed, or touch the admin page', async t => {
  const withScript = '<!doctype html><title>A</title><p>Hi</p><script src="/old.js"></script>';
  const s = await admin(t, { 'index.html': withScript, 'pagemancer/index.html': '<p>Admin</p>' });
  const { owner, editor } = await s.people();
  const now = (await s.storage.read('index.html'))!;
  const gone = await s.send('publish', { message: 'Remove', changes: [{ path: 'index.html', content: '<!doctype html><title>A</title><p>Hi</p>', baseSha: now.sha }] }, await s.as(owner));
  const { commit } = await gone.json() as any;
  assert.equal(gone.status, 200);
  assert.equal((await s.send('revert', { id: commit }, await s.as(editor))).status, 403);
  assert.equal((await s.send('publish', { message: 'x', changes: [{ path: 'pagemancer/index.html', content: '<p>Other</p>' }] }, await s.as(owner))).status, 403);
  assert.equal((await s.send('revert', { id: commit }, await s.as(owner))).status, 200);
});

test('links on disk cannot lead outside the site folder', async t => {
  const s = await admin(t, { 'index.html': '<p>Hi</p>' });
  const out = await mkdtemp(join(tmpdir(), 'pm-out-'));
  t.after(() => rm(out, { force: true, recursive: true }));
  await writeFile(join(out, 'secret.html'), 'private');
  await symlink(out, join(s.dir, 'away'));
  assert.equal(await s.storage.read('away/secret.html'), null);
  await assert.rejects(s.storage.commit({ message: 'x', author: { name: 'A', email: 'a@example.invalid' }, changes: [{ path: 'away/secret.html', content: 'changed' }] }));
  assert.equal(await readFile(join(out, 'secret.html'), 'utf8'), 'private');
});

test('sign-ins are never started in a public repository', async () => {
  const state = (isPrivate: boolean, seen: string[]) => createBranchState({ repo: 'a/b', branch: 'site-admin-state', token: 'x', fetch: (async (url: string, init: any) => {
    seen.push(init.method + ' ' + String(url).replace(/.*\/repos\/a\/b/, ''));
    if (String(url).endsWith('/a/b')) return Response.json({ private: isPrivate });
    return init.method === 'GET' ? Response.json({ message: 'Not Found' }, { status: 404 }) : Response.json({ sha: 'abc' });
  }) as any });
  const seen: string[] = [];
  await assert.rejects(state(false, seen).update('users', () => []), /public on GitHub/);
  assert.ok(!seen.some(x => x.startsWith('POST')));
  await state(true, []).update('users', () => []);
});
