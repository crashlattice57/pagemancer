import { useState } from 'preact/hooks';
import { keepToken, post } from '../api.ts';
import { say } from '../errors.ts';
import { siteBase } from '../lib.ts';
import { signOut } from '../session.ts';
import { getState, setState, toast, useStore } from '../store.ts';
import { Btn, Field, Icon, initials } from '../ui.tsx';

export function SettingsScreen() {
  const boot = useStore((s) => s.boot);
  const user = boot?.user;
  const [name, setName] = useState(user?.name || '');
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [saving, setSaving] = useState(false);
  const [changing, setChanging] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [nameError, setNameError] = useState('');
  const [passwordError, setPasswordError] = useState('');

  async function saveName() {
    const trimmed = name.trim();
    setSaving(true);
    setNameError('');
    try {
      await post('profile', { name: trimmed });
      const latest = getState().boot;
      if (latest?.user && latest.user.id === user?.id) {
        setState({ boot: { ...latest, user: { ...latest.user, name: trimmed } } });
        setName(trimmed);
        toast('Name saved.');
      }
    } catch (e) {
      setNameError(say(e));
    } finally {
      setSaving(false);
    }
  }

  async function changePassword() {
    setChanging(true);
    setPasswordError('');
    try {
      const { token } = await post<{ token?: string }>('password', { current, next });
      if (token) keepToken(token);
      setCurrent('');
      setNext('');
      toast('Password changed. Other devices were signed out.');
    } catch (e) {
      setPasswordError(say(e));
    } finally {
      setChanging(false);
    }
  }

  if (!boot || !user) return <div class="empty"><span class="spin" /></div>;
  const address = siteBase(boot) || location.origin;
  const permissions = [
    'Edit the words on a page',
    boot.editor.structure && 'Move, copy and remove sections',
    boot.editor.pages && 'Add pages',
    boot.editor.seo && 'Change Google and sharing settings',
    boot.editor.media && 'Upload, replace and delete files',
  ].filter(Boolean);

  return (
    <>
      <div class="page-head">
        <div><h1>Settings</h1><p>Manage your account and see what editors can change on this site.</p></div>
        <div class="row">
          <Btn icon="logout" busy={leaving} disabled={saving || changing} onClick={() => { setLeaving(true); void signOut(); }}>Sign out</Btn>
        </div>
      </div>
      <div class="grid two" style="grid-template-columns:repeat(auto-fit,minmax(min(100%,350px),1fr));overflow-wrap:anywhere">
        <div class="grid" style="min-width:0">
          <section class="card">
            <div class="card-head">
              <div class="row"><span class="avatar">{initials(user.name || user.email)}</span><h2>Your account</h2></div>
              <span class="pill blue">{user.role === 'owner' ? 'Owner' : 'Editor'}</span>
            </div>
            <form class="col" style="padding:18px;gap:14px" onSubmit={(e) => { e.preventDefault(); void saveName(); }}>
              <Field label="Name">
                <input class="input" aria-label="Name" required maxLength={80} autocomplete="name" disabled={saving} value={name} onInput={(e) => setName(e.currentTarget.value)} />
              </Field>
              <Field label="Email">
                <input class="input" aria-label="Email" type="email" readOnly autocomplete="username" value={user.email} style="background:var(--bg)" />
              </Field>
              {nameError ? <p class="error-text" role="alert">{nameError}</p> : null}
              <div><Btn type="submit" kind="primary" busy={saving} disabled={leaving || !name.trim() || name.trim() === user.name}>Save name</Btn></div>
            </form>
          </section>
          <section class="card">
            <div class="card-head"><h2>Password</h2></div>
            <form class="col" style="padding:18px;gap:14px" onSubmit={(e) => { e.preventDefault(); void changePassword(); }}>
              <input type="email" autocomplete="username" value={user.email} readOnly class="hide" />
              <Field label="Current password">
                <input class="input" aria-label="Current password" type="password" required autocomplete="current-password" disabled={changing} value={current} onInput={(e) => setCurrent(e.currentTarget.value)} />
              </Field>
              <Field label="New password" hint="At least 10 characters.">
                <input class="input" aria-label="New password" type="password" required minLength={10} autocomplete="new-password" disabled={changing} value={next} onInput={(e) => setNext(e.currentTarget.value)} />
              </Field>
              {passwordError ? <p class="error-text" role="alert">{passwordError}</p> : null}
              <div><Btn type="submit" busy={changing} disabled={leaving || !current || next.length < 10}>Change password</Btn></div>
            </form>
          </section>
        </div>
        <section class="card" style="min-width:0">
          <div class="card-head"><h2>This site</h2><Icon name="globe" /></div>
          <div class="list">
            <div class="item">
              <div class="grow">
                <b>{boot.siteName}</b>
                <a class="row" style="min-height:38px;color:var(--accent)" href={address} target="_blank" rel="noopener noreferrer">
                  {address}<Icon name="external" size={16} />
                </a>
              </div>
            </div>
            <div class="item">
              <div><h3>Where changes are kept</h3>
                <p class="small" style="margin-top:4px">{boot.storage === 'github' ? "Changes are saved to the site's GitHub project." : boot.storage === 'local' ? 'Changes are saved on the server that runs this site.' : `Changes are saved with ${boot.storage}.`}</p>
              </div>
            </div>
            <div class="item">
              <div class="col">
                <h3>What editors can do</h3>
                {permissions.map((permission) => (
                  <div class="row small" key={String(permission)}>
                    <span class="avatar" style="width:22px;height:22px;background:var(--accent-soft);color:var(--accent)"><Icon name="check" size={14} /></span>
                    {permission}
                  </div>
                ))}
              </div>
            </div>
            <div class="item between small muted"><span>Admin version</span><span class="num">{boot.version}</span></div>
          </div>
        </section>
      </div>
    </>
  );
}
