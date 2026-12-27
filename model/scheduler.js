import Cfg from './Cfg.js'
import ExchangePlanManager from './exchangePlan.js'
import MysApi from './mys/mysApi.js'
import Account from './credentials.js'
import Notifier from './notifier.js'
import CaptchaProvider from './captcha/provider.js'
import { classifyResult, failureMessage, BOUNDARY_AMBIGUOUS_CODES } from './errorPolicy.js'
import { mapGameBizToKey } from './gameMap.js'
import { planIdentity } from './identity.js'
import { maskAddress } from './privacy.js'
import { isSupportedShopTarget } from './shopTarget.js'
import clock from './clock.js'

const EXCHANGE_START_GRACE_MS = 3000
const DEFAULT_EXCHANGE_WINDOW_MS = 5000

const accountGates = new Map()

async function _acquireAccountSlot (gateKey, max) {
  let gate = accountGates.get(gateKey)
  if (!gate) {
    gate = { active: 0, queue: [] }
    accountGates.set(gateKey, gate)
  }
  if (gate.active < max) {
    gate.active++
    return
  }
  await new Promise(resolve => gate.queue.push(resolve))
}

function _releaseAccountSlot (gateKey) {
  const gate = accountGates.get(gateKey)
  if (!gate) return
  const next = gate.queue.shift()
  if (next) next()
  else {
    gate.active--
    if (gate.active <= 0) accountGates.delete(gateKey)
  }
}

async function _readAddressFromStorage (userId) {
  const key = `myb_exchange_address:${userId}`
  try {
    const cached = await redis.get(key)
    if (cached) return JSON.parse(cached)
  } catch {}
  try {
    const data = Cfg.getData(`address_${userId}.json`)
    if (data?.id) {
      await redis.set(key, JSON.stringify(data), { EX: 30 * 24 * 3600 })
      return data
    }
  } catch {}
  return null
}

class ExchangeScheduler {
  constructor () {
    this.timers = new Map()
    this.running = new Set()
  }

  init () {
    void this._init()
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
  }

  cleanupExpired () {
    const expireAfterMs = Number(Cfg.get('exchange.expireAfterMin', 5)) * 60 * 1000
    const now = clock.now()
    for (const plan of ExchangePlanManager.listAll()) {
      if (!plan.exchangeTime) continue
      if (now >= plan.exchangeTime * 1000 + expireAfterMs) {
        this.timers.delete(plan.id)
        ExchangePlanManager.removePlanById(plan.id)
        logger.debug(`[兑换插件]计划 ${plan.id} (${plan.goodsName}) 已过期，自动删除`)
      }
    }
  }

  rescheduleAll () {
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
    for (const plan of ExchangePlanManager.listPendingPlans()) this.schedulePlan(plan)
  }

  schedulePlan (plan) {
    const now = clock.now()
    const exchangeTimeMs = Number(plan.exchangeTime) * 1000
    const preTime = Number(Cfg.get('exchange.preExchangeTime', 2000))
    const windowMs = Number(Cfg.get('exchange.exchangeWindowMs', DEFAULT_EXCHANGE_WINDOW_MS))
    const delay = exchangeTimeMs - now - preTime

    if (this.timers.has(plan.id)) clearTimeout(this.timers.get(plan.id))

    // 重启恢复：已到点但仍在开售窗口内，立即补执行
    if (delay <= 0) {
      if (plan.status === 'pending' && now <= exchangeTimeMs + windowMs && now >= exchangeTimeMs - 1000) {
        const timer = setTimeout(() => this._trigger(plan.id), 0)
        this.timers.set(plan.id, timer)
        logger.mark(`[兑换插件]计划 ${plan.id} 处于开售窗口内，立即执行`)
        return true
      }
      logger.warn(`[兑换插件]计划 ${plan.id} (${plan.goodsName}) 已过开兑时间，跳过`)
      return false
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
    return true
  }

  _trigger (planId) {
    this.timers.delete(planId)
    const freshPlan = ExchangePlanManager.getPlan(planId)
    if (!freshPlan) return
    if (this.running.has(planId)) {
      logger.warn(`[兑换插件]计划 ${planId} 正在执行，跳过重复触发`)
      return
    }
    this.executePlan(freshPlan).catch(e => {
      logger.error(`[兑换插件]执行计划 ${planId} 异常: ${e.message}`)
    })
  }

  cancelPlan (planId) {
    if (this.timers.has(planId)) {
      clearTimeout(this.timers.get(planId))
      this.timers.delete(planId)
      return true
    }
    return false
  }

  async _failBeforeExchange (plan, message) {
    logger.error(`[兑换插件]计划 ${plan.id} ${message}`)
    ExchangePlanManager.updatePlan(plan.id, {
      status: 'failed',
      result: { success: false, retcode: -1, message },
      finishedAt: Date.now()
    })
    await this._notifyResult(plan, false, { message }, [])
    return { success: false }
  }

  async executePlan (plan) {
    if (this.running.has(plan.id)) return { success: false, reason: 'already-running' }
    this.running.add(plan.id)
    try {
      logger.mark(`[兑换插件]开始执行兑换计划 ${plan.id} (${plan.goodsName})`)
      if (!ExchangePlanManager.getPlan(plan.id)) {
        logger.warn(`[兑换插件]计划 ${plan.id} 已被删除，取消执行`)
        return { success: false }
      }

      const identity = planIdentity(plan)
      identity.route = plan.route || identity.route
      const targetType = String(plan.targetType || '')
      if (!isSupportedShopTarget(targetType)) {
        return this._failBeforeExchange(plan, '兑换计划缺少有效商品类型，请删除后重新预约')
      }
      if (targetType === 'role' &&
          (!plan.gameBiz || !mapGameBizToKey(plan.gameBiz) ||
           !/^\d+$/.test(String(plan.gameUid || '')) || !plan.region)) {
        return this._failBeforeExchange(plan, '兑换计划缺少角色 UID/区服信息，请删除后重新预约')
      }
      if (targetType === 'account' && !/^\d+$/.test(String(plan.ltuid || ''))) {
        return this._failBeforeExchange(plan, '兑换计划缺少米游社账号信息，请删除后重新预约')
      }

      const accountPromise = (async () => {
        if (targetType === 'role') {
          const game = mapGameBizToKey(plan.gameBiz)
          const acc = await Account.getByUid(identity, plan.gameUid, game)
          return { account: acc, source: acc ? `UID ${plan.gameUid} (${game})` : '' }
        }
        const accounts = await Account.listAccounts(identity)
        const acc = accounts.find(a => String(a.ltuid) === String(plan.ltuid))
        return { account: acc || null, source: acc ? `账号 ${plan.ltuid}` : '' }
      })()
      const warmupMysApi = new MysApi('')
      const warmupPromise = warmupMysApi.warmup()

      const { account, source: accountSource } = await accountPromise
      if (!account?.cookie) {
        return this._failBeforeExchange(plan, '未找到可用凭据，请先发送 #扫码绑定')
      }

      await warmupPromise

      if (targetType === 'address' && !/^\d+$/.test(String(plan.addressId || ''))) {
        const addr = await _readAddressFromStorage(plan.userId)
        if (!addr?.id || !/^\d+$/.test(String(addr.id))) {
          return this._failBeforeExchange(plan, '缺少收货地址，请先执行 #米游币地址 设置')
        }
        ExchangePlanManager.updatePlan(plan.id, { addressId: addr.id, addressText: addr.addr_ext })
        plan = { ...plan, addressId: addr.id, addressText: addr.addr_ext }
        logger.info(`[兑换插件]计划 ${plan.id} 补充收货地址: ${maskAddress(addr.addr_ext)}`)
      }
      logger.mark(`[兑换插件]计划 ${plan.id} 使用账号 ${accountSource || account.ltuid} 进行兑换`)

      const threadCount = Number(Cfg.get('exchange.threadCount', 3))
      const sleepTime = Number(Cfg.get('exchange.sleepTime', 100))
      const retryCount = Number(Cfg.get('exchange.retryCount', 2))
      const windowMs = Number(Cfg.get('exchange.exchangeWindowMs', DEFAULT_EXCHANGE_WINDOW_MS))
      const sharedMysApi = new MysApi(account.cookie, account.deviceId, account.deviceFp, account.deviceInfo)

      const stopSignal = {
        stopped: false,
        credential: account,
        identity,
        refreshed: false,
        captchaPromise: null,
        captchaThread: null,
        captchaHeaders: null,
        captchaUsed: false
      }

      // 不提前发 POST：等到服务端校准时间到达开售点
      const remainMs = plan.exchangeTime * 1000 - clock.now()
      if (remainMs > 0) await new Promise(r => setTimeout(r, remainMs))

      const tasks = []
      const planTag = String(plan.id).split('_').pop()
      const gateKey = `ltuid_${account.ltuid || account.uid || 'default'}`
      const exchangeTarget = {
        type: targetType,
        ltuid: plan.ltuid,
        addressId: plan.addressId,
        uid: plan.gameUid,
        region: plan.region,
        gameBiz: plan.gameBiz
      }
      for (let i = 0; i < threadCount; i++) {
        tasks.push(this._doExchange(plan, sharedMysApi, i, retryCount, stopSignal, planTag, gateKey, windowMs, exchangeTarget))
        if (i < threadCount - 1) await new Promise(r => setTimeout(r, sleepTime))
      }

      const allResults = await Promise.allSettled(tasks)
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

      const attempts = results.map(r => ({
        thread: r?.thread ?? null,
        success: !!r?.success,
        retcode: r?.retcode ?? null,
        message: String(r?.message || '').slice(0, 160),
        elapsed: Number(r?.elapsed) || 0,
        loginExpired: !!r?.loginExpired,
        timeout: !!r?.timeout,
        boundaryAmbiguous: !!r?.boundaryAmbiguous,
        confirmed: !!r?.confirmed
      }))
      const confirmedFailure = !success && this._hasConfirmedFailure(results)
      const finalResult = success ? result : this._pickInformativeResult(results)
      const finalStatus = success ? 'success' : (confirmedFailure ? 'failed' : 'uncertain')
      ExchangePlanManager.updatePlan(plan.id, {
        status: finalStatus,
        result: finalResult || null,
        attempts,
        finishedAt: Date.now()
      })
      const attemptText = attempts.length
        ? attempts.map(a => `线程${a.thread ?? '?'}:${a.retcode ?? '?'}${a.message ? `(${a.message})` : ''}`).join('；')
        : '无结果'
      const statusText = finalStatus === 'success' ? '成功' : (finalStatus === 'failed' ? '失败' : '未确认')
      logger.mark(`[兑换插件]计划 ${plan.id} 执行结束：${statusText}；${attemptText}`)
      await this._notifyResult(plan, success, result, results, { uncertain: finalStatus === 'uncertain' })
      return { success, result: finalResult || result, results, status: finalStatus }
    } finally {
      this.running.delete(plan.id)
      this.timers.delete(plan.id)
    }
  }

  async _solveChallenge (plan, stopSignal, res, mysApi) {
    try {
      const identity = stopSignal.identity
      const credential = stopSignal.credential
      let { gt, challenge } = CaptchaProvider.extractChallengeData(res)
      if (!gt || !challenge) {
        const created = await mysApi.createVerification(Number(res?.retcode) === 1028)
        if (created?.retcode !== 0) {
          return { ok: false, reason: `create-verification-failed:${created?.retcode ?? '?'}` }
        }
        const data = CaptchaProvider.extractChallengeData(created)
        gt = data.gt
        challenge = data.challenge
      }
      if (!gt || !challenge) return { ok: false, reason: 'no-challenge-data' }

      const cap = await CaptchaProvider.solveForExchange({
        identity,
        credential,
        gt,
        challenge,
        device: mysApi.device,
        requireValidate: true
      })
      if (!cap?.ok) return { ok: false, reason: cap?.reason || 'captcha-failed' }

      let finalChallenge = String(cap.challenge || challenge)
      if (cap.validate) {
        const verified = await mysApi.verifyCaptcha(gt, finalChallenge, cap.validate)
        if (verified?.retcode !== 0) {
          return { ok: false, reason: `verify-failed:${verified?.retcode ?? '?'}` }
        }
        if (verified.data?.challenge) finalChallenge = String(verified.data.challenge)
      }
      return {
        ok: true,
        headers: { 'x-rpc-challenge': finalChallenge },
        challenge: finalChallenge,
        provider: cap.provider || ''
      }
    } catch (e) {
      return { ok: false, reason: e?.message || 'captcha-exception' }
    }
  }

  async _doExchange (plan, mysApi, threadIndex, retryCount, stopSignal, planTag = '', gateKey = '', windowMs = DEFAULT_EXCHANGE_WINDOW_MS, exchangeTarget = null) {
    const retryInterval = Number(Cfg.get('exchange.retryInterval', 200))
    const boundaryGraceMs = Math.max(0, Number(Cfg.get('exchange.boundaryGraceMs', 3000)) || 0)
    const threadCount = Math.max(1, Number(Cfg.get('exchange.threadCount', 3)) || 3)
    const accountConcurrency = Math.max(1, Number(Cfg.get('exchange.accountConcurrency', 1)) || 1)
    const gateMax = Math.min(threadCount, accountConcurrency)
    const logTag = planTag ? `${planTag}][线程${threadIndex}` : `线程${threadIndex}`
    const deadline = Math.max(plan.exchangeTime * 1000, clock.now()) + windowMs
    const boundaryUntil = plan.exchangeTime * 1000 + boundaryGraceMs
    let lastResult = null
    let attempt = 0
    let extraHeaders = {}

    while (true) {
      if (stopSignal.stopped) break
      if (stopSignal.captchaHeaders && stopSignal.captchaThread !== null && stopSignal.captchaThread !== threadIndex) {
        logger.debug(`[兑换插件][${logTag}]其它线程已完成验证码处理，本线程退出`)
        break
      }
      if (attempt > 0) {
        if (attempt >= retryCount + 1 && clock.now() >= deadline) break
        if (attempt >= 50) break
      }

      try {
        if (gateKey) {
          await _acquireAccountSlot(gateKey, gateMax)
          if (stopSignal.stopped ||
              (stopSignal.captchaHeaders && stopSignal.captchaThread !== null && stopSignal.captchaThread !== threadIndex)) {
            _releaseAccountSlot(gateKey)
            break
          }
        }

        const start = Date.now()
        let res
        try {
          mysApi.cookie = stopSignal.credential.cookie
          res = await mysApi.exchange(
            plan.goodsId,
            exchangeTarget,
            extraHeaders
          )
        } finally {
          if (gateKey) _releaseAccountSlot(gateKey)
        }
        const elapsed = Date.now() - start

        if (Number(res?.retcode) === 0) {
          stopSignal.stopped = true
          logger.mark(`[兑换插件][${logTag}]兑换成功！${plan.goodsName}，耗时 ${elapsed}ms`)
          return {
            success: true,
            retcode: 0,
            message: res.message || '兑换成功',
            data: res.data,
            thread: threadIndex,
            elapsed
          }
        }

        const cls = classifyResult(res)
        lastResult = {
          success: false,
          retcode: res?.retcode,
          message: res?.message || '兑换失败',
          data: res?.data,
          thread: threadIndex,
          elapsed
        }

        if (cls.kind === 'network') {
          lastResult.message = '提交后未能确认结果，请到米游社兑换记录核实'
          lastResult.uncertain = true
          lastResult.confirmed = false
          stopSignal.stopped = true
          logger.warn(`[兑换插件][${logTag}]${lastResult.message}（${res?.message || '网络异常/超时'}）`)
          return lastResult
        }

        if (cls.kind === 'auth') {
          lastResult.loginExpired = true
          lastResult.confirmed = true
          if (!stopSignal.refreshed) {
            stopSignal.refreshed = true
            logger.mark(`[兑换插件][${logTag}]命中 -100，尝试用 xiaoyao 刷新凭据一次`)
            const refreshed = await Account.refreshOnCookieExpired(stopSignal.identity, stopSignal.credential.ltuid)
            if (refreshed.ok) {
              stopSignal.credential.cookie = refreshed.ck
              stopSignal.credential.ck = refreshed.ck
              mysApi.cookie = refreshed.ck
              attempt++
              continue
            }
            lastResult.message = `${failureMessage(res, 'auth')}${refreshed.reason ? `（刷新失败：${refreshed.reason}）` : ''}`
          } else {
            lastResult.message = failureMessage(res, 'auth')
          }
          stopSignal.stopped = true
          return lastResult
        }

        if (cls.kind === 'signature' || cls.kind === 'limit' || cls.kind === 'terminal') {
          if (cls.kind === 'terminal' &&
              BOUNDARY_AMBIGUOUS_CODES.has(Number(res?.retcode)) &&
              clock.now() < boundaryUntil &&
              clock.now() < deadline) {
            lastResult.boundaryAmbiguous = true
            logger.mark(`[兑换插件][${logTag}]开售边界内收到 retcode=${res.retcode}（${res.message || ''}），暂不判定失败，继续尝试`)
            if (attempt >= 50) break
            await new Promise(r => setTimeout(r, retryInterval + Math.floor(Math.random() * 100)))
            attempt++
            continue
          }
          lastResult.message = failureMessage(res, cls.kind)
          lastResult.confirmed = true
          stopSignal.stopped = true
          logger.warn(`[兑换插件][${logTag}]确定性失败（${lastResult.message}），停止全部线程`)
          return lastResult
        }

        if (cls.kind === 'notOpenYet') {
          const sinceStart = clock.now() - plan.exchangeTime * 1000
          if (sinceStart < EXCHANGE_START_GRACE_MS && clock.now() < deadline) {
            await new Promise(r => setTimeout(r, retryInterval))
            attempt++
            continue
          }
          lastResult.message = '不在商品可兑换时间中（商品可能已被抢空或未到开售时间）'
          lastResult.confirmed = true
          stopSignal.stopped = true
          return lastResult
        }

        if (cls.kind === 'challenge') {
          if (stopSignal.captchaUsed) {
            lastResult.message = `验证码处理后仍触发风控（retcode=${res.retcode}）`
            stopSignal.stopped = true
            return lastResult
          }
          if (stopSignal.captchaThread === null) stopSignal.captchaThread = threadIndex
          if (stopSignal.captchaThread !== threadIndex) break

          if (!stopSignal.captchaPromise) {
            logger.mark(`[兑换插件][${logTag}]触发 ${cls.highRisk ? '1028(high)' : '1034/验证码'}，交给验证码服务处理`)
            stopSignal.captchaPromise = this._solveChallenge(plan, stopSignal, res, mysApi)
          }
          const solved = await stopSignal.captchaPromise
          if (stopSignal.stopped) break
          if (!solved.ok) {
            lastResult.message = `验证码处理失败：${solved.reason || 'unknown'}`
            stopSignal.stopped = true
            logger.warn(`[兑换插件][${logTag}]${lastResult.message}`)
            return lastResult
          }
          extraHeaders = solved.headers || {}
          stopSignal.captchaHeaders = extraHeaders
          stopSignal.captchaUsed = true
          attempt++
          logger.mark(`[兑换插件][${logTag}]验证码处理成功，使用 x-rpc-challenge 重试一次`)
          continue
        }

        if (cls.kind === 'rateLimit') {
          let backoff = Math.min(retryInterval * 2 * Math.pow(2, attempt), 10000) + Math.floor(Math.random() * 300)
          if (clock.now() - plan.exchangeTime * 1000 < EXCHANGE_START_GRACE_MS) backoff = Math.min(backoff, 800)
          if (attempt >= retryCount && clock.now() + backoff >= deadline) break
          await new Promise(r => setTimeout(r, backoff))
          attempt++
          continue
        }

        logger.warn(`[兑换插件][${logTag}]兑换失败: retcode=${res?.retcode}, msg=${res?.message}, 耗时 ${elapsed}ms, 第${attempt + 1}次`)
        if (attempt >= retryCount && clock.now() + retryInterval >= deadline) break
        await new Promise(r => setTimeout(r, retryInterval + Math.floor(Math.random() * 100)))
        attempt++
      } catch (e) {
        logger.error(`[兑换插件][${logTag}]兑换异常: ${e.message}, 第${attempt + 1}次`)
        lastResult = { success: false, retcode: -1, message: e.message, thread: threadIndex }
        if (attempt >= retryCount && clock.now() + retryInterval >= deadline) break
        await new Promise(r => setTimeout(r, retryInterval))
        attempt++
      }
    }

    return lastResult || { success: false, retcode: -2, message: '重试次数耗尽', thread: threadIndex }
  }

  async _notifyResult (plan, success, result, allResults, { uncertain = false } = {}) {
    try {
      let msg = ''
      if (success) {
        msg = `🎉 兑换成功！\n` +
          `📦 商品：${plan.goodsName}\n` +
          `💰 价格：${plan.price} 米游币\n` +
          `⏱️ 耗时：${result?.elapsed || 0}ms\n` +
          `📝 消息：${result?.message || '成功'}`
      } else {
        const informativeResult = this._pickInformativeResult(allResults, result) || {}
        let errorDetail = `📝 错误：${informativeResult?.message || '未知错误'}\n` +
          `🔢 错误码：${informativeResult?.retcode ?? '?'}`
        if (informativeResult?.loginExpired || Number(informativeResult?.retcode) === -100) {
          errorDetail += '\n💡 请重新发送 #扫码绑定 后重试'
        }
        if ([ -10001, -3001 ].includes(Number(informativeResult?.retcode))) {
          errorDetail += '\n💡 签名/版本校验失败，账号凭据已保留，请更新插件或检查配置'
        }
        if (Number(informativeResult?.retcode) === 1028) {
          errorDetail += '\n💡 命中 high 风控挑战；若验证码处理失败请检查验证码插件配置'
        }
        if (Number(informativeResult?.retcode) === -2007) {
          errorDetail += '\n💡 多为瞬时风控或登录态波动；可减少同账号并发计划'
        }
        if (allResults.length && allResults.every(r => Number(r?.retcode) === -429)) {
          errorDetail += '\n💡 请求过于频繁，可尝试减少兑换线程数'
        }
        if (allResults.length > 1) {
          errorDetail += `\n🧵 线程结果：${allResults.map(r => r?.retcode ?? '?').join(' / ')}`
        }
        if (uncertain) {
          errorDetail += '\n💡 开售卡点/系统繁忙/网络异常可能导致结果未确认，请到米游社兑换记录核实，勿重复兑换'
          msg = `⚠️ 兑换结果未确认\n` +
            `📦 商品：${plan.goodsName}\n` +
            `💰 价格：${plan.price} 米游币\n` +
            errorDetail
        } else {
          msg = `❌ 兑换失败\n` +
            `📦 商品：${plan.goodsName}\n` +
            `💰 价格：${plan.price} 米游币\n` +
            errorDetail
        }
      }
      await Notifier.notifyPlan(plan, msg)
    } catch (e) {
      logger.error(`[兑换插件]通知异常: ${e.message}`)
    }
  }

  _pickInformativeResult (allResults = [], fallback = null) {
    const list = (allResults || []).filter(Boolean)
    return list.find(r => r?.loginExpired) ||
      list.find(r => [-2102, -2001, 2026, -2109, -2105, 10101, -10001, -3001].includes(Number(r?.retcode))) ||
      list.find(r => ![-429, -1, -2].includes(Number(r?.retcode))) ||
      fallback ||
      list[0] ||
      null
  }

  _hasConfirmedFailure (results = []) {
    return (results || []).some(r => r?.confirmed || r?.loginExpired)
  }
}

export default new ExchangeScheduler()
