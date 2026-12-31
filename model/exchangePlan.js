import Cfg from './Cfg.js'
import { identityKeys, normalizeIdentity } from './identity.js'

const DATA_FILE = 'exchangePlans.json'

function recoverSubmission (plan) {
  if (plan.status !== 'pending' || !plan.submissionStarted) return plan
  return {
    ...plan, status: 'uncertain',
    result: { success: false, uncertain: true, message: '提交结果未保存，请到米游社兑换记录核实，勿重复兑换' }
  }
}

function planMatches (plan, keys) {
  if (!plan) return false
  const ids = new Set()
  const add = (v) => { if (v !== undefined && v !== null && String(v).trim()) ids.add(String(v).trim()) }
  add(plan.userId)
  add(plan.identity?.userId)
  for (const id of plan.aliases || []) add(id)
  for (const id of plan.identity?.aliases || []) add(id)
  return keys.some(k => ids.has(String(k)))
}

class ExchangePlanManager {
  constructor () {
    this.loadFailed = false
    this.plans = this._load()
  }

  _normalize (raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !raw.id) return null
    const aliases = Array.isArray(raw.aliases) ? raw.aliases : []
    const savedIdentity = raw.identity?.userId
      ? { ...raw.identity, aliases: Array.isArray(raw.identity.aliases) ? raw.identity.aliases : [] }
      : raw.userId
    const identity = normalizeIdentity(savedIdentity, raw.userId || 'stdin')
    return {
      ...raw,
      version: 2,
      userId: String(raw.userId || identity.userId),
      aliases: [...new Set([...aliases, ...identity.aliases, identity.userId].map(String))],
      identity,
      route: raw.route || identity.route || null
    }
  }

  _load () {
    try {
      const data = Cfg.getData(DATA_FILE, { strict: true })
      if (data === undefined) return []
      if (!Array.isArray(data?.plans)) throw new Error('invalid plans')
      const plans = data.plans.map(p => this._normalize(p)).filter(Boolean).map(recoverSubmission)
      if (plans.length !== data.plans.length) logger.warn('[兑换插件]已跳过无效计划记录')
      return plans
    } catch {
      this.loadFailed = true
      logger.error('[兑换插件]计划文件读取失败或结构异常，已暂停写入，请检查文件后重启')
      return []
    }
  }

  _save (plans) {
    if (this.loadFailed) throw new Error('计划文件异常，请检查后重启')
    Cfg.setData(DATA_FILE, { version: 2, plans })
    this.plans = plans
  }

  _removeAt (idx) {
    if (idx < 0) return null
    const next = this.plans.slice()
    const [removed] = next.splice(idx, 1)
    this._save(next)
    return removed
  }

  addPlan (userIdOrIdentity, plan) {
    const identity = plan?.identity
      ? normalizeIdentity(plan.identity)
      : normalizeIdentity(userIdOrIdentity)
    // 与插入同步执行，避免两个请求在异步余额检查期间同时通过去重。
    if (this.hasPendingByGoodsId(identity, plan.goodsId, plan.ltuid)) return null
    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    const newPlan = {
      ...plan,
      id,
      version: 2,
      userId: identity.userId,
      aliases: [...new Set([...(identity.aliases || []), identity.userId])],
      identity,
      route: plan?.route || identity.route || null,
      goodsId: String(plan.goodsId),
      goodsName: plan.goodsName || '',
      price: Number(plan.price) || 0,
      exchangeTime: Number(plan.exchangeTime) || 0,
      goodsType: Number(plan.goodsType) || 0,
      targetType: String(plan.targetType || ''),
      gameBiz: plan.gameBiz || '',
      gameUid: plan.gameUid ? String(plan.gameUid) : '',
      ltuid: plan.ltuid ? String(plan.ltuid) : '',
      region: plan.region || '',
      addressId: plan.addressId ? String(plan.addressId) : '',
      addressText: plan.addressText || '',
      addressProvince: plan.addressProvince || '',
      addressCity: plan.addressCity || '',
      addressCounty: plan.addressCounty || '',
      status: 'pending',
      result: null,
      attempts: [],
      createdAt: Date.now()
    }
    this._save([...this.plans, newPlan])
    return newPlan
  }

  removePlan (userIdOrIdentity, planId) {
    const keys = identityKeys(userIdOrIdentity)
    const idx = this.plans.findIndex(p => p.id === planId && (planMatches(p, keys) || !p.userId))
    return this._removeAt(idx)
  }

  removeByGoodsId (userIdOrIdentity, goodsId, ltuid = '') {
    const keys = identityKeys(userIdOrIdentity)
    const idx = this.plans.findIndex(p =>
      p.goodsId === String(goodsId) &&
      p.status === 'pending' &&
      (ltuid ? p.ltuid === String(ltuid) : planMatches(p, keys))
    )
    return this._removeAt(idx)
  }

  listUserPlans (userIdOrIdentity) {
    const keys = identityKeys(userIdOrIdentity)
    return this.plans.filter(p => planMatches(p, keys))
  }

  listPendingPlans () {
    return this.plans.filter(p => p.status === 'pending' && p.exchangeTime > 0)
  }

  listPendingByLtuid (ltuid) {
    return this.plans.filter(p =>
      p.ltuid === String(ltuid) &&
      p.status === 'pending'
    )
  }

  hasPendingByGoodsId (userIdOrIdentity, goodsId, ltuid = '') {
    const keys = identityKeys(userIdOrIdentity)
    return this.plans.some(p => {
      if (p.status !== 'pending' || p.goodsId !== String(goodsId)) return false
      // 同一米游社账号同一商品只允许一个待兑换计划，按 ltuid 归口，不随 QQ/OpenID 别名变化
      if (ltuid) return p.ltuid === String(ltuid)
      return planMatches(p, keys)
    })
  }

  getPlan (planId) {
    return this.plans.find(p => p.id === planId) || null
  }

  updatePlan (planId, updates) {
    const idx = this.plans.findIndex(p => p.id === planId)
    if (idx < 0) return null
    const next = this.plans.slice()
    next[idx] = { ...next[idx], ...updates }
    this._save(next)
    return next[idx]
  }

  finishSubmission (planId, updates) {
    try {
      return this.updatePlan(planId, { ...updates, submissionStarted: false })
    } catch (e) {
      // 与重启读取保护标记时的状态一致，不再把已提交的任务排入待执行队列。
      this.plans = this.plans.map(p => p.id === planId ? recoverSubmission(p) : p)
      throw e
    }
  }

  getNextPending () {
    const pending = this.listPendingPlans()
      .filter(p => p.exchangeTime > Date.now() / 1000)
      .sort((a, b) => a.exchangeTime - b.exchangeTime)
    return pending[0] || null
  }

  listAll () {
    return [...this.plans]
  }

  removePlanById (planId) {
    const idx = this.plans.findIndex(p => p.id === planId)
    return this._removeAt(idx)
  }
}

export default new ExchangePlanManager()
