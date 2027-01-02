import assert from 'node:assert/strict';
import test from 'node:test';
import { slideFromAnywhere, valueAt } from '../src/admin/slide.ts';

/** A strip with one slider from 0 to 100, 220 pixels wide, and what it said. */
function strip(value = '20') {
  const said: string[] = [];
  const input = {
    type: 'range', disabled: false, min: '0', max: '100', value,
    getBoundingClientRect: () => ({ left: 100, width: 220 }),
    dispatchEvent: (e: Event) => said.push(`${e.type} ${Math.round(Number(input.value))}`),
  };
  const root = new EventTarget();
  const finger = (type: string, x: number, y = 50, { on = input as object, fingers = 1 } = {}) => {
    const point = { clientX: x, clientY: y };
    const e = Object.defineProperties(new Event(type, { cancelable: true }), {
      target: { value: on },
      touches: { value: Array(fingers).fill(point) },
      changedTouches: { value: [point] },
    });
    root.dispatchEvent(e);
    return e.defaultPrevented;
  };
  return { root, said, input, finger };
}

test('the ends of a slider are its ends, and a finger past them stays there', () => {
  const bar = { left: 100, width: 220 };
  assert.deepEqual([90, 110, 210, 310, 400].map((x) => valueAt(bar, x, 0, 100)), [0, 0, 50, 100, 100]);
  assert.equal(valueAt(bar, 210, -10, 30), 10);
});

test('a slider follows a finger that lands beside its dot', () => {
  const { root, said, finger } = strip();
  const stop = slideFromAnywhere(root);

  finger('touchstart', 210);
  assert.equal(finger('touchmove', 212), false, 'not going anywhere yet');
  assert.equal(finger('touchmove', 230), true, 'the page does not scroll along');
  finger('touchmove', 290);
  finger('touchend', 290);
  assert.deepEqual(said.splice(0), ['input 60', 'input 90', 'change 90']);

  // A tap on the bar brings the dot there.
  finger('touchstart', 150);
  finger('touchend', 150);
  assert.deepEqual(said.splice(0), ['input 20', 'change 20']);

  // Cut short by a call, it keeps where it was.
  finger('touchstart', 150);
  finger('touchmove', 210);
  finger('touchcancel', 210);
  assert.deepEqual(said.splice(0), ['input 50', 'change 50']);

  stop();
  finger('touchstart', 150);
  finger('touchend', 150);
  assert.deepEqual(said, []);
});

test('scrolling, pinching and anything else that is not a slider is left alone', () => {
  const { root, said, input, finger } = strip();
  slideFromAnywhere(root);

  finger('touchstart', 210, 50);
  assert.equal(finger('touchmove', 212, 80), false);
  finger('touchmove', 290, 90);
  finger('touchend', 290, 90);

  finger('touchstart', 210, 50, { fingers: 2 });
  finger('touchmove', 290, 50, { fingers: 2 });
  finger('touchend', 290);

  const button = { type: 'button' };
  finger('touchstart', 210, 50, { on: button });
  assert.equal(finger('touchend', 210, 50, { on: button }), false);

  input.disabled = true;
  finger('touchstart', 210);
  finger('touchend', 210);
  assert.deepEqual(said, []);
});
