// src/model.js
// 固定大小连续内存模型：状态表示、统一指标口径与不变量校验器（成员一负责）
//
// 统一约定（全员遵守）：
// 1. 内存是固定大小的连续整数地址空间，地址从 0 开始，区间为左闭右开 [start, start + size)。
// 2. 申请量必须是正整数；不做内存紧缩；所有操作都不得改变总容量。
// 3. free 为空闲区表，按 start 升序排列，且任意两个空闲区互不相邻（相邻空闲区必须已经合并）。
// 4. allocated 为已分配区表，按 start 升序排列；每块带全局唯一、从 1 单调递增、释放后不复用的整数编号 id。
// 5. freedIds 记录已经释放过的编号，用于区分“重复释放”（编号存在于此）与“未知编号”（从未分配过）。
// 6. 状态对象视为不可变：所有操作都返回新状态；操作失败时原状态保持不变（返回原对象引用）。

export const DEFAULT_TOTAL_SIZE = 1024;

export const ERROR_CODES = Object.freeze({
  INVALID_SIZE: 'INVALID_SIZE',
  INVALID_OPERATION: 'INVALID_OPERATION',
  INVALID_STRATEGY: 'INVALID_STRATEGY',
  INVALID_ID: 'INVALID_ID',
  REQUEST_TOO_LARGE: 'REQUEST_TOO_LARGE',
  NO_SUITABLE_BLOCK: 'NO_SUITABLE_BLOCK',
  UNKNOWN_ID: 'UNKNOWN_ID',
  ALREADY_FREED: 'ALREADY_FREED',
});

// 不变量违规代码（checkInvariants 返回的 violations[].code）
export const INVARIANT_CODES = Object.freeze({
  STATE_SHAPE: 'STATE_SHAPE',
  BLOCK_SHAPE: 'BLOCK_SHAPE',
  BLOCK_RANGE: 'BLOCK_RANGE',
  FREE_ORDER: 'FREE_ORDER',
  FREE_OVERLAP: 'FREE_OVERLAP',
  ADJACENT_FREE_NOT_MERGED: 'ADJACENT_FREE_NOT_MERGED',
  ALLOCATED_ORDER: 'ALLOCATED_ORDER',
  ALLOCATED_OVERLAP: 'ALLOCATED_OVERLAP',
  DUPLICATE_ALLOCATED_ID: 'DUPLICATE_ALLOCATED_ID',
  DUPLICATE_FREED_ID: 'DUPLICATE_FREED_ID',
  INVALID_ID_HISTORY: 'INVALID_ID_HISTORY',
  CROSS_OVERLAP: 'CROSS_OVERLAP',
  CONSERVATION: 'CONSERVATION',
  ID_COUNTER: 'ID_COUNTER',
});

export class InvariantViolationError extends Error {
  constructor(violations) {
    const detail = violations.map((v) => `[${v.code}] ${v.message}`).join('；');
    super(`状态不变量校验失败：${detail}`);
    this.name = 'InvariantViolationError';
    this.violations = violations;
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isValidFreeBlock(block) {
  return (
    isPlainObject(block) &&
    Number.isInteger(block.start) &&
    Number.isInteger(block.size) &&
    block.start >= 0 &&
    block.size > 0
  );
}

function isValidAllocatedBlock(block) {
  return isValidFreeBlock(block) && Number.isInteger(block.id) && block.id > 0;
}

/**
 * 创建初始状态：整块内存均为空闲，尚无已分配区。
 * @param {number} totalSize 内存总容量（正整数）
 */
export function createState(totalSize = DEFAULT_TOTAL_SIZE) {
  if (!Number.isInteger(totalSize) || totalSize <= 0) {
    throw new RangeError('totalSize 必须是正整数');
  }
  return {
    totalSize,
    nextId: 1,
    free: [{ start: 0, size: totalSize }],
    allocated: [],
    freedIds: [],
  };
}

// 深拷贝状态，保证轨迹快照之间互不影响
export function cloneState(state) {
  return {
    totalSize: state.totalSize,
    nextId: state.nextId,
    free: state.free.map((b) => ({ start: b.start, size: b.size })),
    allocated: state.allocated.map((b) => ({ id: b.id, start: b.start, size: b.size })),
    freedIds: [...state.freedIds],
  };
}

/**
 * 统一指标口径：
 * - freeBytes：空闲总量 = 所有空闲区大小之和
 * - maxFreeBlock：最大空闲块 = 单个空闲区的最大大小（没有空闲区时为 0）
 * - freeBlockCount：空闲块数 = 空闲区个数
 * - allocatedBytes：已分配总量 = 所有已分配区大小之和
 * - allocatedBlockCount：已分配块数
 */
export function getMetrics(state) {
  let allocatedBytes = 0;
  for (const block of state.allocated) allocatedBytes += block.size;
  let freeBytes = 0;
  let maxFreeBlock = 0;
  for (const block of state.free) {
    freeBytes += block.size;
    if (block.size > maxFreeBlock) maxFreeBlock = block.size;
  }
  return {
    totalSize: state.totalSize,
    allocatedBytes,
    freeBytes,
    allocatedBlockCount: state.allocated.length,
    freeBlockCount: state.free.length,
    maxFreeBlock,
  };
}

/**
 * 校验状态是否满足全部不变量，返回 { ok, violations }。
 * 检查项：
 * 1. 状态与区块字段形状合法，地址区间落在 [0, totalSize) 内；
 * 2. 已分配区按地址升序、互不重叠、编号唯一；
 * 3. 空闲区按地址升序、互不重叠、互不相邻（相邻空闲区必须已合并）；
 * 4. 已分配区与空闲区不重叠；
 * 5. 已分配量 + 空闲量 === totalSize（守恒）；
 * 6. 已释放编号不重复，且不与仍在已分配表中的编号冲突；
 * 7. nextId 大于所有已使用过的编号。
 */
export function checkInvariants(state) {
  const violations = [];
  const add = (code, message) => violations.push({ code, message });

  if (!isPlainObject(state)) {
    add(INVARIANT_CODES.STATE_SHAPE, '状态必须是非空对象');
    return { ok: false, violations };
  }

  const { totalSize, nextId, free, allocated, freedIds } = state;

  const capacityOk = Number.isInteger(totalSize) && totalSize > 0;
  if (!capacityOk) add(INVARIANT_CODES.STATE_SHAPE, 'totalSize 必须是正整数');
  if (!Number.isInteger(nextId) || nextId <= 0) {
    add(INVARIANT_CODES.STATE_SHAPE, 'nextId 必须是正整数');
  }
  if (!Array.isArray(free) || !Array.isArray(allocated) || !Array.isArray(freedIds)) {
    add(INVARIANT_CODES.STATE_SHAPE, 'free、allocated、freedIds 必须都是数组');
    return { ok: false, violations };
  }

  // 空闲区检查
  for (let i = 0; i < free.length; i += 1) {
    const block = free[i];
    if (!isValidFreeBlock(block)) {
      add(INVARIANT_CODES.BLOCK_SHAPE, `free[${i}] 的 start/size 必须是整数且 size > 0、start >= 0`);
      continue;
    }
    if (capacityOk && block.start + block.size > totalSize) {
      add(
        INVARIANT_CODES.BLOCK_RANGE,
        `free[${i}] 区间 [${block.start}, ${block.start + block.size}) 超出内存范围 [0, ${totalSize})`,
      );
    }
    if (i > 0) {
      const prev = free[i - 1];
      if (isValidFreeBlock(prev)) {
        const prevEnd = prev.start + prev.size;
        if (block.start < prev.start) {
          add(INVARIANT_CODES.FREE_ORDER, `free[${i}] 起始地址小于前一个空闲区，空闲区表未按地址升序排列`);
        } else if (block.start < prevEnd) {
          add(INVARIANT_CODES.FREE_OVERLAP, `free[${i}] 与前一个空闲区地址区间重叠`);
        } else if (block.start === prevEnd) {
          add(
            INVARIANT_CODES.ADJACENT_FREE_NOT_MERGED,
            `free[${i - 1}] 与 free[${i}] 地址相邻，相邻空闲区必须已合并`,
          );
        }
      }
    }
  }

  // 已释放编号检查
  const freedIdSet = new Set();
  for (let i = 0; i < freedIds.length; i += 1) {
    const id = freedIds[i];
    if (!Number.isInteger(id) || id <= 0) {
      add(INVARIANT_CODES.STATE_SHAPE, `freedIds[${i}] 必须是正整数`);
      continue;
    }
    if (freedIdSet.has(id)) {
      add(INVARIANT_CODES.DUPLICATE_FREED_ID, `编号 ${id} 在 freedIds 中重复出现`);
    }
    freedIdSet.add(id);
  }

  // 已分配区检查
  const activeIdSet = new Set();
  let maxUsedId = 0;
  for (const id of freedIdSet) {
    if (id > maxUsedId) maxUsedId = id;
  }
  for (let i = 0; i < allocated.length; i += 1) {
    const block = allocated[i];
    if (!isValidAllocatedBlock(block)) {
      add(INVARIANT_CODES.BLOCK_SHAPE, `allocated[${i}] 的 id/start/size 必须是正整数且 size > 0、start >= 0`);
      continue;
    }
    if (block.id > maxUsedId) maxUsedId = block.id;
    if (capacityOk && block.start + block.size > totalSize) {
      add(
        INVARIANT_CODES.BLOCK_RANGE,
        `allocated[${i}] 区间 [${block.start}, ${block.start + block.size}) 超出内存范围 [0, ${totalSize})`,
      );
    }
    if (activeIdSet.has(block.id)) {
      add(INVARIANT_CODES.DUPLICATE_ALLOCATED_ID, `已分配区编号 ${block.id} 重复出现`);
    }
    activeIdSet.add(block.id);
    if (freedIdSet.has(block.id)) {
      add(INVARIANT_CODES.INVALID_ID_HISTORY, `编号 ${block.id} 已记录在 freedIds 中，却仍处于已分配状态`);
    }
    if (i > 0) {
      const prev = allocated[i - 1];
      if (isValidAllocatedBlock(prev)) {
        const prevEnd = prev.start + prev.size;
        if (block.start < prev.start) {
          add(
            INVARIANT_CODES.ALLOCATED_ORDER,
            `allocated[${i}] 起始地址小于前一个已分配区，已分配区表未按地址升序排列`,
          );
        } else if (block.start < prevEnd) {
          add(INVARIANT_CODES.ALLOCATED_OVERLAP, `allocated[${i}] 与前一个已分配区地址区间重叠`);
        }
      }
    }
  }

  // 已分配区与空闲区交叉重叠检查
  for (let i = 0; i < allocated.length; i += 1) {
    const a = allocated[i];
    if (!isValidAllocatedBlock(a)) continue;
    for (let j = 0; j < free.length; j += 1) {
      const f = free[j];
      if (!isValidFreeBlock(f)) continue;
      const overlap = a.start < f.start + f.size && f.start < a.start + a.size;
      if (overlap) {
        add(
          INVARIANT_CODES.CROSS_OVERLAP,
          `已分配区（id=${a.id}，[${a.start}, ${a.start + a.size})）与空闲区 free[${j}]（[${f.start}, ${f.start + f.size})）重叠`,
        );
      }
    }
  }

  // 总量守恒：已分配量 + 空闲量 === totalSize
  if (capacityOk) {
    let allocatedBytes = 0;
    for (const block of allocated) {
      if (isValidAllocatedBlock(block)) allocatedBytes += block.size;
    }
    let freeBytes = 0;
    for (const block of free) {
      if (isValidFreeBlock(block)) freeBytes += block.size;
    }
    if (allocatedBytes + freeBytes !== totalSize) {
      add(
        INVARIANT_CODES.CONSERVATION,
        `已分配量 ${allocatedBytes} + 空闲量 ${freeBytes} !== 总容量 ${totalSize}`,
      );
    }
  }

  // 编号计数器：nextId 必须大于所有已使用编号
  if (Number.isInteger(nextId) && nextId <= maxUsedId) {
    add(INVARIANT_CODES.ID_COUNTER, `nextId=${nextId} 必须大于所有已使用过的编号（当前最大已用编号为 ${maxUsedId}）`);
  }

  return { ok: violations.length === 0, violations };
}

// 校验不变量，不满足时抛出 InvariantViolationError；满足时返回 true
export function assertInvariants(state) {
  const result = checkInvariants(state);
  if (!result.ok) throw new InvariantViolationError(result.violations);
  return true;
}
