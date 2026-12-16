import assert from 'node:assert/strict';
import test from 'node:test';
import { applySome, changesBetween, diffLines, merge3, splitLines } from '../src/engine/merge.ts';

const L = (...xs: string[]) => xs.map((x) => x + '\n').join('');

test('diff finds a changed line, an added line and a removed line', () => {
  const a = L('one', 'two', 'three', 'four', 'five');
  const b = L('one', 'TWO', 'three', 'five', 'six');
  const ch = changesBetween(a, b);
  assert.equal(ch.length, 3);
  assert.deepEqual(ch.map((c) => [c.before, c.after]), [['two\n', 'TWO\n'], ['four\n', ''], ['', 'six\n']]);
});

test('applying every change gives the new text, applying none gives the old', () => {
  const a = L('a', 'b', 'c', 'd', 'e', 'f');
  const b = L('a', 'B', 'c', 'x', 'y', 'e', 'F2');
  const n = diffLines(splitLines(a), splitLines(b)).length;
  assert.equal(applySome(a, b, Array(n).fill(true)), b);
  assert.equal(applySome(a, b, Array(n).fill(false)), a);
  assert.equal(applySome(a, b, [true, false, false]), L('a', 'B', 'c', 'd', 'e', 'f'));
});

test('random texts round trip through the diff', () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let k = 0; k < 200; k++) {
    const base = Array.from({ length: 1 + Math.floor(rnd() * 30) }, () => String(Math.floor(rnd() * 8)));
    const next = base.filter(() => rnd() > 0.2).flatMap((x) => (rnd() > 0.8 ? [x, 'n' + Math.floor(rnd() * 5)] : [x]));
    const a = L(...base);
    const b = next.length ? L(...next) : '';
    const n = diffLines(splitLines(a), splitLines(b)).length;
    assert.equal(applySome(a, b, Array(n).fill(true)), b);
    assert.equal(applySome(a, b, Array(n).fill(false)), a);
  }
});

test('merge keeps both sides when they touch different lines', () => {
  const base = L('<h1>Hello</h1>', '<p>One</p>', '<p>Two</p>', '<footer>2024</footer>');
  const mine = L('<h1>Hello there</h1>', '<p>One</p>', '<p>Two</p>', '<footer>2024</footer>');
  const theirs = L('<h1>Hello</h1>', '<p>One</p>', '<p>Two</p>', '<p>Three</p>', '<footer>2025</footer>');
  const r = merge3(base, mine, theirs);
  assert.equal(r.conflicts.length, 0);
  assert.equal(r.text, L('<h1>Hello there</h1>', '<p>One</p>', '<p>Two</p>', '<p>Three</p>', '<footer>2025</footer>'));
});

test('merge reports a conflict when both sides change the same line, and honors the choice', () => {
  const base = L('a', 'price: 10', 'c');
  const mine = L('a', 'price: 12', 'c');
  const theirs = L('a', 'price: 11', 'c');
  const r = merge3(base, mine, theirs);
  assert.equal(r.conflicts.length, 1);
  assert.equal(r.text, mine);
  assert.deepEqual(r.conflicts[0], { base: 'price: 10\n', mine: 'price: 12\n', theirs: 'price: 11\n' });
  assert.equal(merge3(base, mine, theirs, ['theirs']).text, theirs);
});

test('merge treats the same change on both sides as agreed', () => {
  const base = L('a', 'b', 'c');
  const both = L('a', 'B', 'c');
  assert.deepEqual(merge3(base, both, both), { text: both, conflicts: [] });
  const mine = L('a', 'B', 'c', 'd');
  const r = merge3(base, mine, both);
  assert.equal(r.conflicts.length, 0);
  assert.equal(r.text, mine);
});

test('merge with one side unchanged returns the other', () => {
  const base = L('a', 'b');
  const theirs = L('a', 'b', 'c');
  assert.equal(merge3(base, base, theirs).text, theirs);
  assert.equal(merge3(base, theirs, base).text, theirs);
});

test('merge: random non-overlapping edits always combine cleanly', () => {
  let seed = 11;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let k = 0; k < 100; k++) {
    const base = Array.from({ length: 20 }, (_, i) => 'line' + i);
    const mine = base.slice();
    const theirs = base.slice();
    const want = base.slice();
    const mi = Math.floor(rnd() * 8);
    const ti = 10 + Math.floor(rnd() * 8);
    mine[mi] = 'M';
    want[mi] = 'M';
    theirs[ti] = 'T';
    want[ti] = 'T';
    const r = merge3(L(...base), L(...mine), L(...theirs));
    assert.equal(r.conflicts.length, 0);
    assert.equal(r.text, L(...want));
  }
});
