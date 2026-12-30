const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
/* The four steps */
const tabs = $$('[role=tab]');
const pick = (t, focus) => { for (const x of tabs) { const on = x === t; x.setAttribute('aria-selected', on); x.tabIndex = on ? 0 : -1; $('#' + x.getAttribute('aria-controls')).hidden = !on; } if (focus) t.focus(); };
tabs.forEach((t, i) => { t.onclick = () => pick(t); t.onkeydown = e => { const d = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key]; if (d) { e.preventDefault(); pick(tabs[(i + d + tabs.length) % tabs.length], true); } }; });

/* The short video loads when someone presses play */
$('#play').onclick = e => {
  e.preventDefault();
  const v = Object.assign(document.createElement('video'), { src: e.currentTarget.href, poster: $('img', e.currentTarget).src, controls: true, playsInline: true });
  v.setAttribute('aria-label', 'A client changes one word'); v.innerHTML = '<track kind="captions" srclang="en" label="English" src="/static/video/one-word.vtt">';
  e.currentTarget.replaceWith(v); v.focus({ preventScroll: true }); v.play().catch(() => {});
  try { window.umami?.track('video-play', { from: '/#how' }); } catch {}
};

/* Copy the install command. If the browser won't copy it, the command is left selected so it can be copied by hand. */
$$('[data-copy]').forEach(b => {
  const box = b.parentElement, cmd = $('[data-command]', box), label = $('span', b), told = $('[role=status]', box);
  let timer;
  b.onclick = async () => {
    let ok = true;
    try { await navigator.clipboard.writeText(cmd.textContent.trim()); } catch {
      const r = document.createRange(); r.selectNodeContents(cmd); const s = getSelection(); s.removeAllRanges(); s.addRange(r);
      ok = document.execCommand('copy');
    }
    label.textContent = ok ? 'Copied' : 'Selected'; told.textContent = ok ? 'Copied' : 'The command is selected. Copy it from here.';
    clearTimeout(timer); timer = setTimeout(() => { label.textContent = 'Copy'; told.textContent = ''; }, 2000);
    if (ok) count('install-copy', b);
  };
});

/* Edit this page. The changes live in this tab. Umami counts the first edit and each publish, never the words. */
const bar = $('#bar'), dlg = $('#review'), pics = $('#pictures'), rows = $('#rows'), say = $('#say');
const els = $$('[data-e],[data-pic]');
const isPic = el => el.hasAttribute('data-pic');
const read = el => isPic(el) ? el.getAttribute('src') : el.textContent.replace(/\s+/g, ' ').trim();
const write = (el, v) => isPic(el) ? el.setAttribute('src', v) : (el.textContent = v);
const live = new Map(els.map(el => [el, read(el)]));
let history = [], on = false, target = null;
const changed = () => els.filter(el => read(el) !== live.get(el));
const count = (name, el) => { const s = el.closest('section'); try { window.umami?.track(name, { from: '/#' + (s.id || s.classList[0]) }); } catch {} };
let edited = false;
const line = (el, v) => isPic(el) ? `<img src="${v}">` : `<${el.tagName.toLowerCase()}>${v}</${el.tagName.toLowerCase()}>`;

function refresh(msg) {
  const n = changed().length;
  $('#publish').disabled = !n; $('#publish').textContent = n ? `Publish (${n})` : 'Publish';
  $('#undo').disabled = !history.length;
  say.textContent = msg || (n ? (n === 1 ? '1 change to review' : `${n} changes to review`) : 'Click any outlined text or picture');
}
function toggle(v) {
  on = v; document.body.classList.toggle('editing', on); bar.hidden = !on;
  for (const el of els) {
    if (isPic(el)) { on ? (el.tabIndex = 0, el.setAttribute('role', 'button')) : (el.removeAttribute('tabindex'), el.removeAttribute('role')); continue; }
    if (on) { el.classList.add('rr-mask'); el.contentEditable = 'plaintext-only'; if (el.contentEditable !== 'plaintext-only') el.contentEditable = 'true'; el.spellcheck = false; }
    else el.removeAttribute('contenteditable');
  }
  $$('[data-edit-toggle] span').forEach(s => s.textContent = on ? 'Stop editing' : 'Try it on this page');
  refresh();
}
const start = from => {
  if (!on) count('demo-start', from);
  toggle(true);
  const el = $('[data-e]', from.closest('section')); el.focus({ preventScroll: true });
  const r = document.createRange(); r.selectNodeContents(el); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r);
};
$$('[data-edit-toggle]').forEach(b => b.onclick = () => on ? toggle(false) : start(b));
$('#demo').onclick = e => start(e.currentTarget);

/* The editor window in the first screen. It opens on the finished edit, plays it twice, then rests on the result. */
if (!matchMedia('(prefers-reduced-motion: reduce)').matches) (async () => {
  const text = $('#d-text'), state = $('#d-state'), pub = $('#d-pub'), git = $('#d-git'), wait = ms => new Promise(r => setTimeout(r, ms));
  const keep = 'Geysers, granite and ', was = 'sandstone', now = 'red rock';
  for (let i = 0; i < 2; i++) {
    await wait(i ? 5000 : 2600);
    git.classList.add('wait'); state.className = ''; state.textContent = 'Editing'; text.textContent = keep + was; text.classList.add('typing'); await wait(800);
    for (let n = was.length; n >= 0; n--) { text.textContent = keep + was.slice(0, n); await wait(45); }
    for (let n = 1; n <= now.length; n++) { text.textContent = keep + now.slice(0, n); await wait(85); }
    await wait(450); text.classList.remove('typing'); pub.classList.add('press'); await wait(220); pub.classList.remove('press');
    state.className = 'live'; state.textContent = 'Published'; git.classList.remove('wait');
  }
})();
document.addEventListener('input', e => {
  if (!on || !e.target.matches?.('[data-e]')) return;
  refresh();
  if (!edited) { edited = true; count('demo-edit', e.target); }
});
document.addEventListener('focusout', e => { const el = e.target; if (on && el.matches?.('[data-e]') && !read(el)) { write(el, live.get(el)); refresh('Text can’t be empty, so the old words are back'); } });
document.addEventListener('keydown', e => {
  if (!on) return;
  if (e.target.matches?.('[data-e]') && (e.key === 'Enter' || e.key === 'Escape')) { e.preventDefault(); e.target.blur(); }
  if (e.target.matches?.('[data-pic]') && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); open(e.target); }
});
const open = el => { target = el; pics.showModal(); };
$$('[data-pic]').forEach(el => el.addEventListener('click', () => on && open(el)));
$$('#pictures [data-src]').forEach(b => b.onclick = () => { write(target, b.dataset.src); pics.close(); refresh(); });
$$('dialog .close').forEach(b => b.onclick = () => b.closest('dialog').close());
$('#done').onclick = () => toggle(false);

function review() {
  rows.replaceChildren(...changed().map(el => {
    const row = document.createElement('div'); row.className = 'row';
    const top = document.createElement('small'); top.append('home.html'); const x = document.createElement('button'); x.type = 'button'; x.textContent = 'Discard';
    x.onclick = () => { write(el, live.get(el)); row.remove(); refresh(); if (!changed().length) dlg.close(); }; top.append(x);
    const a = document.createElement('del'), b = document.createElement('ins'); a.textContent = line(el, live.get(el)); b.textContent = line(el, read(el));
    row.append(top, a, b); return row;
  }));
}
$('#publish').onclick = () => { review(); dlg.showModal(); };
$('#confirm').onclick = () => {
  const set = changed().map(el => { const was = live.get(el); live.set(el, read(el)); return [el, was]; });
  if (set.length) { history.push(set); count('demo-publish', set[0][0]); } dlg.close(); refresh('Published, in this tab only');
};
$('#undo').onclick = () => { const set = history.pop(); for (const [el, was] of set) { write(el, was); live.set(el, was); } set[0][0].scrollIntoView({ block: 'center' }); refresh('Last publish undone'); count('demo-undo', set[0][0]); };

// A voluntary report is distinct from editing the demo. Never infer an install from a visit.
const outcomes = {
  stuck: 'Check that you have Git and Node.js 20 or newer. Run the command in the folder with your site’s files.',
  opened: 'Choose Edit the home page and click a heading. Press Publish to review the change.',
  saved: 'The change is on your computer. Push or deploy the commit to update the live page.',
  live: 'To give a client access, open People and choose Invite someone.',
  handoff: 'You can see who changed the page and undo an edit in History.',
};
let answered = false;
for (const button of $$('[data-trial]')) button.onclick = () => {
  const outcome = button.dataset.trial;
  if (answered || !Object.hasOwn(outcomes, outcome)) return;
  answered = true;
  for (const b of $$('[data-trial]')) b.disabled = true;
  button.classList.add('chosen');
  $('#trial-result').textContent = outcomes[outcome];
  $('#trial-guide').hidden = !['stuck', 'saved'].includes(outcome);
  count('own-site-' + outcome, button);
};
