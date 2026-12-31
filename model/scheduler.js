import { setTimeout as delay } from 'node:timers/promises'
import Cfg from './Cfg.js'
import ExchangePlanManager from './exchangePlan.js'
import MysApi from './mys/mysApi.js'
import Account from './credentials.js'
import Notifier from './notifier.js'
import { planIdentity } from './identity.js'
import { maskAddress } from './privacy.js'
import { validatePlanTarget, buildExchangeTarget } from './planTarget.js'
import { resolvePlanAccount } from './planAccount.js'
import { prewarmPlan, prewarmDelay } from './prewarmer.js'
import { getAddress } from './addressStore.js'
import { runExchangeThread, DEFAULT_EXCHANGE_WINDOW_MS } from './exchangeRunner.js'
import {
  summarizeAttempts,
  pickInformativeResult,
  resolveFinalStatus,
  statusLabel,
  buildAttemptLog,
  buildNotificationMessage
} from './exchangeReport.js'
import clock from './clock.js'

/**
 * 计划调度器：只负责定时触发、执行编排、落盘与通知。
 * - 单线程重试循环在 exchangeRunner.js
 * - 结果汇总与通知文案在 exchangeReport.js
 * - 验证码流程在 challengeSolver.js
 * - 同账号并发闸门在 concurrencyGate.js
 */
class ExchangeScheduler {
  constructor () {
    this.timers = new Map()
    this.prewarmTimers = new Map()
    this.running = new Map()
  }

  init () {
    this._init().catch(() => logger.error('[兑换插件]初始化调度失败，请检查计划存储'))
  }

  async _init () {
    try {
      await new MysApi('').warmup()
    } catch {
      // 校准失败继续用本地时间
    }
    this.cleanupExpired()
    this.rescheduleAll()
    const offset = clock.getOffset()
    if (Math.abs(offset) >= 500) logger.mark(`[兑换插件]已按官方响应时间校准时钟偏差 ${Math.round(offset)}ms`)
    // 启动/恢复后立即后台预热待执行计划账号，不阻塞后续调度
    void this._prewarmPendingPlans()
  }

  cleanupExpired () {
    const expireAfterMs = Number(Cfg.get('exchange.expireAfterMin', 5)) * 60 * 1000
    const now = clock.now()
    for (const plan of ExchangePlanManager.listAll()) {
      if (!plan.exchangeTime) continue
      if (now >= plan.exchangeTime * 1000 + expireAfterMs) {
        try {
          ExchangePlanManager.removePlanById(plan.id)
        } catch {
          logger.error(`[兑换插件]过期计划 ${plan.id} 删除失败`)
          continue
        }
        this.cancelPlan(plan.id)
        logger.debug(`[兑换插件]计划 ${plan.id} (${plan.goodsName}) 已过期，自动删除`)
      }
    }
  }

  rescheduleAll () {
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
    for (const timer of this.prewarmTimers.values()) clearTimeout(timer)
    this.prewarmTimers.clear()
    for (const plan of ExchangePlanManager.listPendingPlans()) this.schedulePlan(plan)
  }

  schedulePlan (plan) {
    if (this.running.has(plan.id)) return false
    this.cancelPlan(plan.id)
    if (plan.status !== 'pending') return false
    const now = clock.now()
    const exchangeTimeMs = Number(plan.exchangeTime) * 1000
    const preTime = Number(Cfg.get('exchange.preExchangeTime', 2000))
    const windowMs = Number(Cfg.get('exchange.exchangeWindowMs', DEFAULT_EXCHANGE_WINDOW_MS))
    const delay = exchangeTimeMs - now - preTime

    if (!Number.isFinite(delay) || now >= exchangeTimeMs + windowMs) {
      const message = '开售时间无效或已过开售窗口，未提交兑换'
      try {
        ExchangePlanManager.updatePlan(plan.id, {
          status: 'failed', result: { success: false, message }, finishedAt: Date.now()
        })
      } catch {
        logger.error(`[兑换插件]计划 ${plan.id} 状态保存失败`)
      }
      logger.warn(`[兑换插件]计划 ${plan.id} ${message}`)
      return false
    }
    // 已进入准备期则立即准备；实际提交仍由 executePlan 等待开售。
    if (delay <= 0) {
      this.timers.set(plan.id, setTimeout(() => this._trigger(plan.id), 0))
      return true
    }

    const MAX_TIMEOUT = 2147483647
    const safeDelay = Math.min(delay, MAX_TIMEOUT)
    const needsReschedule = delay > MAX_TIMEOUT
    const timer = setTimeout(() => {
      if (needsReschedule) {
        this.timers.delete(plan.id)
        this.schedulePlan(plan)
        return
      }
      this._trigger(plan.id)
    }, safeDelay)
    this.timers.set(plan.id, timer)
    logger.debug(`[兑换插件]已调度计划 ${plan.id} (${plan.goodsName})，${Math.round(delay / 1000)} 秒后开始`)
    this.schedulePrewarm(plan)
    return true
  }

  schedulePrewarm (plan) {
    if (!plan?.id) return false
    if (this.prewarmTimers.has(plan.id)) clearTimeout(this.prewarmTimers.get(plan.id))
    const beforeMs = Math.max(0, Number(Cfg.get('exchange.prewarmBeforeMs', 90000)) || 0)
    if (!beforeMs) return false
    const delay = prewarmDelay(plan.exchangeTime, clock.now(), beforeMs)
    if (delay === null) return false

    const MAX_TIMEOUT = 2147483647
    const safeDelay = Math.min(delay, MAX_TIMEOUT)
    const needsReschedule = delay > MAX_TIMEOUT
    const timer = setTimeout(() => {
      if (needsReschedule) {
        this.prewarmTimers.delete(plan.id)
        this.schedulePrewarm(plan)
        return
      }
      this.prewarmTimers.delete(plan.id)
      void this._prewarmPlan(plan.id)
    }, safeDelay)
    timer.unref?.()
    this.prewarmTimers.set(plan.id, timer)
    logger.debug(`[兑换插件]已调度计划 ${plan.id} (${plan.goodsName}) 账号预热，${Math.round(delay / 1000)} 秒后触发`)
    return true
  }

  async _prewarmPlan (planId) {
    const plan = ExchangePlanManager.getPlan(planId)
    if (!plan || plan.status !== 'pending') return
    const startedAt = Date.now()
    const result = await prewarmPlan(plan)
    if (result.ok) {
      logger.info(`[兑换插件]计划 ${planId} 账号预热完成（${result.source || result.ltuid || ''}，耗时 ${Date.now() - startedAt}ms）`)
    } else if (result.reason !== 'plan-not-pending') {
      logger.warn(`[兑换插件]计划 ${planId} 账号预热失败：${result.reason}`)
    }
  }

  async _prewarmPendingPlans () {
    const plans = ExchangePlanManager.listPendingPlans()
    if (!plans.length) return
    logger.mark(`[兑换插件]开始预热待执行计划账号（${plans.length} 个）`)
    for (const plan of plans) await this._prewarmPlan(plan.id)
  }

  _trigger (planId) {
    this.timers.delete(planId)
    if (this.prewarmTimers.has(planId)) {
      clearTimeout(this.prewarmTimers.get(planId))
      this.prewarmTimers.delete(planId)
    }
    const freshPlan = ExchangePlanManager.getPlan(planId)
    if (freshPlan?.status !== 'pending') return
    if (this.running.has(planId)) {
      logger.warn(`[兑换插件]计划 ${planId} 正在执行，跳过重复触发`)
      return
    }
    this.executePlan(freshPlan).catch(e => {
      logger.error(`[兑换插件]执行计划 ${planId} 异常: ${e.message}`)
    })
  }

  cancelPlan (planId) {
    let cancelled = false
    const run = this.running.get(planId)
    if (run) {
      run.stopped = true
      run.controller.abort()
      cancelled = true
    }
    if (this.timers.has(planId)) {
      clearTimeout(this.timers.get(planId))
      this.timers.delete(planId)
      cancelled = true
    }
    if (this.prewarmTimers.has(planId)) {
      clearTimeout(this.prewarmTimers.get(planId))
      this.prewarmTimers.delete(planId)
      cancelled = true
    }
    return cancelled
  }

  hasSubmitted (planId) {
    return !!this.running.get(planId)?.submitted
  }

  async _failBeforeExchange (plan, message) {
    logger.error(`[兑换插件]计划 ${plan.id} ${message}`)
    try {
      ExchangePlanManager.updatePlan(plan.id, {
        status: 'failed', submissionStarted: false,
        result: { success: false, retcode: -1, message },
        finishedAt: Date.now()
      })
    } catch {
      logger.error(`[兑换插件]计划 ${plan.id} 失败状态保存失败`)
    }
    await this._notifyResult(plan, false, { message }, [])
    return { success: false }
  }

  async executePlan (plan) {
    if (this.running.has(plan.id)) return { success: false, reason: 'already-running' }
    const stopSignal = { stopped: false, submitted: false, controller: new AbortController() }
    const { signal } = stopSignal.controller
    const cancelled = () => signal.aborted || ExchangePlanManager.getPlan(plan.id)?.status !== 'pending'
    const cancelledResult = { success: false, reason: 'cancelled' }
    this.running.set(plan.id, stopSignal)
    try {
      logger.mark(`[兑换插件]开始执行兑换计划 ${plan.id} (${plan.goodsName})`)
      if (cancelled()) {
        logger.warn(`[兑换插件]计划 ${plan.id} 已被删除，取消执行`)
        return { success: false }
      }

      const identity = planIdentity(plan)
      identity.route = plan.route || identity.route
      const targetCheck = validatePlanTarget(plan)
      if (!targetCheck.ok) {
        return this._failBeforeExchange(plan, targetCheck.message)
      }
      const targetType = targetCheck.targetType

      const accountStartedAt = Date.now()
      const accountPromise = resolvePlanAccount(plan, identity)
      const warmupMysApi = new MysApi('')
      const warmupPromise = warmupMysApi.warmup()

      const { account, source: accountSource } = await accountPromise
      if (cancelled()) return cancelledResult
      const accountMs = Date.now() - accountStartedAt
      if (!account?.cookie) {
        return this._failBeforeExchange(plan, '未找到可用凭据，请先发送 #扫码绑定')
      }

      await warmupPromise
      if (cancelled()) return cancelledResult

      if (targetType === 'address' && !/^\d+$/.test(String(plan.addressId || ''))) {
        const addr = await getAddress(plan.userId)
        if (cancelled()) return cancelledResult
        if (!addr?.id || !/^\d+$/.test(String(addr.id))) {
          return this._failBeforeExchange(plan, '缺少收货地址，请先执行 #米游币地址 设置')
        }
        ExchangePlanManager.updatePlan(plan.id, { addressId: addr.id, addressText: addr.addr_ext })
        plan = { ...plan, addressId: addr.id, addressText: addr.addr_ext }
        logger.info(`[兑换插件]计划 ${plan.id} 补充收货地址: ${maskAddress(addr.addr_ext)}`)
      }
      logger.mark(`[兑换插件]计划 ${plan.id} 使用账号 ${accountSource || account.ltuid} 进行兑换（账号加载 ${accountMs}ms，接口预热 ${warmupMysApi.lastRtt || 0}ms）`)

      const threadCount = Number(Cfg.get('exchange.threadCount', 3))
      const sleepTime = Number(Cfg.get('exchange.sleepTime', 100))
      const retryCount = Number(Cfg.get('exchange.retryCount', 2))
      const windowMs = Number(Cfg.get('exchange.exchangeWindowMs', DEFAULT_EXCHANGE_WINDOW_MS))
      const sharedMysApi = new MysApi(account.cookie, account.deviceId, account.deviceFp, account.deviceInfo)

      Object.assign(stopSignal, {
        // 首次获得提交名额后同步落盘，防止进程中断时重启重复提交。
        beforeSubmit: () => {
          if (cancelled()) return false
          try {
            return !!ExchangePlanManager.updatePlan(plan.id, { submissionStarted: true })
          } catch {
            stopSignal.storageFailed = true
            return false
          }
        },
        credential: account,
        identity,
        refreshed: false,
        captchaPromise: null,
        captchaThread: null,
        captchaHeaders: null,
        captchaUsed: false
      })

      // 不提前发 POST：等到服务端校准时间到达开售点
      while (!cancelled() && clock.now() < plan.exchangeTime * 1000) {
        const remainMs = plan.exchangeTime * 1000 - clock.now()
        try {
          await delay(Math.ceil(remainMs), undefined, { signal })
        } catch (e) {
          if (!signal.aborted) throw e
        }
      }
      if (cancelled()) return cancelledResult

      const tasks = []
      const planTag = String(plan.id).split('_').pop()
      const gateKey = `ltuid_${account.ltuid || account.uid || 'default'}`
      const exchangeTarget = buildExchangeTarget(plan, targetType)
      const runnerConfig = {
        retryInterval: Number(Cfg.get('exchange.retryInterval', 200)),
        boundaryGraceMs: Number(Cfg.get('exchange.boundaryGraceMs', 3000)),
        threadCount,
        accountConcurrency: Number(Cfg.get('exchange.accountConcurrency', 1))
      }
      for (let i = 0; i < threadCount && !stopSignal.stopped; i++) {
        tasks.push(runExchangeThread({
          plan,
          mysApi: sharedMysApi,
          threadIndex: i,
          retryCount,
          stopSignal,
          planTag,
          gateKey,
          windowMs,
          exchangeTarget,
          config: runnerConfig,
          refreshCredential: (identityArg, ltuid) => Account.refreshOnCookieExpired(identityArg, ltuid)
        }))
        if (i < threadCount - 1) await new Promise(r => setTimeout(r, sleepTime))
      }

      const allResults = await Promise.allSettled(tasks)
      if (cancelled() && !stopSignal.submitted) return cancelledResult
      if (stopSignal.storageFailed) return this._failBeforeExchange(plan, '计划存储异常，未提交兑换')
      if (!stopSignal.submitted) return this._failBeforeExchange(plan, '已过开售窗口，未提交兑换')
      const results = []
      let success = false
      let result = null
      for (const r of allResults) {
        if (r.status === 'fulfilled') {
          results.push(r.value)
          if (r.value?.success && !success) {
            success = true
            result = r.value
          }
        }
      }

      const attempts = summarizeAttempts(results)
      const finalResult = success ? result : pickInformativeResult(results)
      const finalStatus = resolveFinalStatus(success, results)
      try {
        ExchangePlanManager.finishSubmission(plan.id, {
          status: finalStatus,
          result: finalResult || null,
          attempts,
          finishedAt: Date.now()
        })
      } catch {
        logger.error(`[兑换插件]计划 ${plan.id} 结果写入失败，保留提交保护标记`)
      }
      const attemptText = buildAttemptLog(attempts)
      const statusText = statusLabel(finalStatus)
      logger.mark(`[兑换插件]计划 ${plan.id} 执行结束：${statusText}；${attemptText}`)
      await this._notifyResult(plan, success, result, results, { uncertain: finalStatus === 'uncertain' })
      return { success, result: finalResult || result, results, status: finalStatus }
    } finally {
      this.running.delete(plan.id)
      this.timers.delete(plan.id)
      if (this.prewarmTimers.has(plan.id)) {
        clearTimeout(this.prewarmTimers.get(plan.id))
        this.prewarmTimers.delete(plan.id)
      }
    }
  }

  async _notifyResult (plan, success, result, allResults, { uncertain = false } = {}) {
    try {
      const msg = buildNotificationMessage({ plan, success, result, allResults, uncertain })
      await Notifier.notifyPlan(plan, msg)
    } catch (e) {
      logger.error(`[兑换插件]通知异常: ${e.message}`)
    }
  }
}

export default new ExchangeScheduler()
