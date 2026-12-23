import path from 'node:path'
import { pathToFileURL } from 'node:url'

let providerApi = null
let loadPromise = null

async function loadApi () {
  if (providerApi) return providerApi
  if (loadPromise) return loadPromise
  loadPromise = (async () => {
    try {
      const mod = await import(pathToFileURL(path.resolve(process.cwd(), 'plugins/Eevee-plugin/model/plugin-api.js')).href)
      if (typeof mod.solveCaptchaForPlugin !== 'function') throw new Error('plugin-api 缺少 solveCaptchaForPlugin')
      providerApi = mod
      return providerApi
    } catch (e) {
      logger.warn(`[兑换插件]加载验证码接口失败: ${e.message}`)
      return null
    }
  })()
  const result = await loadPromise
  if (!result) loadPromise = null
  return result
}

export function buildIdentities (identity, credential, extra = []) {
  const out = []
  const push = (v) => {
    const s = String(v ?? '').trim()
    if (s && !out.includes(s)) out.push(s)
  }
  push(identity?.userId)
  for (const id of identity?.aliases || []) push(id)
  push(identity?.openid)
  push(identity?.memberOpenid)
  push(credential?.ltuid)
  push(credential?.stuid)
  push(credential?.uid)
  push(credential?.gameUid)
  for (const list of Object.values(credential?.uids || {})) {
    if (Array.isArray(list)) for (const uid of list) push(uid)
  }
  for (const uid of credential?.extraUids || []) push(uid)
  for (const id of extra) push(id)
  return out
}

/** 从兑换响应里尽力提取 gt/challenge；兼容 data 及常见嵌套字段 */
export function extractChallengeData (res) {
  const data = res?.data
  if (!data || typeof data !== 'object') return { gt: '', challenge: '' }
  const candidates = [data, data.verify, data.verification, data.geetest, data.captcha, data.challenge_info]
  for (const item of candidates) {
    if (!item || typeof item !== 'object') continue
    const gt = String(item.gt || item.geetest_gt || item.gt_value || '').trim()
    const challenge = String(item.challenge || item.geetest_challenge || item.challenge_value || '').trim()
    if (gt && challenge) return { gt, challenge }
  }
  return { gt: '', challenge: '' }
}

export async function solveForExchange ({ identity, credential, gt, challenge, device, requireValidate = true }) {
  const api = await loadApi()
  if (!api) return { ok: false, reason: 'provider-unavailable' }
  const identities = buildIdentities(identity, credential)
  return api.solveCaptchaForPlugin({
    scene: 'myb-exchange',
    identities,
    cookie: credential?.cookie || '',
    gt,
    challenge,
    deviceId: device?.device_id || '',
    deviceFp: device?.device_fp || '',
    requireValidate
  })
}

export async function isAvailable () {
  return !!(await loadApi())
}

export default { buildIdentities, extractChallengeData, solveForExchange, isAvailable }
