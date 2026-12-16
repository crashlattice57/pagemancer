import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { normalizeConfig } from '../src/server/config.ts';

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
