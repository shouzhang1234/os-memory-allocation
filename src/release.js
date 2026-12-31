/**
 * 释放与合并（成员四 叽叽叽）
 *
 * 接口契约见 docs/模型与接口.md 第 7.1、8 节：
 *   releaseBlock(state, id) -> { released, merge }
 *
 * 约定：
 * - 引擎传入的 state 是状态副本，id 一定是当前已分配的编号；
 *   非法操作（重复释放、未知编号等）由 model.validateOp 在调用本函数之前拦截。
 * - 原地修改 state.blocks 与 state.freed，并返回：
 *     released = { start, size, id }       释放前的原块
 *     merge    = { left, right, size }     是否与左/右空闲邻居合并，以及合并后的最终大小
 *
 * @param {{ totalSize: number, blocks: Array<object>, freed: string[] }} state
 * @param {string} id 当前已分配的编号
 * @returns {{ released: { start: number, size: number, id: string }, merge: { left: boolean, right: boolean, size: number } }}
 */
export function releaseBlock(state, id) {
  const blocks = state.blocks;
  const index = blocks.findIndex(
    (block) => block.status === 'used' && block.id === id
  );

  // 契约保证 id 当前已分配；这里做防御性检查，避免在异常状态下破坏内存布局。
  if (index === -1) {
    throw new Error(`releaseBlock: 编号 "${String(id)}" 当前未被占用`);
  }

  const block = blocks[index];
  const released = { start: block.start, size: block.size, id: block.id };

  const leftBlock = index > 0 ? blocks[index - 1] : null;
  const rightBlock = index < blocks.length - 1 ? blocks[index + 1] : null;

  // 只合并地址上真正相邻的空闲邻居。
  const mergeLeft =
    leftBlock !== null &&
    leftBlock.status === 'free' &&
    leftBlock.start + leftBlock.size === block.start;
  const mergeRight =
    rightBlock !== null &&
    rightBlock.status === 'free' &&
    block.start + block.size === rightBlock.start;

  let mergedSize;

  if (mergeLeft && mergeRight) {
    // 两侧同时合并：左空闲块 + 被释放块 + 右空闲块
    mergedSize = leftBlock.size + block.size + rightBlock.size;
    blocks.splice(index - 1, 3, {
      start: leftBlock.start,
      size: mergedSize,
      status: 'free',
    });
  } else if (mergeLeft) {
    // 仅左侧合并：把左空闲块向右扩展
    mergedSize = leftBlock.size + block.size;
    blocks.splice(index, 1);
    blocks[index - 1] = {
      start: leftBlock.start,
      size: mergedSize,
      status: 'free',
    };
  } else if (mergeRight) {
    // 仅右侧合并：被释放块与右空闲块合并，起址仍为被释放块起址
    mergedSize = block.size + rightBlock.size;
    blocks.splice(index, 2, {
      start: block.start,
      size: mergedSize,
      status: 'free',
    });
  } else {
    // 无空闲邻居：只把该块改为空闲
    mergedSize = block.size;
    blocks[index] = {
      start: block.start,
      size: block.size,
      status: 'free',
    };
  }

  state.freed.push(id);

  return {
    released,
    merge: {
      left: mergeLeft,
      right: mergeRight,
      size: mergedSize,
    },
  };
}
