import assert from 'node:assert/strict';
import test from 'node:test';
import { holdSize } from '../src/admin/iphone.ts';

test('only an iPhone is told to keep the size of the page when a field is tapped', () => {
  const size = { content: 'width=device-width, initial-scale=1' };
  const page = { querySelector: () => size } as any;
  const was = (globalThis as any).CSS;
  try {
    (globalThis as any).CSS = { supports: () => false };
    holdSize(page);
    assert.equal(size.content, 'width=device-width, initial-scale=1');

    (globalThis as any).CSS = { supports: (name: string) => name === '-webkit-touch-callout' };
    holdSize(page);
    holdSize(page);
    assert.equal(size.content, 'width=device-width, initial-scale=1, maximum-scale=1');
    holdSize({ querySelector: () => null } as any);
  } finally {
    (globalThis as any).CSS = was;
  }
});
