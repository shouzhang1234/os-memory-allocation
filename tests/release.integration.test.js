import { test } from 'node:test';
import assert from 'node:assert/strict';

import { releaseBlock } from '../src/release.js';

/*
 * 成员四的联调用例：通过成员一的 src/engine.js（step/runSequence）与 src/model.js
 * 验证“非法输入由模型层拒绝且不改变状态”，以及 releaseBlock 返回值被引擎正确
 * 汇总为 release 结果（released / merge / mergeType）。
 *
 * 目前仓库中只有文档，src/model.js 与 src/engine.js 尚未交付；
 * 在它们出现之前，本文件中的用例自动跳过；交付后无需修改即可运行。
 */

async function loadMemberOneModules() {
  try {
    const [model, engine] = await Promise.all([
      import('../src/model.js'),
      import('../src/engine.js'),
    ]);
    return { model, engine };
  } catch (error) {
    if (error && error.code === 'ERR_MODULE_NOT_FOUND') {
      return null;
    }
    throw error;
  }
}

const modules = await loadMemberOneModules();
const pendingReason = modules
  ? false
  : '等待成员一交付 src/model.js 与 src/engine.js 后自动启用';

/** 联调用占位选块：只用于让合法 alloc 能执行，不是成员二/三的正式实现。 */
function chooseFirstAdequate(blocks, size) {
  for (let i = 0; i < blocks.length; i += 1) {
    if (blocks[i].status === 'free' && blocks[i].size >= size) {
      return i;
    }
  }
  return null;
}

const impl = { name: 'member4-integration', choose: chooseFirstAdequate, release: releaseBlock };

function run(ops, totalSize = 100) {
  return modules.engine.runSequence({ ops, impl, totalSize });
}

test('联调：重复释放 -> DOUBLE_FREE，且失败步骤不改变状态', { skip: pendingReason }, () => {
  const r = run([
    { type: 'alloc', id: 'P1', size: 20 },
    { type: 'free', id: 'P1' },
    { type: 'free', id: 'P1' },
  ]);

  assert.equal(r.results.length, 3);
  assert.equal(r.results[1].ok, true);
  const failed = r.results[2];
  assert.equal(failed.ok, false);
  assert.equal(failed.reason, 'DOUBLE_FREE');
  assert.deepEqual(failed.state, r.results[1].state, '重复释放失败后状态应与失败前完全相同');
  assert.deepEqual(r.finalState, r.results[1].state);
  assert.deepEqual(r.finalState.freed, ['P1'], '失败释放不得再次写入 freed');
  assert.equal(r.invariants.ok, true);
});

test('联调：未知编号 -> UNKNOWN_ID，且不改变状态', { skip: pendingReason }, () => {
  const r = run([{ type: 'free', id: 'NEVER_ALLOCATED' }]);

  const failed = r.results[0];
  assert.equal(failed.ok, false);
  assert.equal(failed.reason, 'UNKNOWN_ID');
  assert.deepEqual(failed.state, r.initial.state);
  assert.deepEqual(r.finalState, r.initial.state);
  assert.equal(r.invariants.ok, true);
});

test('联调：编号当前已占用 -> ID_IN_USE，且不改变状态', { skip: pendingReason }, () => {
  const r = run([
    { type: 'alloc', id: 'P1', size: 20 },
    { type: 'alloc', id: 'P1', size: 10 },
  ]);

  assert.equal(r.results[0].ok, true);
  const failed = r.results[1];
  assert.equal(failed.ok, false);
  assert.equal(failed.reason, 'ID_IN_USE');
  assert.deepEqual(failed.state, r.results[0].state);
  assert.deepEqual(r.finalState, r.results[0].state);
  assert.equal(r.invariants.ok, true);
});

test('联调：释放后复用编号 -> ID_REUSED，且不改变状态', { skip: pendingReason }, () => {
  const r = run([
    { type: 'alloc', id: 'P1', size: 20 },
    { type: 'free', id: 'P1' },
    { type: 'alloc', id: 'P1', size: 10 },
  ]);

  assert.equal(r.results[1].ok, true);
  const failed = r.results[2];
  assert.equal(failed.ok, false);
  assert.equal(failed.reason, 'ID_REUSED');
  assert.deepEqual(failed.state, r.results[1].state);
  assert.deepEqual(r.finalState, r.results[1].state);
  assert.deepEqual(r.finalState.freed, ['P1']);
  assert.equal(r.invariants.ok, true);
});

test('联调：非法编号（空白/缺失）-> INVALID_ID，且不改变状态', { skip: pendingReason }, () => {
  const ops = [
    { type: 'alloc', id: '', size: 10 },
    { type: 'alloc', id: '   ', size: 10 },
    { type: 'alloc', size: 10 },
    { type: 'free', id: '' },
    { type: 'free' },
  ];

  for (const op of ops) {
    const r = run([op]);
    const failed = r.results[0];
    assert.equal(failed.ok, false, `op=${JSON.stringify(op)} 应被拒绝`);
    assert.equal(failed.reason, 'INVALID_ID', `op=${JSON.stringify(op)}`);
    assert.deepEqual(failed.state, r.initial.state);
    assert.deepEqual(r.finalState, r.initial.state);
    assert.equal(r.invariants.ok, true);
  }
});

test('联调：非法申请大小 -> INVALID_SIZE，且不改变状态', { skip: pendingReason }, () => {
  const badSizes = [0, -5, 1.5, '10', NaN, null, undefined];

  for (const size of badSizes) {
    const op = { type: 'alloc', id: 'P1', size };
    const r = run([op]);
    const failed = r.results[0];
    assert.equal(failed.ok, false, `size=${String(size)} 应被拒绝`);
    assert.equal(failed.reason, 'INVALID_SIZE', `size=${String(size)}`);
    assert.deepEqual(failed.state, r.initial.state);
    assert.deepEqual(r.finalState, r.initial.state);
    assert.equal(r.invariants.ok, true);
  }
});

test('联调：经引擎释放时 released/merge 正确汇总为 mergeType', { skip: pendingReason }, () => {
  // 无合并：P1 | P2 | P3，释放中间的 P2
  const none = run([
    { type: 'alloc', id: 'P1', size: 20 },
    { type: 'alloc', id: 'P2', size: 20 },
    { type: 'alloc', id: 'P3', size: 40 },
    { type: 'free', id: 'P2' },
  ]);
  assert.equal(none.results[3].ok, true);
  assert.deepEqual(none.results[3].released, { start: 20, size: 20, id: 'P2' });
  assert.deepEqual(none.results[3].merge, { left: false, right: false, size: 20 });
  assert.equal(none.results[3].mergeType, 'none');
  assert.equal(none.invariants.ok, true);

  // 仅左合并：先释放 P1 形成左空闲区，再释放 P2
  const left = run([
    { type: 'alloc', id: 'P1', size: 30 },
    { type: 'alloc', id: 'P2', size: 20 },
    { type: 'alloc', id: 'P3', size: 20 },
    { type: 'free', id: 'P1' },
    { type: 'free', id: 'P2' },
  ]);
  assert.equal(left.results[4].ok, true);
  assert.deepEqual(left.results[4].released, { start: 30, size: 20, id: 'P2' });
  assert.deepEqual(left.results[4].merge, { left: true, right: false, size: 50 });
  assert.equal(left.results[4].mergeType, 'left');
  assert.equal(left.invariants.ok, true);

  // 仅右合并：P1 | P2 | P3 | 空闲尾部，释放 P3 吸收右邻空闲块
  const right = run([
    { type: 'alloc', id: 'P1', size: 30 },
    { type: 'alloc', id: 'P2', size: 20 },
    { type: 'alloc', id: 'P3', size: 20 },
    { type: 'free', id: 'P3' },
  ]);
  assert.equal(right.results[3].ok, true);
  assert.deepEqual(right.results[3].released, { start: 50, size: 20, id: 'P3' });
  assert.deepEqual(right.results[3].merge, { left: false, right: true, size: 50 });
  assert.equal(right.results[3].mergeType, 'right');
  assert.equal(right.invariants.ok, true);

  // 两侧同时合并：逐步释放 P1、P3 后，P2 左右都是空闲块
  const both = run([
    { type: 'alloc', id: 'P1', size: 30 },
    { type: 'alloc', id: 'P2', size: 20 },
    { type: 'alloc', id: 'P3', size: 20 },
    { type: 'free', id: 'P1' },
    { type: 'free', id: 'P3' },
    { type: 'free', id: 'P2' },
  ]);
  assert.equal(both.results[5].ok, true);
  assert.deepEqual(both.results[5].released, { start: 30, size: 20, id: 'P2' });
  assert.deepEqual(both.results[5].merge, { left: true, right: true, size: 100 });
  assert.equal(both.results[5].mergeType, 'both');
  assert.deepEqual(both.finalState.blocks, [{ start: 0, size: 100, status: 'free' }]);
  assert.deepEqual(both.finalState.freed, ['P1', 'P3', 'P2']);
  assert.equal(both.finalMetrics.freeTotal, 100);
  assert.equal(both.finalMetrics.maxFreeSize, 100);
  assert.equal(both.finalMetrics.freeBlockCount, 1);
  assert.equal(both.invariants.ok, true);
});

test('联调：三种合并记录中的完整操作序列（totalSize=300）', { skip: pendingReason }, () => {
  // 仅左侧合并
  const left = run(
    [
      { type: 'alloc', id: 'P1', size: 60 },
      { type: 'alloc', id: 'P2', size: 100 },
      { type: 'alloc', id: 'P3', size: 40 },
      { type: 'free', id: 'P1' },
      { type: 'free', id: 'P2' },
    ],
    300
  );
  assert.equal(left.results[4].ok, true);
  assert.deepEqual(left.results[4].released, { start: 60, size: 100, id: 'P2' });
  assert.deepEqual(left.results[4].merge, { left: true, right: false, size: 160 });
  assert.equal(left.results[4].mergeType, 'left');
  assert.deepEqual(left.finalState.blocks, [
    { start: 0, size: 160, status: 'free' },
    { start: 160, size: 40, status: 'used', id: 'P3' },
    { start: 200, size: 100, status: 'free' },
  ]);
  assert.deepEqual(left.finalState.freed, ['P1', 'P2']);
  assert.deepEqual(left.finalMetrics, {
    totalSize: 300,
    usedTotal: 40,
    freeTotal: 260,
    maxFreeSize: 160,
    maxFreeStart: 0,
    freeBlockCount: 2,
    usedBlockCount: 1,
  });
  assert.equal(left.invariants.ok, true);

  // 仅右侧合并
  const right = run(
    [
      { type: 'alloc', id: 'P1', size: 60 },
      { type: 'alloc', id: 'P2', size: 100 },
      { type: 'free', id: 'P2' },
    ],
    300
  );
  assert.equal(right.results[2].ok, true);
  assert.deepEqual(right.results[2].released, { start: 60, size: 100, id: 'P2' });
  assert.deepEqual(right.results[2].merge, { left: false, right: true, size: 240 });
  assert.equal(right.results[2].mergeType, 'right');
  assert.deepEqual(right.finalState.blocks, [
    { start: 0, size: 60, status: 'used', id: 'P1' },
    { start: 60, size: 240, status: 'free' },
  ]);
  assert.deepEqual(right.finalState.freed, ['P2']);
  assert.deepEqual(right.finalMetrics, {
    totalSize: 300,
    usedTotal: 60,
    freeTotal: 240,
    maxFreeSize: 240,
    maxFreeStart: 60,
    freeBlockCount: 1,
    usedBlockCount: 1,
  });
  assert.equal(right.invariants.ok, true);

  // 两侧同时合并
  const both = run(
    [
      { type: 'alloc', id: 'P1', size: 40 },
      { type: 'alloc', id: 'P2', size: 60 },
      { type: 'alloc', id: 'P3', size: 80 },
      { type: 'alloc', id: 'P4', size: 30 },
      { type: 'alloc', id: 'P5', size: 90 },
      { type: 'free', id: 'P2' },
      { type: 'free', id: 'P4' },
      { type: 'free', id: 'P3' },
    ],
    300
  );
  assert.equal(both.results[5].mergeType, 'none');
  assert.equal(both.results[6].mergeType, 'none');
  assert.equal(both.results[7].ok, true);
  assert.deepEqual(both.results[7].released, { start: 100, size: 80, id: 'P3' });
  assert.deepEqual(both.results[7].merge, { left: true, right: true, size: 170 });
  assert.equal(both.results[7].mergeType, 'both');
  assert.deepEqual(both.finalState.blocks, [
    { start: 0, size: 40, status: 'used', id: 'P1' },
    { start: 40, size: 170, status: 'free' },
    { start: 210, size: 90, status: 'used', id: 'P5' },
  ]);
  assert.deepEqual(both.finalState.freed, ['P2', 'P4', 'P3']);
  assert.deepEqual(both.finalMetrics, {
    totalSize: 300,
    usedTotal: 130,
    freeTotal: 170,
    maxFreeSize: 170,
    maxFreeStart: 40,
    freeBlockCount: 1,
    usedBlockCount: 2,
  });
  assert.equal(both.invariants.ok, true);
});

test('联调：释放顺序对合并方向的影响（totalSize=300）', { skip: pendingReason }, () => {
  const r = run(
    [
      { type: 'alloc', id: 'P1', size: 50 },
      { type: 'alloc', id: 'P2', size: 60 },
      { type: 'alloc', id: 'P3', size: 70 },
      { type: 'alloc', id: 'P4', size: 120 },
      { type: 'free', id: 'P2' },
      { type: 'free', id: 'P1' },
      { type: 'free', id: 'P3' },
      { type: 'free', id: 'P4' },
    ],
    300
  );

  const releaseSteps = r.results.slice(4);
  assert.deepEqual(
    releaseSteps.map((step) => [step.ok, step.mergeType, step.merge.size]),
    [
      [true, 'none', 60],
      [true, 'right', 110],
      [true, 'left', 180],
      [true, 'left', 300],
    ]
  );
  assert.deepEqual(r.finalState.freed, ['P2', 'P1', 'P3', 'P4']);
  assert.deepEqual(r.finalState.blocks, [{ start: 0, size: 300, status: 'free' }]);
  assert.deepEqual(r.finalMetrics, {
    totalSize: 300,
    usedTotal: 0,
    freeTotal: 300,
    maxFreeSize: 300,
    maxFreeStart: 0,
    freeBlockCount: 1,
    usedBlockCount: 0,
  });
  assert.equal(r.invariants.ok, true);
});
