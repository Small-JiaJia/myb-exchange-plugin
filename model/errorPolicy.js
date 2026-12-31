/**
 * 兑换结果分档。
 * 关键约定（来自 xiaoyao 实测 + APK 2.121.0）：
 * - -100 才是 cookie 失效候选；-10001/-3001 是签名/版本问题，绝不能清理凭据。
 * - 1028(high)/1034(common)/5003/10035/10041 走挑战/验证码处理分支。
 * - 10101 是限额；-429 是限流；-2102/-2001/2026 是确定性失败。
 */

export const TERMINAL_CODES = new Set([-2102, -2001, 2026, -2109, -2105])
export const BOUNDARY_AMBIGUOUS_CODES = new Set([-2102, -2001, 2026])
export const CHALLENGE_CODES = new Set([1034, 1028, 5003, 10035, 10041])
export const SIGNATURE_CODES = new Set([-10001, -3001, -3005])
export const LIMIT_CODES = new Set([10101])
export const AUTH_CODES = new Set([-100, -101, 10001])

const VERIFY_MSG = /验证码|验证失败|安全验证|风险|风控/
const RATE_MSG = /频繁|频率|限流|too many/i
const RETRY_MSG = /未开始|未开放|尚未|稍后重试|繁忙/
const FAIL_MSG = /余额|米游币不足|库存不足|已售罄|兑完|兑换上限|已兑换|次数|等级|地址/

export function isLoginExpired (res) {
  return AUTH_CODES.has(Number(res?.retcode))
}

export function isChallenge (res) {
  return CHALLENGE_CODES.has(Number(res?.retcode))
}

export function isHighRisk (res) {
  return Number(res?.retcode) === 1028
}

export function parseRetcode (raw) {
  const retcode = typeof raw === 'string' && /^-?\d+$/.test(raw) ? Number(raw) : raw
  return Number.isSafeInteger(retcode) ? retcode : null
}

export function classifyResult (res) {
  const retcode = parseRetcode(res?.retcode)
  const message = String(res?.message || '')
  if (retcode === null || res?.timeout || res?.error || retcode === -1 || retcode === -2) {
    return { kind: 'network', retryable: false, terminal: false }
  }
  if (retcode === 0) return { kind: 'success', retryable: false, terminal: false }
  if (SIGNATURE_CODES.has(retcode)) {
    return { kind: 'signature', retryable: false, terminal: true }
  }
  if (CHALLENGE_CODES.has(retcode) || VERIFY_MSG.test(message)) {
    return { kind: 'challenge', retryable: true, challenge: true, highRisk: retcode === 1028, terminal: false }
  }
  if (retcode === 429 || retcode === -429 || res?.rateLimited || RATE_MSG.test(message)) {
    return { kind: 'rateLimit', retryable: true, terminal: false }
  }
  if (AUTH_CODES.has(retcode)) {
    return { kind: 'auth', retryable: true, refreshable: true, terminal: false }
  }
  if (LIMIT_CODES.has(retcode)) {
    return { kind: 'limit', retryable: false, terminal: true }
  }
  if (RETRY_MSG.test(message)) return { kind: 'retryableMessage', retryable: true, terminal: false }
  if (FAIL_MSG.test(message)) return { kind: 'terminal', retryable: false, terminal: true }
  if (retcode === -2106) {
    return { kind: 'notOpenYet', retryable: true, terminal: false }
  }
  if (TERMINAL_CODES.has(retcode)) {
    return { kind: 'terminal', retryable: false, terminal: true }
  }
  if (retcode === -2007) {
    return { kind: 'transientAuth', retryable: true, terminal: false }
  }
  return { kind: 'business', retryable: true, terminal: false }
}

export function failureMessage (res, kind) {
  const retcode = Number(res?.retcode)
  if (kind === 'auth') return `登录失效: ${res?.message || ''}（已尝试刷新，仍失败请重新 #扫码绑定）`
  if (kind === 'signature') return `签名/版本校验失败（retcode=${retcode}），已保留账号凭据，请更新插件或检查版本配置`
  if (kind === 'limit') return `今日兑换已达上限（retcode=${retcode}）`
  if (kind === 'challenge') return `触发验证码/风控（retcode=${retcode}）：${res?.message || ''}`
  if (kind === 'terminal' && retcode === -2102) return `商品库存不足或暂未开售（retcode=-2102）`
  if (kind === 'terminal' && retcode === -2001) return `商品已售罄或已失效（retcode=-2001）`
  if (kind === 'terminal' && retcode === 2026) return `商品当前不可兑换（retcode=2026）`
  if (kind === 'terminal' && retcode === -2109) return `商品不存在（retcode=-2109）`
  if (kind === 'terminal' && retcode === -2105) return `商品已下架或失效（retcode=-2105）`
  return res?.message || `兑换失败（retcode=${Number.isFinite(retcode) ? retcode : '?'}）`
}

export default { classifyResult, failureMessage, isLoginExpired, isChallenge, isHighRisk }
