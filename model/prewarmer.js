/**
 * 账号/设备冷加载预热：
 * - 调度器启动/恢复计划时先预热一次；
 * - 开售前 prewarmBeforeMs（默认 90 秒）再预热一次；
 * - 只解析凭据与设备（xiaoyao DB/yaml、DeviceStore、Eevee fp），不发任何兑换请求。
 */
import { planIdentity } from './identity.js'
import { resolvePlanAccount } from './planAccount.js'

const inflight = new Map()

/** 距开售还有多久应触发预热；已过开售或已完成返回 null */
export function prewarmDelay (exchangeTimeSec, nowMs, beforeMs = 90000) {
  const exchangeTimeMs = Number(exchangeTimeSec) * 1000
  if (!Number.isFinite(exchangeTimeMs) || exchangeTimeMs <= 0) return null
  if (nowMs >= exchangeTimeMs) return null
  const targetMs = exchangeTimeMs - Math.max(0, Number(beforeMs) || 0)
  return Math.max(0, targetMs - nowMs)
}

export async function prewarmPlan (plan) {
  if (!plan || plan.status !== 'pending') return { ok: false, reason: 'plan-not-pending' }
  const key = String(plan.id || `${plan.ltuid || ''}:${plan.gameUid || ''}:${plan.targetType || ''}`)
  if (inflight.has(key)) return inflight.get(key)

  const task = (async () => {
    try {
      const identity = planIdentity(plan)
      identity.route = plan.route || identity.route
      const { account, source } = await resolvePlanAccount(plan, identity)
      if (!account?.cookie) return { ok: false, reason: 'no-account' }
      return { ok: true, source: source || account.ltuid || '', ltuid: account.ltuid || '' }
    } catch (e) {
      return { ok: false, reason: e?.message || String(e) }
    } finally {
      inflight.delete(key)
    }
  })()
  inflight.set(key, task)
  return task
}

export async function prewarmPlans (plans = [], { concurrency = 1 } = {}) {
  const list = (plans || []).filter(Boolean)
  const results = []
  const workers = Math.max(1, Math.min(Number(concurrency) || 1, list.length || 1))
  let cursor = 0
  const run = async () => {
    while (cursor < list.length) {
      const plan = list[cursor++]
      results.push({ planId: plan.id, ...(await prewarmPlan(plan)) })
    }
  }
  await Promise.all(Array.from({ length: workers }, run))
  return results
}

/** 仅供测试清理 in-flight 状态 */
export function resetPrewarmInflight () {
  inflight.clear()
}

export default { prewarmDelay, prewarmPlan, prewarmPlans, resetPrewarmInflight }
