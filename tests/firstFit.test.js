import test from 'node:test';
import assert from 'node:assert/strict';

import { chooseFirstFit } from '../src/firstFit.js';

const blocks = [
  { start: 0, size: 40, status: 'used', id: 'P1' },
  { start: 40, size: 30, status: 'free' },
  { start: 70, size: 20, status: 'free' },
  { start: 90, size: 10, status: 'used', id: 'P2' },
  { start: 100, size: 50, status: 'free' }
];

test('returns the first free block that fits', () => {
  assert.equal(chooseFirstFit(blocks, 20), 1);
  assert.equal(chooseFirstFit(blocks, 35), 4);
  assert.equal(chooseFirstFit(blocks, 50), 4);
});

test('returns the first fit, not the smallest fit', () => {
  assert.equal(chooseFirstFit(blocks, 15), 1);
});

test('returns null when no free block fits', () => {
  assert.equal(chooseFirstFit(blocks, 51), null);
  assert.equal(chooseFirstFit([], 1), null);
});

test('does not modify the blocks array', () => {
  const snapshot = structuredClone(blocks);
  chooseFirstFit(blocks, 20);
  assert.deepEqual(blocks, snapshot);
});
