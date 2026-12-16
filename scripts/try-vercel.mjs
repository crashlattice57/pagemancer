#!/usr/bin/env node
// Runs a static site the way Vercel would, on this machine: the files, clean addresses,
// and the rewrites in vercel.json that hand /pagemancer to the function in api/.
//   node scripts/try-vercel.mjs <site folder> [--port 4740] [--host 127.0.0.1]
import http from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const flag = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const dir = resolve(args.find((a, i) => !a.startsWith('--') && !(args[i - 1] || '').startsWith('--')) || '.');
const port = Number(flag('--port', '4740'));
const host = flag('--host', '127.0.0.1');
const setup = existsSync(join(dir, 'vercel.json')) ? JSON.parse(readFileSync(join(dir, 'vercel.json'), 'utf8')) : {};
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.mp3': 'audio/mpeg', '.mp4': 'video/mp4' };
const functions = new Map();

function rewrite(pathname) {
  for (const rule of setup.rewrites || []) {
    const names = [];
    const pattern = rule.source.replace(/\/:(\w+)\*/g, (_, n) => (names.push(n), '(?:/(.*))?')).replace(/:(\w+)/g, (_, n) => (names.push(n), '([^/]+)'));
    const m = new RegExp(`^${pattern}$`).exec(pathname);
    if (!m) continue;
    let to = rule.destination;
    names.forEach((n, i) => (to = to.replace(new RegExp(`:${n}\\*?`), m[i + 1] || '')));
    return to;
  }
  return null;
}

function file(pathname) {
  const clean = decodeURIComponent(pathname).replace(/\.\.+/g, '.');
  for (const candidate of [clean, setup.cleanUrls ? clean + '.html' : '', join(clean, 'index.html')]) {
    if (!candidate) continue;
    const full = join(dir, candidate);
    if (existsSync(full) && statSync(full).isFile()) return full;
  }
  return null;
}

http
  .createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://x');
    let target = rewrite(url.pathname) || url.pathname;
    const [toPath, toQuery] = target.split('?');
    if (toPath.startsWith('/api/')) {
      const source = ['.mjs', '.js'].map((e) => join(dir, toPath + e)).find((f) => existsSync(f));
      if (source) {
        if (!functions.has(source)) functions.set(source, (await import(pathToFileURL(source).href)).default);
        const query = [toQuery, url.search.slice(1)].filter(Boolean).join('&');
        req.url = toPath + (query ? '?' + query : '');
        try {
          await functions.get(source)(req, res);
        } catch (e) {
          res.writeHead(500, { 'content-type': 'text/plain' });
          res.end(String(e && e.message));
        }
        return;
      }
    }
    const found = file(toPath);
    if (!found) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('Page not found');
      return;
    }
    res.writeHead(200, { 'content-type': types[extname(found)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(readFileSync(found));
  })
  .listen(port, host, () => console.log(`Site running at http://${host}:${port}`));
