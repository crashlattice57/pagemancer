/** Sign in, first-time setup, and the page an invite or reset link opens. */
import { useEffect, useRef, useState } from 'preact/hooks';
import { ApiError, get, keepToken, post, type Boot } from '../api.ts';
import { siteBase } from '../lib.ts';
import { asks, sameComputer, setupLink } from '../setup-link.ts';
import { BrowserFrame, Btn, Field, Icon, SiteIcon, ProductBadge, Thumb } from '../ui.tsx';
import { words } from '../wording.ts';
import { ResetHelp } from './reset-help.tsx';
import { SetupForm } from './setup-form.tsx';

/** The link printed when Pagemancer starts carries the setup code. Take it out of the address bar at once. */
const fromLink = setupLink(location.hash);
if (location.hash.startsWith('#/setup/')) history.replaceState(null, '', location.pathname + location.search);

export function AuthScreen({ boot, hash, onDone, keptWork }: { boot: Boot; hash: string; onDone: () => void; keptWork?: boolean }) {
  const linkToken = hash.startsWith('/welcome/') ? hash.slice(9) : '';
  const address = (siteBase(boot) || location.origin).replace(/^https?:\/\//, '').replace(/\/$/, '');
  const heading = linkToken ? 'Welcome' : boot.needsSetup ? 'Set up your site admin' : 'Sign in';
  const sub = linkToken ? `Choose a password to open the admin for ${boot.siteName}.` : boot.needsSetup ? `The first account owns ${boot.siteName}.` : `Change the words and pictures on ${boot.siteName}.`;
  return (
    <div class="auth split">
      <div class="pane">
        <header>
          <SiteIcon name={boot.siteName} logo={boot.brand.logo} />
          <b>{boot.siteName}</b>
        </header>
        <div class="box">
          <div>
            <h1>{heading}</h1>
            <p>{sub}</p>
          </div>
          {keptWork && !linkToken && !boot.needsSetup ? <div class="banner" role="status">You were signed out. Your unpublished changes are still saved in this browser. Sign in to carry on.</div> : null}
          {linkToken ? <Welcome token={linkToken} onDone={onDone} /> : boot.needsSetup ? <Setup onDone={onDone} local={!!boot.local} /> : <SignIn onDone={onDone} support={boot.brand.supportEmail} reset={boot.local && sameComputer(location.hostname) ? boot.reset : undefined} />}
        </div>
        <footer>
          <ProductBadge />
          {boot.brand.name ? (
            <span class="brandline">
              Website by{' '}
              {boot.brand.url ? (
                <a href={boot.brand.url} target="_blank" rel="noopener">{boot.brand.name}</a>
              ) : (
                boot.brand.name
              )}
            </span>
          ) : null}
        </footer>
      </div>
      <aside class="auth-show" aria-hidden="true">
        <BrowserFrame address={address}>
          <Thumb path="" url="/" fromSite />
        </BrowserFrame>
        <div class="points">
          <h2>Your website, in your hands</h2>
          <ul>
            <li><Icon name="check" size={17} />Click any word or picture on a page to change it.</li>
            <li><Icon name="check" size={17} />{words('untilPublish')}</li>
            <li><Icon name="check" size={17} />Every change is kept, so any of them can be undone.</li>
          </ul>
        </div>
      </aside>
    </div>
  );
}

function useForm() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function run(fn: () => Promise<{ token?: string }>, after: () => void) {
    setBusy(true);
    setError('');
    try {
      const r = await fn();
      keepToken(r.token);
      after();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  return { busy, error, run };
}

function SignIn({ onDone, support, reset }: { onDone: () => void; support: string; reset: Boot['reset'] }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const f = useForm();
  return (
    <form
      class="card"
      onSubmit={(e) => {
        e.preventDefault();
        f.run(() => post('login', { email, password }), onDone);
      }}
    >
      <Field label="Email">
        <input class="input" type="email" autocomplete="username" required autofocus value={email} onInput={(e) => setEmail(e.currentTarget.value)} />
      </Field>
      <Field label="Password">
        <input class="input" type="password" autocomplete="current-password" required value={password} onInput={(e) => setPassword(e.currentTarget.value)} />
      </Field>
      {f.error ? <p class="error-text" role="alert">{f.error}</p> : null}
      <Btn kind="primary" type="submit" busy={f.busy} block>Sign in</Btn>
      {reset ? (
        <ResetHelp reset={reset} typed={email} />
      ) : (
        <p class="small muted">
          Forgot your password? Ask the site owner for a new sign-in link{support ? <>, or write to <a href={`mailto:${support}`}>{support}</a></> : null}.
        </p>
      )}
    </form>
  );
}

function Setup({ onDone, local }: { onDone: () => void; local: boolean }) {
  const [v, setV] = useState({ code: '', name: '', email: '', password: '', ...fromLink });
  const [ask, setAsk] = useState(() => asks(fromLink));
  const [revealed, setRevealed] = useState<'name' | 'email' | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const f = useForm();
  useEffect(() => {
    if (revealed) field.current?.focus();
  }, [revealed]);
  return (
    <SetupForm
      v={v}
      ask={ask}
      stays={local && sameComputer(location.hostname)}
      busy={f.busy}
      error={f.error}
      revealed={revealed ? { field: revealed, ref: field } : undefined}
      onValue={(k, value) => setV((now) => ({ ...now, [k]: value }))}
      onChange={() => {
        setRevealed(ask.includes('name') ? 'email' : 'name');
        setAsk(['name', 'email']);
      }}
      onSubmit={() =>
        f.run(
          () =>
            post('setup', v).catch((e) => {
              // The code in the link is not the one this site has any more, so it has to be typed.
              if (e instanceof ApiError && e.status === 403) setAsk(asks(null));
              throw e;
            }),
          onDone,
        )
      }
    />
  );
}

function Welcome({ token, onDone }: { token: string; onDone: () => void }) {
  const [info, setInfo] = useState<{ email: string; name: string; isNew: boolean } | null>(null);
  const [gone, setGone] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const f = useForm();
  useEffect(() => {
    get<{ email: string; name: string; isNew: boolean }>(`link?token=${encodeURIComponent(token)}`)
      .then((i) => {
        setInfo(i);
        setName(i.name);
      })
      .catch((e) => setGone((e as Error).message));
  }, [token]);
  if (gone) {
    return (
      <div class="card">
        <h2>This link no longer works</h2>
        <p class="muted">{gone}</p>
        <Btn onClick={() => { location.hash = '/'; }}>Go to sign in</Btn>
      </div>
    );
  }
  if (!info) return <div class="card" style="align-items:center"><span class="spin" /></div>;
  return (
    <form
      class="card"
      onSubmit={(e) => {
        e.preventDefault();
        f.run(
          () => post('link', { token, password, name }),
          () => {
            location.hash = '/';
            onDone();
          },
        );
      }}
    >
      <div>
        <h2>{info.isNew ? 'Choose a password' : 'Choose a new password'}</h2>
        <p class="muted small" style="margin-top:4px">You will sign in as {info.email}.</p>
      </div>
      {info.isNew ? (
        <Field label="Your name">
          <input class="input" required autocomplete="name" value={name} onInput={(e) => setName(e.currentTarget.value)} />
        </Field>
      ) : null}
      <input type="email" autocomplete="username" value={info.email} readOnly class="hide" />
      <Field label="Password" hint="At least 10 characters.">
        <input class="input" type="password" required minLength={10} autofocus autocomplete="new-password" value={password} onInput={(e) => setPassword(e.currentTarget.value)} />
      </Field>
      {f.error ? <p class="error-text" role="alert">{f.error}</p> : null}
      <Btn kind="primary" type="submit" busy={f.busy} block>{info.isNew ? 'Finish and open the admin' : 'Save and sign in'}</Btn>
    </form>
  );
}
