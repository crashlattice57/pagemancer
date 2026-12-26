/** Under the sign-in form on your own computer: how to choose a new password without anybody's help. */
import { useEffect, useState } from 'preact/hooks';
import type { Boot } from '../api.ts';
import { resetFor } from '../reset-command.ts';
import { usableEmail } from '../setup-link.ts';
import { toast } from '../store.ts';
import { Btn, copyText } from '../ui.tsx';

export function ResetHelpView({ reset, typed, copied, onCopy }: { reset: NonNullable<Boot['reset']>; typed: string; copied: boolean; onCopy: (command: string) => void }) {
  // The only account there is beats what was typed: the command works for no other email.
  const email = reset.email || (usableEmail(typed.trim()) ? typed.trim() : '');
  const command = resetFor(reset.command, email || 'you@example.com');
  return (
    <div class="reset-help small muted">
      <p>Forgot your password? Leave the editor running. Open a second terminal in your site folder and run:</p>
      <div class="cmd">
        <code>{command}</code>
        <Btn size="sm" icon={copied ? 'check' : 'copy'} onClick={() => onCopy(command)}>{copied ? 'Copied' : 'Copy'}</Btn>
      </div>
      <p>{email ? '' : 'Use the email you signed up with. '}Then open the link it prints to choose a new password.</p>
    </div>
  );
}

export function ResetHelp({ reset, typed }: { reset: NonNullable<Boot['reset']>; typed: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <ResetHelpView
      reset={reset}
      typed={typed}
      copied={copied}
      onCopy={async (command) => {
        if (await copyText(command)) setCopied(true);
        else toast('Select the command and copy it by hand.', 'error');
      }}
    />
  );
}
