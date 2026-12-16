import { useEffect, useState } from 'preact/hooks';
import { del, get, patch, post, type Me } from '../api.ts';
import { signOut } from '../session.ts';
import { say } from '../errors.ts';
import { toast, useStore } from '../store.ts';
import { Btn, Confirm, Field, MenuBtn, Modal, copyText, initials, timeAgo } from '../ui.tsx';

type SignInLink = { user: Me; link: string };
const displayName = (user: Me) => user.name || user.email;

function LinkResult({ result, onClose }: { result: SignInLink; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  async function copy() {
    setBusy(true);
    try {
      if (!await copyText(result.link)) throw new Error();
      setCopied(true);
    } catch {
      toast('Select the link and copy it by hand.', 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Sign-in link" onClose={onClose}>
      <p style="overflow-wrap:anywhere">Send this link to {displayName(result.user)}. It works once and for 3 days.</p>
      <input class="input" aria-label="Sign-in link" readOnly value={result.link} onFocus={(e) => e.currentTarget.select()} />
      <div class="row wrap">
        <Btn kind="primary" icon={copied ? 'check' : 'copy'} busy={busy} onClick={copy}>{copied ? 'Copied' : 'Copy link'}</Btn>
        <Btn onClick={onClose}>Done</Btn>
      </div>
    </Modal>
  );
}

function Invite({ onClose, onInvite }: { onClose: () => void; onInvite: (result: SignInLink) => void }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Me['role']>('editor');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function invite() {
    setBusy(true);
    setError('');
    try {
      onInvite(await post<SignInLink>('users', { name: name.trim(), email: email.trim(), role }));
    } catch (e) {
      setError(say(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Invite someone" dirty={busy || !!name.trim() || !!email.trim()} onClose={() => { if (!busy) onClose(); }}>
      <form class="col" style="gap:16px" onSubmit={(e) => { e.preventDefault(); void invite(); }}>
        <Field label="Name">
          <input class="input" aria-label="Name" required autofocus maxLength={80} value={name} onInput={(e) => setName(e.currentTarget.value)} />
        </Field>
        <Field label="Email">
          <input class="input" type="email" aria-label="Email" required value={email} onInput={(e) => setEmail(e.currentTarget.value)} />
        </Field>
        <div role="radiogroup" aria-label="Role" class="col">
          <div class="label">Role</div>
          <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(min(100%,190px),1fr));gap:10px">
            {(['editor', 'owner'] as const).map((r) => (
              <label key={r} class="card check" style={`padding:12px;${role === r ? 'border-color:var(--accent);background:var(--accent-soft)' : ''}`}>
                <input type="radio" name="role" value={r} checked={role === r} onChange={() => setRole(r)} />
                <span>
                  <b>{r === 'editor' ? 'Editor' : 'Owner'}</b>
                  <span class="small" style="display:block">{r === 'editor' ? 'Can change words, pictures and pages.' : 'Can also manage people, delete pages and add scripts or embeds.'}</span>
                </span>
              </label>
            ))}
          </div>
        </div>
        {error ? <p class="error-text" role="alert">{error}</p> : null}
        <Btn kind="primary" type="submit" busy={busy} disabled={!name.trim() || !email.trim()}>Create invitation link</Btn>
      </form>
    </Modal>
  );
}

export function PeopleScreen() {
  const me = useStore((s) => s.boot?.user);
  const [people, setPeople] = useState<Me[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [inviting, setInviting] = useState(false);
  const [result, setResult] = useState<SignInLink | null>(null);
  const [removing, setRemoving] = useState<Me | null>(null);
  const [demoting, setDemoting] = useState(false);
  const [promoting, setPromoting] = useState<Me | null>(null);
  const [busy, setBusy] = useState('');

  async function load() {
    setLoading(true);
    try {
      const { users } = await get<{ users: Me[] }>('users');
      setPeople(users);
      setFailed(false);
    } catch (e) {
      setFailed(true);
      toast((e as Error).message, 'error');
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { void load(); }, []);

  async function update(person: Me, action: 'link' | 'role' | 'remove') {
    setBusy(person.id);
    const path = `users/${encodeURIComponent(person.id)}`;
    try {
      if (action === 'link') {
        const { link } = await post<{ link: string }>(path + '/link');
        setResult({ user: person, link });
      } else if (action === 'role') {
        const role = person.role === 'owner' ? 'editor' : 'owner';
        await patch(path, { role });
        if (person.id === me?.id) {
          await signOut();
          toast('Your role changed. Please sign in again.');
        } else {
          setPeople((prev) => prev.map((u) => u.id === person.id ? { ...u, role } : u));
          toast(`${displayName(person)} is now an ${role}.`);
        }
      } else {
        await del(path);
        setPeople((prev) => prev.filter((u) => u.id !== person.id));
        toast('Access removed.');
      }
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy('');
    }
  }

  const invite = <Btn kind="primary" icon="plus" disabled={loading || !!busy} onClick={() => setInviting(true)}>Invite someone</Btn>;
  return (
    <>
      <div class="page-head">
        <div><h1>People</h1><p>Who can sign in and change this site.</p></div>
        <div class="row">{invite}</div>
      </div>
      {loading ? <div class="empty"><span class="spin" /></div> : failed ? (
        <div class="card empty">
          <h2>Couldn’t load the list</h2><p>Check your connection and try again.</p><Btn onClick={load}>Try again</Btn>
        </div>
      ) : people.length ? (
        <div class="card">
          <div class="card-head row wrap">
            <h2>Site access</h2>
            <span class="small muted">{people.filter((p) => p.pending).length} waiting to accept</span>
          </div>
          <div class="list">
            {people.map((u) => (
              <div class="item" key={u.id}>
                <div class="avatar">{initials(displayName(u))}</div>
                <div class="row wrap grow between" style="gap:6px;overflow-wrap:anywhere">
                  <div class="grow" style="flex-basis:190px">
                    <div class="row wrap" style="gap:6px">
                      <b>{displayName(u)}{u.id === me?.id && ' (you)'}</b>
                      <span class={u.role === 'owner' ? 'pill blue' : 'pill'}>{u.role === 'owner' ? 'Owner' : 'Editor'}</span>
                    </div>
                    {u.name && <div class="small muted">{u.email}</div>}
                  </div>
                  {u.pending ? <span class="pill warn">Has not accepted yet</span> : <span class="small muted">Signed in {timeAgo(u.lastLoginAt)}</span>}
                </div>
                {busy ? <Btn busy={busy === u.id} disabled icon="more" label="Manage access" /> :
                  <MenuBtn size="" label={`Manage access for ${displayName(u)}`} items={[
                    { label: u.role === 'owner' ? 'Make editor' : 'Make owner', icon: 'people', run: () => u.id === me?.id ? setDemoting(true) : u.role === 'owner' ? update(u, 'role') : setPromoting(u) },
                    { label: 'New sign-in link', icon: 'link', run: () => update(u, 'link') },
                    ...(u.id === me?.id ? [] : [{ label: 'Remove', icon: 'trash', danger: true, run: () => setRemoving(u) }]),
                  ]} />}
              </div>
            ))}
          </div>
        </div>
      ) : <div class="card empty"><h2>No one here yet</h2><p>Invite someone to help with your site.</p>{invite}</div>}
      {inviting && <Invite onClose={() => setInviting(false)} onInvite={(r) => {
        setInviting(false);
        setResult(r);
        setPeople((prev) => [...prev, r.user]);
        if (failed) void load();
      }} />}
      {result && <LinkResult result={result} onClose={() => setResult(null)} />}
      {removing && <Confirm title="Remove access?" danger yes="Remove" onClose={() => setRemoving(null)} onYes={() => update(removing, 'remove')}
        body={<p style="overflow-wrap:anywhere">{displayName(removing)} will lose access to this site. Their published changes will stay on the site.</p>} />}
      {promoting && <Confirm title={`Make ${displayName(promoting)} an owner?`} yes="Make owner" onClose={() => setPromoting(null)} onYes={() => update(promoting, 'role')}
        body={<p style="overflow-wrap:anywhere">Owners can add and remove people and delete pages.</p>} />}
      {demoting && me && <Confirm title="Switch to editor?" yes="Make editor" onClose={() => setDemoting(false)} onYes={() => update(me, 'role')}
        body="You’ll need to sign in again. Only another owner can give you owner access back." />}
    </>
  );
}
