/** What the publish window says on a developer's own computer, where a publish is a commit in the folder. */
import type { Boot } from '../api.ts';

/** Where the hosted link goes. It is a plain link: nothing is sent until somebody opens it. */
export const HOSTED = 'https://pagemancer.com/?from=local-publish#hosted';

let said = false;

/**
 * Whether this publish is the one that also mentions hosted Pagemancer: the first since the editor was opened, by the
 * owner, in a folder where setup has not been run. Never on a live site and never for somebody who was invited.
 */
export function firstTry(boot: Pick<Boot, 'local' | 'fresh' | 'user'>): boolean {
  if (said || !boot.local || !boot.fresh || boot.user?.role !== 'owner') return false;
  return (said = true);
}

export function LocalDone({ hosted }: { hosted: boolean }) {
  return (
    <div>
      <b>Saved as a Git commit in this folder. Push or deploy it the way you usually do to put it on your live site.</b>
      <div class="muted small">To let people edit the live site themselves, run <code>npx pagemancer setup</code></div>
      {hosted ? <div class="muted small">Or skip the setup: hosted Pagemancer is on the way. <a href={HOSTED} target="_blank" rel="noopener noreferrer">Get one email when it opens</a></div> : null}
    </div>
  );
}
