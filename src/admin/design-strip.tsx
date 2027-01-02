/**
 * The design dials: a dark strip along the bottom of the editor, under the page, so the page stays
 * in view while a value is dragged. One row of dials for each tab, and the control of the dial that
 * was picked beside it, or in its place on a narrow screen.
 */
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { DesignSession, PageDial } from './design-session.ts';
import { TABS, colorDial, rangeFor, type ColorDial, type DialTab } from './dials.ts';
import { onIphone } from './iphone.ts';
import { slideFromAnywhere } from './slide.ts';
import { Btn, Icon } from './ui.tsx';

const GUIDE = 'https://pagemancer.com/docs/for-coding-agents/';

/** The three sliders of a color, by what each one does. */
const COLOR_LINES = ['Color', 'Strength', 'Light'];

type Three = [number, number, number];

/** What the sliders of a color are set to, kept while they are dragged so a color with no strength keeps its place on the wheel. */
interface Held {
  id: string;
  value: string;
  at: Three;
}

function tracks(dial: ColorDial, at: Three): string[] {
  const vivid: Three = [0, dial.max[1] * (dial.max[1] > 1 ? 0.9 : 0.4), dial.max[2] * (dial.max[1] > 1 ? 0.5 : 0.68)];
  const wheel = [0, 60, 120, 180, 240, 300, 360].map((h) => dial.show([h, vivid[1], vivid[2]])).join(', ');
  return [
    `linear-gradient(to right, ${wheel})`,
    `linear-gradient(to right, ${dial.show([at[0], 0, at[2]])}, ${dial.show([at[0], dial.max[1], at[2]])})`,
    `linear-gradient(to right, ${dial.show([at[0], at[1], 0])}, ${dial.show([at[0], at[1], dial.max[2] / 2])}, ${dial.show([at[0], at[1], dial.max[2]])})`,
  ];
}

export function DesignStrip({ session, holding, onClose }: { session: DesignSession; holding: boolean; onClose: () => void }) {
  const [, setTick] = useState(0);
  useEffect(() => session.subscribe(() => setTick((n) => n + 1)), [session]);
  const named = session.named;
  const [tab, setTab] = useState<DialTab | null>(null);
  const [openId, setOpenId] = useState('');
  const [typed, setTyped] = useState<{ id: string; text: string; error: string } | null>(null);
  const held = useRef<Held | null>(null);
  const row = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLElement>(null);
  useEffect(() => (strip.current && onIphone() ? slideFromAnywhere(strip.current) : undefined), []);
  const [more, setMore] = useState({ left: false, right: false });

  const dials = session.dials;
  const tabs = TABS.filter((t) => dials.some((d) => d.tab === t.id));
  const current = tabs.find((t) => t.id === tab) ?? tabs[0];
  const shown = current ? dials.filter((d) => d.tab === current.id) : [];
  const open = shown.find((d) => d.id === openId) ?? null;
  const tapped = session.tapped;
  const hits = new Set(tapped?.ids ?? []);
  const anyChanged = dials.some((d) => session.changed(d.variable));
  const before = session.showing === 'before';

  // A tap on the page brings the strip to the dials that change what was tapped.
  const tapTurn = tapped?.turn ?? 0;
  useEffect(() => {
    if (!tapped) return;
    setOpenId('');
    if (tapped.tab) setTab(tapped.tab);
  }, [tapTurn]);
  useLayoutEffect(() => {
    if (tapped?.ids.length) row.current?.querySelector('.dz-dial.hit')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [tapTurn, current?.id]);

  // The arrows at the ends of the row are there only while there is more that way.
  const measure = () => {
    const el = row.current;
    if (!el) return;
    const next = { left: el.scrollLeft > 2, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 2 };
    setMore((was) => (was.left === next.left && was.right === next.right ? was : next));
  };
  useLayoutEffect(measure);
  useEffect(() => {
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);
  const slide = (by: number) => {
    const el = row.current;
    if (!el) return;
    const to = el.scrollLeft + by * Math.max(120, el.clientWidth * 0.7);
    // Where the page is asked to keep still, the row jumps instead of gliding.
    if (typeof el.scrollTo === 'function') el.scrollTo({ left: to, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    else el.scrollLeft = to;
  };

  const [moved, setMoved] = useState('');
  const pick = (d: PageDial) => {
    setTyped(null);
    setOpenId(d.id === openId ? '' : d.id);
    // Nothing this dial changes is in view: the page goes to the first thing it does change.
    setMoved(d.id !== openId && session.reveal(d.variable) ? d.id : '');
  };

  /** The small picture of a dial's value in the row. */
  const face = (d: PageDial) => {
    const value = session.valueOf(d.variable);
    if (d.control === 'color') {
      const dial = colorDial(d.variable.value, d.variable.parts, named);
      const at = dial?.take(value) ?? dial?.at;
      return <i class="dz-sw" style={`background:${dial && at ? dial.show(at) : 'transparent'}`} />;
    }
    if (d.control === 'choice') {
      const choice = d.choices?.find((c) => c.value === value);
      return d.variable.kind === 'font' ? <i class="dz-val font" style={`font-family:${value.replace(/[;{}<>]/g, '')}`}>Aa</i> : <i class="dz-val">{choice?.label ?? 'Own'}</i>;
    }
    return <i class="dz-val">{value}</i>;
  };

  let body;
  if (session.state === 'reading' || (session.state === 'ready' && session.variables.length > 0 && !session.pageRead)) {
    body = (
      <div class="dz-note" role="status">
        <span class="spin" />
        {session.state === 'reading' ? 'Reading the site\'s design' : 'Looking at this page'}
      </div>
    );
  } else if (session.state === 'failed') {
    body = (
      <div class="dz-note">
        <div>
          <b>The site's design could not be read.</b>
          <p>Check your connection, then try again.</p>
        </div>
        <Btn size="sm" onClick={() => void session.load()}>Try again</Btn>
      </div>
    );
  } else if (!session.variables.length) {
    body = (
      <div class="dz-note">
        <div>
          <b>This site has nothing to adjust here yet.</b>
          <p>Its colors, fonts and sizes are written into its styles one by one. Ask the site's developer to name each of them once, in one place. They will then show up here.</p>
        </div>
        <div class="dz-acts">
          <a class="btn sm" href={GUIDE} target="_blank" rel="noreferrer">Guide for the developer</a>
          <a class="btn sm" href="#/requests">Ask for a change</a>
        </div>
      </div>
    );
  } else if (!dials.length) {
    body = (
      <div class="dz-note">
        <div>
          <b>Nothing on this page can be adjusted.</b>
          <p>This page does not show any of the site's adjustable colors, fonts or sizes. Open another page to find them.</p>
        </div>
      </div>
    );
  }

  const say = before
    ? 'Showing the page as it is published'
    : tapped
      ? tapped.ids.length
        ? `${tapped.label}: ${tapped.ids.length === 1 ? '1 dial changes it' : `${tapped.ids.length} dials change it`}`
        : `${tapped.label}: none of the dials change it`
      : current?.id === 'motion' && holding
        ? 'Hold still is on, so the page will not move until you switch it off'
        : open && moved === open.id
          ? `Moved the page to where ${open.name} shows`
          : 'Tap anything on the page to see its dials';

  return (
    <section ref={strip} class={`dz ${open ? 'open' : ''} ${body ? 'plain' : ''}`} aria-label="Design">
      {body ? <b class="dz-title">Design</b> : (
        <div class="dz-tabs" role="tablist" aria-label="Kinds of dials">
          {tabs.map((t) => (
            <button key={t.id} type="button" role="tab" aria-selected={t.id === current?.id} class={t.id === current?.id ? 'on' : ''} onClick={() => { setTab(t.id); setOpenId(''); setTyped(null); setMoved(''); }}>
              {t.label}
              {dials.some((d) => d.tab === t.id && hits.has(d.id)) ? <i class="dz-dot" aria-label="changes what you tapped" /> : null}
            </button>
          ))}
        </div>
      )}
      <span class="dz-say" role="status">{body ? '' : say}</span>
      {anyChanged ? (
        <button
          type="button"
          class={`dz-before ${before ? 'on' : ''}`}
          aria-pressed={before}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture?.(e.pointerId);
            session.before(true);
          }}
          onPointerUp={() => session.before(false)}
          onPointerCancel={() => session.before(false)}
          onKeyDown={(e) => {
            if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) session.before(true);
            if (e.key === ' ' || e.key === 'Enter') e.preventDefault();
          }}
          onKeyUp={(e) => {
            if (e.key === ' ' || e.key === 'Enter') session.before(false);
          }}
          onBlur={() => session.before(false)}
          onContextMenu={(e) => e.preventDefault()}
        >
          <Icon name="eye" size={16} />
          Hold to see before
        </button>
      ) : null}
      <Btn class="dz-close" icon="x" label="Close the design dials" onClick={onClose} />

      {body ? <div class="dz-mid">{body}</div> : (
        <div class="dz-mid">
          <div class="dz-rowwrap">
            {more.left ? <button type="button" class="dz-arrow" aria-label="Earlier dials" onClick={() => slide(-1)}><Icon name="back" size={16} /></button> : null}
            <div class="dz-row" ref={row} onScroll={measure} role="tabpanel" aria-label={current?.label}>
              {shown.map((d) => (
                <button key={d.id} type="button" class={`dz-dial ${d.id === openId ? 'on' : ''} ${hits.has(d.id) ? 'hit' : ''}`} aria-pressed={d.id === openId} onClick={() => pick(d)}>
                  {face(d)}
                  <span>{d.name}</span>
                  {session.changed(d.variable) ? <i class="dz-mark" aria-label="changed, not published" /> : null}
                </button>
              ))}
              {current?.id === 'motion' && session.canReplay && !holding ? (
                <button type="button" class="dz-dial" onClick={() => session.replay()}>
                  <i class="dz-val"><Icon name="redo" size={16} /></i>
                  <span>Play again</span>
                </button>
              ) : null}
            </div>
            {more.right ? <button type="button" class="dz-arrow next" aria-label="More dials" onClick={() => slide(1)}><Icon name="back" size={16} /></button> : null}
          </div>
          {open ? <Control key={open.id} dial={open} session={session} held={held} typed={typed} setTyped={setTyped} back={() => setOpenId('')} /> : (
            <p class="dz-pick">Pick a dial to change it.</p>
          )}
        </div>
      )}
    </section>
  );
}

function Control({ dial, session, held, typed, setTyped, back }: {
  dial: PageDial;
  session: DesignSession;
  held: { current: Held | null };
  typed: { id: string; text: string; error: string } | null;
  setTyped: (t: { id: string; text: string; error: string } | null) => void;
  back: () => void;
}) {
  const v = dial.variable;
  const named = session.named;
  const value = session.valueOf(v);
  const changed = session.changed(v);
  const head = (more?: ComponentChildren) => (
    <div class="dz-head">
      <button type="button" class="dz-back" aria-label="Back to the dials" onClick={back}><Icon name="back" size={16} /></button>
      <b>{dial.name}</b>
      {more}
      {changed ? <button type="button" class="dz-reset" onClick={() => { setTyped(null); held.current = null; session.reset(v); }}>Reset</button> : null}
    </div>
  );

  if (dial.control === 'color') {
    const color = colorDial(v.value, v.parts, named);
    if (!color) return null;
    const at: Three = held.current?.id === dial.id && held.current.value === value ? held.current.at : color.take(value) ?? color.at;
    const lines = tracks(color, at);
    const move = (i: number, n: number, done: boolean) => {
      const next: Three = [at[0], at[1], at[2]];
      next[i] = n;
      const written = color.write(next);
      held.current = { id: dial.id, value: written, at: next };
      setTyped(null);
      session.change(v, written, done);
    };
    const mine = typed?.id === dial.id ? typed : null;
    const type = (text: string, done: boolean) => {
      const next = color.take(text);
      if (!next) {
        // Nothing is said while a color is half typed. Leaving the box with one that cannot be used says why.
        setTyped({ id: dial.id, text, error: done && text.trim() ? `That is not a color that can be used here. Try one like ${color.write(color.at)}.` : '' });
        return;
      }
      const written = color.write(next);
      held.current = { id: dial.id, value: written, at: next };
      setTyped(done ? null : { id: dial.id, text, error: '' });
      session.change(v, written, done);
    };
    return (
      <div class="dz-ctl">
        {head(
          <>
            <i class="dz-sw sm" style={`background:${color.show(at)}`} />
            <input
              class="dz-typed"
              aria-label={`${dial.name}, typed`}
              spellcheck={false}
              autocapitalize="off"
              autocomplete="off"
              value={mine ? mine.text : value}
              onInput={(e) => type(e.currentTarget.value, false)}
              onBlur={(e) => mine && type(e.currentTarget.value, true)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') type(e.currentTarget.value, true);
              }}
            />
          </>,
        )}
        {COLOR_LINES.map((label, i) => (
          <label key={label} class="dz-line">
            <span>{label}</span>
            <input
              type="range"
              min={0}
              max={color.max[i]}
              step={color.step[i]}
              value={at[i]}
              style={`--track:${lines[i]}`}
              onInput={(e) => move(i, Number(e.currentTarget.value), false)}
              onChange={(e) => move(i, Number(e.currentTarget.value), true)}
            />
          </label>
        ))}
        {mine?.error ? <p class="dz-error" role="alert">{mine.error}</p> : null}
      </div>
    );
  }

  if (dial.control === 'range') {
    const range = rangeFor(v);
    if (!range) return null;
    const at = range.read(value);
    const fill = ((at - range.min) / (range.max - range.min)) * 100;
    return (
      <div class="dz-ctl">
        {head(<span class="dz-num">{value}</span>)}
        <label class="dz-line">
          <span class="dz-hide">{dial.name}</span>
          <input
            type="range"
            min={range.min}
            max={range.max}
            step={range.step}
            value={at}
            aria-valuetext={value}
            style={`--track:linear-gradient(to right, #fff ${fill}%, rgba(255,255,255,.2) ${fill}%)`}
            onInput={(e) => session.change(v, range.write(Number(e.currentTarget.value)), false)}
            onChange={(e) => session.change(v, range.write(Number(e.currentTarget.value)), true)}
          />
        </label>
      </div>
    );
  }

  return (
    <div class="dz-ctl">
      {head()}
      <div class="dz-choices" role="group" aria-label={dial.name}>
        {(dial.choices ?? []).map((c) => (
          <button
            key={c.value}
            type="button"
            class={c.value === value ? 'on' : ''}
            aria-pressed={c.value === value}
            style={v.kind === 'font' ? `font-family:${c.value.replace(/[;{}<>]/g, '')}` : undefined}
            onClick={() => session.change(v, c.value, true)}
          >
            {c.label}
          </button>
        ))}
      </div>
    </div>
  );
}
