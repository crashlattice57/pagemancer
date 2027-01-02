/** Opens pages in the browser that is already on this computer, to read them the way a visitor sees them. */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import type { Readable, Writable } from 'node:stream';

/** Chrome, or a browser built on it, by where it is usually installed. CHROME_PATH names another one. */
export function findBrowser(env: NodeJS.ProcessEnv = process.env, platform = process.platform, there: (path: string) => boolean = existsSync): string | undefined {
  if (env.CHROME_PATH) return there(env.CHROME_PATH) ? env.CHROME_PATH : undefined;
  const places: string[] = [];
  if (platform === 'darwin') {
    for (const home of ['', env.HOME || '']) {
      for (const name of ['Google Chrome', 'Microsoft Edge', 'Brave Browser', 'Chromium']) places.push(`${home}/Applications/${name}.app/Contents/MacOS/${name}`);
    }
  } else if (platform === 'win32') {
    for (const root of [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA]) {
      if (root) places.push(`${root}\\Google\\Chrome\\Application\\chrome.exe`, `${root}\\Microsoft\\Edge\\Application\\msedge.exe`, `${root}\\BraveSoftware\\Brave-Browser\\Application\\brave.exe`);
    }
  } else {
    const names = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'microsoft-edge-stable', 'brave-browser'];
    for (const name of names) for (const folder of (env.PATH || '').split(delimiter)) if (folder) places.push(join(folder, name));
  }
  return places.find(there);
}

export interface Browser {
  /** Open an address, let it finish, and run a function on it. The function goes over as text. */
  /** `size` says how much is on the page so far. It is read when that stops changing. */
  read<T>(url: string, script: string, size: string): Promise<{ status?: number; value: T }>;
  close(): Promise<void>;
}

export async function openBrowser(path: string): Promise<Browser> {
  const profile = mkdtempSync(join(tmpdir(), 'pagemancer-check-'));
  const args = ['--headless=new', '--remote-debugging-pipe', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--disable-background-networking', '--disable-sync', '--mute-audio', '--window-size=1280,900', ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), 'about:blank'];
  const child: ChildProcess = spawn(path, args, { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], windowsHide: true });
  const input = child.stdio[3] as Writable;
  const output = child.stdio[4] as Readable;
  // Ctrl-C while pages are being read: take the browser and its folder along.
  const leave = () => {
    try {
      child.kill('SIGKILL');
      rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch {
      // Left in the folder for temporary files, which the computer clears by itself.
    }
  };
  const interrupted = (signal: NodeJS.Signals) => {
    leave();
    process.exit(signal === 'SIGINT' ? 130 : 143);
  };
  process.once('exit', leave);
  process.once('SIGINT', interrupted);
  process.once('SIGTERM', interrupted);
  const waiting = new Map<number, { done: (v: any) => void; fail: (e: Error) => void }>();
  const loads = new Map<string, () => void>();
  /** What each page is still fetching. A dev server can take its time over the first visit. */
  const busy = new Map<string, Set<string>>();
  let next = 0;
  let gone: Error | undefined;
  const stop = (e: Error) => {
    gone ??= e;
    for (const w of waiting.values()) w.fail(gone);
    waiting.clear();
  };
  child.on('error', stop);
  child.on('exit', () => stop(new Error('The browser closed.')));
  input.on('error', stop);
  output.on('error', stop);
  let buffer: Buffer = Buffer.alloc(0);
  output.on('data', (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (let end = buffer.indexOf(0); end >= 0; end = buffer.indexOf(0)) {
      const message = JSON.parse(buffer.subarray(0, end).toString('utf8'));
      buffer = buffer.subarray(end + 1);
      if (message.id) {
        const w = waiting.get(message.id);
        waiting.delete(message.id);
        if (message.error) w?.fail(new Error(message.error.message));
        else w?.done(message.result);
      } else if (message.method === 'Page.loadEventFired') loads.get(message.sessionId)?.();
      else if (message.method === 'Network.requestWillBeSent') busy.get(message.sessionId)?.add(message.params.requestId);
      else if (message.method === 'Network.loadingFinished' || message.method === 'Network.loadingFailed') busy.get(message.sessionId)?.delete(message.params.requestId);
      // A page that asks something would wait for an answer for ever.
      else if (message.method === 'Page.javascriptDialogOpening') void send('Page.handleJavaScriptDialog', { accept: false }, message.sessionId).catch(() => undefined);
    }
  });
  function send(method: string, params: object = {}, sessionId?: string): Promise<any> {
    if (gone) return Promise.reject(gone);
    return new Promise((done, fail) => {
      const id = ++next;
      const timer = setTimeout(() => {
        waiting.delete(id);
        fail(new Error('The browser did not answer in time.'));
      }, 30_000);
      waiting.set(id, { done: (v) => (clearTimeout(timer), done(v)), fail: (e) => (clearTimeout(timer), fail(e)) });
      input.write(JSON.stringify({ id, method, params, sessionId }) + '\0');
    });
  }
  const close = async () => {
    process.off('SIGINT', interrupted);
    process.off('SIGTERM', interrupted);
    await Promise.race([send('Browser.close').catch(() => undefined), new Promise((r) => setTimeout(r, 2000))]);
    if (child.exitCode === null && !child.killed) child.kill();
    await new Promise<void>((done) => (child.exitCode !== null || child.signalCode !== null ? done() : (child.once('exit', () => done()), setTimeout(done, 2000))));
    // Its helpers can still be writing for a moment after it is gone. What is left is in the folder for temporary files.
    for (let i = 0; i < 10; i++) {
      try {
        rmSync(profile, { recursive: true, force: true });
        process.off('exit', leave);
        return;
      } catch {
        await new Promise((r) => setTimeout(r, 200));
      }
    }
  };
  try {
    await send('Browser.getVersion');
  } catch (e) {
    await close().catch(() => undefined);
    throw e;
  }
  return {
    async read(url, script, sizeOf) {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
      try {
        const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
        const fetching = new Set<string>();
        busy.set(sessionId, fetching);
        await send('Page.enable', {}, sessionId);
        await send('Network.enable', {}, sessionId);
        const loaded = new Promise<void>((done) => {
          loads.set(sessionId, done);
          // A page that never stops loading is read as far as it got.
          setTimeout(done, 30_000).unref();
        });
        const went = await send('Page.navigate', { url }, sessionId);
        if (went.errorText) throw new Error(went.errorText);
        await loaded;
        loads.delete(sessionId);
        const run = async (expression: string) => {
          const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
          if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
          return r.result.value;
        };
        // Read it when its wording has stopped changing. A page that shows nothing yet, or a loading screen, gets longer.
        let size = -1;
        let same = 0;
        const until = Date.now() + 30_000;
        for (let i = 0; Date.now() < until; i++) {
          await new Promise((r) => setTimeout(r, i ? 500 : 1300));
          const now = await run(sizeOf);
          same = now === size ? same + 1 : 0;
          size = now;
          if (size > 8 ? same >= 1 : same >= 6 && !fetching.size) break;
        }
        const status = await run("(performance.getEntriesByType('navigation')[0] || {}).responseStatus || 0");
        return { status: status || undefined, value: await run(script) };
      } finally {
        for (const id of busy.keys()) if (busy.size > 8) busy.delete(id);
        await send('Target.closeTarget', { targetId }).catch(() => undefined);
      }
    },
    close,
  };
}
