/** What the publish window says on a developer's own computer, where a publish is a commit in the folder. */
import { useState } from 'preact/hooks';
import { Btn, copyText } from '../ui.tsx';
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

function ChangeId({ commit }: { commit: string }) {
  const [message, setMessage] = useState('');
  async function copy() {
    setMessage('Copying…');
    try {
      if (await copyText(commit)) return setMessage('Copied');
    } catch { /* The ID can also be selected below. */ }
    setMessage('Select the change ID above to copy it.');
  }
  return (
    <details>
      <summary style="cursor:pointer;padding:10px 0">Does someone else manage your website?</summary>
      <p>Give them this change ID and ask them to publish the edit from your copy of the project. They’ll need access to the folder on this computer. Keep your password and setup code private.</p>
      <code style="display:block;overflow-wrap:anywhere;user-select:all;margin:8px 0">{commit}</code>
      <Btn size="sm" onClick={copy}>Copy change ID</Btn> <span class="small" role="status">{message}</span>
    </details>
  );
}

export function LocalDone({ hosted, commit }: { hosted: boolean; commit?: string }) {
  return (
    <div>
      <b>Saved as a Git commit in this folder. Your website hasn’t changed yet.</b>
      <p>If you’re practicing, you’re done. Choose History and undo to put the original back.</p>
      {commit && /^[a-f0-9]{40,64}$/i.test(commit) ? <ChangeId commit={commit} /> : null}
      <div class="muted small">If you publish the website yourself, push or deploy this commit.</div>
      <div class="muted small">To let people edit the live site themselves, run <code>npx pagemancer setup</code></div>
      {hosted ? <div class="muted small">Or skip the setup: hosted Pagemancer is on the way. <a href={HOSTED} target="_blank" rel="noopener noreferrer">Get one email when it opens</a></div> : null}
    </div>
  );
}
