/**
 * 商品目录：分页拉取、筛选展示列表、生成渲染数据与文字版。
 * 命令层只负责取账号、调用与回复，不再重复实现分页与格式化。
 */
import { resolveExchangeTime } from './goodsTime.js'
import { formatTimestampShort } from './timeFormat.js'

export async function fetchAllGoods (mysApi, gameKey, { maxPages = 5, pageSize = 20, shouldStop = null } = {}) {
  const allGoods = []
  let page = 1
  while (page <= maxPages) {
    const res = await mysApi.getGoodList(gameKey, page, pageSize)
    if (shouldStop?.()) break
    if (res.retcode !== 0 || !res.data?.list) break
    const list = res.data.list
    if (!list.length) break
    allGoods.push(...list)
    const total = res.data.total
    if (total && allGoods.length >= total) break
    page++
  }
  return allGoods
}

export function selectDisplayGoods (allGoods = [], limit = 20) {
  const timeGoods = allGoods.filter(g => resolveExchangeTime(g) > 0)
  return (timeGoods.length ? timeGoods : allGoods.slice(0, limit)).slice(0, limit)
}

export function buildGoodsRenderList (displayGoods = []) {
  return displayGoods.map(g => {
    const exchangeTime = resolveExchangeTime(g)
    return {
      goods_id: g.goods_id,
      goods_name: g.goods_name || '未命名',
      price: g.price,
      icon: g.icon || '',
      timeText: exchangeTime ? formatTimestampShort(exchangeTime) : '不限时'
    }
  })
}

export function buildGoodsTextList (catName, goods = []) {
  let msgText = `📦 ${catName} 商品列表（共 ${goods.length} 个）\n\n`
  for (let i = 0; i < goods.length; i++) {
    const g = goods[i]
    msgText += `${i + 1}. 【${g.goods_id}】${g.goods_name}\n`
    msgText += `   💰 ${g.price} 米游币 | ⏰ ${g.timeText}\n\n`
  }
  return msgText
}

export default { fetchAllGoods, selectDisplayGoods, buildGoodsRenderList, buildGoodsTextList }
