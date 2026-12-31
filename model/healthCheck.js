import Cfg, { toBool } from './Cfg.js'
import MysApi from './mys/mysApi.js'
import Account from './credentials.js'
import Notifier from './notifier.js'
import { resolveIdentity } from './identity.js'

const MAX_TIMEOUT = 2147483647

class HealthChecker {
  constructor () {
    this.timer = null
    this.lastStatus = {}
  }

  init () {
    this.stop()
    if (!toBool(Cfg.get('healthCheck.enable', true), true)) return
    const intervalDays = Number(Cfg.get('healthCheck.intervalDays', 3))
    const hour = Number(Cfg.get('healthCheck.hour', 4))
    this._scheduleNext(
      Number.isInteger(intervalDays) && intervalDays >= 1 && intervalDays <= 30 ? intervalDays : 3,
      Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : 4
    )
  }

  _scheduleNext (intervalDays, hour) {
    if (this.timer) clearTimeout(this.timer)
    const now = new Date()
    const next = new Date(now)
    next.setDate(now.getDate() + intervalDays)
    next.setHours(hour, 0, 0, 0)
    // 长周期分段等待，不能在每段结束时重新计算目标日期。
    const wait = () => {
      const delay = next.getTime() - Date.now()
      const timer = setTimeout(async () => {
        if (this.timer !== timer) return
        if (Date.now() < next.getTime()) return wait()
        try {
          await this.runCheck()
        } catch {
          logger.error('[兑换插件]健康检测异常')
        } finally {
          if (this.timer === timer) this._scheduleNext(intervalDays, hour)
        }
      }, Math.min(delay, MAX_TIMEOUT))
      this.timer = timer
      timer.unref?.()
    }
    wait()
  }

  async runCheck () {
    logger.mark('[兑换插件]开始执行接口健康检测...')
    const results = await this._checkAll()
    const allOk = results.every(r => r.ok)
    for (const r of results) {
      const prevOk = this.lastStatus[r.name]
      this.lastStatus[r.name] = r.ok
      if (!r.ok && prevOk !== false) {
        await this._notifyMaster(r.name, false, r.message)
      } else if (r.ok && prevOk === false && toBool(Cfg.get('healthCheck.notifyOnRecover', true), true)) {
        await this._notifyMaster(r.name, true, r.message)
      }
    }
    if (allOk) logger.mark('[兑换插件]健康检测完成，所有接口正常')
    else logger.warn(`[兑换插件]健康检测完成，异常接口：${results.filter(r => !r.ok).map(r => r.name).join('、')}`)
    return results
  }

  async _checkAll () {
    const results = []
    const masters = await Notifier.loadMasterIds()
    const ownerId = masters.find(id => id !== 'stdin') || Account.getDefaultUserId()
    const identity = resolveIdentity(null, ownerId)
    let testAccount = null
    try {
      const allAccounts = await Account.listAccounts(identity)
      testAccount = allAccounts[0] || null
    } catch (e) {
      logger.warn(`[兑换插件]健康检测：获取测试账号失败: ${e.message}`)
    }
    if (!testAccount) {
      results.push({ name: '测试账号', ok: false, message: '未找到可用的米游社凭据，请先 #扫码绑定' })
      return results
    }

    const mysApi = new MysApi(testAccount.cookie, testAccount.deviceId, testAccount.deviceFp, testAccount.deviceInfo)
    try {
      const game = String(Cfg.get('healthCheck.game', 'hk4e') || 'hk4e')
      const res = await mysApi.getGoodList(game, 1, 5)
      results.push(res.retcode === 0 && res.data?.list
        ? { name: '商品列表接口', ok: true, message: '正常' }
        : { name: '商品列表接口', ok: false, message: `retcode=${res.retcode}, msg=${res.message || '未知错误'}` })
    } catch (e) {
      results.push({ name: '商品列表接口', ok: false, message: e.message })
    }
    try {
      const res = await mysApi.getMybBalance()
      results.push(res.retcode === 0 && res.data
        ? { name: '米游币查询接口', ok: true, message: '正常' }
        : { name: '米游币查询接口', ok: false, message: `retcode=${res.retcode}, msg=${res.message || '未知错误'}` })
    } catch (e) {
      results.push({ name: '米游币查询接口', ok: false, message: e.message })
    }
    return results
  }

  async _notifyMaster (apiName, isRecover, message) {
    const title = isRecover ? '✅ 接口恢复正常' : '❌ 接口异常告警'
    const msg =
      `${title}\n` +
      `📦 插件：米游币兑换\n` +
      `🔧 接口：${apiName}\n` +
      `📝 详情：${message}\n` +
      `⏰ 时间：${new Date().toLocaleString('zh-CN')}\n\n` +
      `💡 请检查账号状态、xiaoyao 凭据或插件版本`
    await Notifier.notifyMasters(msg)
  }

  stop () {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }
}

export default new HealthChecker()
