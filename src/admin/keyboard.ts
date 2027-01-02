/**
 * The keyboard of a phone.
 *
 * It opens over the bottom of the page without making the page any shorter, so whatever stands at the bottom ends up
 * behind it. Two lengths say where it is: `--keyboard`, how much of `stage` it covers, and `--above`, what is left to see.
 */
type Win = Pick<Window, 'visualViewport'>;

export function followKeyboard(stage: HTMLElement, win: Win = window): () => void {
  const seen = win.visualViewport;
  if (!seen) return () => {};
  const measure = () => {
    const at = stage.getBoundingClientRect();
    const end = seen.offsetTop + seen.height;
    // Zoomed in with two fingers, there is less to see and no keyboard. A few pixels are a bar of the browser.
    const covered = seen.scale > 1.05 ? 0 : Math.round(at.bottom - end);
    if (covered < 60) {
      stage.style.removeProperty('--keyboard');
      stage.style.removeProperty('--above');
      return;
    }
    stage.style.setProperty('--keyboard', covered + 'px');
    stage.style.setProperty('--above', Math.round(end - Math.max(at.top, seen.offsetTop)) + 'px');
  };
  seen.addEventListener('resize', measure);
  seen.addEventListener('scroll', measure);
  measure();
  return () => {
    seen.removeEventListener('resize', measure);
    seen.removeEventListener('scroll', measure);
  };
}
