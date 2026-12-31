import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { applySetup, planSetup } from '../src/cli/setup.ts';
import { BUILT_PAGES, builtOutput, detect } from '../src/cli/detect.ts';
import { verifyDeployment } from '../src/cli/verify.ts';
import { frameIssue } from '../src/cli/compatibility.ts';

function temp(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'pm-setup-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function nextSite(t: TestContext, app = 'app') {
  const dir = temp(t);
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ dependencies: { pagemancer: '*', next: '*' } }));
  mkdirSync(join(dir, app), { recursive: true });
  writeFileSync(join(dir, app, 'layout.tsx'), 'export default function Layout() { return null }');
  return dir;
}

const settings = 'site-admin.config.json';
// The command line as a person runs it. PAGEMANCER_CLI points these tests at another copy of it, built or source.
const GIVEN = process.env.PAGEMANCER_CLI || 'src/cli/main.ts';
const ENTRY = [...(GIVEN.endsWith('.ts') ? ['--import', import.meta.resolve('tsx')] : []), resolve(GIVEN)];

/** Run the command line with its input and output in pipes, the way a script or a coding agent does. */
function piped(args: string[], env: Record<string, string | undefined> = {}) {
  const r = spawnSync(process.execPath, [...ENTRY, ...args], { encoding: 'utf8', timeout: 120_000, env: { ...process.env, ...env } });
  return { status: r.status, out: r.stdout, err: r.stderr };
}
const route = 'pagemancer/[[...path]]/route.ts';

test('setup plans the right import for both App Router layouts, then installs once', async t => {
  for (const app of ['app', 'src/app']) {
    const dir = nextSite(t, app);
    const plan = await planSetup(dir);
    assert.equal(plan.mode, 'next');
    assert.equal(plan.storage, 'local');
    assert.equal(plan.host, 'unknown');
    assert.equal(existsSync(join(dir, settings)), false);
    assert.deepEqual(applySetup(plan), [settings, app + '/' + route]);
    const cfg = JSON.parse(readFileSync(join(dir, settings), 'utf8'));
    assert.equal(cfg.basePath, '/pagemancer');
    assert.equal(plan.basePath, '/pagemancer');
    assert.deepEqual(cfg.sourceDirs, [app.split('/')[0]]);
    const source = readFileSync(join(dir, app, route), 'utf8');
    assert.match(source, /from 'pagemancer\/next'/);
    assert.ok(source.includes('../'.repeat(app === 'app' ? 3 : 4) + settings));
    writeFileSync(join(dir, app, route), source.replace(/'/g, '"').replace(/\n/g, '\r\n'));
    assert.deepEqual(applySetup(await planSetup(dir)), []);
  }
});

test('setup leaves custom settings alone and rejects conflicting or stale plans', async t => {
  const dir = nextSite(t);
  const configPath = join(dir, settings);
  const before = '{"basePath":"/pagemancer","kind":"source","brand":{"name":"Three Parks"},"storage":{"type":"local"}}';
  writeFileSync(configPath, before);
  const plan = await planSetup(dir);
  assert.equal(plan.files[0].action, 'keep');
  assert.ok(!JSON.stringify(plan).includes('Three Parks'));
  const conflict = await planSetup(dir, { storage: 'github', repo: 'owner/guide' });
  assert.throws(() => applySetup(conflict), /setup again/);
  const marker = 'export const GET = never;';
  mkdirSync(join(dir, 'app/pagemancer/[[...path]]'), { recursive: true });
  writeFileSync(join(dir, 'app', route), marker);
  assert.throws(() => applySetup(plan), /changed during setup/);
  assert.equal(readFileSync(configPath, 'utf8'), before);
  assert.equal(readFileSync(join(dir, 'app', route), 'utf8'), marker);
  assert.match((await planSetup(dir)).blockers.join(' '), /different contents/);
});

test('setup respects file-based hosting clues and reports missing GitHub settings without account values', async t => {
  const dir = nextSite(t);
  writeFileSync(join(dir, 'netlify.toml'), '');
  const missingRepo = await planSetup(dir);
  assert.equal(missingRepo.host, 'netlify');
  assert.match(missingRepo.blockers.join(' '), /--repo/);
  const plan = await planSetup(dir, { repo: 'owner/guide', branch: 'preview' });
  assert.equal(plan.storage, 'github');
  assert.equal(JSON.stringify(plan).includes('owner/guide'), false);
  applySetup(plan);
  const cfg = JSON.parse(readFileSync(join(dir, settings), 'utf8'));
  assert.deepEqual(cfg.storage, { type: 'github', repo: 'owner/guide', branch: 'preview' });
  assert.deepEqual(cfg.state, { type: 'branch' });
  assert.equal(JSON.stringify(cfg).includes('SITE_ADMIN_'), false);
});

test('setup never executes the site config or silently changes the frame policy', async t => {
  const dir = nextSite(t);
  const config = "throw new Error('do not execute');\nexport default {headers:[{ key:'X-Frame-Options', value:'DENY' }]}";
  const path = join(dir, 'next.config.mjs');
  writeFileSync(path, config);
  const plan = await planSetup(dir);
  assert.match(plan.blockers.join(' '), /X-Frame-Options/);
  assert.throws(() => applySetup(plan), /setup again/);
  assert.equal(readFileSync(path, 'utf8'), config);
  assert.equal(existsSync(join(dir, settings)), false);
  writeFileSync(path, "export default { output: 'export' }");
  assert.equal((await planSetup(dir)).mode, 'standalone');
  assert.ok((await planSetup(dir, { mode: 'next' })).blockers.length);
});

test('setup avoids competing Next.js routes even if the original is a single file', async t => {
  const dir = nextSite(t);
  mkdirSync(join(dir, 'pages'));
  writeFileSync(join(dir, 'pages/pagemancer.tsx'), 'export default function Admin() { return null }');
  const plan = await planSetup(dir);
  assert.match(plan.blockers.join(' '), /already uses/);
  assert.throws(() => applySetup(plan), /setup again/);
  assert.equal(existsSync(join(dir, settings)), false);
});

test('setup refuses to follow an existing symlink when writing the route', async t => {
  const dir = nextSite(t);
  const other = temp(t);
  symlinkSync(other, join(dir, 'app/pagemancer'), 'junction');
  await assert.rejects(planSetup(dir), /symbolic link/);
  assert.equal(existsSync(join(other, '[[...path]]')), false);
});

test('doctor checks only the requested origin, handles frame policies and refuses redirects', async t => {
  let calls = 0;
  const server = createServer((_req, res) => {
    calls++;
    if (calls === 1) res.setHeader('X-Frame-Options', 'DENY');
    else res.writeHead(301, { Location: '/another' });
    res.end('ok');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); });
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const url = 'http://127.0.0.1:' + addr.port;
  const dir = nextSite(t);
  writeFileSync(join(dir, settings), JSON.stringify({ kind: 'source', liveUrl: url }));
  await planSetup(dir);
  assert.equal(calls, 0);
  assert.match((await planSetup(dir, { url })).blockers.join(), /DENY/);
  assert.match((await planSetup(dir, { url })).blockers.join(), /redirects/);
  assert.equal(calls, 2);
  assert.equal(frameIssue(new Headers({ 'X-Frame-Options': 'SAMEORIGIN' }), url), undefined);
  assert.equal(frameIssue(new Headers({ 'Content-Security-Policy': "frame-ancestors 'self'" }), url), undefined);
  assert.match(frameIssue(new Headers({ 'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'" }), url)!, /frame-ancestors/);
  await assert.rejects(planSetup(dir, { url: 'https://user:password@example.com/' }), /site address/);
});

test('CLI always previews in a pipe and doctor never writes, including with --yes', t => {
  const dir = temp(t);
  writeFileSync(join(dir, 'index.html'), '<html><title>Three Parks</title></html>');
  const run = (...args: string[]) => {
    const result = piped([...args, '--json', dir]);
    // Setup that was neither told to write nor to only review says so with its own exit status.
    assert.equal(result.status, args.join() === 'setup' ? 2 : 0, result.err);
    return JSON.parse(result.out);
  };
  assert.deepEqual(run('setup').created, []);
  assert.deepEqual(run('doctor', '--yes').created, []);
  assert.deepEqual(run('setup', '--dry-run', '--yes').created, []);
  assert.equal(existsSync(join(dir, settings)), false);
  assert.deepEqual(run('setup', '--yes').created, [settings]);
  assert.equal(run('doctor').mode, 'standalone');
});

test('setup preserves old routes and uses the configured path for post-deploy checks', async t => {
  for (const path of ['/site-admin', '/edit']) {
    const dir = nextSite(t);
    writeFileSync(join(dir, settings), JSON.stringify({ kind: 'source', basePath: path === '/edit' ? path : undefined }));
    const plan = await planSetup(dir);
    assert.equal(plan.basePath, path);
    assert.ok(plan.nextSteps.some(step => step.includes('pagemancer verify') && step.includes('--path ' + path)));
    assert.deepEqual(applySetup(plan), ['app' + path + '/[[...path]]/route.ts']);
    assert.deepEqual(applySetup(await planSetup(dir)), []);
  }
});

test('verification rejects 404s, generic landing pages, and redirects off the requested origin', async () => {
  const origin = 'https://parks.test';
  await assert.rejects(verifyDeployment(origin, undefined, async () => new Response('Missing', {status:404})), /HTTP 404/);
  await assert.rejects(verifyDeployment(origin, undefined, async () =>
    new Response('<h1>Welcome</h1>', {headers:{'content-type':'text/html'}})), /did not serve/);
  let requests = 0;
  await assert.rejects(verifyDeployment(origin, undefined, async () => {
    requests++;
    return Response.redirect('https://other.test/pagemancer');
  }), /redirects elsewhere/);
  assert.equal(requests, 1);
  await assert.rejects(verifyDeployment(origin, '/path/../admin'), /admin path/);
});

test('verification checks the exact shell, matching assets and access to private data', async () => {
  const origin = 'https://parks.test';
  const { shellHtml } = await import('../src/server/app.ts');
  const { normalizeConfig } = await import('../src/server/config.ts');
  const cfg = normalizeConfig({ basePath:'/edit' });
  const shell = shellHtml(cfg, 'v1');
  assert.match(shell, /modulepreload" href="\/edit\/assets\/app\.js\?v=v1"/);
  assert.ok(shell.indexOf('__SA_BOOT__') < shell.indexOf('rel="stylesheet"'), 'the sign-in check starts before the styles load');
  // A server on another address needs a token that only the app holds.
  for (const api of ['https://api.parks.test/edit/api', '//api.parks.test/edit/api']) assert.ok(!shellHtml(cfg, 'v1', api).includes('__SA_BOOT__'));
  for (const fault of ['open', 'missing', 'stale', 'setup', 'none'] as const) {
    const request: typeof fetch = async (url, opts) => {
      assert.equal(opts?.credentials, 'omit');
      const path = new URL(String(url)).pathname;
      if (path === '/edit') return Response.redirect(origin + '/edit/');
      if (path === '/edit/') return new Response(shell, {headers:{'content-type':'text/html'}});
      if (path === '/edit/api/boot') return Response.json({
        siteName: 'Parks', version: fault === 'stale' ? 'v2' : 'v1', user:null, needsSetup: fault === 'setup',
      });
      if (path === '/edit/api/site') return Response.json({}, {status:fault === 'open' ? 200 : 401});
      if (path.endsWith('.js')) return new Response(fault === 'missing' ? '<html></html>' : 'start()', {headers:{'content-type':'text/javascript'}});
      if (path.endsWith('.css')) return new Response('body{}', {headers:{'content-type':'text/css'}});
      throw Error('Unexpected request');
    };
    const check = verifyDeployment(origin, '/edit', request);
    if (fault === 'none') assert.deepEqual(await check, {address:origin + '/edit',siteName:'Parks',version:'v1'});
    else await assert.rejects(check, {open:/require sign-in/,missing:/app.js/,stale:/disagree/,setup:/first owner/}[fault]);
  }
});

test('setup puts the editor on Vercel, Netlify and Cloudflare as a function', async t => {
  for (const [host, files] of Object.entries({
    vercel: ['api/_site-admin.mjs', 'api/site-admin.mjs', 'vercel.json'],
    netlify: ['netlify/functions/_site-admin.mjs', 'netlify/functions/site-admin.mjs'],
    cloudflare: ['pagemancer-vendor/web.mjs', 'functions/pagemancer.js', 'functions/pagemancer/[[path]].js'],
  })) {
    const dir = temp(t);
    writeFileSync(join(dir, 'index.html'), '<html><title>Three Parks</title></html>');
    if (host === 'vercel') writeFileSync(join(dir, 'vercel.json'), '{"cleanUrls":true,"rewrites":[{"source":"/old","destination":"/"}]}');
    const options = { host: host as 'vercel', repo: 'owner/guide', branch: 'main' };
    const plan = await planSetup(dir, options);
    assert.equal(plan.mode, 'function');
    assert.deepEqual(plan.files.map(f => f.path), files);
    assert.equal(JSON.stringify(plan).includes('owner/guide'), false);
    applySetup(plan);
    const fn = readFileSync(join(dir, files[1]), 'utf8');
    assert.match(fn, /"repo": "owner\/guide"/);
    if (host === 'vercel') {
      const made = JSON.parse(readFileSync(join(dir, 'vercel.json'), 'utf8'));
      assert.equal(made.cleanUrls, true);
      assert.deepEqual(made.rewrites.map((r: any) => r.source), ['/pagemancer', '/pagemancer/:path*', '/old']);
    }
    process.env.SITE_ADMIN_SECRET = '';
    const loaded = await import(pathToFileURL(join(dir, files[1])).href);
    if (host === 'netlify') assert.match(await (await loaded.default(new Request('https://example.invalid/pagemancer'))).text(), /SITE_ADMIN_SECRET/);
    if (host === 'cloudflare') assert.match(await (await loaded.onRequest({ request: new Request('https://example.invalid/pagemancer'), env: {} })).text(), /SITE_ADMIN_SECRET/);
    delete process.env.SITE_ADMIN_SECRET;
    const again = await planSetup(dir, options);
    assert.ok(host !== 'vercel' || again.blockers.length === 0, again.blockers.join());
  }
});

test('setup that cannot ask and was not told to write says so first and exits with status 2', t => {
  const dir = temp(t);
  writeFileSync(join(dir, 'index.html'), '<html><title>Three Parks</title></html>');
  const unasked = piped(['setup', dir]);
  assert.equal(unasked.status, 2, unasked.err);
  assert.equal(unasked.err.trim(), 'Nothing was written, because setup could not ask its questions here. Add --yes to create the listed files, or --dry-run to only review them.');
  assert.match(unasked.out, /Create    site-admin\.config\.json/);
  assert.equal(existsSync(join(dir, settings)), false);

  const review = piped(['setup', dir, '--dry-run']);
  assert.equal(review.status, 0, review.err);
  assert.equal(review.err, '');
  assert.equal(piped(['doctor', dir]).status, 0);
  assert.equal(existsSync(join(dir, settings)), false);

  const write = piped(['setup', dir, '--yes']);
  assert.equal(write.status, 0, write.err);
  assert.match(write.out, /Setup wrote 1 file\./);
  // With the files in place there is nothing left to ask about.
  const again = piped(['setup', dir]);
  assert.equal(again.status, 0, again.err);
  assert.match(again.out, /The files are already in place\./);
});

test('with something to fix, the check lists no files to create and does not point at setup', t => {
  const dir = temp(t);
  for (const command of ['doctor', 'setup']) {
    const r = piped([command, dir]);
    assert.equal(r.status, 1, command);
    assert.match(r.out, /Fix       Could not find a site here\./);
    assert.doesNotMatch(r.out, /^(Create|Change|Keep) /m, r.out);
  }
  const doctor = piped(['doctor', dir]);
  assert.doesNotMatch(doctor.out, /run setup again/);
  assert.match(doctor.out, /Resolve the items marked Fix, then run doctor again\. Nothing was changed\./);
  // The plan for a script is complete either way.
  assert.deepEqual(JSON.parse(piped(['doctor', dir, '--json']).out).files, [{ path: settings, action: 'create' }]);
});

test('on a folder it does not recognise, setup stops before its first question', { skip: process.platform !== 'linux' || spawnSync('script', ['--version']).status !== 0 }, t => {
  const dir = temp(t);
  // "script" gives the command a terminal, so setup believes a person is there to answer.
  const quoted = [process.execPath, ...ENTRY, 'setup', dir].map(a => `'${a}'`).join(' ');
  const r = spawnSync('script', ['-qec', quoted, '/dev/null'], { encoding: 'utf8', input: '', timeout: 60_000 });
  assert.match(r.stdout, /Fix       Could not find a site here\./, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /Where does the site run\?|You can review all files/);
  assert.equal(r.status, 1, r.stdout);
});

test('the GitHub token link shows on every run that still needs the token', t => {
  const dir = temp(t);
  writeFileSync(join(dir, 'index.html'), '<html><title>Three Parks</title></html>');
  const args = ['setup', dir, '--host', 'netlify', '--repo', 'owner/guide', '--branch', 'main', '--yes'];
  const link = /Make the token here\..*\n\s+https:\/\/github\.com\/settings\/personal-access-tokens\/new\?\S*target_name=owner/;
  const first = piped(args, { SITE_ADMIN_GITHUB_TOKEN: undefined, GITHUB_TOKEN: undefined });
  assert.equal(first.status, 0, first.err);
  assert.match(first.out, /Setup wrote 2 files\./);
  assert.match(first.out, link);
  // Secrets are still only ever shown on a person's own screen.
  assert.doesNotMatch(first.out, /SITE_ADMIN_SECRET\s+[0-9a-f]{64}/);
  const second = piped(args, { SITE_ADMIN_GITHUB_TOKEN: undefined });
  assert.match(second.out, /The files are already in place\./);
  assert.match(second.out, link);
  const withToken = piped(args, { SITE_ADMIN_GITHUB_TOKEN: 'set-on-this-machine' });
  assert.equal(withToken.status, 0, withToken.err);
  assert.doesNotMatch(withToken.out, /personal-access-tokens/);
  const asJson = piped([...args, '--json'], { SITE_ADMIN_GITHUB_TOKEN: undefined });
  assert.doesNotMatch(asJson.out, /personal-access-tokens|owner\/guide/);
});

test('pages in a build folder get a warning, hand-written ones do not, and neither is blocked', async t => {
  const page = '<html><title>Three Parks</title></html>';
  const make = (files: Record<string, string>) => {
    const dir = temp(t);
    for (const [path, body] of Object.entries(files)) {
      mkdirSync(join(dir, path, '..'), { recursive: true });
      writeFileSync(join(dir, path), body);
    }
    return dir;
  };
  const built: Record<string, string>[] = [
    { 'dist/index.html': page, 'package.json': '{"scripts":{"build":"make-the-site"}}' },
    { 'public/index.html': page, 'hugo.toml': '' },
    { 'public/index.html': page, 'config.toml': '', 'themes/plain/theme.toml': '' },
    { '_site/a.html': page, '_site/b.html': page, '_config.yml': '' },
    { 'build/index.html': page, 'eleventy.config.mjs': '' },
  ];
  for (const files of built) {
    const dir = make(files);
    assert.equal(builtOutput(dir, detect(dir)), true, Object.keys(files).join());
    const plan = await planSetup(dir);
    assert.ok(plan.warnings.includes(BUILT_PAGES), Object.keys(files).join());
    assert.deepEqual(plan.blockers, []);
  }
  const written: Record<string, string>[] = [
    { 'public/index.html': page },
    { 'index.html': page, 'package.json': '{"scripts":{"build":"make-the-site"}}' },
    { 'site/index.html': page, 'dist/index.html': page, 'package.json': '{"scripts":{"build":"make-the-site"}}' },
    { 'public/index.html': page, 'config.toml': '' },
  ];
  for (const files of written) {
    const dir = make(files);
    assert.equal(builtOutput(dir, detect(dir)), false, Object.keys(files).join());
    assert.ok(!(await planSetup(dir)).warnings.includes(BUILT_PAGES));
  }
  const dir = make(built[0]);
  const doctor = piped(['doctor', dir]);
  assert.equal(doctor.status, 0, doctor.err);
  assert.ok(doctor.out.includes('Check     ' + BUILT_PAGES), doctor.out);
});

test('settings that point at a build folder get the warning from doctor and setup, however the folder is written', async t => {
  const page = '<html><title>Three Parks</title></html>';
  for (const root of ['dist', './dist/', './dist', 'dist/']) {
    // Pages written by hand at the top, a build script, and settings that say the built copies are the ones to edit.
    const dir = temp(t);
    mkdirSync(join(dir, 'dist'));
    writeFileSync(join(dir, 'index.html'), page);
    writeFileSync(join(dir, 'dist/index.html'), page);
    writeFileSync(join(dir, 'package.json'), '{"scripts":{"build":"make-the-site"}}');
    assert.equal(detect(dir).root, '.', 'the pages found are the ones at the top');
    writeFileSync(join(dir, 'site-admin.config.json'), JSON.stringify({ siteName: 'Three Parks', root, basePath: '/pagemancer', storage: { type: 'local' } }));
    assert.ok((await planSetup(dir)).warnings.includes(BUILT_PAGES), root);
    const doctor = piped(['doctor', dir]);
    assert.ok(doctor.out.includes('Check     ' + BUILT_PAGES), root + '\n' + doctor.out + doctor.err);
  }
  // Settings that name the hand-written folder get no warning, though a build folder sits beside it.
  const dir = temp(t);
  mkdirSync(join(dir, 'dist'));
  writeFileSync(join(dir, 'index.html'), page);
  writeFileSync(join(dir, 'dist/index.html'), page);
  writeFileSync(join(dir, 'package.json'), '{"scripts":{"build":"make-the-site"}}');
  writeFileSync(join(dir, 'site-admin.config.json'), JSON.stringify({ siteName: 'Three Parks', root: './', basePath: '/pagemancer', storage: { type: 'local' } }));
  assert.ok(!(await planSetup(dir)).warnings.includes(BUILT_PAGES));
});

test('every Wrangler settings file is recognised as Cloudflare', t => {
  for (const name of ['wrangler.toml', 'wrangler.jsonc', 'wrangler.json']) {
    const dir = temp(t);
    writeFileSync(join(dir, 'index.html'), '<html></html>');
    writeFileSync(join(dir, name), '');
    assert.equal(detect(dir).host, 'cloudflare', name);
  }
});

test('Vercel fills in a missing editor route and leaves conflicting routing alone', async t => {
  const dir = temp(t);
  writeFileSync(join(dir, 'index.html'), '<h1>Three parks</h1>');
  const file = join(dir, 'vercel.json');
  const options = { host: 'vercel' as const, repo: 'owner/guide', branch: 'main' };
  for (const rewrites of [{}, [{ source: '/pagemancer', destination: '/other' }],
    [{ source: '/pagemancer/:path*', destination: '/other' }]]) {
    const original = JSON.stringify({ rewrites });
    writeFileSync(file, original);
    const plan = await planSetup(dir, options);
    assert.match(plan.blockers.join(' '), /vercel.json/);
    assert.throws(() => applySetup(plan));
    assert.equal(readFileSync(file, 'utf8'), original);
    assert.ok(!existsSync(join(dir, 'api')));
  }
  const home = { source: '/pagemancer', destination: '/api/site-admin' };
  writeFileSync(file, JSON.stringify({ rewrites: [home] }));
  applySetup(await planSetup(dir, options));
  const routes = JSON.parse(readFileSync(file, 'utf8')).rewrites;
  assert.deepEqual(routes, [{ source: '/pagemancer/:path*', destination: '/api/site-admin?__path=:path*' }, home]);
  assert.deepEqual(applySetup(await planSetup(dir, options)), []);
});

test('setup diagnoses a missing local runtime without running or installing project packages', async t => {
  const dir = nextSite(t);
  const pkg = join(dir,'package.json');
  const original = JSON.parse(readFileSync(pkg,'utf8'));
  writeFileSync(pkg, JSON.stringify({...original,packageManager:'pnpm@10'}));
  const first = await planSetup(dir);
  assert.ok(first.warnings.some(s => s.includes('pnpm install') && s.includes('pagemancer.com/file/')));
  assert.ok(first.warnings.some(s => s.includes('--proxy')));
  assert.equal(existsSync(join(dir,'node_modules')),false);
  mkdirSync(join(dir,'node_modules'));
  writeFileSync(pkg,JSON.stringify({...original,scripts:{dev:'next dev'}}));
  const ready = await planSetup(dir);
  assert.ok(!ready.warnings.some(s => s.includes('--proxy') || s.includes('pagemancer.com/file/')));
  assert.equal(existsSync(join(dir,settings)),false);
});
