/** "Ask for a change", filled in from the spot on the page it was pressed at. Read once by the form. */
import { go } from './ui.tsx';

let waiting: { page: string; text: string } | null = null;

export function askFor(page: string, text: string): void {
  waiting = { page, text };
  go('/requests');
}

export function takeAsk(): { page: string; text: string } | null {
  const ask = waiting;
  waiting = null;
  return ask;
}
