/**
 * Taps on a phone.
 *
 * Safari on an iPhone only turns a tap into a click on a link, a form field, or something the page shows a hand
 * pointer for. A listener on the whole page does not count, so tapping ordinary words did nothing at all.
 */

/** With a finger, everything in the page shown can be tapped. Devices with a mouse keep the pointer they have. */
export const TAPPABLE = '@media (hover:none){*:not([data-sa-box]):not([data-sa-ui]){cursor:pointer!important;touch-action:manipulation}}';

/** A finger has no hover. The moves a phone makes up before a click would only draw an outline that stays behind. */
export const noHover = (view: Window | null): boolean => !!view?.matchMedia?.('(hover:none)').matches;

/** How long a browser gets to send its own click after a finger is lifted. */
const WAIT = 450;
/** A finger that moved further than this was scrolling. */
const STILL = 10;
/** A finger held longer than this was choosing text. */
const HOLD = 600;

/**
 * Send the click a browser left out after a short, still tap. A browser that sends its own click is left alone.
 * `wanted` says whether a tap means anything right now. Returns the way to stop listening.
 */
export function clickAfterTap(target: EventTarget, wanted: () => boolean, click = sendClick): () => void {
  let down: { x: number; y: number; at: number } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const on = (type: string, fn: (e: any) => void) => {
    target.addEventListener(type, fn, { capture: true, passive: true });
    return () => target.removeEventListener(type, fn, { capture: true });
  };
  const off = [
    on('touchstart', (e: TouchEvent) => {
      clearTimeout(timer);
      const t = e.touches[0];
      down = e.touches.length === 1 ? { x: t.clientX, y: t.clientY, at: e.timeStamp } : null;
    }),
    on('touchcancel', () => { down = null; }),
    on('scroll', () => { down = null; }),
    on('click', () => clearTimeout(timer)),
    on('touchend', (e: TouchEvent) => {
      const from = down;
      const t = e.changedTouches[0];
      down = null;
      if (!from || !t || !wanted() || e.timeStamp - from.at > HOLD) return;
      if (Math.hypot(t.clientX - from.x, t.clientY - from.y) > STILL) return;
      const el = e.target as Element;
      timer = setTimeout(() => { if (el.isConnected && wanted()) click(el, t.clientX, t.clientY); }, WAIT);
    }),
  ];
  return () => {
    clearTimeout(timer);
    for (const stop of off) stop();
  };
}

function sendClick(el: Element, clientX: number, clientY: number): void {
  const view = el.ownerDocument.defaultView!;
  el.dispatchEvent(new view.MouseEvent('click', { bubbles: true, cancelable: true, composed: true, clientX, clientY, view }));
}
