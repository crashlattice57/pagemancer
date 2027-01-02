import assert from 'node:assert/strict';
import test from 'node:test';
import { clickAfterTap } from '../src/admin/editor/taps.ts';

const word = { isConnected: true };

/** One finger on the page: down at `at`, up after `held` milliseconds, `moved` pixels further down. */
function finger(page: EventTarget, { held = 80, moved = 0, fingers = 1 } = {}) {
  const send = (type: string, at: number, y: number) => {
    const point = { clientX: 20, clientY: y };
    const e = Object.defineProperties(new Event(type), {
      timeStamp: { value: at },
      target: { value: word },
      touches: { value: Array(fingers).fill(point) },
      changedTouches: { value: [point] },
    });
    page.dispatchEvent(e);
  };
  send('touchstart', 1000, 40);
  send('touchend', 1000 + held, 40 + moved);
}

test('a tap the browser sends no click for still opens the words', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const page = new EventTarget();
  let wanted = true;
  const clicks: unknown[] = [];
  const stop = clickAfterTap(page, () => wanted, (...c) => clicks.push(c));

  finger(page);
  t.mock.timers.tick(1000);
  assert.deepEqual(clicks, [[word, 20, 40]]);

  // The browser's own click is the only one.
  finger(page);
  page.dispatchEvent(new Event('click'));
  t.mock.timers.tick(1000);
  assert.equal(clicks.length, 1);

  // Scrolling, choosing text, and pinching are not taps.
  finger(page, { moved: 30 });
  finger(page, { held: 900 });
  finger(page, { fingers: 2 });
  t.mock.timers.tick(1000);
  assert.equal(clicks.length, 1);

  // Browsing the site works the way the site made it.
  wanted = false;
  finger(page);
  t.mock.timers.tick(1000);
  assert.equal(clicks.length, 1);

  wanted = true;
  finger(page);
  stop();
  t.mock.timers.tick(1000);
  assert.equal(clicks.length, 1);
});
