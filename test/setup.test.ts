import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applySetup, planSetup } from '../src/cli/setup.ts';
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
    const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/cli/main.ts', ...args, '--json', dir], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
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
    const loaded = await import(join(dir, files[1]));
    if (host === 'netlify') assert.match(await (await loaded.default(new Request('https://example.invalid/pagemancer'))).text(), /SITE_ADMIN_SECRET/);
    if (host === 'cloudflare') assert.match(await (await loaded.onRequest({ request: new Request('https://example.invalid/pagemancer'), env: {} })).text(), /SITE_ADMIN_SECRET/);
    delete process.env.SITE_ADMIN_SECRET;
    const again = await planSetup(dir, options);
    assert.ok(host !== 'vercel' || again.blockers.length === 0, again.blockers.join());
  }
});
