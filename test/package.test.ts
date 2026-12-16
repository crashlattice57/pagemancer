import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { nearest, normalizeConfig, validateConfig } from '../src/server/config.ts';

test('package: every entry point names its code and its type declarations', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  for (const [name, entry] of Object.entries(pkg.exports as Record<string, { types?: string; default?: string }>)) {
    assert.match(entry.default || '', /^\.\/dist\/.+\.mjs$/, `${name} has no code file`);
    assert.match(entry.types || '', /^\.\/dist\/types\/.+\.d\.ts$/, `${name} has no type declarations, so a TypeScript site fails its build`);
  }
});

test('settings: with GitHub storage the sign-ins default to a branch, so the command line and the hosted admin share them', () => {
  assert.equal(normalizeConfig({ storage: { type: 'github', repo: 'owner/site', branch: 'main' } }).state.type, 'branch');
  assert.equal(normalizeConfig({ storage: { type: 'github', repo: 'owner/site', branch: 'main' }, state: { type: 'file' } }).state.type, 'file');
  assert.equal(normalizeConfig({ storage: { type: 'local' } }).state.type, 'file');
  assert.equal(normalizeConfig({}).state.type, 'file');
});

test('settings: a slip is refused with the name of the setting, and what setup writes is accepted', () => {
  const said = (raw: unknown, o?: { hub?: boolean }) => {
    try {
      validateConfig(raw, 'site-admin.config.json', o);
      return '';
    } catch (e) {
      return (e as Error).message;
    }
  };
  assert.equal(said({}), '');
  assert.equal(said({ basePath: '/pagemancer', siteName: 'Three Parks', kind: 'source', sourceDirs: ['app'], mediaDir: 'public', cleanUrls: true, liveUrl: '',
    storage: { type: 'github', repo: 'owner/guide', branch: 'main' }, state: { type: 'branch' }, collections: [{ name: 'Blog posts', dir: 'post', template: '' }], exclude: ['footer.html'] }), '');
  assert.equal(said({ $schema: 'x', _note: { anything: 1 }, storage: { type: 'local', _why: 'on the server' } }), '');
  assert.equal(said({ basepath: '/x' }), 'site-admin.config.json: "basepath" is not a setting. Did you mean "basePath"? See docs/settings.md.');
  assert.equal(said({ storage: { type: 's3' } }), 'site-admin.config.json: "storage.type" must be "local" or "github". See docs/settings.md.');
  assert.equal(said({ storage: 'github' }), 'site-admin.config.json: "storage.type" must be "local" or "github". See docs/settings.md.');
  assert.equal(said({ storage: { type: 'github', repo: 'guide' } }), 'site-admin.config.json: "storage.repo" must look like "owner/name". See docs/settings.md.');
  assert.equal(said({ storage: { type: 'local', brnch: 'main' } }), 'site-admin.config.json: "storage.brnch" is not a setting. Did you mean "storage.branch"? See docs/settings.md.');
  assert.equal(said({ state: { type: 'disk' } }), 'site-admin.config.json: "state.type" must be "file" or "branch". See docs/settings.md.');
  assert.equal(said({ editor: { seo: 'no' } }), 'site-admin.config.json: "editor.seo" must be true or false. See docs/settings.md.');
  assert.equal(said({ brand: { acent: '#fff' } }), 'site-admin.config.json: "brand.acent" is not a setting. Did you mean "brand.accent"? See docs/settings.md.');
  assert.equal(said({ pages: '**/*.html' }), 'site-admin.config.json: "pages" must be a list of text values, such as ["one", "two"]. See docs/settings.md.');
  assert.equal(said({ kind: 'react' }), 'site-admin.config.json: "kind" must be "source" or "html". See docs/settings.md.');
  assert.equal(said({ sitemap: 3 }), 'site-admin.config.json: "sitemap" must be true, false or text in quotes. See docs/settings.md.');
  assert.match(said({ collections: ['post'] }), /"collections\[0\]" must be a group with a "name"/);
  assert.match(said({ collections: [{ name: 'Posts', dir: 4 }] }), /"collections\[0\]\.dir" must be text in quotes\./);
  assert.match(said(null), /the settings must be one group between \{ and \}\./);
  // A hub file holds the site's settings and the hub's own.
  const hub = { origins: ['https://parks.example.invalid'], tokenEnv: 'PARKS_TOKEN', setupCodeEnv: 'PARKS_CODE', storage: { type: 'local', dir: '/srv/parks' } };
  assert.equal(said(hub, { hub: true }), '');
  assert.match(said(hub), /"origins" is not a setting\./);
  assert.equal(nearest('prot', ['port', 'host', 'proxy']), 'port');
  assert.equal(nearest('frobnicate', ['port', 'host']), undefined);
});
