import Cfg from './Cfg.js'
import { identityKeys, normalizeIdentity } from './identity.js'

const DATA_FILE = 'exchangePlans.json'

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
    this.plans = this._load()
  }

  _normalize (raw) {
    if (!raw || typeof raw !== 'object') return null
    const identity = normalizeIdentity(raw.identity || null, raw.userId || 'stdin')
    return {
      ...raw,
      version: 2,
      userId: String(raw.userId || identity.userId),
      aliases: [...new Set([...(raw.aliases || []), ...(identity.aliases || []), identity.userId].map(String))],
      identity,
      route: raw.route || identity.route || null
    }
  }

  _load () {
    const data = Cfg.getData(DATA_FILE)
    return (data.plans || []).map(p => this._normalize(p)).filter(Boolean)
  }

  _save () {
    Cfg.setData(DATA_FILE, { version: 2, plans: this.plans })
  }

  addPlan (userIdOrIdentity, plan) {
    const identity = plan?.identity
      ? normalizeIdentity(plan.identity)
      : normalizeIdentity(userIdOrIdentity)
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
    this.plans.push(newPlan)
    this._save()
    return newPlan
  }

  removePlan (userIdOrIdentity, planId) {
    const keys = identityKeys(userIdOrIdentity)
    const idx = this.plans.findIndex(p => p.id === planId && (planMatches(p, keys) || !p.userId))
    if (idx > -1) {
      const plan = this.plans[idx]
      this.plans.splice(idx, 1)
      this._save()
      return plan
    }
    return null
  }

  removeByGoodsId (userIdOrIdentity, goodsId, ltuid = '') {
    const keys = identityKeys(userIdOrIdentity)
    const idx = this.plans.findIndex(p =>
      p.goodsId === String(goodsId) &&
      p.status === 'pending' &&
      (ltuid ? p.ltuid === String(ltuid) : planMatches(p, keys))
    )
    if (idx > -1) {
      const plan = this.plans[idx]
      this.plans.splice(idx, 1)
      this._save()
      return plan
    }
    return null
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
    const plan = this.plans.find(p => p.id === planId)
    if (plan) {
      Object.assign(plan, updates)
      this._save()
      return plan
    }
    return null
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
    if (idx > -1) {
      const plan = this.plans[idx]
      this.plans.splice(idx, 1)
      this._save()
      return plan
    }
    return null
  }
}

export default new ExchangePlanManager()
