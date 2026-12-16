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
