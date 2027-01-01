/**
 * 最佳适应：在放得下本次申请的空闲块中，选 size 最小的那一块；同长取地址最低（下标最小）者。
 *
 * 只读 blocks，不修改状态。状态克隆、从低地址端切分、失败判定与释放合并都由成员一的引擎
 * 统一处理，本函数只回答"选哪一块"。
 *
 * 注意：必须扫完整张表再决定，不能找到第一个放得下的就返回——那是首次适应。
 *
 * @param {Array<{start:number, size:number, status:'free'|'used', id?:string}>} blocks
 *   按地址升序、首尾相接覆盖全内存的块序列（接口文档第 2 节）
 * @param {number} size 申请量
 * @returns {number|null} 选中空闲块的下标；没有任何空闲块放得下时返回 null（不是 -1）
 */
export function chooseBestFit(blocks, size) {
  let best = null;
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    if (block.status !== 'free' || block.size < size) continue;
    if (best === null) {
      best = i;
      continue;
    }
    // 严格小于才替换：等长时保留先出现的那个；再显式比一次地址，
    // 即使调用方传入的顺序不按地址升序，也仍然取地址最低者。
    if (block.size < blocks[best].size) {
      best = i;
    } else if (block.size === blocks[best].size && block.start < blocks[best].start) {
      best = i;
    }
  }
  return best;
}
