/** Read-only checks. Never import a site's code or contact a URL from its settings. */
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export function siteOrigin(value: string): string {
  const message = 'Give the full site address, including http:// or https://, without a path, credentials or query string.';
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(message);
  }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error(message);
  return url.origin;
}

/** CSP takes precedence over X-Frame-Options in browsers that support frame-ancestors. */
export function frameIssue(headers: Headers, origin: string): string | undefined {
  let hasAncestors = false;
  for (const policy of (headers.get('content-security-policy') || '').split(',')) {
    const directive = policy.split(';').map(s => s.trim()).find(s => /^frame-ancestors(?:\s|$)/i.test(s));
    if (!directive) continue;
    hasAncestors = true;
    const address = new URL(origin);
    const allows = directive.split(/\s+/).slice(1).some(source => {
      if (["'self'", '*', address.protocol].includes(source.toLowerCase())) return true;
      // An explicit host or wildcard can also include this origin.
      try {
        const target = new URL(source.includes('://') ? source : address.protocol + '//' + source);
        const sameHost = target.hostname === address.hostname ||
          (target.hostname.startsWith('*.') && address.hostname.endsWith(target.hostname.slice(1)));
        return sameHost && target.protocol === address.protocol && target.port === address.port;
      } catch { return false; }
    });
    if (!allows) return "The frame-ancestors policy blocks the page preview. Check that it allows 'self' on the pages you want to edit.";
  }
  if (!hasAncestors && /\bDENY\b/i.test(headers.get('x-frame-options') || '')) {
    return 'X-Frame-Options is set to DENY. The editor needs permission to frame pages on its own origin. Review SAMEORIGIN for those pages.';
  }
}

/** Check the exact origin requested. Never follow a redirect to another host or send credentials. */
export async function checkOrigin(origin: string): Promise<string | undefined> {
  try {
    const res = await fetch(siteOrigin(origin), { redirect: 'manual', credentials: 'omit', signal: AbortSignal.timeout(6000) });
    await res.body?.cancel();
    if (res.status >= 300 && res.status < 400) return 'The home page redirects. Run doctor again with the final address in --url.';
    if (!res.ok) return 'The home page returned HTTP ' + res.status + '. Check the address and run doctor again.';
    return frameIssue(res.headers, origin);
  } catch {
    return 'Could not reach the home page. Check the address and run doctor again.';
  }
}

export function inspectSiteFiles(dir: string) {
  const issues: string[] = [];
  let staticExport = false;
  let basePath = false;
  const files = ['next.config.js', 'next.config.ts', 'next.config.mjs', 'next.config.cjs',
    'vercel.json', 'netlify.toml', 'Caddyfile', 'nginx.conf', '.htaccess', '_headers', 'public/_headers'];
  for (const file of files) {
    const path = join(dir, file);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size > 1_000_000) continue;
    const text = readFileSync(path, 'utf8').replace(/^\s*(?:\/\/|#).*$/gm, '');
    if (file.startsWith('next.')) {
      staticExport ||= /\boutput["']?\s*:\s*['"]export['"]/.test(text);
      basePath ||= /\bbasePath["']?\s*:\s*['"]\/[^'"]+['"]/.test(text);
    }
    if (/x-frame-options[\s"':,=]*(?:value[\s"':=]*)?deny\b/i.test(text)) {
      issues.push(file + ' sets X-Frame-Options to DENY. Check whether this applies to pages in the editor.');
    }
    if (/frame-ancestors\s+(?:\\?['"])none(?:\\?['"])/i.test(text)) {
      issues.push(file + " contains frame-ancestors 'none'. Check whether it blocks the editor.");
    }
  }
  return { issues, staticExport, basePath };
}
