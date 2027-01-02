// The editor in real Safari: tap words, type, publish, undo, and turn a design dial. On a Mac, and by touch on an iPhone simulator.
//
//   npm run build && npm run try:safari -- mac
//   npm run build && npm run try:safari -- iphone
//
// It needs a Mac with Safari's driver switched on (safaridriver --enable), and Xcode for the iPhone. Every touch goes through
// Apple's own touch handling, which is what Playwright's WebKit on Linux only imitates.
// PAGEMANCER_SHOTS names a folder for pictures. PAGEMANCER_DRIVER and PAGEMANCER_CAPABILITIES try this script with another browser.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { npm } from './npx-archive.mjs';

const phone = process.argv[2] === 'iphone';
if (!phone && process.argv[2] !== 'mac') throw new Error('Say which one: mac or iphone.');
const SHOTS = process.env.PAGEMANCER_SHOTS;
const WAS = 'Geysers, granite and sandstone';
const KEY = 'element-6066-11e4-a52e-4f735466cecf';
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'pagemancer-safari-')));
const sleep = ms => new Promise(done => setTimeout(done, ms));
const step = text => console.log('  ' + text);
const running = [];
const git = (dir, ...args) => execFileSync('git', ['-c', 'user.name=Jane Doe', '-c', 'user.email=jane@example.com', ...args], { cwd: dir, encoding: 'utf8' }).trim();

async function until(what, why, within = 45_000) {
  for (const end = Date.now() + within; ; await sleep(250)) {
    const got = await what();
    if (got) return got;
    if (Date.now() > end) assert.fail(why);
  }
}

// ---- The browser, spoken to directly ----
let driver = process.env.PAGEMANCER_DRIVER;
let port = 4799;
async function startDriver() {
  running.push(spawn('safaridriver', ['-p', String(port)], { stdio: 'inherit' }));
  // Safari's driver answers on the IPv6 address only.
  driver = 'http://localhost:' + port++;
  await until(() => fetch(driver + '/status').then(() => true, () => false), "Safari's driver did not start", 90_000);
}
if (!driver) await startDriver();
let session = '';
async function ask(method, path, body) {
  const res = await fetch(driver + (session ? '/session/' + session : '') + path, {
    method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(path === '/session' ? 300_000 : 90_000),
  });
  const { value } = await res.json();
  if (!res.ok) throw new Error(`${path}: ${value?.error} ${value?.message}`);
  return value;
}
const run = (script, ...args) => ask('POST', '/execute/sync', { script, args });

async function open(left = 3) {
  const caps = process.env.PAGEMANCER_CAPABILITIES ? JSON.parse(process.env.PAGEMANCER_CAPABILITIES)
    : phone ? { browserName: 'Safari', platformName: 'iOS', 'safari:useSimulator': true, 'safari:deviceType': 'iPhone', ...(process.env.PAGEMANCER_SIMULATOR ? { 'safari:deviceUDID': process.env.PAGEMANCER_SIMULATOR } : {}) }
    : { browserName: 'safari' };
  for (; ; await sleep(5000)) {
    try {
      const made = await ask('POST', '/session', { capabilities: { alwaysMatch: caps } });
      session = made.sessionId;
      step(`${made.capabilities.browserName} ${made.capabilities.browserVersion} on ${made.capabilities.platformName}`);
      break;
    } catch (error) {
      console.error(String(error));
      if (!--left) throw error;
    }
  }
  if (!phone) await ask('POST', '/window/rect', { width: 1280, height: 900 }).catch(() => {});
}

/** A fresh browser. After a finger has moved, Safari's driver on an iPhone may never answer again until Safari itself starts over (bugs.webkit.org/322937). */
async function reopen() {
  await Promise.race([ask('DELETE', '').catch(() => {}), sleep(5000)]);
  session = '';
  if (process.env.PAGEMANCER_DRIVER) return open();
  try { execFileSync('xcrun', ['simctl', 'terminate', process.env.PAGEMANCER_SIMULATOR || 'booted', 'com.apple.mobilesafari']); } catch { /* it is not running */ }
  await sleep(3000);
  // The same driver if it takes a new session, and another one beside it if it does not.
  await open(1).catch(async () => { await startDriver(); await open(); });
}

let shot = 0;
async function picture(name) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  writeFileSync(join(SHOTS, `${process.argv[2]}-${String(++shot).padStart(2, '0')}-${name}.png`), Buffer.from(await ask('GET', '/screenshot'), 'base64'));
}

/** The whole screen of the Mac, as a person sees it, and a page with nothing of ours on it: they tell a page that is not drawn from a picture that is. */
async function control() {
  if (!SHOTS || phone) return;
  await ask('POST', '/url', { url: 'data:text/html,<body style="background:white"><h1 style="font-size:80px">A plain page</h1>' });
  await sleep(1500);
  await picture('plain-page');
}
function screen(name) {
  if (!SHOTS || process.platform !== 'darwin') return;
  mkdirSync(SHOTS, { recursive: true });
  try { execFileSync('screencapture', ['-x', join(SHOTS, `${process.argv[2]}-${String(++shot).padStart(2, '0')}-${name}-screen.png`)], { timeout: 30_000 }); } catch (error) { console.error(String(error)); }
}

/** In the page: the middle of something on screen, in the editor or in the page it shows. Scrolled to first, and only once it holds still. */
const FIND = `
  const [css, words, inside, nth] = arguments;
  const frame = document.querySelector('iframe.ed-frame');
  const doc = inside ? frame?.contentDocument : document;
  if (!doc) return null;
  const all = [...doc.querySelectorAll(css)].filter((e) => (!words || new RegExp(words).test((e.textContent || '').trim() + '|' + (e.getAttribute('aria-label') || ''))) && e.getClientRects().length);
  const el = nth === -1 ? all.at(-1) : all[nth || 0];
  if (!el || el.disabled) return null;
  let r = el.getBoundingClientRect();
  const view = doc.defaultView;
  if (r.top < 60 || r.bottom > view.innerHeight - 60) el.scrollIntoView({ block: 'center', behavior: 'instant' });
  r = el.getBoundingClientRect();
  const from = inside ? frame.getBoundingClientRect() : { left: 0, top: 0 };
  const scale = inside ? from.width / view.innerWidth : 1;
  return { x: from.left + (r.left + r.width / 2) * scale, y: from.top + (r.top + r.height / 2) * scale, left: from.left + r.left * scale, width: r.width * scale, text: el.textContent.trim().slice(0, 80) };`;
async function find(css, words = '', { inside = false, nth = 0, within } = {}) {
  let last = '';
  return until(async () => {
    const at = await run(FIND, css, words, inside, nth);
    const now = JSON.stringify(at);
    const still = at && now === last;
    last = now;
    return still && at;
  }, `Not on the screen: ${css} ${words}`, within);
}
const there = async (css, words = '', inside = false) => !!(await run(FIND, css, words, inside, 0));

async function pointer(moves) {
  const kind = phone ? 'touch' : 'mouse';
  await ask('POST', '/actions', { actions: [{ type: 'pointer', id: kind, parameters: { pointerType: kind }, actions: moves }] });
  await ask('DELETE', '/actions').catch(() => {});
}
const to = (x, y, duration = 0) => ({ type: 'pointerMove', duration, x: Math.round(x), y: Math.round(y), origin: 'viewport' });
const DOWN = { type: 'pointerDown', button: 0 };
const UP = { type: 'pointerUp', button: 0 };
const press = at => pointer([to(at.x, at.y), DOWN, { type: 'pause', duration: 60 }, UP]);
const tap = async (...args) => press(await find(...args));
/** The ways to type, the most like a person first: the driver's own, one key at a time, and the words handed to the field as a keyboard's suggestion is. */
const TYPING = {
  "the driver's typing": (el, text) => ask('POST', `/element/${el[KEY]}/value`, { text, value: [...text] }),
  'single keys': async (el, text) => {
    await ask('POST', '/actions', { actions: [{ type: 'key', id: 'keys', actions: [...text].flatMap(value => [{ type: 'keyDown', value }, { type: 'keyUp', value }]) }] });
    await ask('DELETE', '/actions').catch(() => {});
  },
  'words handed over': (el, text) => run('arguments[0].focus(); document.execCommand("insertText", false, arguments[1])', el, text),
};
let typing = Object.keys(TYPING)[0];
const held = el => run('return arguments[0].value ?? arguments[0].textContent', el);

/** Which way of typing reaches a page with nothing of ours on it. The rest of the run types that way. */
async function bareField() {
  const works = [];
  for (const way of Object.keys(TYPING)) {
    await ask('POST', '/url', { url: 'data:text/html,<meta name=viewport content="width=device-width"><input style="margin:150px 20px;font-size:30px;width:250px">' });
    await tap('input');
    await sleep(800);
    const el = await ask('POST', '/element', { using: 'css selector', value: 'input' });
    await TYPING[way](el, 'Zion').catch(error => console.log('  ' + way + ': ' + error.message));
    await sleep(500);
    if (await held(el) === 'Zion') works.push(way);
  }
  screen('bare-field');
  step('on a bare page, these reach the field: ' + (works.join(', ') || 'none'));
  assert.ok(works.length, 'Nothing can be typed in this browser, on any page');
  typing = works[0];
}

/** Tap a field, type, and see that the words went in. */
async function type(css, text, { clear = true, inside = false } = {}) {
  if (!inside) await tap(css);
  const el = await ask('POST', '/element', { using: 'css selector', value: css });
  if (clear) await ask('POST', `/element/${el[KEY]}/clear`, {});
  // Clearing takes the cursor out of the field.
  if (clear && typing !== Object.keys(TYPING)[0]) await tap(css);
  await TYPING[typing](el, text);
  await until(async () => (await held(el)).includes(text), `Typing did not go in: ${css}`, 5000);
}

// ---- The editor ----
let signsInAs = '';
async function start(dir, port) {
  const env = { ...process.env, SITE_ADMIN_DATA_DIR: join(scratch, 'data-' + port), GIT_AUTHOR_NAME: 'Jane Doe', GIT_COMMITTER_NAME: 'Jane Doe', GIT_AUTHOR_EMAIL: 'jane@example.com', GIT_COMMITTER_EMAIL: 'jane@example.com' };
  const child = spawn(process.execPath, [resolve('dist/cli.mjs'), 'start', dir, '--port', String(port), '--no-open'], { cwd: dir, env, detached: true });
  running.push(child);
  let said = '';
  for (const out of [child.stdout, child.stderr]) out.on('data', text => { said += text; });
  const link = await until(() => /http:\S+#\/setup\/\S+/.exec(said)?.[0], 'The editor never started', 120_000).catch(error => { throw new Error(error.message + '\n' + said); });
  await ask('POST', '/url', { url: link });
  await run('window.__wrong = []; for (const kind of ["error", "unhandledrejection"]) addEventListener(kind, (e) => __wrong.push(String(e.message || e.reason)));');
  await find('input[type=password]');
  await picture('first-screen');
  screen('first-screen');
  // Safari's offer to keep the password lies over the page and can't be answered from here. A field it doesn't know for a password brings none.
  if (phone) await run('const field = document.querySelector("input[type=password]"); field.type = "text"; field.autocomplete = "off"; field.id = "the-password"');
  // A computer with no name set in Git is asked for one.
  for (const [css, text] of [['input[autocomplete=name]', 'Jane Doe'], ['input.input[type=email]', 'jane@example.com']]) if (await there(css)) await type(css, text);
  signsInAs = await run('return document.querySelector("input[type=email]")?.value');
  await type(phone ? '#the-password' : 'input[type=password]', 'the-first-one-1');
  await tap('button', '^Create account');
  await tap('button, a', '^Edit the home page');
  await until(() => run('return !!document.querySelector("iframe.ed-frame")?.contentDocument?.querySelector("h1")'), 'The page never showed in the editor', 90_000);
  await sleep(3500);
  // Something of the browser's own over the page takes every tap, and then "a swipe opens nothing" would prove nothing.
  await run('const glass = document.body.appendChild(document.createElement("div")); glass.id = "glass"; glass.style = "position:fixed;inset:0;z-index:2147483647"; window.__taps = 0; glass.addEventListener("pointerdown", () => { __taps++; })');
  await tap('#glass');
  await until(() => run('return __taps > 0'), 'Taps do not reach the page: something of the browser lies over it', 5000);
  await run('document.querySelector("#glass").remove()');
}

async function publish(dir, file, before, now) {
  await tap('.ed-bar button', '^Publish');
  await find('[role=dialog]', 'Only on this computer');
  await picture('review');
  await tap('[role=dialog] button', '^(Publish|Save)', { nth: -1 });
  await find('[role=dialog]', 'Saved on this computer');
  assert.deepEqual(git(dir, 'show', '--numstat', '--format=', 'HEAD').split('\n'), [`1\t1\t${file}`], 'one line of one file');
  assert.equal(readFileSync(join(dir, file), 'utf8'), now(before));
  step('published: one commit, one line');
  await tap('[role=dialog] button', 'History and undo');
  await tap('article.item button', '^Undo');
  await tap('[role=dialog] button', '^Undo', { nth: -1 });
  // Git takes a file away for a moment while it puts the old one in its place.
  const onDisk = () => { try { return readFileSync(join(dir, file), 'utf8'); } catch { return null; } };
  await until(() => onDisk() === before, 'Undo did not put the file back');
  step('Undo put the file back to the byte');
}

/** How everything in the page looks, as one string. */
const LOOK = `[...document.querySelector('iframe.ed-frame').contentDocument.querySelectorAll('body *')].map((e) => { const s = getComputedStyle(e); return [s.color, s.backgroundColor, s.borderRadius, s.padding, s.fontSize].join(); }).join('|')`;
async function brandDial() {
  await tap('.dz-tabs *', '^Colors');
  await tap('.dz-dial', 'Brand');
  return find('.dz input[type=range]', '', { nth: -1 });
}
const along = dial => [to(dial.left + dial.width * 0.3, dial.y), DOWN, to(dial.left + dial.width * 0.6, dial.y, 200), to(dial.left + dial.width * 0.9, dial.y, 200), UP];

/** A finger that moves, on a phone: a swipe over the page, and a dial. The page sends what it saw itself, as the driver may be gone by then. */
async function fingers() {
  let told;
  const ear = createServer((req, res) => {
    let body = '';
    req.on('data', part => { body += part; }).on('end', () => { told = JSON.parse(body); res.writeHead(204, { 'access-control-allow-origin': '*' }).end(); });
  });
  await new Promise(done => ear.listen(4784, done));
  const tell = 'const tell = (what) => fetch("http://localhost:4784/", { method: "POST", mode: "no-cors", body: JSON.stringify(what) }); ';
  const moved = async moves => {
    told = undefined;
    await pointer(moves).catch(error => console.log('  (the driver went quiet: ' + error.message + ')'));
    return until(() => told, 'The page sent nothing back', 30_000);
  };
  const back = async () => {
    await ask('POST', '/url', { url: 'http://localhost:4781/pagemancer' });
    await until(() => run('return document.readyState === "complete"'), 'The admin never opened');
    await run(`fetch('/pagemancer/api/login', { method: 'POST', credentials: 'same-origin', headers: { 'x-site-admin': '1', 'content-type': 'application/json' }, body: JSON.stringify({ email: arguments[0], password: 'the-first-one-1' }) }).then((r) => { window.__in = r.status; }, String)`, signsInAs);
    assert.equal(await until(() => run('return window.__in'), 'No answer to signing in'), 200);
    await run('location.hash = "/live/%2F"; location.reload()').catch(() => {});
    await sleep(2000);
    await until(() => run('return !!document.querySelector("iframe.ed-frame")?.contentDocument?.querySelector("h1")').catch(() => false), 'The page never showed in the editor', 90_000);
    await sleep(3500);
  };
  try {
    await back();
    await tap('.ed-bar button', '^Design');
    await sleep(1500);
    const dial = await brandDial();
    await run(tell + `const look = () => ${LOOK}; const was = look(); const end = Date.now() + 8000;
      const wait = setInterval(() => {
        const followed = look() !== was;
        if (!followed && Date.now() < end) return;
        clearInterval(wait);
        if (!followed) return tell({ followed });
        setTimeout(() => { document.querySelector('button.dz-reset').click(); setTimeout(() => tell({ followed, reset: look() === was }), 1500); }, 2500);
      }, 100)`);
    const turned = await moved(along(dial));
    assert.ok(turned.followed, 'The page did not follow the dial');
    assert.ok(turned.reset, 'Reset did not put the look back');
    step('a finger that lands beside the dot of a dial moves it, the page follows, and Reset puts it back');

    await reopen();
    await back();
    const at = await find('h1', '', { inside: true });
    await run(tell + 'const page = document.querySelector("iframe.ed-frame"); const from = page.contentWindow.scrollY; const end = Date.now() + 8000; const look = setInterval(() => { const by = page.contentWindow.scrollY - from; if (!by && Date.now() < end) return; clearInterval(look); setTimeout(() => tell({ by, opened: !!document.querySelector(".live-pop") }), 1200); }, 100)');
    const swipe = await moved([to(at.x, at.y + 160), DOWN, to(at.x, at.y + 20, 250), UP]);
    screen('swipe');
    assert.ok(swipe.by > 20, 'the swipe did not scroll the page');
    assert.equal(swipe.opened, false, 'a swipe opened something');
    step(`a swipe scrolls the page (by ${Math.round(swipe.by)}) and opens nothing`);
  } finally {
    ear.close();
  }
}

async function components() {
  const dir = join(scratch, 'react');
  cpSync('fixtures/vite-react', dir, { recursive: true, filter: from => !/[\\/](?:node_modules|dist)$/.test(from) });
  // A port of its own, so a sample that is already running is left alone.
  for (const name of ['package.json', 'vite.config.ts']) writeFileSync(join(dir, name), readFileSync(join(dir, name), 'utf8').replaceAll('4721', '4783'));
  git(dir, 'init', '-q', '-b', 'main'); git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'The site as it is today');
  npm(['ci', '--no-fund', '--no-audit'], dir);
  const file = 'src/Home.tsx';
  const before = readFileSync(join(dir, file), 'utf8');
  await start(dir, 4781);
  await picture('editor');

  await tap('h1', '', { inside: true });
  await find('.live-pop textarea');
  step((phone ? 'a tap' : 'a click') + ' on ordinary words opens them');
  await type('.live-pop textarea', 'Parks of the west');
  await until(() => there('h1', '^Parks of the west', true), 'The page did not follow the typing');
  await picture('typing');
  await tap('.live-pop button', '^Done');

  await tap('.ed-bar button', '^Design');
  await sleep(1500);
  await tap('h1', '', { inside: true });
  await find('.dz-dial.hit');
  step('with Design open, it jumps to the dials of what you chose');
  if (!phone) {
    const look = () => run('return ' + LOOK);
    const dial = await brandDial();
    const was = await look();
    await pointer(along(dial));
    await until(async () => (await look()) !== was, 'The page did not follow the dial');
    await picture('dial');
    await tap('button.dz-reset');
    await until(async () => (await look()) === was, 'Reset did not put the look back');
    step('a dial changes the page as it moves, and Reset puts it back');
  }
  await tap('.ed-bar button', '^Edit');
  await publish(dir, file, before, text => text.replace(WAS, 'Parks of the west'));
}

async function html() {
  const dir = join(scratch, 'html');
  cpSync('fixtures/static-html/site', dir, { recursive: true, filter: from => !/[\\/](?:api|vercel\.json)$/.test(from) });
  git(dir, 'init', '-q', '-b', 'main'); git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'The site as it is today');
  const file = 'index.html';
  const before = readFileSync(join(dir, file), 'utf8');
  await start(dir, 4782);
  await tap('h1', '', { inside: true });
  await until(() => run(`return !!document.querySelector('iframe.ed-frame').contentDocument.querySelector('h1[data-sa-editing]')`), 'The heading did not open for typing');
  step((phone ? 'a tap' : 'a click') + ' on a heading in a plain HTML page opens it for typing');
  await ask('POST', '/frame', { id: await ask('POST', '/element', { using: 'css selector', value: 'iframe.ed-frame' }) });
  await type('h1[data-sa-editing]', 'Zion', { clear: false, inside: true });
  const shown = await run('return document.querySelector("h1").textContent');
  await ask('POST', '/frame', { id: null });
  assert.equal(shown.replace('Zion', ''), WAS);
  await picture('html-typing');
  await publish(dir, file, before, text => text.replace(WAS, shown));
}

let failed;
try {
  await open();
  await control();
  await bareField();
  const only = process.argv[3];
  for (const [name, part] of Object.entries({ 'Vite with React': components, 'Plain HTML': html, ...(phone ? { 'A moving finger, on the React site': fingers } : {}) })) {
    if (only && !name.toLowerCase().includes(only)) continue;
    console.log('\n' + name);
    await part();
  }
  console.log(`\nThe editor works in Safari on ${phone ? 'an iPhone simulator' : 'a Mac'}.`);
} catch (error) {
  failed = error;
  await picture('failed').catch(() => {});
  screen('failed');
  // What the page holds, without the one-time link.
  console.error(await run('return { at: location.pathname + location.hash.replace(/setup.*/, "setup"), ready: document.readyState, visible: document.visibilityState, size: [innerWidth, innerHeight, scrollY, document.documentElement.scrollHeight], wrong: window.__wrong, elements: document.querySelectorAll("body *").length, text: document.body.innerText.slice(0, 600), inputs: [...document.querySelectorAll("input")].map((e) => e.type + ":" + e.value.length) }').catch(String));
  console.error(error);
} finally {
  if (session) await ask('DELETE', '').catch(() => {});
  for (const child of running) try { child.spawnargs.includes('start') ? process.kill(-child.pid, 'SIGTERM') : child.kill(); } catch { /* it has ended */ }
  await sleep(1000);
  rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
}
process.exit(failed ? 1 : 0);
