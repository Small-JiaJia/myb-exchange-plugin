/**
 * 单线程兑换循环：发请求、按错误分档决定重试/停止/求解验证码。
 * 不持有调度状态；plan、stopSignal、配置与依赖都由调度器传入。
 */
import { classifyResult, failureMessage, BOUNDARY_AMBIGUOUS_CODES } from './errorPolicy.js'
import { acquireSlot, releaseSlot } from './concurrencyGate.js'
import clock from './clock.js'
import { solveChallenge as defaultSolveChallenge } from './challengeSolver.js'

const EXCHANGE_START_GRACE_MS = 3000
export const DEFAULT_EXCHANGE_WINDOW_MS = 5000

export async function runExchangeThread ({
  plan,
  mysApi,
  threadIndex,
  retryCount,
  stopSignal,
  planTag = '',
  gateKey = '',
  windowMs = DEFAULT_EXCHANGE_WINDOW_MS,
  exchangeTarget = null,
  config = {},
  refreshCredential = null,
  solveChallenge = defaultSolveChallenge
}) {
  const retryInterval = Number(config.retryInterval ?? 200)
  const boundaryGraceMs = Math.max(0, Number(config.boundaryGraceMs ?? 3000) || 0)
  const threadCount = Math.max(1, Number(config.threadCount ?? 3) || 3)
  const accountConcurrency = Math.max(1, Number(config.accountConcurrency ?? 1) || 1)
  const gateMax = Math.min(threadCount, accountConcurrency)
  const logTag = planTag ? `${planTag}][线程${threadIndex}` : `线程${threadIndex}`
  const deadline = plan.exchangeTime * 1000 + windowMs
  const maxRetries = Math.min(49, Math.max(0, Math.trunc(Number(retryCount)) || 0))
  const boundaryUntil = plan.exchangeTime * 1000 + boundaryGraceMs
  let lastResult = null
  let attempt = 0
  let extraHeaders = {}

  const canRetry = wait => attempt < maxRetries && !stopSignal.stopped && clock.now() + wait < deadline
  while (attempt <= maxRetries && clock.now() < deadline) {
    if (stopSignal.stopped) break
    if (stopSignal.captchaHeaders && stopSignal.captchaThread !== null && stopSignal.captchaThread !== threadIndex) {
      logger.debug(`[兑换插件][${logTag}]其它线程已完成验证码处理，本线程退出`)
      break
    }
    try {
      if (gateKey) {
        if (!await acquireSlot(gateKey, gateMax, stopSignal.controller?.signal)) break
        if (stopSignal.stopped || clock.now() >= deadline ||
            (stopSignal.captchaHeaders && stopSignal.captchaThread !== null && stopSignal.captchaThread !== threadIndex)) {
          releaseSlot(gateKey)
          break
        }
      }

      const start = Date.now()
      let res
      try {
        if (!stopSignal.submitted && stopSignal.beforeSubmit && !stopSignal.beforeSubmit()) {
          stopSignal.stopped = true
          break
        }
        if (clock.now() >= deadline) break
        mysApi.cookie = stopSignal.credential.cookie
        stopSignal.submitted = true
        res = await mysApi.exchange(
          plan.goodsId,
          exchangeTarget,
          extraHeaders
        )
      } finally {
        if (gateKey) releaseSlot(gateKey)
      }
      const elapsed = Date.now() - start

      const cls = classifyResult(res)
      if (cls.kind === 'success') {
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

      if (cls.kind === 'network') {
        stopSignal.stopped = true
        const message = '提交后未能确认结果，请到米游社兑换记录核实'
        logger.warn(`[兑换插件][${logTag}]${message}`)
        return {
          success: false, retcode: -1, message, thread: threadIndex, elapsed,
          uncertain: true, confirmed: false, timeout: !!res?.timeout
        }
      }
      lastResult = {
        success: false,
        retcode: res?.retcode,
        message: res?.message || '兑换失败',
        data: res?.data,
        thread: threadIndex,
        elapsed
      }

      if (stopSignal.stopped) break

      if (cls.kind === 'auth') {
        lastResult.loginExpired = true
        lastResult.confirmed = true
        if (!stopSignal.refreshed && canRetry(0)) {
          stopSignal.refreshed = true
          logger.mark(`[兑换插件][${logTag}]命中 -100，尝试用 xiaoyao 刷新凭据一次`)
          const refreshed = refreshCredential
            ? await refreshCredential(stopSignal.identity, stopSignal.credential.ltuid)
            : { ok: false, reason: 'refresh-unavailable' }
          if (refreshed?.ok) {
            stopSignal.credential.cookie = refreshed.ck
            stopSignal.credential.ck = refreshed.ck
            mysApi.cookie = refreshed.ck
            attempt++
            continue
          }
          lastResult.message = `${failureMessage(res, 'auth')}${refreshed?.reason ? `（刷新失败：${refreshed.reason}）` : ''}`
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
          const wait = retryInterval + Math.floor(Math.random() * 100)
          if (!canRetry(wait)) break
          await new Promise(r => setTimeout(r, wait))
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
          if (!canRetry(retryInterval)) break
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
        if (!canRetry(0)) break
        if (stopSignal.captchaThread === null) stopSignal.captchaThread = threadIndex
        if (stopSignal.captchaThread !== threadIndex) break

        if (!stopSignal.captchaPromise) {
          logger.mark(`[兑换插件][${logTag}]触发 ${cls.highRisk ? '1028(high)' : '1034/验证码'}，交给验证码服务处理`)
          stopSignal.captchaPromise = solveChallenge({ plan, stopSignal, res, mysApi })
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
        if (!canRetry(backoff)) break
        await new Promise(r => setTimeout(r, backoff))
        attempt++
        continue
      }

      logger.warn(`[兑换插件][${logTag}]兑换失败: retcode=${res?.retcode}, msg=${res?.message}, 耗时 ${elapsed}ms, 第${attempt + 1}次`)
      const wait = retryInterval + Math.floor(Math.random() * 100)
      if (!canRetry(wait)) break
      await new Promise(r => setTimeout(r, wait))
      attempt++
    } catch {
      stopSignal.stopped = true
      const message = '提交后未能确认结果，请到米游社兑换记录核实'
      logger.error(`[兑换插件][${logTag}]兑换异常：${message}`)
      return { success: false, retcode: -1, message, thread: threadIndex, uncertain: true, confirmed: false }
    }
  }

  return lastResult || { success: false, retcode: -2, message: '重试次数耗尽', thread: threadIndex }
}

export default { runExchangeThread, DEFAULT_EXCHANGE_WINDOW_MS }
