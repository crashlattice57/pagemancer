/** Bridges Node's request and response objects to the web-standard ones the admin speaks. */
import type http from 'node:http';
import { Readable } from 'node:stream';

export async function toRequest(req: http.IncomingMessage, origin?: string): Promise<Request> {
  const proto = (req.headers['x-forwarded-proto'] as string) || 'http';
  const host = (req.headers['x-forwarded-host'] as string) || req.headers.host || 'localhost';
  const url = `${origin || `${proto}://${host}`}${req.url || '/'}`;
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (v === undefined) continue;
    headers.set(k, Array.isArray(v) ? v.join(', ') : v);
  }
  // Without a server in front, the connection itself says who is calling.
  if (!headers.has('x-forwarded-for') && req.socket?.remoteAddress) headers.set('x-real-ip', req.socket.remoteAddress);
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
  // Some hosts read the body before the function runs and hand it over already parsed.
  let ready: unknown;
  try {
    ready = (req as { body?: unknown }).body;
  } catch {
    ready = undefined;
  }
  if (hasBody && ready !== undefined && ready !== null) {
    const body = typeof ready === 'string' || ready instanceof Uint8Array ? ready : JSON.stringify(ready);
    headers.delete('content-length');
    return new Request(url, { method: req.method, headers, body: body as BodyInit });
  }
  return new Request(url, {
    method: req.method,
    headers,
    body: hasBody ? (Readable.toWeb(req) as unknown as BodyInit) : undefined,
    // @ts-expect-error Node needs this for a streamed body.
    duplex: hasBody ? 'half' : undefined,
  });
}

export async function sendResponse(res: http.ServerResponse, r: Response): Promise<void> {
  const headers: Record<string, string | string[]> = {};
  r.headers.forEach((v, k) => {
    if (k === 'set-cookie') return;
    headers[k] = v;
  });
  const cookies = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
  if (cookies.length) headers['set-cookie'] = cookies;
  res.writeHead(r.status, headers);
  if (r.body) res.end(Buffer.from(await r.arrayBuffer()));
  else res.end();
}

