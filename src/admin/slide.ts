/**
 * Sliders under a finger.
 *
 * Safari on an iPhone moves a slider only when the finger lands on its dot. Anywhere else on the bar nothing
 * happens, which looks broken. Here the dot comes to the finger, as it does in every other browser.
 */

/** Only an iPhone and an iPad know this style, and every browser there is Safari underneath. */
export const needsSliding = (): boolean => !!globalThis.CSS?.supports?.('-webkit-touch-callout', 'none');

/** The width of the dot in app.css. Its middle stops half of this from each end of the bar. */
const DOT = 20;
/** A finger has to move this far before it says where it is going. */
const STILL = 4;

/** What the slider stands for at this place on the screen. The browser rounds it to the slider's own steps. */
export function valueAt(bar: { left: number; width: number }, x: number, min: number, max: number): number {
  const part = (x - bar.left - DOT / 2) / (bar.width - DOT);
  return min + Math.min(1, Math.max(0, part)) * (max - min);
}

/** Move every slider inside `root` from anywhere on its bar. A finger that goes up or down still scrolls. Returns the way to stop. */
export function slideFromAnywhere(root: EventTarget): () => void {
  let from: { input: HTMLInputElement; x: number; y: number; sliding: boolean } | null = null;
  const set = (input: HTMLInputElement, x: number) => {
    const was = input.value;
    input.value = String(valueAt(input.getBoundingClientRect(), x, Number(input.min), Number(input.max)));
    if (input.value !== was) input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const on = (type: string, fn: (e: any) => void) => {
    root.addEventListener(type, fn, { passive: false });
    return () => root.removeEventListener(type, fn);
  };
  const off = [
    on('touchstart', (e: TouchEvent) => {
      const input = e.target as HTMLInputElement;
      const t = e.touches[0];
      from = e.touches.length === 1 && input.type === 'range' && !input.disabled ? { input, x: t.clientX, y: t.clientY, sliding: false } : null;
    }),
    on('touchmove', (e: TouchEvent) => {
      if (!from) return;
      const t = e.touches[0];
      if (!from.sliding) {
        const across = Math.abs(t.clientX - from.x);
        const along = Math.abs(t.clientY - from.y);
        if (Math.max(across, along) < STILL) return;
        if (along > across) { from = null; return; }
        from.sliding = true;
      }
      e.preventDefault();
      set(from.input, t.clientX);
    }),
    on('touchend', (e: TouchEvent) => {
      const at = from;
      from = null;
      if (!at) return;
      e.preventDefault();
      set(at.input, e.changedTouches[0].clientX);
      at.input.dispatchEvent(new Event('change', { bubbles: true }));
    }),
    on('touchcancel', () => {
      const at = from;
      from = null;
      if (at?.sliding) at.input.dispatchEvent(new Event('change', { bubbles: true }));
    }),
  ];
  return () => { for (const stop of off) stop(); };
}
