// src/engine.js
// 统一操作引擎：申请、释放、合并、策略选择与逐步状态轨迹（成员一负责）
//
// 统一规则：
// - 策略：first-fit 按地址递增查找第一个足够大的空闲区；best-fit 选择满足需求的最小空闲区，同长时取低地址。
// - 分割：从选中空闲区的低地址端切出申请量；若无剩余则整块移除。
// - 合并：释放时分别检查左邻、右邻是否空闲，支持无合并 / 仅左 / 仅右 / 两侧同时合并。
// - 失败：任何失败操作都不改变状态（包括 nextId、freedIds），直接返回原状态对象。
// - 编号：从 1 开始单调递增，释放后不复用。
// - 序列：每组操作序列不超过 MAX_SEQUENCE_STEPS（20）步，由 runSequence 强制校验。

import {
  ERROR_CODES,
  InvariantViolationError,
  checkInvariants,
  cloneState,
  getMetrics,
} from './model.js';

export const STRATEGIES = Object.freeze({
  FIRST_FIT: 'first-fit',
  BEST_FIT: 'best-fit',
});

export const MAX_SEQUENCE_STEPS = 20;

export function isValidStrategy(strategy) {
  return strategy === STRATEGIES.FIRST_FIT || strategy === STRATEGIES.BEST_FIT;
}

/**
 * 在空闲区表中选择目标空闲区下标；找不到返回 -1。
 * free 必须按 start 升序排列。
 */
export function chooseFreeBlockIndex(free, size, strategy) {
  if (strategy === STRATEGIES.FIRST_FIT) {
    for (let i = 0; i < free.length; i += 1) {
      if (free[i].size >= size) return i;
    }
    return -1;
  }
  if (strategy === STRATEGIES.BEST_FIT) {
    let best = -1;
    for (let i = 0; i < free.length; i += 1) {
      const block = free[i];
      if (block.size < size) continue;
      // 严格小于才替换：同长时保留先出现的低地址空闲区
      if (best === -1 || block.size < free[best].size) best = i;
    }
    return best;
  }
  return -1;
}

/**
 * 申请内存。失败时返回原状态对象，不改变任何字段。
 * @returns 成功：{ ok: true, id, start, size, strategy, chosenFreeBlock, state }
 *          失败：{ ok: false, code, message, ..., state }
 */
export function allocate(state, size, strategy = STRATEGIES.FIRST_FIT) {
  if (!isValidStrategy(strategy)) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_STRATEGY,
      message: `未知分配策略：${String(strategy)}`,
      state,
    };
  }
  if (!Number.isInteger(size) || size <= 0) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_SIZE,
      message: `申请大小必须是正整数，收到：${String(size)}`,
      state,
    };
  }
  if (size > state.totalSize) {
    const metrics = getMetrics(state);
    return {
      ok: false,
      code: ERROR_CODES.REQUEST_TOO_LARGE,
      message: `申请大小 ${size} 超过内存总容量 ${state.totalSize}`,
      required: size,
      totalSize: state.totalSize,
      freeBytes: metrics.freeBytes,
      maxFreeBlock: metrics.maxFreeBlock,
      state,
    };
  }

  const index = chooseFreeBlockIndex(state.free, size, strategy);
  if (index === -1) {
    const metrics = getMetrics(state);
    // 区分失败原因：空闲总量足够但无足够大的连续空闲块，还是空闲总量本身不足
    const reason = metrics.freeBytes >= size ? 'FRAGMENTED' : 'TOTAL_INSUFFICIENT';
    const message =
      reason === 'FRAGMENTED'
        ? `空闲总量 ${metrics.freeBytes} 足够，但最大空闲块仅 ${metrics.maxFreeBlock}，无法满足 ${size}`
        : `空闲总量仅 ${metrics.freeBytes}，不足以满足 ${size}`;
    return {
      ok: false,
      code: ERROR_CODES.NO_SUITABLE_BLOCK,
      message,
      reason,
      required: size,
      freeBytes: metrics.freeBytes,
      maxFreeBlock: metrics.maxFreeBlock,
      state,
    };
  }

  const chosen = state.free[index];
  const chosenFreeBlock = { start: chosen.start, size: chosen.size };
  const next = cloneState(state);
  const id = next.nextId;
  next.nextId += 1;

  const allocStart = chosen.start;
  const remainder = chosen.size - size;
  if (remainder === 0) {
    next.free.splice(index, 1);
  } else {
    // 从低地址端切出，剩余部分留在原位置之后
    const target = next.free[index];
    target.start = allocStart + size;
    target.size = remainder;
  }

  const allocatedBlock = { id, start: allocStart, size };
  let insertAt = next.allocated.findIndex((block) => block.start > allocStart);
  if (insertAt === -1) insertAt = next.allocated.length;
  next.allocated.splice(insertAt, 0, allocatedBlock);

  return {
    ok: true,
    id,
    start: allocStart,
    size,
    strategy,
    chosenFreeBlock,
    state: next,
  };
}

/**
 * 按唯一编号释放内存并合并相邻空闲区。失败时返回原状态对象。
 * @returns 成功：{ ok: true, id, start, size, merged, freeBlock, state }
 *          merged 取值：'none' | 'left' | 'right' | 'both'
 *          失败：{ ok: false, code, message, state }
 */
export function free(state, id) {
  if (!Number.isInteger(id) || id <= 0) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_ID,
      message: `释放编号必须是正整数，收到：${String(id)}`,
      state,
    };
  }

  const index = state.allocated.findIndex((block) => block.id === id);
  if (index === -1) {
    if (state.freedIds.includes(id)) {
      return {
        ok: false,
        code: ERROR_CODES.ALREADY_FREED,
        message: `编号 ${id} 已经释放过，拒绝重复释放`,
        state,
      };
    }
    return {
      ok: false,
      code: ERROR_CODES.UNKNOWN_ID,
      message: `编号 ${id} 不存在（从未分配过）`,
      state,
    };
  }

  const next = cloneState(state);
  const [released] = next.allocated.splice(index, 1);
  next.freedIds.push(id);
  next.freedIds.sort((a, b) => a - b);

  // 找到释放块在空闲区表中的插入位置（按 start 升序）
  let insertAt = next.free.findIndex((block) => block.start > released.start);
  if (insertAt === -1) insertAt = next.free.length;

  const left = insertAt > 0 ? next.free[insertAt - 1] : null;
  const right = insertAt < next.free.length ? next.free[insertAt] : null;
  const hasLeft = left !== null && left.start + left.size === released.start;
  const hasRight = right !== null && released.start + released.size === right.start;

  let merged;
  let freeBlock;

  if (hasLeft && hasRight) {
    left.size += released.size + right.size;
    next.free.splice(insertAt, 1);
    merged = 'both';
    freeBlock = { start: left.start, size: left.size };
  } else if (hasLeft) {
    left.size += released.size;
    merged = 'left';
    freeBlock = { start: left.start, size: left.size };
  } else if (hasRight) {
    right.start = released.start;
    right.size += released.size;
    merged = 'right';
    freeBlock = { start: right.start, size: right.size };
  } else {
    const block = { start: released.start, size: released.size };
    next.free.splice(insertAt, 0, block);
    merged = 'none';
    freeBlock = { start: block.start, size: block.size };
  }

  return {
    ok: true,
    id,
    start: released.start,
    size: released.size,
    merged,
    freeBlock,
    state: next,
  };
}

/**
 * 统一操作入口。
 * operation 格式：{ type: 'alloc', size } 或 { type: 'free', id }
 * （同时兼容 type 写作 op、alloc 写作 allocate、free 写作 release）
 */
export function applyOperation(state, operation, options = {}) {
  const strategy = options.strategy ?? STRATEGIES.FIRST_FIT;
  if (operation === null || typeof operation !== 'object' || Array.isArray(operation)) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_OPERATION,
      message: '操作必须是对象，例如 { type: "alloc", size: 16 }',
      state,
    };
  }
  const type = operation.type ?? operation.op;
  if (type === 'alloc' || type === 'allocate') {
    return allocate(state, operation.size, strategy);
  }
  if (type === 'free' || type === 'release') {
    return free(state, operation.id);
  }
  return {
    ok: false,
    code: ERROR_CODES.INVALID_OPERATION,
    message: `未知操作类型：${String(type)}`,
    state,
  };
}

/**
 * 从同一初始状态运行一组操作，输出逐步轨迹与最终状态。
 * 每步都会校验：成功操作后满足全部不变量；失败操作不改变状态（保持同一状态对象）。
 * @param {object} initialState
 * @param {Array<object>} operations 不超过 maxSteps（默认 20）步
 * @param {{ strategy?: string, maxSteps?: number }} options
 */
export function runSequence(initialState, operations, options = {}) {
  const strategy = options.strategy ?? STRATEGIES.FIRST_FIT;
  const maxSteps = options.maxSteps ?? MAX_SEQUENCE_STEPS;

  if (!isValidStrategy(strategy)) throw new RangeError(`未知分配策略：${String(strategy)}`);
  if (!Array.isArray(operations)) throw new TypeError('operations 必须是数组');
  if (!Number.isInteger(maxSteps) || maxSteps <= 0) throw new RangeError('maxSteps 必须是正整数');
  if (operations.length > maxSteps) {
    throw new RangeError(`操作序列不能超过 ${maxSteps} 步，当前为 ${operations.length} 步`);
  }

  const initialCheck = checkInvariants(initialState);
  if (!initialCheck.ok) throw new InvariantViolationError(initialCheck.violations);

  let current = cloneState(initialState);
  const steps = [];

  for (let i = 0; i < operations.length; i += 1) {
    const operation = operations[i];
    const before = current;
    const result = applyOperation(current, operation, { strategy });

    if (!result.ok) {
      if (result.state !== before) {
        throw new Error(`第 ${i + 1} 步操作失败，但状态发生了变化`);
      }
    } else {
      const check = checkInvariants(result.state);
      if (!check.ok) throw new InvariantViolationError(check.violations);
    }

    const { state: nextState, ...summary } = result;
    current = nextState;

    steps.push({
      index: i + 1,
      operation: operation !== null && typeof operation === 'object' ? { ...operation } : operation,
      ...summary,
      state: cloneState(current),
      metrics: getMetrics(current),
      invariants: { ok: true },
    });
  }

  const failureCount = steps.filter((step) => !step.ok).length;

  return {
    strategy,
    maxSteps,
    initialState: cloneState(initialState),
    initialMetrics: getMetrics(initialState),
    steps,
    finalState: cloneState(current),
    finalMetrics: getMetrics(current),
    failureCount,
    allInvariantsHold: true,
  };
}
