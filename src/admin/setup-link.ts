/** What the link from the start command brings to the first screen, and what is left to ask for. */

export interface SetupLink {
  code: string;
  name: string;
  email: string;
}

/** What a setup link carries after its #: the setup code, and the name and email Git has, when it has them. */
export function setupLink(hash: string): SetupLink | null {
  const m = /^#\/setup\/([^?]+)(?:\?(.*))?$/.exec(hash);
  if (!m) return null;
  const who = new URLSearchParams(m[2] || '');
  try {
    return { code: decodeURIComponent(m[1]), name: (who.get('name') || '').trim(), email: (who.get('email') || '').trim() };
  } catch {
    return null;
  }
}

/** The same rule as the server's. Git takes any text as an email, and one the server would refuse has to be asked for. */
export const usableEmail = (e: string): boolean => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 200;

export type Ask = 'code' | 'name' | 'email';

/** What the form asks for next to the password. Without a link, everything. */
export function asks(link: SetupLink | null): Ask[] {
  if (!link) return ['code', 'name', 'email'];
  return [...(link.name ? [] : ['name' as const]), ...(usableEmail(link.email) ? [] : ['email' as const])];
}

/** The page is open on the computer the editor runs on, not on a phone or another computer in the same network. */
export const sameComputer = (hostname: string): boolean => /^(?:localhost|127(?:\.\d+){3}|\[::1\])$/.test(hostname);
