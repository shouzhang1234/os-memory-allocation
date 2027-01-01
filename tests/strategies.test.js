// tests/strategies.test.js
// 覆盖：首次适应 / 最佳适应差异步骤、最佳适应同长平局取低地址、最佳适应碎片反例、
//       双策略从相同初始状态运行相同序列的对照、20 步上限与确定性

import test from 'node:test';
import assert from 'node:assert/strict';

import { checkInvariants, createState, getMetrics } from '../src/model.js';
import {
  MAX_SEQUENCE_STEPS,
  STRATEGIES,
  allocate,
  chooseFreeBlockIndex,
  free,
  runSequence,
} from '../src/engine.js';

test('chooseFreeBlockIndex：首次适应取地址最低的足够块，最佳适应取最小足够块且同长取低地址', () => {
  const freeList = [
    { start: 0, size: 50 },
    { start: 60, size: 30 },
    { start: 100, size: 30 },
    { start: 140, size: 20 },
  ];
  assert.equal(chooseFreeBlockIndex(freeList, 25, STRATEGIES.FIRST_FIT), 0);
  assert.equal(chooseFreeBlockIndex(freeList, 25, STRATEGIES.BEST_FIT), 1);
  assert.equal(chooseFreeBlockIndex(freeList, 30, STRATEGIES.BEST_FIT), 1); // 同长 30 取低地址
  assert.equal(chooseFreeBlockIndex(freeList, 50, STRATEGIES.BEST_FIT), 0);
  assert.equal(chooseFreeBlockIndex(freeList, 51, STRATEGIES.FIRST_FIT), -1);
  assert.equal(chooseFreeBlockIndex(freeList, 51, STRATEGIES.BEST_FIT), -1);
});

test('双策略差异：同一状态下申请 15，首次适应取低地址大块，最佳适应取高地址刚好够用的块', () => {
  const s0 = createState(100);
  const a = allocate(s0, 40); // id1 [0,40)
  const b = allocate(a.state, 10); // id2 [40,50)
  const c = allocate(b.state, 20); // id3 [50,70)
  const d = allocate(c.state, 30); // id4 [70,100)
  const f1 = free(d.state, 1);
  const f2 = free(f1.state, 3);
  assert.deepEqual(f2.state.free, [
    { start: 0, size: 40 },
    { start: 50, size: 20 },
  ]);

  const ff = allocate(f2.state, 15, STRATEGIES.FIRST_FIT);
  assert.equal(ff.ok, true);
  assert.equal(ff.id, 5);
  assert.equal(ff.start, 0);
  assert.deepEqual(ff.chosenFreeBlock, { start: 0, size: 40 });
  assert.deepEqual(ff.state.free, [
    { start: 15, size: 25 },
    { start: 50, size: 20 },
  ]);
  assert.equal(checkInvariants(ff.state).ok, true);

  const bf = allocate(f2.state, 15, STRATEGIES.BEST_FIT);
  assert.equal(bf.ok, true);
  assert.equal(bf.id, 5);
  assert.equal(bf.start, 50);
  assert.deepEqual(bf.chosenFreeBlock, { start: 50, size: 20 });
  assert.deepEqual(bf.state.free, [
    { start: 0, size: 40 },
    { start: 65, size: 5 },
  ]);
  assert.equal(checkInvariants(bf.state).ok, true);

  // 空闲总量相同、最大空闲块与空闲块数不同
  assert.equal(getMetrics(ff.state).freeBytes, getMetrics(bf.state).freeBytes);
  assert.equal(getMetrics(ff.state).freeBytes, 45);
  assert.equal(getMetrics(ff.state).maxFreeBlock, 25);
  assert.equal(getMetrics(bf.state).maxFreeBlock, 40);
  assert.equal(getMetrics(ff.state).freeBlockCount, 2);
  assert.equal(getMetrics(bf.state).freeBlockCount, 2);
});

test('最佳适应同长平局：在 50、30、30 三块空闲区中申请 30，取地址较低的那个 30', () => {
  const s0 = createState(140);
  const ids = [];
  let current = s0;
  for (const size of [50, 10, 30, 10, 30, 10]) {
    const r = allocate(current, size);
    assert.equal(r.ok, true);
    ids.push(r.id);
    current = r.state;
  }
  assert.deepEqual(current.free, []);
  // 释放第 1、3、5 块 -> 空闲区为 [0,50)、[60,90)、[100,130)，其中两个 30 同长
  let state = free(current, ids[0]).state;
  state = free(state, ids[2]).state;
  state = free(state, ids[4]).state;
  assert.deepEqual(state.free, [
    { start: 0, size: 50 },
    { start: 60, size: 30 },
    { start: 100, size: 30 },
  ]);

  const ff = allocate(state, 30, STRATEGIES.FIRST_FIT);
  assert.equal(ff.ok, true);
  assert.equal(ff.start, 0);
  assert.deepEqual(ff.chosenFreeBlock, { start: 0, size: 50 });
  assert.deepEqual(ff.state.free, [
    { start: 30, size: 20 },
    { start: 60, size: 30 },
    { start: 100, size: 30 },
  ]);

  const bf = allocate(state, 30, STRATEGIES.BEST_FIT);
  assert.equal(bf.ok, true);
  assert.equal(bf.start, 60); // 同长 30 取低地址 60，而不是 100
  assert.deepEqual(bf.chosenFreeBlock, { start: 60, size: 30 });
  assert.deepEqual(bf.state.free, [
    { start: 0, size: 50 },
    { start: 100, size: 30 },
  ]);
  assert.equal(checkInvariants(bf.state).ok, true);
});

test('最佳适应碎片反例：同样序列下，最佳适应留下更多小块，后续 25 申请失败而首次适应成功', () => {
  const s0 = createState(100);

  // 共同前缀：alloc 30(id1)、alloc 45(id2)、alloc 25(id3)、free 1、free 3
  // 得到空闲区 [0,30) 与 [75,100)（大小 30 与 25），且 [0,30) 地址更低但更大
  const prefix = [
    { type: 'alloc', size: 30 },
    { type: 'alloc', size: 45 },
    { type: 'alloc', size: 25 },
    { type: 'free', id: 1 },
    { type: 'free', id: 3 },
  ];
  const ff = runSequence(s0, [...prefix, { type: 'alloc', size: 20 }, { type: 'alloc', size: 10 }, { type: 'alloc', size: 25 }], {
    strategy: STRATEGIES.FIRST_FIT,
  });
  const bf = runSequence(s0, [...prefix, { type: 'alloc', size: 20 }, { type: 'alloc', size: 10 }, { type: 'alloc', size: 25 }], {
    strategy: STRATEGIES.BEST_FIT,
  });

  // 第 6 步申请 20 开始分叉
  assert.equal(ff.steps[5].ok, true);
  assert.equal(ff.steps[5].start, 0);
  assert.equal(bf.steps[5].ok, true);
  assert.equal(bf.steps[5].start, 75);
  assert.deepEqual(ff.steps[5].state.free, [
    { start: 20, size: 10 },
    { start: 75, size: 25 },
  ]);
  assert.deepEqual(bf.steps[5].state.free, [
    { start: 0, size: 30 },
    { start: 95, size: 5 },
  ]);

  // 第 7 步申请 10
  assert.equal(ff.steps[6].ok, true);
  assert.equal(ff.steps[6].start, 20);
  assert.deepEqual(ff.steps[6].state.free, [{ start: 75, size: 25 }]);
  assert.equal(bf.steps[6].ok, true);
  assert.equal(bf.steps[6].start, 0);
  assert.deepEqual(bf.steps[6].state.free, [
    { start: 10, size: 20 },
    { start: 95, size: 5 },
  ]);

  // 第 8 步申请 25：首次适应成功；最佳适应空闲总量 25 足够但最大空闲块只有 20，失败
  assert.equal(ff.steps[7].ok, true);
  assert.equal(ff.steps[7].start, 75);
  assert.deepEqual(ff.finalState.free, []);
  assert.equal(ff.failureCount, 0);

  assert.equal(bf.steps[7].ok, false);
  assert.equal(bf.steps[7].code, 'NO_SUITABLE_BLOCK');
  assert.equal(bf.steps[7].reason, 'FRAGMENTED');
  assert.equal(bf.steps[7].freeBytes, 25);
  assert.equal(bf.steps[7].maxFreeBlock, 20);
  assert.deepEqual(bf.steps[7].state, bf.steps[6].state); // 失败不改变状态
  assert.deepEqual(bf.finalMetrics, {
    totalSize: 100,
    allocatedBytes: 75,
    freeBytes: 25,
    allocatedBlockCount: 3,
    freeBlockCount: 2,
    maxFreeBlock: 20,
  });
  assert.equal(bf.failureCount, 1);

  // 两种策略每一步都满足全部不变量，且初始状态与初始指标一致
  assert.deepEqual(ff.initialState, bf.initialState);
  assert.deepEqual(ff.initialMetrics, bf.initialMetrics);
  for (const step of [...ff.steps, ...bf.steps]) {
    assert.equal(step.invariants.ok, true);
    assert.equal(checkInvariants(step.state).ok, true);
  }
  assert.equal(ff.allInvariantsHold, true);
  assert.equal(bf.allInvariantsHold, true);
});

test('runSequence：操作序列上限为 20 步，恰好 20 步可正常运行', () => {
  assert.equal(MAX_SEQUENCE_STEPS, 20);
  const s0 = createState(1024);

  const ops = [];
  for (let i = 0; i < 10; i += 1) ops.push({ type: 'alloc', size: 10 });
  for (let id = 1; id <= 10; id += 1) ops.push({ type: 'free', id });
  assert.equal(ops.length, 20);

  const first = runSequence(s0, ops, { strategy: STRATEGIES.FIRST_FIT });
  assert.equal(first.steps.length, 20);
  assert.equal(first.failureCount, 0);
  assert.deepEqual(first.finalState.free, [{ start: 0, size: 1024 }]);
  assert.deepEqual(first.finalMetrics, {
    totalSize: 1024,
    allocatedBytes: 0,
    freeBytes: 1024,
    allocatedBlockCount: 0,
    freeBlockCount: 1,
    maxFreeBlock: 1024,
  });
  for (const step of first.steps) {
    assert.equal(step.invariants.ok, true);
  }

  // 相同输入重复运行结果完全一致（确定性），且不改变初始状态
  const s0Before = structuredClone(s0);
  const second = runSequence(s0, ops, { strategy: STRATEGIES.FIRST_FIT });
  assert.deepEqual(second, first);
  assert.deepEqual(s0, s0Before);

  // 第 21 步被拒绝
  assert.throws(
    () => runSequence(s0, [...ops, { type: 'alloc', size: 1 }]),
    (error) => error instanceof RangeError && /不能超过 20 步/.test(error.message),
  );
  // 自定义上限同样生效
  assert.throws(() => runSequence(s0, ops.slice(0, 3), { maxSteps: 2 }), RangeError);
});

test('runSequence：空序列返回空轨迹，不产生任何失败', () => {
  const s0 = createState(128);
  const trace = runSequence(s0, [], { strategy: STRATEGIES.BEST_FIT });
  assert.equal(trace.strategy, 'best-fit');
  assert.deepEqual(trace.steps, []);
  assert.equal(trace.failureCount, 0);
  assert.deepEqual(trace.finalState, s0);
  assert.deepEqual(trace.finalMetrics, getMetrics(s0));
});

test('runSequence：非法策略、非法序列参数、非法初始状态应显式报错', () => {
  const s0 = createState(64);
  assert.throws(() => runSequence(s0, [], { strategy: 'next-fit' }), RangeError);
  assert.throws(() => runSequence(s0, 'alloc'), TypeError);
  assert.throws(() => runSequence(s0, [], { maxSteps: 0 }), RangeError);
  assert.throws(() => runSequence({ totalSize: 64, nextId: 1, free: [], allocated: [], freedIds: [] }, []), Error);
});
