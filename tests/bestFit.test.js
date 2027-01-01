import test from 'node:test';
import assert from 'node:assert/strict';

import { chooseBestFit } from '../src/bestFit.js';

// 按地址升序、首尾相接覆盖 [0, 150)，与接口文档第 2 节的状态表示一致
const blocks = [
  { start: 0, size: 40, status: 'used', id: 'P1' },
  { start: 40, size: 30, status: 'free' },
  { start: 70, size: 20, status: 'free' },
  { start: 90, size: 10, status: 'used', id: 'P2' },
  { start: 100, size: 50, status: 'free' }
];

test('选放得下的最小空闲块', () => {
  assert.equal(chooseBestFit(blocks, 15), 2);
  assert.equal(chooseBestFit(blocks, 20), 2); // 恰好填满也合法
  assert.equal(chooseBestFit(blocks, 25), 1);
  assert.equal(chooseBestFit(blocks, 35), 4);
  assert.equal(chooseBestFit(blocks, 50), 4);
});

test('跳过已分配块与装不下的小空块', () => {
  // 下标 0 是已分配块且大小 40 恰好够 40，不能选；下标 1、2 装不下；只能取下标 4
  assert.equal(chooseBestFit(blocks, 40), 4);
});

test('与首次适应在同一状态下会取到不同的块', () => {
  // 首次适应对 15 取下标 1（地址 40 的第一个可用块），最佳适应取下标 2（刚好够的 20）
  assert.notEqual(chooseBestFit(blocks, 15), 1);
  assert.equal(chooseBestFit(blocks, 15), 2);
});

test('同长候选取地址最低者', () => {
  const tie = [
    { start: 0, size: 30, status: 'used', id: 'P1' },
    { start: 30, size: 20, status: 'free' },
    { start: 50, size: 20, status: 'free' },
    { start: 70, size: 40, status: 'free' }
  ];
  assert.equal(chooseBestFit(tie, 20), 1);
  assert.equal(chooseBestFit(tie, 10), 1); // 两个 20 都比 40 小，仍取低地址
  assert.equal(chooseBestFit(tie, 25), 3);
});

test('三块同长且并列最小时仍取最低地址', () => {
  const tie = [
    { start: 0, size: 12, status: 'used', id: 'P1' },
    { start: 12, size: 16, status: 'free' },
    { start: 28, size: 16, status: 'free' },
    { start: 44, size: 16, status: 'free' }
  ];
  assert.equal(chooseBestFit(tie, 16), 1);
});

test('传入顺序不按地址升序时，同长仍按地址判定而非按下标', () => {
  const unsorted = [
    { start: 60, size: 20, status: 'free' },
    { start: 10, size: 20, status: 'free' }
  ];
  assert.equal(chooseBestFit(unsorted, 10), 1);
});

test('找不到时返回 null（不是 -1、不是 undefined）', () => {
  assert.equal(chooseBestFit(blocks, 51), null);
  assert.equal(chooseBestFit([], 1), null);
  assert.equal(chooseBestFit([{ start: 0, size: 10, status: 'used', id: 'P1' }], 1), null);
});

test('不修改 blocks', () => {
  const snapshot = structuredClone(blocks);
  chooseBestFit(blocks, 15);
  assert.deepEqual(blocks, snapshot);
});
