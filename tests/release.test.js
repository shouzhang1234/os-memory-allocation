import { test } from 'node:test';
import assert from 'node:assert/strict';

import { releaseBlock } from '../src/release.js';

/*
 * 说明：成员一负责的 src/model.js 与 src/engine.js 目前尚未出现在仓库中，
 * 因此本文件在测试内自带最小夹具（makeState / metricsOf / assertStateValid），
 * 直接验证 releaseBlock 的契约与状态守恒；不复制也不修改模型层口径。
 * 与 model/engine 的非法输入联调用例在同目录 release.integration.test.js 中，
 * 待成员一交付后自动启用。
 */

function makeState(totalSize, blocks, freed = []) {
  return {
    totalSize,
    blocks: blocks.map((block) => ({ ...block })),
    freed: [...freed],
  };
}

function metricsOf(state) {
  let usedTotal = 0;
  let freeTotal = 0;
  let maxFreeSize = 0;
  let maxFreeStart = null;
  let freeBlockCount = 0;
  let usedBlockCount = 0;

  for (const block of state.blocks) {
    if (block.status === 'free') {
      freeTotal += block.size;
      freeBlockCount += 1;
      if (block.size > maxFreeSize) {
        maxFreeSize = block.size;
        maxFreeStart = block.start;
      } else if (block.size === maxFreeSize && (maxFreeStart === null || block.start < maxFreeStart)) {
        maxFreeStart = block.start;
      }
    } else {
      usedTotal += block.size;
      usedBlockCount += 1;
    }
  }

  return {
    totalSize: state.totalSize,
    usedTotal,
    freeTotal,
    maxFreeSize,
    maxFreeStart,
    freeBlockCount,
    usedBlockCount,
  };
}

/** 本地断言：覆盖文档第 6 节与释放相关的不变量。 */
function assertStateValid(state, label = '') {
  const { totalSize, blocks, freed } = state;
  const prefix = label ? `[${label}] ` : '';

  assert.ok(Number.isInteger(totalSize) && totalSize > 0, `${prefix}totalSize 必须是正整数`);
  assert.ok(Array.isArray(blocks) && blocks.length > 0, `${prefix}blocks 不能为空`);
  assert.ok(Array.isArray(freed), `${prefix}freed 必须是数组`);

  let cursor = 0;
  let usedTotal = 0;
  let freeTotal = 0;
  let prevWasFree = false;
  const usedIds = new Set();

  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];

    assert.ok(Number.isInteger(block.start) && block.start >= 0, `${prefix}块 ${i} 的 start 非法`);
    assert.ok(Number.isInteger(block.size) && block.size > 0, `${prefix}块 ${i} 的 size 非法`);
    assert.equal(block.start, cursor, `${prefix}块 ${i} 与前一块不相接或首块不从 0 开始`);
    assert.ok(block.status === 'free' || block.status === 'used', `${prefix}块 ${i} 的 status 非法`);

    if (block.status === 'free') {
      assert.ok(!Object.prototype.hasOwnProperty.call(block, 'id'), `${prefix}空闲块 ${i} 不应带 id`);
      assert.ok(!prevWasFree, `${prefix}块 ${i - 1} 与块 ${i} 为相邻空闲块（未合并）`);
      freeTotal += block.size;
      prevWasFree = true;
    } else {
      assert.ok(typeof block.id === 'string' && block.id.trim() !== '', `${prefix}已分配块 ${i} 的 id 非法`);
      assert.ok(!usedIds.has(block.id), `${prefix}编号 ${block.id} 被重复占用`);
      usedIds.add(block.id);
      usedTotal += block.size;
      prevWasFree = false;
    }

    cursor += block.size;
  }

  assert.equal(cursor, totalSize, `${prefix}块序列未完整覆盖 [0, totalSize)`);
  assert.equal(usedTotal + freeTotal, totalSize, `${prefix}已分配量 + 空闲量 != totalSize`);

  const freedSet = new Set();
  for (const id of freed) {
    assert.ok(typeof id === 'string' && id.trim() !== '', `${prefix}freed 中存在非空非法编号`);
    assert.ok(!freedSet.has(id), `${prefix}freed 中编号 ${id} 重复`);
    assert.ok(!usedIds.has(id), `${prefix}已释放编号 ${id} 仍被占用`);
    freedSet.add(id);
  }
}

test('仅左侧合并：向左空闲块扩展，返回值与指标正确', () => {
  const state = makeState(
    300,
    [
      { start: 0, size: 60, status: 'free' },
      { start: 60, size: 100, status: 'used', id: 'P1' },
      { start: 160, size: 40, status: 'used', id: 'P2' },
      { start: 200, size: 100, status: 'free' },
    ],
    ['P0']
  );
  const blocksRef = state.blocks;
  const before = metricsOf(state);
  assertStateValid(state, '释放前');
  assert.deepEqual(before, {
    totalSize: 300,
    usedTotal: 140,
    freeTotal: 160,
    maxFreeSize: 100,
    maxFreeStart: 200,
    freeBlockCount: 2,
    usedBlockCount: 2,
  });

  const result = releaseBlock(state, 'P1');

  assert.equal(state.blocks, blocksRef, '应原地修改 state.blocks（数组引用不变）');
  assert.deepEqual(result, {
    released: { start: 60, size: 100, id: 'P1' },
    merge: { left: true, right: false, size: 160 },
  });
  assert.deepEqual(state.blocks, [
    { start: 0, size: 160, status: 'free' },
    { start: 160, size: 40, status: 'used', id: 'P2' },
    { start: 200, size: 100, status: 'free' },
  ]);
  assert.deepEqual(state.freed, ['P0', 'P1'], '按释放顺序追加，且保留原有历史');
  assertStateValid(state, '释放后');

  assert.deepEqual(metricsOf(state), {
    totalSize: 300,
    usedTotal: 40,
    freeTotal: 260,
    maxFreeSize: 160,
    maxFreeStart: 0,
    freeBlockCount: 2,
    usedBlockCount: 1,
  });
  assert.equal(before.usedTotal + before.freeTotal, 300);
  assert.equal(before.freeTotal + 100, 260, '空闲总量应增加被释放的 100');
});

test('仅右侧合并：吸收右空闲块，起址保持为被释放块起址', () => {
  const state = makeState(300, [
    { start: 0, size: 60, status: 'used', id: 'P1' },
    { start: 60, size: 100, status: 'used', id: 'P2' },
    { start: 160, size: 140, status: 'free' },
  ]);
  const blocksRef = state.blocks;
  const before = metricsOf(state);
  assertStateValid(state, '释放前');
  assert.deepEqual(before, {
    totalSize: 300,
    usedTotal: 160,
    freeTotal: 140,
    maxFreeSize: 140,
    maxFreeStart: 160,
    freeBlockCount: 1,
    usedBlockCount: 2,
  });

  const result = releaseBlock(state, 'P2');

  assert.equal(state.blocks, blocksRef);
  assert.deepEqual(result, {
    released: { start: 60, size: 100, id: 'P2' },
    merge: { left: false, right: true, size: 240 },
  });
  assert.deepEqual(state.blocks, [
    { start: 0, size: 60, status: 'used', id: 'P1' },
    { start: 60, size: 240, status: 'free' },
  ]);
  assert.deepEqual(state.freed, ['P2']);
  assertStateValid(state, '释放后');
  assert.deepEqual(metricsOf(state), {
    totalSize: 300,
    usedTotal: 60,
    freeTotal: 240,
    maxFreeSize: 240,
    maxFreeStart: 60,
    freeBlockCount: 1,
    usedBlockCount: 1,
  });
});

test('两侧同时合并：左空闲块 + 被释放块 + 右空闲块合成一块', () => {
  const state = makeState(
    300,
    [
      { start: 0, size: 40, status: 'used', id: 'P1' },
      { start: 40, size: 60, status: 'free' },
      { start: 100, size: 80, status: 'used', id: 'P2' },
      { start: 180, size: 30, status: 'free' },
      { start: 210, size: 90, status: 'used', id: 'P3' },
    ],
    ['P0']
  );
  const blocksRef = state.blocks;
  const before = metricsOf(state);
  assertStateValid(state, '释放前');
  assert.deepEqual(before, {
    totalSize: 300,
    usedTotal: 210,
    freeTotal: 90,
    maxFreeSize: 60,
    maxFreeStart: 40,
    freeBlockCount: 2,
    usedBlockCount: 3,
  });

  const result = releaseBlock(state, 'P2');

  assert.equal(state.blocks, blocksRef);
  assert.deepEqual(result, {
    released: { start: 100, size: 80, id: 'P2' },
    merge: { left: true, right: true, size: 170 },
  });
  assert.deepEqual(state.blocks, [
    { start: 0, size: 40, status: 'used', id: 'P1' },
    { start: 40, size: 170, status: 'free' },
    { start: 210, size: 90, status: 'used', id: 'P3' },
  ]);
  assert.deepEqual(state.freed, ['P0', 'P2']);
  assertStateValid(state, '释放后');
  assert.deepEqual(metricsOf(state), {
    totalSize: 300,
    usedTotal: 130,
    freeTotal: 170,
    maxFreeSize: 170,
    maxFreeStart: 40,
    freeBlockCount: 1,
    usedBlockCount: 2,
  });
  assert.equal(before.freeBlockCount - 1, 1, '两侧合并后空闲块数净减少 1');
  assert.equal(before.freeTotal + 80, 170, '空闲总量增加被释放的 80');
});

test('无空闲邻居：只把该块改为空闲，不产生 id 字段', () => {
  const state = makeState(200, [
    { start: 0, size: 40, status: 'used', id: 'P1' },
    { start: 40, size: 60, status: 'used', id: 'P2' },
    { start: 100, size: 50, status: 'used', id: 'P3' },
    { start: 150, size: 50, status: 'free' },
  ]);
  const blocksRef = state.blocks;
  assertStateValid(state, '释放前');

  const result = releaseBlock(state, 'P2');

  assert.equal(state.blocks, blocksRef);
  assert.deepEqual(result, {
    released: { start: 40, size: 60, id: 'P2' },
    merge: { left: false, right: false, size: 60 },
  });
  assert.deepEqual(state.blocks, [
    { start: 0, size: 40, status: 'used', id: 'P1' },
    { start: 40, size: 60, status: 'free' },
    { start: 100, size: 50, status: 'used', id: 'P3' },
    { start: 150, size: 50, status: 'free' },
  ]);
  assert.equal(Object.prototype.hasOwnProperty.call(state.blocks[1], 'id'), false);
  assert.deepEqual(state.freed, ['P2']);
  assertStateValid(state, '释放后');
  assert.deepEqual(metricsOf(state), {
    totalSize: 200,
    usedTotal: 90,
    freeTotal: 110,
    maxFreeSize: 60,
    maxFreeStart: 40,
    freeBlockCount: 2,
    usedBlockCount: 2,
  });
});

test('合并边界：首块仅右合并、末块仅左合并、唯一块释放为整块空闲', () => {
  // 首块释放：只有右邻空闲
  const head = makeState(200, [
    { start: 0, size: 50, status: 'used', id: 'P1' },
    { start: 50, size: 30, status: 'free' },
    { start: 80, size: 120, status: 'used', id: 'P2' },
  ]);
  const r1 = releaseBlock(head, 'P1');
  assert.deepEqual(r1, {
    released: { start: 0, size: 50, id: 'P1' },
    merge: { left: false, right: true, size: 80 },
  });
  assert.deepEqual(head.blocks, [
    { start: 0, size: 80, status: 'free' },
    { start: 80, size: 120, status: 'used', id: 'P2' },
  ]);
  assert.deepEqual(head.freed, ['P1']);
  assertStateValid(head, '首块释放后');

  // 末块释放：只有左邻空闲
  const tail = makeState(200, [
    { start: 0, size: 100, status: 'used', id: 'P1' },
    { start: 100, size: 50, status: 'free' },
    { start: 150, size: 50, status: 'used', id: 'P2' },
  ]);
  const r2 = releaseBlock(tail, 'P2');
  assert.deepEqual(r2, {
    released: { start: 150, size: 50, id: 'P2' },
    merge: { left: true, right: false, size: 100 },
  });
  assert.deepEqual(tail.blocks, [
    { start: 0, size: 100, status: 'used', id: 'P1' },
    { start: 100, size: 100, status: 'free' },
  ]);
  assert.deepEqual(tail.freed, ['P2']);
  assertStateValid(tail, '末块释放后');

  // 整个内存就是一个已分配块：释放后整体空闲
  const whole = makeState(128, [{ start: 0, size: 128, status: 'used', id: 'P1' }]);
  const r3 = releaseBlock(whole, 'P1');
  assert.deepEqual(r3, {
    released: { start: 0, size: 128, id: 'P1' },
    merge: { left: false, right: false, size: 128 },
  });
  assert.deepEqual(whole.blocks, [{ start: 0, size: 128, status: 'free' }]);
  assertStateValid(whole, '整块释放后');
  assert.deepEqual(metricsOf(whole), {
    totalSize: 128,
    usedTotal: 0,
    freeTotal: 128,
    maxFreeSize: 128,
    maxFreeStart: 0,
    freeBlockCount: 1,
    usedBlockCount: 0,
  });
});

test('连续多次释放：释放顺序改变合并方向，freed 按成功释放顺序记录，最终完全合并', () => {
  const state = makeState(300, [
    { start: 0, size: 50, status: 'used', id: 'P1' },
    { start: 50, size: 60, status: 'used', id: 'P2' },
    { start: 110, size: 70, status: 'used', id: 'P3' },
    { start: 180, size: 120, status: 'used', id: 'P4' },
  ]);
  const blocksRef = state.blocks;
  assertStateValid(state, '初始');

  // 先释放 P2：左右都是已分配块，不合并
  assert.deepEqual(releaseBlock(state, 'P2'), {
    released: { start: 50, size: 60, id: 'P2' },
    merge: { left: false, right: false, size: 60 },
  });
  assert.deepEqual(state.blocks, [
    { start: 0, size: 50, status: 'used', id: 'P1' },
    { start: 50, size: 60, status: 'free' },
    { start: 110, size: 70, status: 'used', id: 'P3' },
    { start: 180, size: 120, status: 'used', id: 'P4' },
  ]);
  assertStateValid(state, '释放 P2 后');

  // 再释放 P1：右邻是刚释放的空闲块 P2，变为仅右合并
  assert.deepEqual(releaseBlock(state, 'P1'), {
    released: { start: 0, size: 50, id: 'P1' },
    merge: { left: false, right: true, size: 110 },
  });
  assert.deepEqual(state.blocks, [
    { start: 0, size: 110, status: 'free' },
    { start: 110, size: 70, status: 'used', id: 'P3' },
    { start: 180, size: 120, status: 'used', id: 'P4' },
  ]);
  assertStateValid(state, '释放 P1 后');

  // 再释放 P3：左邻是空闲块，变为仅左合并
  assert.deepEqual(releaseBlock(state, 'P3'), {
    released: { start: 110, size: 70, id: 'P3' },
    merge: { left: true, right: false, size: 180 },
  });
  assert.deepEqual(state.blocks, [
    { start: 0, size: 180, status: 'free' },
    { start: 180, size: 120, status: 'used', id: 'P4' },
  ]);
  assertStateValid(state, '释放 P3 后');

  // 最后释放 P4：与左侧整块空闲区合并，全内存合一
  assert.deepEqual(releaseBlock(state, 'P4'), {
    released: { start: 180, size: 120, id: 'P4' },
    merge: { left: true, right: false, size: 300 },
  });
  assert.equal(state.blocks, blocksRef);
  assert.deepEqual(state.blocks, [{ start: 0, size: 300, status: 'free' }]);
  assert.deepEqual(state.freed, ['P2', 'P1', 'P3', 'P4']);
  assertStateValid(state, '全部释放后');
  assert.deepEqual(metricsOf(state), {
    totalSize: 300,
    usedTotal: 0,
    freeTotal: 300,
    maxFreeSize: 300,
    maxFreeStart: 0,
    freeBlockCount: 1,
    usedBlockCount: 0,
  });
});

test('不会跨过已分配块合并：左端空闲块虽存在但不与该块相邻', () => {
  const state = makeState(400, [
    { start: 0, size: 100, status: 'free' },
    { start: 100, size: 100, status: 'used', id: 'P1' },
    { start: 200, size: 100, status: 'used', id: 'P2' },
    { start: 300, size: 100, status: 'free' },
  ]);
  assertStateValid(state, '释放前');

  const result = releaseBlock(state, 'P2');

  assert.deepEqual(result, {
    released: { start: 200, size: 100, id: 'P2' },
    merge: { left: false, right: true, size: 200 },
  });
  assert.deepEqual(state.blocks, [
    { start: 0, size: 100, status: 'free' },
    { start: 100, size: 100, status: 'used', id: 'P1' },
    { start: 200, size: 200, status: 'free' },
  ]);
  assertStateValid(state, '释放后');
  assert.deepEqual(metricsOf(state), {
    totalSize: 400,
    usedTotal: 100,
    freeTotal: 300,
    maxFreeSize: 200,
    maxFreeStart: 200,
    freeBlockCount: 2,
    usedBlockCount: 1,
  });
});

test('原地修改 state.blocks/state.freed，返回的 released 是释放前快照', () => {
  const state = makeState(100, [
    { start: 0, size: 40, status: 'used', id: 'P1' },
    { start: 40, size: 60, status: 'used', id: 'P2' },
  ]);
  const blocksRef = state.blocks;
  const freedRef = state.freed;

  const result = releaseBlock(state, 'P1');

  assert.equal(state.blocks, blocksRef, 'state.blocks 应为同一数组引用');
  assert.equal(state.freed, freedRef, 'state.freed 应为同一数组引用');
  assert.deepEqual(state.blocks[0], { start: 0, size: 40, status: 'free' });

  // 后续再修改状态不应影响已经返回的 released 快照
  state.blocks[0].start = 999;
  state.blocks[0].size = 999;
  assert.deepEqual(result.released, { start: 0, size: 40, id: 'P1' });
});

test('防御性检查：传入非当前已分配编号（重复释放/未知编号）时抛错且不改变状态', () => {
  const state = makeState(100, [
    { start: 0, size: 40, status: 'used', id: 'P1' },
    { start: 40, size: 60, status: 'free' },
  ]);
  const before = structuredClone(state);

  assert.throws(() => releaseBlock(state, 'P_NO_SUCH'), /当前未被占用/);
  assert.deepEqual(state, before, '未知编号不得改变状态');

  releaseBlock(state, 'P1');
  const afterFirstRelease = structuredClone(state);

  // 即使绕过 validateOp 直接重复调用，releaseBlock 也不会重复修改状态
  assert.throws(() => releaseBlock(state, 'P1'), /当前未被占用/);
  assert.deepEqual(state, afterFirstRelease, '重复释放不得改变状态');
  assert.deepEqual(state.freed, ['P1']);
});
