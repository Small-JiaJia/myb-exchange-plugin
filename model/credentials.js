import path from 'node:path'
import { pathToFileURL } from 'node:url'
import cfg from '../../../lib/config/config.js'
import { normalizeIdentity, identityKeys } from './identity.js'
import { getAccountDevice } from './device.js'

let xiaoyao = null
let xiaoyaoPromise = null

async function loadXiaoyao () {
  if (xiaoyao) return xiaoyao
  if (xiaoyaoPromise) return xiaoyaoPromise
  xiaoyaoPromise = (async () => {
    const base = path.resolve(process.cwd(), 'plugins/xiaoyao-cvs-plugin')
    const [gsCfgMod, ormMod, refreshMod] = await Promise.all([
      import(pathToFileURL(path.join(base, 'model/gsCfg.js')).href),
      import(pathToFileURL(path.join(base, 'model/mys/orm.js')).href),
      import(pathToFileURL(path.join(base, 'model/mys/ckRefresh.js')).href)
    ])
    xiaoyao = {
      gsCfg: gsCfgMod.default,
      readMysUsers: ormMod.readMysUsers,
      refreshCk: refreshMod.refreshCk
    }
    return xiaoyao
  })()
  try {
    return await xiaoyaoPromise
  } catch (e) {
    xiaoyaoPromise = null
    throw e
  }
}

function ckScore (ck) {
  const text = String(ck || '')
  if (!text) return 0
  let score = 1
  if (/cookie_token=/.test(text)) score += 2
  if (/ltoken=/.test(text)) score += 1
  if (/(?:ltuid|account_id|stuid)=/.test(text)) score += 1
  if (text.length > 100) score += 1
  return score
}

function mergeUids (target, incoming) {
  if (!incoming || typeof incoming !== 'object') return
  for (const [game, list] of Object.entries(incoming)) {
    if (!Array.isArray(list)) continue
    if (!target[game]) target[game] = []
    for (const uid of list) {
      const s = String(uid ?? '').trim()
      if (s && s !== 'undefined' && !target[game].includes(s)) target[game].push(s)
    }
  }
}

function mergeExtraUid (account, uid) {
  const s = String(uid ?? '').trim()
  if (!s || s === 'undefined') return
  if (!account.extraUids.includes(s)) account.extraUids.push(s)
}

function ensureAccount (map, stuid, orderRef) {
  const key = String(stuid || '').trim()
  if (!key) return null
  if (!map.has(key)) {
    map.set(key, {
      ltuid: key,
      stuid: key,
      ck: '',
      cookie: '',
      stoken: '',
      ltoken: '',
      mid: '',
      uids: {},
      extraUids: [],
      sources: [],
      order: orderRef.next++
    })
  }
  return map.get(key)
}

async function buildCredential (raw, game = 'gs') {
  const device = await getAccountDevice(raw.ltuid)
  const uids = raw.uids || {}
  const firstGameUid = uids[game]?.[0] || raw.extraUids?.[0] || ''
  const uid = String(firstGameUid || raw.ltuid || '')
  return {
    ...raw,
    uid,
    game,
    cookie: raw.ck || raw.cookie || '',
    ck: raw.ck || raw.cookie || '',
    deviceId: device.device_id,
    deviceFp: device.device_fp,
    deviceInfo: device,
    device
  }
}

class Credentials {
  async _loadAccounts (input) {
    const identity = normalizeIdentity(input)
    const keys = identityKeys(identity)
    const x = await loadXiaoyao()
    const map = new Map()
    const orderRef = { next: 0 }

    for (const key of keys) {
      // 1) DB: Users.ltuids -> MysUsers（xiaoyao 负责连接与容错）
      let dbRows = []
      try {
        dbRows = await x.readMysUsers(key)
      } catch (e) {
        logger.warn(`[兑换插件]读取 xiaoyao 数据库凭据失败(${key}): ${e.message}`)
      }
      for (const row of dbRows || []) {
        const account = ensureAccount(map, row.ltuid, orderRef)
        if (!account) continue
        if (!account.sources.includes('db')) account.sources.push('db')
        if (ckScore(row.ck) > ckScore(account.ck)) account.ck = String(row.ck || '')
        mergeUids(account.uids, row.uids)
      }

      // 2) yaml stoken: xiaoyao 负责精确/历史文件名解析
      let yamlData = {}
      try {
        yamlData = await x.gsCfg.getUserStoken(key)
      } catch (e) {
        logger.warn(`[兑换插件]读取 xiaoyao stoken 失败(${key}): ${e.message}`)
      }
      for (const [gameUid, entry] of Object.entries(yamlData || {})) {
        if (!entry || typeof entry !== 'object' || !entry.stoken) continue
        const account = ensureAccount(map, entry.stuid || entry.ltuid, orderRef)
        if (!account) continue
        if (!account.sources.includes('yaml')) account.sources.push('yaml')
        if (!account.stoken) account.stoken = String(entry.stoken || '')
        if (!account.ltoken && entry.ltoken) account.ltoken = String(entry.ltoken || '')
        if (!account.mid && entry.mid) account.mid = String(entry.mid || '')
        mergeExtraUid(account, entry.uid || gameUid)
      }
    }

    return [...map.values()]
      .filter(a => a.stuid && (a.ck || a.stoken))
      .sort((a, b) => a.order - b.order)
  }

  async listAccounts (input, game = 'gs') {
    const rows = await this._loadAccounts(input)
    return Promise.all(rows.map(row => buildCredential(row, game)))
  }

  async get (input, game = 'gs') {
    const accounts = await this.listAccounts(input, game)
    if (!accounts.length) return null
    const withGameUid = accounts.find(a => Array.isArray(a.uids?.[game]) && a.uids[game].length)
    return withGameUid || accounts[0]
  }

  async getByUid (input, uid, game = 'gs') {
    const target = String(uid || '')
    if (!target) return null
    const accounts = await this.listAccounts(input, game)
    return accounts.find(a =>
      (Array.isArray(a.uids?.[game]) && a.uids[game].map(String).includes(target)) ||
      (a.extraUids || []).map(String).includes(target)
    ) || null
  }

  async getStokenByLtuid (input, ltuid) {
    const target = String(ltuid || '')
    if (!target) return null
    const accounts = await this._loadAccounts(input)
    const row = accounts.find(a => String(a.ltuid) === target)
    if (!row?.stoken) return null
    return { stuid: row.ltuid, stoken: row.stoken, mid: row.mid || '' }
  }

  /**
   * -100 后调用 xiaoyao 刷新一次。只返回新 ck 供本轮重试，
   * 不写 yaml/DB、不删除任何凭据；持久化交给 xiaoyao 自己的刷新流程。
   */
  async refreshOnCookieExpired (input, ltuid) {
    const identity = normalizeIdentity(input)
    const x = await loadXiaoyao()
    let lastReason = ''
    for (const key of identityKeys(identity)) {
      try {
        const r = await x.refreshCk(key, String(ltuid || ''))
        if (r?.ck) return { ok: true, ck: r.ck, ltoken: r.ltoken || '', reason: '' }
        if (r?.reason) lastReason = r.reason
      } catch (e) {
        lastReason = e.message
      }
    }
    return { ok: false, ck: '', reason: lastReason || '未找到可用的 stoken' }
  }

  getDefaultUserId () {
    const masterQQ = cfg.masterQQ
    return masterQQ?.[0] ? String(masterQQ[0]) : 'stdin'
  }
}

export default new Credentials()
