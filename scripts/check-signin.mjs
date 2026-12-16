// Prove the generated installation and the browser assets agree before shipping a build.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../dist/index.mjs';
import { applySetup, planSetup, verifyDeployment } from '../dist/setup.mjs';

const dir = mkdtempSync(join(tmpdir(), 'pagemancer-signin-'));
let server;
try {
  writeFileSync(join(dir, 'index.html'), '<html><title>Pagemancer</title></html>');
  applySetup(await planSetup(dir, { mode: 'standalone', host: 'server', storage: 'local' }));
  const instance = await startServer({
    dir, port: 0, host: '127.0.0.1', serveSite: false,
    overrides: { state: { type: 'file', dir: join(dir, '.state') } },
  });
  server = instance.server;
  const origin = 'http://127.0.0.1:' + server.address().port;
  await assert.rejects(verifyDeployment(origin), /first owner/);
  const account = { email: 'owner@example.invalid', password: randomUUID() };
  await instance.loaded.app.auth.createOwner(account.email, 'Owner', account.password);
  const { address } = await verifyDeployment(origin);
  assert.equal(address, origin + '/pagemancer');
  const login = await fetch(address + '/api/login', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-site-admin': '1', origin },
    body: JSON.stringify(account),
  });
  assert.equal(login.status, 200);
  assert.match(login.headers.get('set-cookie') || '', /Path=\/pagemancer; HttpOnly/);
  await login.body?.cancel();
  console.log('Verified sign-in and private access at /pagemancer');
} finally {
  server?.closeAllConnections();
  server?.close();
  rmSync(dir, { recursive: true, force: true });
}

// Hosted checks run only when a deployment supplies its final address explicitly.
if (process.env.PAGEMANCER_VERIFY_URL) {
  const result = await verifyDeployment(process.env.PAGEMANCER_VERIFY_URL, process.env.PAGEMANCER_VERIFY_PATH);
  console.log('Verified sign-in at ' + result.address);
}
