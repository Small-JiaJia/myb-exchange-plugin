/**
 * 兑换结果分档。
 * 关键约定（来自 xiaoyao 实测 + APK 2.121.0）：
 * - -100 才是 cookie 失效候选；-10001/-3001 是签名/版本问题，绝不能清理凭据。
 * - 1028(high)/1034(common)/5003/10035/10041 走挑战/验证码处理分支。
 * - 10101 是限额；-429 是限流；-2102/-2001/2026 是确定性失败。
 */

export const TERMINAL_CODES = new Set([-2102, -2001, 2026])
export const CHALLENGE_CODES = new Set([1034, 1028, 5003, 10035, 10041])
export const SIGNATURE_CODES = new Set([-10001, -3001])
export const LIMIT_CODES = new Set([10101])

export function isLoginExpired (res) {
  return Number(res?.retcode) === -100
}

export function isChallenge (res) {
  return CHALLENGE_CODES.has(Number(res?.retcode))
}

export function isHighRisk (res) {
  return Number(res?.retcode) === 1028
}

export function classifyResult (res) {
  const retcode = Number(res?.retcode)
  if (retcode === 0) return { kind: 'success', retryable: false, terminal: false }
  if (res?.timeout || res?.error || retcode === -1 || retcode === -2) {
    return { kind: 'network', retryable: true, terminal: false }
  }
  if (SIGNATURE_CODES.has(retcode)) {
    return { kind: 'signature', retryable: false, terminal: true }
  }
  if (retcode === -100) {
    return { kind: 'auth', retryable: true, refreshable: true, terminal: false }
  }
  if (LIMIT_CODES.has(retcode)) {
    return { kind: 'limit', retryable: false, terminal: true }
  }
  if (CHALLENGE_CODES.has(retcode)) {
    return { kind: 'challenge', retryable: true, challenge: true, highRisk: retcode === 1028, terminal: false }
  }
  if (retcode === -429 || res?.rateLimited) {
    return { kind: 'rateLimit', retryable: true, terminal: false }
  }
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
  if (kind === 'terminal' && retcode === 2026) return `商品不在兑换期（retcode=2026）`
  return res?.message || `兑换失败（retcode=${Number.isFinite(retcode) ? retcode : '?'}）`
}

export default { classifyResult, failureMessage, isLoginExpired, isChallenge, isHighRisk }
