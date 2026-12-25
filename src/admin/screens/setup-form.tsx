/** The form that makes the first account. */
import type { Ref } from 'preact';
import type { Ask, SetupLink } from '../setup-link.ts';
import { Btn, Field } from '../ui.tsx';

export interface SetupValues extends SetupLink {
  password: string;
}

/** One line above the fields: whose name goes on what gets published, or where the code came from. */
function Lead({ v, ask }: { v: SetupValues; ask: Ask[] }) {
  if (ask.includes('code')) return <>This is the first sign-in for this site. The setup code came from whoever installed the admin.</>;
  if (!ask.length) return <>You will publish as <b>{v.name}</b> ({v.email}), from your Git settings.</>;
  if (!ask.includes('name')) return <>Each publish is signed with your name, <b>{v.name}</b>, and your email, like a Git commit.</>;
  if (!ask.includes('email')) return <>Each publish is signed with your name and your email, <b>{v.email}</b>, like a Git commit.</>;
  return <>Each publish is signed with this name and email, like a Git commit.</>;
}

export function SetupForm({ v, ask, stays, busy, error, revealed, onValue, onChange, onSubmit }: {
  v: SetupValues;
  ask: Ask[];
  /** The account is kept on the computer this page is open on. */
  stays: boolean;
  busy: boolean;
  error: string;
  /** The field that Change brought in, to put the cursor there. */
  revealed?: { field: 'name' | 'email'; ref: Ref<HTMLInputElement> };
  onValue: (key: keyof SetupValues, value: string) => void;
  /** Show the name and email that came from Git, to change them. */
  onChange: () => void;
  onSubmit: () => void;
}) {
  const set = (k: keyof SetupValues) => (e: Event) => onValue(k, (e.currentTarget as HTMLInputElement).value);
  const code = ask.includes('code');
  const name = ask.includes('name');
  const email = ask.includes('email');
  const refOf = (field: 'name' | 'email') => (revealed?.field === field ? revealed.ref : undefined);
  return (
    <form
      class="card"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      <div class="row between setup-lead">
        <p class="muted small"><Lead v={v} ask={ask} /></p>
        {name && email ? null : <Btn size="sm" onClick={onChange}>Change</Btn>}
      </div>
      {code ? (
        <Field label="Setup code">
          <input class="input" required autofocus autocomplete="off" value={v.code} onInput={set('code')} />
        </Field>
      ) : null}
      {name ? (
        <Field label="Your name">
          <input class="input" required ref={refOf('name')} autofocus={!code} autocomplete="name" value={v.name} onInput={set('name')} />
        </Field>
      ) : null}
      {email ? (
        <Field label="Email">
          <input class="input" type="email" required ref={refOf('email')} autofocus={!code && !name} autocomplete="username" value={v.email} onInput={set('email')} />
        </Field>
      ) : (
        // Not shown. A password manager keeps the password under this address.
        <input type="email" autocomplete="username" value={v.email} readOnly class="hide" />
      )}
      <Field label="Password" hint="At least 10 characters.">
        <input class="input" type="password" required minLength={10} autofocus={!ask.length} autocomplete="new-password" value={v.password} onInput={set('password')} />
      </Field>
      {error ? <p class="error-text" role="alert">{error}</p> : null}
      <Btn kind="primary" type="submit" busy={busy} block>Create account</Btn>
      {stays && !code ? <p class="small muted">The account stays on this computer. Nothing is sent anywhere.</p> : null}
    </form>
  );
}
