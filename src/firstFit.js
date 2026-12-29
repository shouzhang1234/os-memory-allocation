/**
 * 首次适应：按地址递增（数组下标递增）查找第一个能放下本次申请的空闲块。
 *
 * 只读 blocks，不修改状态。状态克隆、分割、失败判定和合并都由成员一的引擎统一处理。
 *
 * @param {Array<{start:number, size:number, status:'free'|'used', id?:string}>} blocks
 * @param {number} size 申请量
 * @returns {number|null} 空闲块下标；找不到返回 null
 */
export function chooseFirstFit(blocks, size) {
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    if (block.status === 'free' && block.size >= size) {
      return i;
    }
  }
  return null;
}
