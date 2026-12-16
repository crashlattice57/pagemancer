import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { TargetedPointerEvent } from 'preact';
import type { BoundComponent } from '../engine/components.ts';
import type { SourceEntry } from '../engine/live-types.ts';
import { dropSlot, edgeScroll, moveSection } from '../engine/section-order.ts';
import { editedText } from './live-store.ts';
import { Btn } from './ui.tsx';

type Props = {
  frame: HTMLIFrameElement;
  layouts: BoundComponent[];
  change(entry: SourceEntry, order: string): void;
  close(): void;
};

export function Arrange({ layouts, ...props }: Props) {
  const [which, setWhich] = useState('');
  const layout = layouts.find(item => item.id === which) ?? layouts[0];
  if (!layout) return null;
  return <SectionList {...props} key={layout.id} layout={layout}>
    {layouts.length > 1 && <select class="input" aria-label="Section group" value={layout.id} onChange={e => setWhich(e.currentTarget.value)}>
      {layouts.map(item => <option value={item.id} key={item.id}>{item.label}</option>)}
    </select>}
  </SectionList>;
}

type Row = { id: string; top: number; height: number };
type Drag = {
  id: string; pointer: number; x: number; y: number; startX: number; startY: number; moved: boolean;
  /** List rows measured from the top of the list, and the time of the last painted frame. */
  rows: Row[]; time: number;
};

const SMALLEST_PAGE = 220;

/** Shrink the page inside the editor so every section is in reach without scrolling. The layout does not change. */
function zoomOut(frame: HTMLIFrameElement) {
  const win = frame.contentWindow!;
  const doc = frame.contentDocument!;
  const start = win.scrollY;
  const style = doc.createElement('style');
  style.setAttribute('data-sa-ui', '');
  doc.head.append(style);
  return {
    fit() {
      const body = doc.body;
      // Neither value changes when the body is scaled.
      const height = Math.max(body.offsetHeight, body.scrollHeight);
      const scale = Math.min(1, Math.max((win.innerHeight - 8) / height, SMALLEST_PAGE / win.innerWidth));
      const css = scale > 0.9 ? '' : `:root{height:${Math.ceil(height * scale)}px!important;min-height:0!important;scroll-behavior:auto!important}
:root>body{height:auto!important;transform:scale(${scale.toFixed(4)})!important;transform-origin:50% 0!important;transition:none!important}`;
      if (style.textContent !== css) style.textContent = css;
    },
    /** Return to the section that moved, or to the place the owner was looking at. */
    restore(moved?: HTMLElement) {
      style.remove();
      if (frame.contentDocument !== doc) return;
      const top = moved?.isConnected ? moved.getBoundingClientRect().top + win.scrollY - 24 : start;
      win.scrollTo({ top, behavior: 'instant' });
    },
  };
}

function SectionList({ frame, layout, change, close, children }: Omit<Props, 'layouts'> & {
  layout: BoundComponent; children: import('preact').ComponentChildren;
}) {
  const { entry, field } = layout.controls[0];
  const order = (editedText(entry) ?? entry.text).split(',');
  const labels = new Map(field.options!.map(option => [option.value, option.label]));
  const [notice, announce] = useState('');
  const layer = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const marker = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const raf = useRef(0);
  const last = useRef('');
  const zoom = useRef<ReturnType<typeof zoomOut> | null>(null);
  /** Section positions in the page, measured when the layout changes and reused for the whole drag. */
  const page = useRef<{ rows: Row[]; left: number; width: number; box: DOMRect } | null>(null);

  const rootElement = () => frame.contentDocument?.querySelector<HTMLElement>(`[data-pagemancer-layout="${layout.id}"]`);
  const sections = () => Array.from(rootElement()?.querySelectorAll<HTMLElement>(':scope > [data-pagemancer-section]') ?? []);

  function follow() {
    if (sheet.current) sheet.current.style.transform = `translateY(${-(frame.contentWindow?.scrollY ?? 0)}px)`;
  }

  function measure() {
    const el = layer.current;
    const root = rootElement();
    if (!el || !root) return;
    zoom.current?.fit();
    const y = frame.contentWindow!.scrollY;
    const box = frame.getBoundingClientRect();
    const outer = el.parentElement!.getBoundingClientRect();
    const area = root.getBoundingClientRect();
    const rows = sections().map(node => {
      const r = node.getBoundingClientRect();
      return { id: node.dataset.pagemancerSection!, top: r.top + y, height: r.height };
    });
    // Names sit beside the small page when there is room, so they never cover it.
    const gutter = area.left >= 130 ? Math.min(190, area.left - 8) : 0;
    el.classList.toggle('narrow', !gutter);
    page.current = { rows, left: area.left - gutter, width: area.width + gutter, box };
    el.style.cssText = `left:${box.left - outer.left}px;top:${box.top - outer.top}px;width:${box.width}px;height:${box.height}px`;
    sheet.current!.style.left = `${area.left - gutter}px`;
    sheet.current!.style.width = `${area.width + gutter}px`;
    for (const block of sheet.current!.querySelectorAll<HTMLElement>('[data-block]')) {
      const row = rows.find(item => item.id === block.dataset.block);
      block.hidden = !row;
      if (row) block.style.cssText = `transform:translateY(${row.top}px);height:${row.height}px`;
    }
    follow();
  }

  function schedule() {
    if (!raf.current) raf.current = requestAnimationFrame(() => {
      raf.current = 0;
      measure();
    });
  }

  function move(id: string, slot: number) {
    const next = moveSection(order, id, slot);
    if (next.join() === order.join()) return;
    last.current = id;
    change(entry, next.join());
    announce(`${labels.get(id)} moved to position ${slot + 1} of ${next.length}.`);
    requestAnimationFrame(() => {
      measure();
      const row = page.current?.rows.find(item => item.id === id);
      const win = frame.contentWindow;
      if (!row || !win) return;
      if (row.top < win.scrollY || row.top + Math.min(row.height, 80) > win.scrollY + win.innerHeight) win.scrollTo({ top: row.top - 24, behavior: 'instant' });
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
        sheet.current?.querySelector(`[data-block="${id}"]`)?.animate([{ background: 'rgba(37,99,235,.38)' }, { background: 'rgba(37,99,235,0)' }], 700);
      }
    });
  }

  // The same insertion rule works on the list and on the page. Nothing on the page is measured again here.
  function destination(d: Drag) {
    const spots = page.current;
    if (!spots) return null;
    const { box } = spots;
    const inList = list.current!.getBoundingClientRect();
    const sidebar = d.x >= inList.left - 10 && d.x <= inList.right + 10 && d.y >= inList.top - 15 && d.y <= inList.bottom + 15;
    if (!sidebar && (d.x < box.left || d.x > box.right || d.y < box.top || d.y > box.bottom)) return null;
    const shift = sidebar ? inList.top : box.top - frame.contentWindow!.scrollY;
    const rows = (sidebar ? d.rows : spots.rows).map(row => ({ ...row, top: row.top + shift }));
    if (rows.length !== order.length || rows.some((r, i) => r.id !== order[i])) return null;
    const slot = dropSlot(rows, d.id, d.y);
    const rest = rows.filter(row => row.id !== d.id);
    const end = rest[rest.length - 1];
    return {
      slot, sidebar, top: rest[slot]?.top ?? end.top + end.height,
      left: sidebar ? inList.left : box.left + spots.left, width: sidebar ? inList.width : spots.width,
      above: sidebar ? inList.top : box.top, below: sidebar ? inList.bottom : box.bottom,
    };
  }

  const animation = useRef(0);
  function paintDrag(now: number) {
    animation.current = 0;
    const d = drag.current;
    if (!d?.moved) return;
    const passed = d.time ? now - d.time : 16;
    d.time = now;
    const target = destination(d);
    const line = marker.current!;
    card.current!.hidden = false;
    card.current!.style.transform = `translate(${Math.min(innerWidth - 190, d.x + 10)}px,${d.y + 8}px)`;
    line.hidden = !target || order[target.slot] === d.id;
    if (!target) return;
    line.style.width = `${target.width}px`;
    line.style.transform = `translate(${target.left}px,${Math.max(target.above, Math.min(target.below - 4, target.top - 2))}px)`;
    const scroll = target.sidebar ? list.current!.parentElement! : frame.contentDocument?.scrollingElement;
    const area = target.sidebar ? scroll!.getBoundingClientRect() : page.current!.box;
    const step = edgeScroll(d.y, area.top, area.bottom, passed);
    if (!step || !scroll) return;
    const before = scroll.scrollTop;
    scroll.scrollTop += step;
    if (scroll.scrollTop === before) return;
    if (!target.sidebar) follow();
    animation.current = requestAnimationFrame(paintDrag);
  }

  const lifted = (id: string, on: boolean) => {
    for (const el of [sheet.current?.querySelector(`[data-block="${id}"]`), list.current?.querySelector(`[data-row="${id}"]`)]) el?.classList.toggle('lifted', on);
  };

  function cancel() {
    const d = drag.current;
    if (!d) return;
    cancelAnimationFrame(animation.current);
    animation.current = 0;
    drag.current = null;
    lifted(d.id, false);
    document.documentElement.classList.remove('arranging');
    if (marker.current) marker.current.hidden = true;
    if (card.current) card.current.hidden = true;
  }

  function grip(id: string) {
    return {
      onPointerDown(event: TargetedPointerEvent<HTMLButtonElement>) {
        if (!event.isPrimary || event.button !== 0 || drag.current) return;
        const { clientX: x, clientY: y, pointerId: pointer } = event;
        event.currentTarget.setPointerCapture(pointer);
        const top = list.current!.getBoundingClientRect().top;
        const rows = Array.from(list.current!.querySelectorAll<HTMLElement>('[data-row]'), row => {
          const r = row.getBoundingClientRect();
          return { id: row.dataset.row!, top: r.top - top, height: r.height };
        });
        // A small card, so the place it will land stays in view.
        card.current!.textContent = labels.get(id)!;
        drag.current = {
          id, pointer, x, y, startX: x, startY: y, moved: false, rows, time: 0,
        };
      },
      onPointerMove(event: PointerEvent) {
        const d = drag.current;
        if (!d || event.pointerId !== d.pointer) return;
        d.x = event.clientX;
        d.y = event.clientY;
        if (!d.moved) {
          if (Math.hypot(d.x - d.startX, d.y - d.startY) < 5) return;
          d.moved = true;
          lifted(id, true);
          document.documentElement.classList.add('arranging');
        }
        if (!animation.current) {
          d.time = 0;
          animation.current = requestAnimationFrame(paintDrag);
        }
      },
      onPointerUp(event: PointerEvent) {
        const d = drag.current;
        if (!d || event.pointerId !== d.pointer) return;
        const target = d.moved ? destination({ ...d, x: event.clientX, y: event.clientY }) : null;
        cancel();
        if (target) move(id, target.slot);
      },
      onPointerCancel: cancel,
      onLostPointerCapture: cancel,
      onKeyDown(event: KeyboardEvent) {
        if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
          event.preventDefault();
          move(id, order.indexOf(id) + (event.key === 'ArrowUp' ? -1 : 1));
        }
      },
    };
  }

  useLayoutEffect(() => {
    const win = frame.contentWindow;
    const view = zoom.current = zoomOut(frame);
    // React can finish moving nodes after the editor has updated its list.
    // Their dimensions need not change, so a resize observer alone misses Undo.
    const root = rootElement();
    const changes = new MutationObserver(schedule);
    if (root) changes.observe(root, { childList: true });
    const resize = new ResizeObserver(schedule);
    resize.observe(frame);
    for (const section of sections()) resize.observe(section);
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') cancel(); };
    window.addEventListener('keydown', escape);
    window.addEventListener('blur', cancel);
    win?.addEventListener('scroll', follow, { passive: true });
    measure();
    win?.scrollTo({ top: 0, behavior: 'instant' });
    return () => {
      cancel();
      resize.disconnect();
      changes.disconnect();
      cancelAnimationFrame(raf.current);
      raf.current = 0;
      window.removeEventListener('keydown', escape);
      window.removeEventListener('blur', cancel);
      win?.removeEventListener('scroll', follow);
      zoom.current = null;
      view.restore(sections().find(node => node.dataset.pagemancerSection === last.current));
    };
  }, [frame]);

  // Undo, a draft from another tab or a drop: the old positions no longer apply.
  useLayoutEffect(() => {
    cancel();
    schedule();
  }, [order.join()]);

  return <>
    <div ref={layer} class="layout-layer" onWheel={event => frame.contentWindow?.scrollBy({ top: event.deltaY * (event.deltaMode ? 20 : 1), behavior: 'instant' })}>
      <div ref={sheet} class="layout-sheet">
        {order.map(id => <button type="button" data-block={id} class="layout-block" key={id}
          aria-label={`Drag ${labels.get(id)} on the page`} {...grip(id)}>
          <span class="layout-tag"><span class="layout-grip" aria-hidden="true" />{labels.get(id)}</span>
        </button>)}
      </div>
    </div>
    <aside class="ed-panel layout-panel" aria-label="Arrange sections">
      <header><h2>{layout.label}</h2><Btn kind="primary" size="sm" icon="check" onClick={close}>Done</Btn></header>
      <div class="content">
        {children}
        <p class="small muted">Drag a section on the page or in this list. You can also use the arrows.</p>
        <div ref={list} class="layout-list">
          {order.map((id, i) => <div class="layout-row" key={id} data-row={id}>
            <button type="button" class="layout-name" aria-label={`Drag ${labels.get(id)}`} {...grip(id)}>
              <span class="layout-grip" aria-hidden="true" />{labels.get(id)}
            </button>
            <Btn icon="up" kind="quiet" size="sm" label={`Move ${labels.get(id)} up`} disabled={!i} onClick={() => move(id, i - 1)} />
            <Btn icon="down" kind="quiet" size="sm" label={`Move ${labels.get(id)} down`} disabled={i === order.length - 1} onClick={() => move(id, i + 1)} />
          </div>)}
        </div>
        <div class="small muted" aria-live="polite">{notice}</div>
        <Btn disabled={order.join() === entry.text} onClick={() => change(entry, entry.text)}>Restore published order</Btn>
      </div>
    </aside>
    <div ref={marker} class="layout-drop" hidden />
    <div ref={card} class="layout-card" hidden />
  </>;
}
