/** What the publish window says on a developer's own computer, where a publish is a commit in the folder. */
import { useState } from 'preact/hooks';
import { Btn, copyText } from '../ui.tsx';
import type { About } from '../../server/types.ts';
import type { Boot } from '../api.ts';

/** Where the hosted link goes. It is a plain link: nothing is sent until somebody opens it. */
export const HOSTED = 'https://pagemancer.com/?from=local-publish#hosted';

const ISSUES = 'https://github.com/crashlattice57/pagemancer/issues/new';

/** A note on GitHub with everything but the person's own words filled in. Opening it posts nothing: the person reads it there first. */
export function workedLink({ version, framework, system, node }: About): string {
  const body = `**What did you change?**\n\n\n**Anything that was hard?**\n\n\n---\nPagemancer ${version}\nSite: ${framework}\nComputer: ${system}\nNode.js: ${node}\n`;
  return `${ISSUES}?title=${encodeURIComponent(`It worked: ${framework} on ${system}`)}&body=${encodeURIComponent(body)}`;
}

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

export function LocalDone({ hosted, commit, about }: { hosted: boolean; commit?: string; about?: About }) {
  return (
    <div>
      <b>Saved as a Git commit in this folder. Your website hasn’t changed yet.</b>
      <p>If you’re practicing, you’re done. Choose History and undo to put the original back.</p>
      {commit && /^[a-f0-9]{40,64}$/i.test(commit) ? <ChangeId commit={commit} /> : null}
      <div class="muted small">If you publish the website yourself, push or deploy this commit.</div>
      <div class="muted small">To let people edit the live site themselves, run <code>npx pagemancer setup</code></div>
      {hosted ? <div class="muted small">Or skip the setup: hosted Pagemancer is on the way. <a href={HOSTED} target="_blank" rel="noopener noreferrer">Get one email when it opens</a></div> : null}
      {hosted && about ? <div class="muted small" style="margin-top:12px"><a href={workedLink(about)} target="_blank" rel="noopener noreferrer" style="color:inherit">Tell us it worked</a>. A short note opens on GitHub, and you read it before you post it.</div> : null}
    </div>
  );
}
