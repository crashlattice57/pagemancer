import assert from 'node:assert/strict';
import test from 'node:test';
import { followKeyboard } from '../src/admin/keyboard.ts';

test('the box for the words knows where the keyboard of a phone starts', () => {
  const set = new Map<string, string>();
  const stage = {
    getBoundingClientRect: () => ({ top: 120, bottom: 760 }),
    style: { setProperty: (k: string, v: string) => set.set(k, v), removeProperty: (k: string) => set.delete(k) },
  } as unknown as HTMLElement;
  const seen = Object.assign(new EventTarget(), { offsetTop: 0, height: 760, scale: 1 });
  const show = (now: Partial<typeof seen>, event = 'resize') => { Object.assign(seen, now); seen.dispatchEvent(new Event(event)); return Object.fromEntries(set); };
  const stop = followKeyboard(stage, { visualViewport: seen } as any);

  assert.deepEqual(Object.fromEntries(set), {}, 'no keyboard yet');
  assert.deepEqual(show({ height: 420 }), { '--keyboard': '340px', '--above': '300px' });
  // Safari moves what is seen down to the field, and the keyboard with it.
  assert.deepEqual(show({ offsetTop: 200 }, 'scroll'), { '--keyboard': '140px', '--above': '420px' });
  assert.deepEqual(show({ offsetTop: 0, height: 730 }), {}, 'a bar of the browser is no keyboard');
  assert.deepEqual(show({ height: 380, scale: 2 }), {}, 'zoomed in');
  stop();
  assert.deepEqual(show({ height: 420, scale: 1 }), {});
  followKeyboard(stage, { visualViewport: null })();
});
