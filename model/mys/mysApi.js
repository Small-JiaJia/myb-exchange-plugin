import fetch from 'node-fetch'
import https from 'node:https'
import mysTool from './mysTool.js'
import Cfg from '../Cfg.js'
import clock from '../clock.js'
import { parseRetcode } from '../errorPolicy.js'

const VERIFY_KEY = 'bll8iq97cem8'

// keep-alive 连接池：跨请求复用 TCP/TLS 连接，抢兑请求免握手开销
const keepAliveAgent = new https.Agent({ keepAlive: true, keepAliveMsecs: 30 * 1000 })

/**
 * 按商品目标类型组装兑换请求体：
 * - address：只带 address_id
 * - role：带 uid/region/game_biz，不带 address_id
 * - account：uid=ltuid、game_biz=bbs、address_id=0
 */
export function buildExchangeBody (goodsId, target = {}) {
  const bodyObj = {
    app_id: 1,
    point_sn: 'myb',
    goods_id: String(goodsId),
    exchange_num: 1
  }
  const targetType = String(target?.type || '')
  if (targetType === 'address') {
    const addressId = String(target.addressId ?? '')
    if (!/^\d+$/.test(addressId)) throw new Error('收货地址无效')
    bodyObj.address_id = Number(addressId)
    return bodyObj
  }
  if (targetType === 'role') {
    const uid = String(target.uid ?? '')
    const region = String(target.region ?? '')
    const gameBiz = String(target.gameBiz ?? '')
    if (!/^\d+$/.test(uid) || !region || !gameBiz) throw new Error('角色兑换参数不完整')
    bodyObj.uid = uid
    bodyObj.region = region
    bodyObj.game_biz = gameBiz
    return bodyObj
  }
  if (targetType === 'account') {
    const ltuid = String(target.ltuid ?? '')
    if (!/^\d+$/.test(ltuid)) throw new Error('米游社账号无效')
    bodyObj.uid = ltuid
    bodyObj.game_biz = 'bbs'
    bodyObj.address_id = 0
    return bodyObj
  }
  throw new Error('不支持的兑换目标类型')
}

export default class MysApi {
  constructor (cookie = '', deviceId = '', deviceFp = '', deviceInfo = null) {
    this.cookie = String(cookie || '')
    const info = deviceInfo && typeof deviceInfo === 'object' ? deviceInfo : {}
    this.device = {
      device_id: String(info.device_id || deviceId || ''),
      device_name: String(info.device_name || ''),
      device_model: String(info.device_model || ''),
      device_brand: String(info.device_brand || ''),
      sys_version: String(info.sys_version || ''),
      device_fp: String(info.device_fp || deviceFp || '')
    }
    this.deviceId = this.device.device_id || mysTool.getDeviceGuid()
    this.deviceFp = this.device.device_fp || ''
    this.deviceName = this.device.device_name || mysTool.randomString(8)
    this.lastRtt = 0
  }

  get deviceHeaders () {
    const d = this.device || {}
    const out = {}
    if (d.device_id || this.deviceId) out['x-rpc-device_id'] = d.device_id || this.deviceId
    if (d.device_model) out['x-rpc-device_model'] = d.device_model
    if (d.device_name) out['x-rpc-device_name'] = d.device_name
    if (d.sys_version) out['x-rpc-sys_version'] = d.sys_version
    return out
  }

  get userAgent () {
    return `Mozilla/5.0 (iPhone; CPU iPhone OS 14_0_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) miHoYoBBS/${mysTool.APP_VERSION}`
  }

  /** 设备信息由调用方从 xiaoyao/验证码服务同源解析传入，不再随机/调用 getFp */
  async getFp () {
    return this.deviceFp
  }

  getGoodListHeaders () {
    return {
      Host: 'api-takumi.mihoyo.com',
      Accept: 'application/json, text/plain, */*',
      Origin: 'https://user.mihoyo.com',
      Connection: 'keep-alive',
      ...this.deviceHeaders,
      'x-rpc-client_type': '5',
      'x-rpc-app_version': mysTool.APP_VERSION,
      'User-Agent': this.userAgent,
      Referer: 'https://user.mihoyo.com/',
      'Accept-Language': 'zh-CN,zh-Hans;q=0.9',
      'Accept-Encoding': 'gzip, deflate, br',
      Cookie: this.cookie
    }
  }

  getExchangeHeaders (extraHeaders = {}) {
    return {
      Accept: 'application/json, text/plain, */*',
      'Accept-Encoding': 'gzip, deflate, br',
      'Accept-Language': 'zh-CN,zh-Hans;q=0.9',
      Connection: 'keep-alive',
      'Content-Type': 'application/json',
      Host: 'bbs-api.miyoushe.com',
      Origin: 'https://webstatic.miyoushe.com',
      Referer: 'https://webstatic.miyoushe.com/',
      'User-Agent': this.userAgent,
      'x-rpc-app_version': mysTool.APP_VERSION,
      'x-rpc-channel': 'appstore',
      'x-rpc-client_type': '1',
      'x-rpc-verify_key': VERIFY_KEY,
      ...(this.deviceFp ? { 'x-rpc-device_fp': this.deviceFp } : {}),
      ...this.deviceHeaders,
      DS: mysTool.getDsSign('k2'),
      Cookie: this.cookie,
      ...extraHeaders
    }
  }

  getAddressHeaders () {
    return {
      Host: 'api-takumi.mihoyo.com',
      Accept: 'application/json, text/plain, */*',
      Origin: 'https://user.mihoyo.com',
      Connection: 'keep-alive',
      ...this.deviceHeaders,
      'x-rpc-client_type': '5',
      'x-rpc-app_version': mysTool.APP_VERSION,
      'User-Agent': this.userAgent,
      Referer: 'https://user.mihoyo.com/',
      'Accept-Language': 'zh-CN,zh-Hans;q=0.9',
      'Accept-Encoding': 'gzip, deflate, br',
      Cookie: this.cookie
    }
  }

  getBbsHeaders (extraHeaders = {}) {
    return {
      Host: 'bbs-api.miyoushe.com',
      Accept: 'application/json, text/plain, */*',
      Connection: 'keep-alive',
      Cookie: this.cookie,
      'x-rpc-channel': 'miyousheluodi',
      'x-rpc-auto_test': 'true',
      'x-rpc-app_version': mysTool.APP_VERSION,
      'x-rpc-client_type': '2',
      'x-rpc-device_id': this.device.device_id || this.deviceId,
      ...(this.deviceFp ? { 'x-rpc-device_fp': this.deviceFp } : {}),
      ...this.deviceHeaders,
      DS: mysTool.getDsSign('k2'),
      Referer: 'https://app.mihoyo.com',
      'User-Agent': 'okhttp/4.8.0',
      ...extraHeaders
    }
  }

  async request (url, options = {}) {
    const timeoutMs = Number(Cfg.get('exchange.timeout', 15)) * 1000
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    const startedAt = Date.now()
    try {
      const res = await fetch(url, {
        ...options,
        agent: keepAliveAgent,
        signal: controller.signal
      })
      clock.observeServerDate(res.headers?.get?.('date'), startedAt, Date.now())

      if (res.status === 429) {
        res.body?.destroy?.()
        return { retcode: -429, message: '请求过于频繁，请稍后再试', rateLimited: true, httpStatus: 429 }
      }

      const text = await res.text()
      if (/^\s*Too Many Requests/i.test(text)) {
        return { retcode: -429, message: '请求过于频繁，请稍后再试', rateLimited: true, httpStatus: res.status }
      }

      let data
      try {
        data = JSON.parse(text)
      } catch (e) {
        const jsonpMatch = /^\((.+)\)$/s.exec(text.trim())
        if (jsonpMatch) {
          data = JSON.parse(jsonpMatch[1])
        } else {
          return { retcode: -1, message: res.ok ? '接口返回非 JSON' : `HTTP ${res.status}`, httpStatus: res.status, error: true }
        }
      }

      // 兑换必须有明确的业务码，不能把网关 status/code 当作成交凭证。
      const rawCode = data?.retcode === undefined && url !== mysTool.goodsApi.exchange
        ? data?.status ?? data?.code : data?.retcode
      const retcode = parseRetcode(rawCode)
      if (retcode === null || (!res.ok && retcode === 0)) {
        return { retcode: -1, message: '接口响应异常或不完整', error: true, httpStatus: res.status }
      }
      data.retcode = retcode
      if (data.retcode === -100) data.loginExpired = true
      if (data.retcode === 1028 && !data.message) data.message = '操作过于频繁（high 风控）'
      if (!res.ok) data.httpStatus = res.status
      return data
    } catch (e) {
      if (controller.signal.aborted || e?.name === 'AbortError') {
        logger.error('[兑换插件]请求超时')
        return { retcode: -1, message: '请求超时', timeout: true }
      }
      logger.error('[兑换插件]接口请求或响应解析失败')
      return { retcode: -1, message: '接口请求或响应解析失败', error: true }
    } finally {
      clearTimeout(timer)
    }
  }

  async getGoodList (game = '', page = 1, pageSize = 20) {
    const url = `${mysTool.goodsApi.list}?app_id=1&point_sn=myb&page_size=${pageSize}&page=${page}&game=${game}`
    return this.request(url, { method: 'get', headers: this.getGoodListHeaders() })
  }

  async getGoodDetail (goodsId) {
    const url = `${mysTool.goodsApi.detail}?app_id=1&point_sn=myb&goods_id=${goodsId}`
    return this.request(url, { method: 'get', headers: this.getGoodListHeaders() })
  }

  async getAddress (t) {
    const url = `${mysTool.goodsApi.address}?t=${t}`
    return this.request(url, { method: 'get', headers: this.getAddressHeaders() })
  }

  /** 新路径 + 旧 ck（不要传 stoken 会话） */
  async getMybBalance () {
    return this.request(mysTool.goodsApi.balance, {
      method: 'get',
      headers: this.getBbsHeaders()
    })
  }

  async exchange (goodsId, target = {}, extraHeaders = {}) {
    const bodyObj = buildExchangeBody(goodsId, target)
    return this.request(mysTool.goodsApi.exchange, {
      method: 'post',
      headers: this.getExchangeHeaders(extraHeaders),
      body: JSON.stringify(bodyObj)
    })
  }

  async createVerification (isHigh = false) {
    const url = `${mysTool.goodsApi.bbsCaptchaCreate}?is_high=${isHigh ? 'true' : 'false'}`
    return this.request(url, { method: 'get', headers: this.getBbsHeaders() })
  }

  async verifyCaptcha (gt, challenge, validate, seccode = '') {
    return this.request(mysTool.goodsApi.bbsCaptchaVerify, {
      method: 'post',
      headers: this.getBbsHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        geetest_challenge: challenge,
        geetest_validate: validate,
        geetest_seccode: seccode || `${validate}|jordan`
      })
    })
  }

  /** 预热到兑换接口的 TCP/TLS 连接（keep-alive 复用），并实测 RTT */
  async warmup () {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 3000)
    try {
      const start = Date.now()
      const url = `${mysTool.goodsApi.list}?app_id=1&point_sn=myb&page_size=1&page=1`
      const res = await fetch(url, {
        method: 'GET',
        agent: keepAliveAgent,
        signal: controller.signal,
        headers: {
          Host: new URL(mysTool.goodsApi.list).host,
          'User-Agent': this.userAgent
        }
      }).catch(() => null)
      if (res) clock.observeServerDate(res.headers?.get?.('date'), start, Date.now())
      res?.body?.resume?.()
      this.lastRtt = Date.now() - start
    } catch {
      this.lastRtt = this.lastRtt || 0
    } finally {
      clearTimeout(timer)
    }
    return this.lastRtt
  }
}
