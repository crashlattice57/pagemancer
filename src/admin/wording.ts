/**
 * Sentences about the live site, each with the one to show in its place when the editor runs on a
 * developer's own computer. There nothing is live and nobody visits: publishing makes a commit in
 * the folder. A sentence that mentions the live site, visitors or a rebuild belongs in this list.
 */
import { getState } from './store.ts';

/** First what everyone else reads, then what is shown on a developer's own computer. */
export const WORDS = {
  publish: ['Publish to the live site', 'Publish'],
  matches: ['Matches the live site', 'Saved on this computer'],
  pageMatches: ['Matches the live page', 'Saved on this computer'],
  upToDate: ['The live site is up to date', 'Your local copy is up to date'],
  allPublished: ['The live site is up to date', 'Saved on this computer'],
  nothingWaiting: ['The live site matches everything you have changed.', 'All your changes are saved on this computer.'],
  status: ['Live', 'On this computer'],
  untilPublish: ['Nothing goes live until you press Publish.', 'Nothing on the site changes until you press Publish.'],
  unseen: ['Visitors do not see these yet', 'Only in this browser until you publish'],
  unseenOne: ['Visitors do not see it yet.', 'It is only in this browser until you publish.'],
  unseenMany: ['Visitors do not see them yet.', 'They are only in this browser until you publish.'],
  homeNow: ['The home page as visitors see it', 'The home page as it is now'],
  panelPreview: ['Preview your changes here. Visitors see them after you publish.', 'Preview your changes here. They become part of the site when you publish.'],
  browse: ['Use the site as a visitor would: follow links, open menus', 'Use the site itself: follow links, open menus'],
  waitingToSend: ['Saved changes are waiting to reach the live site.', 'Saved changes are waiting to be sent.'],
  conflict: [
    'Your change is saved, but it is not on the live site yet because a developer changed the same part of the page. Ask your developer to bring the two together.',
    'Your change is saved on this computer, but it could not be sent because someone else changed the same part of the page. Bring the two together in Git.',
  ],
  unreachable: [
    'Your change is saved, but it could not be sent to the live site yet. It will be sent the next time you open a page or History here. If this message stays, ask your developer to check the site\'s connection.',
    'Your change is saved on this computer, but it could not be sent yet. It will be sent the next time you open a page or History here. If this message stays, check your connection.',
  ],
  throwAway: ['This cannot be undone. Your live site stays as it is.', 'This cannot be undone. What is already published stays as it is.'],
  undo: ['This will undo the change on the live site.', 'This will undo the change in the site on this computer.'],
  undone: ['Undone. It is live as soon as the site finishes updating.', 'Undone. The site on this computer is updated.'],
  pageOff: ['The page comes off the live site right away. You can bring it back from History.', 'The page is removed from the site on this computer right away. You can bring it back from History.'],
  fileOff: ['from the live site right away.', 'from the site on this computer right away.'],
  fileUsed: ['These pages still use the file. Visitors may see a missing picture or a broken link.', 'These pages still use the file. They may show a missing picture or a broken link.'],
  pageGone: ['Visitors who open', 'Anyone who opens'],
  moveNow: ['This goes live as soon as you press the button. It can be undone from History.', 'This is published as soon as you press the button. It can be undone from History.'],
  moved: ['Address changed. The old address now sends visitors to the new one.', 'Address changed. The old address now leads to the new one.'],
  oldAddress: ['The old address sends visitors to the new one, so saved links and Google results keep working.', 'The old address leads to the new one, so saved links and Google results keep working.'],
} as const satisfies Record<string, readonly [string, string]>;

/** The sentence for where this editor runs. */
export function words(key: keyof typeof WORDS): string {
  return WORDS[key][getState().boot?.local ? 1 : 0];
}
