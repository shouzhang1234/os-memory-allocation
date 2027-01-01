// tests/model.test.js
// 覆盖：状态创建与克隆、统一指标口径、不变量校验器（合法状态放行、各类违规状态拦截）

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_TOTAL_SIZE,
  INVARIANT_CODES,
  InvariantViolationError,
  assertInvariants,
  checkInvariants,
  cloneState,
  createState,
  getMetrics,
} from '../src/model.js';

// 构造手写状态，自动补齐 nextId 以避免无关的 ID_COUNTER 违规
function makeState({ totalSize = 100, free, allocated = [], freedIds = [] }) {
  let maxId = 0;
  for (const id of freedIds) maxId = Math.max(maxId, id);
  for (const block of allocated) maxId = Math.max(maxId, block.id ?? 0);
  return { totalSize, nextId: maxId + 1, free, allocated, freedIds };
}

function violationCodes(state) {
  return checkInvariants(state).violations.map((v) => v.code);
}

test('createState 默认创建一整块空闲区，指标符合口径', () => {
  const state = createState(256);
  assert.deepEqual(state, {
    totalSize: 256,
    nextId: 1,
    free: [{ start: 0, size: 256 }],
    allocated: [],
    freedIds: [],
  });
  assert.deepEqual(getMetrics(state), {
    totalSize: 256,
    allocatedBytes: 0,
    freeBytes: 256,
    allocatedBlockCount: 0,
    freeBlockCount: 1,
    maxFreeBlock: 256,
  });
  assert.equal(checkInvariants(state).ok, true);
});

test('createState 默认容量为 DEFAULT_TOTAL_SIZE', () => {
  const state = createState();
  assert.equal(state.totalSize, DEFAULT_TOTAL_SIZE);
  assert.deepEqual(state.free, [{ start: 0, size: DEFAULT_TOTAL_SIZE }]);
});

test('createState 拒绝非法总容量', () => {
  // 注：createState(undefined) 按默认参数取 DEFAULT_TOTAL_SIZE，不视为非法
  for (const bad of [0, -1, -100, 1.5, NaN, Infinity, '128', null]) {
    assert.throws(() => createState(bad), RangeError, `totalSize=${String(bad)} 应抛 RangeError`);
  }
});

test('getMetrics 统一指标口径：空闲总量、最大空闲块、空闲块数分别统计', () => {
  const state = makeState({
    totalSize: 192,
    free: [
      { start: 0, size: 64 },
      { start: 128, size: 64 },
    ],
    allocated: [{ id: 1, start: 64, size: 64 }],
  });
  assert.equal(checkInvariants(state).ok, true);
  assert.deepEqual(getMetrics(state), {
    totalSize: 192,
    allocatedBytes: 64,
    freeBytes: 128,
    allocatedBlockCount: 1,
    freeBlockCount: 2,
    maxFreeBlock: 64,
  });
});

test('getMetrics 在无空闲区时 maxFreeBlock 为 0、freeBlockCount 为 0', () => {
  const state = makeState({
    totalSize: 100,
    free: [],
    allocated: [{ id: 1, start: 0, size: 100 }],
  });
  assert.deepEqual(getMetrics(state), {
    totalSize: 100,
    allocatedBytes: 100,
    freeBytes: 0,
    allocatedBlockCount: 1,
    freeBlockCount: 0,
    maxFreeBlock: 0,
  });
});

test('cloneState 产生互不影响的深拷贝', () => {
  const state = makeState({
    totalSize: 100,
    free: [{ start: 60, size: 40 }],
    allocated: [{ id: 1, start: 0, size: 60 }],
    freedIds: [2],
  });
  const copy = cloneState(state);
  assert.deepEqual(copy, state);
  assert.notEqual(copy, state);
  copy.free[0].size = 1;
  copy.allocated[0].id = 99;
  copy.freedIds.push(3);
  assert.equal(state.free[0].size, 40);
  assert.equal(state.allocated[0].id, 1);
  assert.deepEqual(state.freedIds, [2]);
});

test('合法复杂状态通过全部不变量', () => {
  const state = makeState({
    totalSize: 100,
    free: [
      { start: 0, size: 20 },
      { start: 50, size: 20 },
    ],
    allocated: [
      { id: 1, start: 20, size: 30 },
      { id: 2, start: 70, size: 30 },
    ],
    freedIds: [3],
  });
  const result = checkInvariants(state);
  assert.equal(result.ok, true);
  assert.deepEqual(result.violations, []);
  assert.equal(assertInvariants(state), true);
});

test('不变量：已分配区重叠被检出', () => {
  const state = makeState({
    totalSize: 100,
    free: [{ start: 70, size: 30 }],
    allocated: [
      { id: 1, start: 0, size: 40 },
      { id: 2, start: 30, size: 40 },
    ],
  });
  assert.ok(violationCodes(state).includes(INVARIANT_CODES.ALLOCATED_OVERLAP));
  assert.equal(checkInvariants(state).ok, false);
});

test('不变量：相邻空闲区未合并被检出', () => {
  const state = makeState({
    totalSize: 100,
    free: [
      { start: 0, size: 30 },
      { start: 30, size: 70 },
    ],
  });
  assert.ok(violationCodes(state).includes(INVARIANT_CODES.ADJACENT_FREE_NOT_MERGED));
});

test('不变量：空闲区之间地址重叠被检出', () => {
  const state = makeState({
    totalSize: 100,
    free: [
      { start: 0, size: 40 },
      { start: 30, size: 70 },
    ],
  });
  assert.ok(violationCodes(state).includes(INVARIANT_CODES.FREE_OVERLAP));
});

test('不变量：空闲区表未按地址升序排列被检出', () => {
  const state = makeState({
    totalSize: 100,
    free: [
      { start: 50, size: 20 },
      { start: 0, size: 20 },
    ],
    allocated: [
      { id: 1, start: 20, size: 30 },
      { id: 2, start: 70, size: 30 },
    ],
  });
  assert.ok(violationCodes(state).includes(INVARIANT_CODES.FREE_ORDER));
});

test('不变量：已分配区与空闲区交叉重叠被检出', () => {
  const state = makeState({
    totalSize: 80,
    free: [
      { start: 0, size: 20 },
      { start: 50, size: 30 },
    ],
    allocated: [{ id: 1, start: 0, size: 30 }],
  });
  assert.ok(violationCodes(state).includes(INVARIANT_CODES.CROSS_OVERLAP));
});

test('不变量：已分配量 + 空闲量不等于总容量被检出', () => {
  const state = makeState({
    totalSize: 100,
    free: [{ start: 0, size: 20 }],
    allocated: [{ id: 1, start: 20, size: 30 }],
  });
  assert.ok(violationCodes(state).includes(INVARIANT_CODES.CONSERVATION));
});

test('不变量：区块超出内存范围被检出', () => {
  const state = makeState({
    totalSize: 100,
    free: [{ start: 90, size: 20 }],
    allocated: [{ id: 1, start: 0, size: 80 }],
  });
  assert.ok(violationCodes(state).includes(INVARIANT_CODES.BLOCK_RANGE));
});

test('不变量：已分配区编号重复被检出', () => {
  const state = makeState({
    totalSize: 100,
    free: [{ start: 50, size: 50 }],
    allocated: [
      { id: 1, start: 0, size: 20 },
      { id: 1, start: 20, size: 30 },
    ],
  });
  assert.ok(violationCodes(state).includes(INVARIANT_CODES.DUPLICATE_ALLOCATED_ID));
});

test('不变量：已释放的编号仍处于已分配状态被检出', () => {
  const state = makeState({
    totalSize: 100,
    free: [{ start: 0, size: 50 }],
    allocated: [{ id: 1, start: 50, size: 50 }],
    freedIds: [1],
  });
  assert.ok(violationCodes(state).includes(INVARIANT_CODES.INVALID_ID_HISTORY));
});

test('不变量：freedIds 中编号重复被检出', () => {
  const state = makeState({
    totalSize: 100,
    free: [{ start: 0, size: 100 }],
    freedIds: [1, 1],
  });
  assert.ok(violationCodes(state).includes(INVARIANT_CODES.DUPLICATE_FREED_ID));
});

test('不变量：nextId 不大于已使用编号被检出', () => {
  const state = {
    totalSize: 100,
    nextId: 2,
    free: [{ start: 50, size: 50 }],
    allocated: [{ id: 2, start: 0, size: 50 }],
    freedIds: [],
  };
  assert.ok(violationCodes(state).includes(INVARIANT_CODES.ID_COUNTER));
});

test('不变量：结构损坏的状态被检出而不抛异常', () => {
  assert.equal(checkInvariants(null).ok, false);
  assert.ok(violationCodes(null).includes(INVARIANT_CODES.STATE_SHAPE));
  assert.ok(violationCodes({ totalSize: 100, nextId: 1, free: 'x', allocated: [], freedIds: [] })
    .includes(INVARIANT_CODES.STATE_SHAPE));
  const badBlock = makeState({
    totalSize: 100,
    free: [{ start: 0, size: 0 }],
    allocated: [{ id: 1, start: 0, size: 100 }],
  });
  assert.ok(violationCodes(badBlock).includes(INVARIANT_CODES.BLOCK_SHAPE));
});

test('assertInvariants 对非法状态抛出 InvariantViolationError 并附带违规明细', () => {
  const broken = makeState({
    totalSize: 100,
    free: [{ start: 0, size: 20 }],
    allocated: [{ id: 1, start: 20, size: 30 }],
  });
  assert.throws(
    () => assertInvariants(broken),
    (error) => {
      assert.ok(error instanceof InvariantViolationError);
      assert.equal(error.name, 'InvariantViolationError');
      assert.ok(error.violations.some((v) => v.code === INVARIANT_CODES.CONSERVATION));
      return true;
    },
  );
});
