/**
 * 商品时间解析（参考 nonebot-plugin-mystool 的 Good.time，再按本插件字段兼容）：
 * - next_time 为 0：不限时或已结束
 * - sale_start_time 早于 next_time 且当前早于 sale_start_time：优先 sale_start_time
 * - time_end/end：结束时间，用于判断已结束
 */

function num (value) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : 0
}

export function isUnlimitedGood (good) {
  return good?.unlimit === true || good?.unlimit === 1 || good?.type === 0
}

export function resolveExchangeTime (good, nowSec = Math.floor(Date.now() / 1000)) {
  if (!good || typeof good !== 'object') return 0
  const next = num(good.next_time)
  const saleStart = num(good.sale_start_time) || num(good.start)
  const timeEnd = num(good.time_end) || num(good.end)

  if (timeEnd && nowSec > timeEnd) return 0
  if (isUnlimitedGood(good) && !next) return 0
  if (!next) return saleStart > nowSec ? saleStart : 0
  if (saleStart && nowSec < saleStart && saleStart < next) return saleStart
  return next
}

export function isGoodEnded (good, nowSec = Math.floor(Date.now() / 1000)) {
  if (!good) return true
  const timeEnd = num(good.time_end) || num(good.end)
  if (timeEnd && nowSec > timeEnd) return true
  if (good.status && good.status !== 'online') return true
  return false
}

export function validateGoodForPlan (good, nowSec = Math.floor(Date.now() / 1000)) {
  if (!good || typeof good !== 'object') return { ok: false, reason: '商品详情为空' }
  if (good.status && good.status !== 'online') return { ok: false, reason: `商品当前状态不可兑换（${good.status}）` }
  if (isUnlimitedGood(good)) return { ok: false, reason: '该商品不是限时可兑换商品' }
  if (isGoodEnded(good, nowSec)) return { ok: false, reason: '该商品已结束兑换' }

  const limit = num(good.account_cycle_limit)
  const used = num(good.account_exchange_num)
  if (limit && used >= limit) return { ok: false, reason: '该账号已达到此商品的限购次数' }

  const exchangeTime = resolveExchangeTime(good, nowSec)
  if (!exchangeTime) return { ok: false, reason: '该商品没有可用的开售时间' }
  if (exchangeTime <= nowSec) return { ok: false, reason: '该商品已过开售时间或当前已在兑换中' }
  return { ok: true, exchangeTime, reason: '' }
}

export default { resolveExchangeTime, isGoodEnded, isUnlimitedGood, validateGoodForPlan }
