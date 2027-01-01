// tests/engine.test.js
// 覆盖：申请与低地址端分割、三种合并（仅左/仅右/两侧）与无合并、重复释放/未知编号/非法输入、
//       失败不改变状态、连续失败不消耗编号、恰好填满、失败原因区分

import test from 'node:test';
import assert from 'node:assert/strict';

import { ERROR_CODES, checkInvariants, createState, getMetrics } from '../src/model.js';
import {
  STRATEGIES,
  allocate,
  applyOperation,
  free,
  runSequence,
} from '../src/engine.js';

function snapshot(state) {
  return structuredClone(state);
}

// 构造 [20, 20, 40, 40] 的满布局（总容量 120），依次返回编号
function buildFullLayout() {
  const s0 = createState(120);
  const a = allocate(s0, 20);
  const b = allocate(a.state, 20);
  const c = allocate(b.state, 40);
  const d = allocate(c.state, 40);
  assert.equal(d.state.free.length, 0);
  assert.equal(checkInvariants(d.state).ok, true);
  return { state: d.state, ids: [a.id, b.id, c.id, d.id] };
}

test('allocate：首次适应从低地址端分割，返回编号、区间与剩余空闲区', () => {
  const s0 = createState(100);
  const before = snapshot(s0);
  const result = allocate(s0, 30, STRATEGIES.FIRST_FIT);

  assert.equal(result.ok, true);
  assert.equal(result.id, 1);
  assert.equal(result.start, 0);
  assert.equal(result.size, 30);
  assert.equal(result.strategy, 'first-fit');
  assert.deepEqual(result.chosenFreeBlock, { start: 0, size: 100 });
  assert.deepEqual(result.state.free, [{ start: 30, size: 70 }]);
  assert.deepEqual(result.state.allocated, [{ id: 1, start: 0, size: 30 }]);
  assert.equal(result.state.nextId, 2);
  assert.equal(checkInvariants(result.state).ok, true);
  // 原状态不可变
  assert.deepEqual(s0, before);
});

test('allocate：连续申请编号单调递增，剩余恰好为 0 时整块移除', () => {
  const s0 = createState(64);
  const r1 = allocate(s0, 24);
  const r2 = allocate(r1.state, 40);

  assert.equal(r2.ok, true);
  assert.equal(r2.id, 2);
  assert.equal(r2.start, 24);
  assert.equal(r2.size, 40);
  assert.deepEqual(r2.chosenFreeBlock, { start: 24, size: 40 });
  assert.deepEqual(r2.state.free, []);
  assert.deepEqual(r2.state.allocated, [
    { id: 1, start: 0, size: 24 },
    { id: 2, start: 24, size: 40 },
  ]);
  assert.deepEqual(getMetrics(r2.state), {
    totalSize: 64,
    allocatedBytes: 64,
    freeBytes: 0,
    allocatedBlockCount: 2,
    freeBlockCount: 0,
    maxFreeBlock: 0,
  });
  assert.equal(checkInvariants(r2.state).ok, true);
});

test('allocate：恰好填满后任何申请都失败，释放后布局完全复原', () => {
  const s0 = createState(64);
  const r1 = allocate(s0, 64);
  assert.equal(r1.ok, true);
  assert.equal(r1.start, 0);
  assert.deepEqual(r1.state.free, []);
  assert.equal(getMetrics(r1.state).maxFreeBlock, 0);

  const r2 = allocate(r1.state, 1);
  assert.equal(r2.ok, false);
  assert.equal(r2.code, ERROR_CODES.NO_SUITABLE_BLOCK);
  assert.equal(r2.reason, 'TOTAL_INSUFFICIENT');
  assert.equal(r2.state, r1.state);

  const r3 = free(r2.state, 1);
  assert.equal(r3.ok, true);
  assert.equal(r3.merged, 'none');
  assert.deepEqual(r3.state.free, [{ start: 0, size: 64 }]);
  assert.deepEqual(r3.state.allocated, []);
  assert.deepEqual(r3.state.freedIds, [1]);
  assert.equal(r3.state.nextId, 2);
  assert.deepEqual(getMetrics(r3.state), {
    totalSize: 64,
    allocatedBytes: 0,
    freeBytes: 64,
    allocatedBlockCount: 0,
    freeBlockCount: 1,
    maxFreeBlock: 64,
  });
  assert.equal(checkInvariants(r3.state).ok, true);
});

test('allocate：向中间空洞分配时，已分配区表仍按地址升序排列', () => {
  const s0 = createState(100);
  const r1 = allocate(s0, 30); // id1 [0,30)
  const r2 = allocate(r1.state, 30); // id2 [30,60)
  const r3 = allocate(r2.state, 40); // id3 [60,100)
  const f = free(r3.state, 2);
  assert.deepEqual(f.state.free, [{ start: 30, size: 30 }]);

  const r4 = allocate(f.state, 20);
  assert.equal(r4.ok, true);
  assert.equal(r4.id, 4);
  assert.equal(r4.start, 30);
  assert.deepEqual(r4.state.allocated, [
    { id: 1, start: 0, size: 30 },
    { id: 4, start: 30, size: 20 },
    { id: 3, start: 60, size: 40 },
  ]);
  assert.deepEqual(r4.state.free, [{ start: 50, size: 10 }]);
  assert.equal(checkInvariants(r4.state).ok, true);
});

test('free：仅左合并（左邻空闲、右邻已分配）', () => {
  const { state, ids } = buildFullLayout();
  const [idA, idB] = ids;

  const f1 = free(state, idA);
  assert.equal(f1.ok, true);
  assert.equal(f1.merged, 'none');
  assert.equal(f1.start, 0);
  assert.equal(f1.size, 20);
  assert.deepEqual(f1.state.free, [{ start: 0, size: 20 }]);

  const f2 = free(f1.state, idB);
  assert.equal(f2.ok, true);
  assert.equal(f2.merged, 'left');
  assert.deepEqual(f2.freeBlock, { start: 0, size: 40 });
  assert.deepEqual(f2.state.free, [{ start: 0, size: 40 }]);
  assert.deepEqual(f2.state.allocated, [
    { id: ids[2], start: 40, size: 40 },
    { id: ids[3], start: 80, size: 40 },
  ]);
  assert.deepEqual(f2.state.freedIds, [idA, idB]);
  assert.equal(getMetrics(f2.state).freeBlockCount, 1);
  assert.equal(getMetrics(f2.state).maxFreeBlock, 40);
  assert.equal(getMetrics(f2.state).freeBytes, 40);
  assert.equal(checkInvariants(f2.state).ok, true);
});

test('free：仅右合并（右邻空闲、左邻已分配）', () => {
  const { state, ids } = buildFullLayout();
  const [, idB, idC] = ids;

  const f1 = free(state, idC);
  assert.equal(f1.merged, 'none');
  assert.deepEqual(f1.state.free, [{ start: 40, size: 40 }]);

  const f2 = free(f1.state, idB);
  assert.equal(f2.ok, true);
  assert.equal(f2.merged, 'right');
  assert.deepEqual(f2.freeBlock, { start: 20, size: 60 });
  assert.deepEqual(f2.state.free, [{ start: 20, size: 60 }]);
  assert.deepEqual(f2.state.allocated, [
    { id: ids[0], start: 0, size: 20 },
    { id: ids[3], start: 80, size: 40 },
  ]);
  assert.equal(getMetrics(f2.state).freeBytes, 60);
  assert.equal(getMetrics(f2.state).maxFreeBlock, 60);
  assert.equal(getMetrics(f2.state).freeBlockCount, 1);
  assert.equal(checkInvariants(f2.state).ok, true);
});

test('free：两侧同时合并（左、右邻均为空闲）', () => {
  const { state, ids } = buildFullLayout();
  const [idA, idB, idC] = ids;

  const f1 = free(state, idA);
  const f2 = free(f1.state, idC);
  assert.deepEqual(f2.state.free, [
    { start: 0, size: 20 },
    { start: 40, size: 40 },
  ]);
  assert.equal(getMetrics(f2.state).freeBlockCount, 2);

  const f3 = free(f2.state, idB);
  assert.equal(f3.ok, true);
  assert.equal(f3.merged, 'both');
  assert.deepEqual(f3.freeBlock, { start: 0, size: 80 });
  assert.deepEqual(f3.state.free, [{ start: 0, size: 80 }]);
  assert.deepEqual(f3.state.allocated, [{ id: ids[3], start: 80, size: 40 }]);
  assert.equal(getMetrics(f3.state).freeBlockCount, 1);
  assert.equal(getMetrics(f3.state).maxFreeBlock, 80);
  assert.equal(getMetrics(f3.state).freeBytes, 80);
  assert.equal(checkInvariants(f3.state).ok, true);
});

test('free：无合并（左右邻均已分配），释放后空闲块数加一', () => {
  const { state, ids } = buildFullLayout();
  const f = free(state, ids[1]);

  assert.equal(f.ok, true);
  assert.equal(f.merged, 'none');
  assert.deepEqual(f.freeBlock, { start: 20, size: 20 });
  assert.deepEqual(f.state.free, [{ start: 20, size: 20 }]);
  assert.equal(getMetrics(f.state).freeBlockCount, 1);
  assert.equal(getMetrics(f.state).freeBytes, 20);
  assert.equal(checkInvariants(f.state).ok, true);
});

test('free：依次释放全部区块后空闲区重新合并为完整一块', () => {
  const { state, ids } = buildFullLayout();
  let current = state;
  for (const id of [ids[1], ids[3], ids[0], ids[2]]) {
    const result = free(current, id);
    assert.equal(result.ok, true);
    current = result.state;
    assert.equal(checkInvariants(current).ok, true);
    // 任意时刻空闲区之间都不相邻
    assert.equal(
      current.free.some((b, i) => i > 0 && current.free[i - 1].start + current.free[i - 1].size === b.start),
      false,
    );
  }
  assert.deepEqual(current.free, [{ start: 0, size: 120 }]);
  assert.deepEqual(current.allocated, []);
  assert.deepEqual(current.freedIds, [1, 2, 3, 4]);
  assert.deepEqual(getMetrics(current), {
    totalSize: 120,
    allocatedBytes: 0,
    freeBytes: 120,
    allocatedBlockCount: 0,
    freeBlockCount: 1,
    maxFreeBlock: 120,
  });
});

test('free：重复释放被拒绝，状态不变', () => {
  const s0 = createState(100);
  const a = allocate(s0, 40);
  const f1 = free(a.state, 1);
  const before = snapshot(f1.state);

  const dup = free(f1.state, 1);
  assert.equal(dup.ok, false);
  assert.equal(dup.code, ERROR_CODES.ALREADY_FREED);
  assert.equal(dup.state, f1.state);
  assert.deepEqual(f1.state, before);
  assert.equal(checkInvariants(f1.state).ok, true);
});

test('free：未知编号、非法编号被拒绝，状态不变', () => {
  const s0 = createState(100);
  const a = allocate(s0, 40);
  const before = snapshot(a.state);

  const unknown = free(a.state, 999);
  assert.equal(unknown.ok, false);
  assert.equal(unknown.code, ERROR_CODES.UNKNOWN_ID);
  assert.equal(unknown.state, a.state);

  for (const bad of [0, -1, 1.5, NaN, Infinity, '1', null, undefined]) {
    const result = free(a.state, bad);
    assert.equal(result.ok, false, `id=${String(bad)} 应失败`);
    assert.equal(result.code, ERROR_CODES.INVALID_ID);
    assert.equal(result.state, a.state);
  }
  assert.deepEqual(a.state, before);
});

test('allocate：非法申请大小被拒绝，状态与 nextId 均不变', () => {
  const s0 = createState(100);
  const a = allocate(s0, 40);
  const before = snapshot(a.state);

  for (const bad of [0, -1, -100, 1.5, NaN, Infinity, '20', null, undefined, {}]) {
    const result = allocate(a.state, bad, STRATEGIES.FIRST_FIT);
    assert.equal(result.ok, false, `size=${String(bad)} 应失败`);
    assert.equal(result.code, ERROR_CODES.INVALID_SIZE);
    assert.equal(result.state, a.state);
  }
  assert.deepEqual(a.state, before);
  assert.equal(a.state.nextId, 2);
});

test('allocate：申请量超过总容量被拒绝，状态不变', () => {
  const s0 = createState(64);
  const before = snapshot(s0);
  const result = allocate(s0, 65);
  assert.equal(result.ok, false);
  assert.equal(result.code, ERROR_CODES.REQUEST_TOO_LARGE);
  assert.equal(result.state, s0);
  assert.deepEqual(s0, before);
});

test('allocate：未知分配策略被拒绝，状态不变', () => {
  const s0 = createState(64);
  const before = snapshot(s0);
  const result = allocate(s0, 16, 'worst-fit');
  assert.equal(result.ok, false);
  assert.equal(result.code, ERROR_CODES.INVALID_STRATEGY);
  assert.equal(result.state, s0);
  assert.deepEqual(s0, before);
});

test('allocate：空闲总量足够但最大空闲块不足时失败，区分 FRAGMENTED 原因且状态不变', () => {
  const s0 = createState(100);
  const a = allocate(s0, 30); // id1 [0,30)
  const b = allocate(a.state, 40); // id2 [30,70)
  const c = allocate(b.state, 30); // id3 [70,100)
  const f1 = free(c.state, 1);
  const f2 = free(f1.state, 3);

  const metrics = getMetrics(f2.state);
  assert.equal(metrics.freeBytes, 60);
  assert.equal(metrics.maxFreeBlock, 30);
  assert.equal(metrics.freeBlockCount, 2);
  assert.ok(metrics.freeBytes >= 40);
  assert.ok(metrics.maxFreeBlock < 40);

  const before = snapshot(f2.state);
  const failed = allocate(f2.state, 40, STRATEGIES.FIRST_FIT);
  assert.equal(failed.ok, false);
  assert.equal(failed.code, ERROR_CODES.NO_SUITABLE_BLOCK);
  assert.equal(failed.reason, 'FRAGMENTED');
  assert.equal(failed.required, 40);
  assert.equal(failed.freeBytes, 60);
  assert.equal(failed.maxFreeBlock, 30);
  assert.equal(failed.state, f2.state);
  assert.deepEqual(f2.state, before);
  assert.equal(checkInvariants(f2.state).ok, true);

  // 同策略下较小于最大空闲块的申请仍能成功，且编号不跳号
  const ok30 = allocate(failed.state, 30);
  assert.equal(ok30.ok, true);
  assert.equal(ok30.id, 4);
  assert.equal(ok30.start, 0);
  const ok20 = allocate(ok30.state, 20);
  assert.equal(ok20.ok, true);
  assert.equal(ok20.id, 5);
  assert.equal(ok20.start, 70);
  assert.deepEqual(ok20.state.free, [{ start: 90, size: 10 }]);
  const ok10 = allocate(ok20.state, 10);
  assert.equal(ok10.ok, true);
  assert.deepEqual(ok10.state.free, []);
  assert.equal(checkInvariants(ok10.state).ok, true);
});

test('allocate：连续失败操作不改变状态，也不消耗编号', () => {
  const s0 = createState(64);
  const a = allocate(s0, 48); // id1 [0,48)，剩余空闲 [48,64) 共 16
  const before = snapshot(a.state);

  const attempts = [
    allocate(a.state, 20), // 空闲总量不足
    allocate(a.state, 100), // 超过总容量
    allocate(a.state, 0), // 非法大小
    allocate(a.state, 16.5), // 非法大小
  ];
  for (const result of attempts) {
    assert.equal(result.ok, false);
    assert.equal(result.state, a.state);
  }
  assert.deepEqual(a.state, before);

  // 失败之后紧接着的合法申请使用连续的编号 2
  const ok = allocate(a.state, 16, STRATEGIES.BEST_FIT);
  assert.equal(ok.ok, true);
  assert.equal(ok.id, 2);
  assert.equal(ok.start, 48);
  assert.deepEqual(ok.state.free, []);
  assert.deepEqual(ok.state.freedIds, []);
  assert.equal(checkInvariants(ok.state).ok, true);
});

test('applyOperation：统一入口支持 alloc/free 及别名，未知操作不改变状态', () => {
  const s0 = createState(80);
  const before = snapshot(s0);

  const r1 = applyOperation(s0, { type: 'alloc', size: 32 }, { strategy: 'best-fit' });
  assert.equal(r1.ok, true);
  assert.equal(r1.id, 1);
  assert.equal(r1.strategy, 'best-fit');

  const r2 = applyOperation(r1.state, { type: 'free', id: 1 });
  assert.equal(r2.ok, true);
  assert.deepEqual(r2.state.free, [{ start: 0, size: 80 }]);

  const aliasAlloc = applyOperation(r1.state, { op: 'allocate', size: 16 });
  assert.equal(aliasAlloc.ok, true);
  assert.equal(aliasAlloc.id, 2);
  const aliasFree = applyOperation(aliasAlloc.state, { op: 'release', id: 2 });
  assert.equal(aliasFree.ok, true);

  for (const badOp of [{ type: 'compact' }, {}, null, 'alloc', { type: 'alloc' }, { type: 'free' }]) {
    const result = applyOperation(r1.state, badOp);
    assert.equal(result.ok, false);
    assert.equal(result.state, r1.state);
  }
  assert.equal(applyOperation(r1.state, {}).code, ERROR_CODES.INVALID_OPERATION);
  assert.equal(applyOperation(r1.state, { type: 'alloc' }).code, ERROR_CODES.INVALID_SIZE);
  assert.equal(applyOperation(r1.state, { type: 'free' }).code, ERROR_CODES.INVALID_ID);
  assert.deepEqual(s0, before);
});

test('free：重复释放与未知编号在序列轨迹中保持状态不变且原因区分正确', () => {
  const s0 = createState(64);
  const ops = [
    { type: 'alloc', size: 32 }, // 1: id1 [0,32)
    { type: 'alloc', size: 32 }, // 2: id2 [32,64)
    { type: 'alloc', size: 1 }, // 3: 失败，空闲总量不足
    { type: 'free', id: 1 }, // 4: 释放 id1 -> 空闲 [0,32)
    { type: 'free', id: 1 }, // 5: 重复释放，失败
    { type: 'free', id: 2 }, // 6: 释放 id2，与左侧空闲区合并 -> [0,64)
  ];
  const trace = runSequence(s0, ops, { strategy: STRATEGIES.FIRST_FIT });

  assert.equal(trace.steps.length, 6);
  assert.equal(trace.failureCount, 2);
  assert.equal(trace.allInvariantsHold, true);

  assert.equal(trace.steps[2].ok, false);
  assert.equal(trace.steps[2].code, ERROR_CODES.NO_SUITABLE_BLOCK);
  assert.deepEqual(trace.steps[2].state, trace.steps[1].state);
  assert.deepEqual(trace.steps[2].metrics, trace.steps[1].metrics);

  assert.equal(trace.steps[4].ok, false);
  assert.equal(trace.steps[4].code, ERROR_CODES.ALREADY_FREED);
  assert.deepEqual(trace.steps[4].state, trace.steps[3].state);

  assert.equal(trace.steps[5].ok, true);
  assert.equal(trace.steps[5].merged, 'left');
  assert.deepEqual(trace.steps[5].state.free, [{ start: 0, size: 64 }]);

  assert.deepEqual(trace.finalState.free, [{ start: 0, size: 64 }]);
  assert.deepEqual(trace.finalState.allocated, []);
  assert.deepEqual(trace.finalState.freedIds, [1, 2]);
  assert.deepEqual(trace.finalMetrics, {
    totalSize: 64,
    allocatedBytes: 0,
    freeBytes: 64,
    allocatedBlockCount: 0,
    freeBlockCount: 1,
    maxFreeBlock: 64,
  });

  // 轨迹每一步都应带有独立的快照、指标与不变量结果
  for (const step of trace.steps) {
    assert.equal(step.invariants.ok, true);
    assert.deepEqual(step.metrics, getMetrics(step.state));
    assert.equal(checkInvariants(step.state).ok, true);
  }
  // 修改历史快照不影响最终状态快照
  trace.steps[0].state.allocated[0].size = 999;
  assert.equal(trace.steps[1].state.allocated[0].size, 32);
  assert.equal(trace.finalState.free[0].size, 64);
});

test('engine：操作过程不修改入参初始状态', () => {
  const s0 = createState(100);
  const before = snapshot(s0);
  const ops = [
    { type: 'alloc', size: 20 },
    { type: 'alloc', size: 30 },
    { type: 'free', id: 1 },
    { type: 'free', id: 2 },
  ];
  runSequence(s0, ops, { strategy: STRATEGIES.BEST_FIT });
  assert.deepEqual(s0, before);
});
