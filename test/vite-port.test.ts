import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { detect } from '../src/cli/detect.ts';

test('Vue and SvelteKit use the Vite server port unless the dev command overrides it', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'vite-port-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = (server: string) => writeFileSync(join(dir, 'vite.config.ts'),
    `export default defineConfig({ preview: { port: 8000 }, server: { /* port: 1234 */ ${server} } });`);
  for (const dep of ['vue', '@sveltejs/kit']) {
    const pkg = (dev: string) => writeFileSync(join(dir, 'package.json'), JSON.stringify({
      devDependencies: { vite: '*', [dep]: '*' }, scripts: { dev },
    }));
    pkg('vite dev');
    config('host: "127.0.0.1", port: 4731');
    assert.equal(detect(dir).dev, 'http://localhost:4731');
    pkg('vite --port 4999');
    assert.equal(detect(dir).dev, 'http://localhost:4999');
    pkg('vite');
    config('port: process.env.PORT');
    assert.equal(detect(dir).dev, 'http://localhost:5173');
  }
});

test('a Vite port is read from settings written as a function, as Lovable writes them', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'vite-port-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ dependencies: { react: '*' }, devDependencies: { vite: '*' }, scripts: { dev: 'vite' } }));
  const config = (body: string) => writeFileSync(join(dir, 'vite.config.ts'), `import { defineConfig } from "vite";\nexport default defineConfig(${body});`);
  config('({ mode }) => ({ server: { host: "::", port: 8080 }, plugins: [mode === "development" && tagger()].filter(Boolean) })');
  assert.equal(detect(dir).dev, 'http://localhost:8080');
  config('({ mode }) => { const dev = mode === "development"; return { server: { port: 8081 }, define: { dev } }; }');
  assert.equal(detect(dir).dev, 'http://localhost:8081');
  config('function () { return { server: { port: 8082 } }; }');
  assert.equal(detect(dir).dev, 'http://localhost:8082');
  config('({ mode }) => ({ server: { port: mode === "development" ? 8080 : 80 } })');
  assert.equal(detect(dir).dev, 'http://localhost:5173', 'a port worked out while running keeps the usual one');
});
