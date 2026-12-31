/**
 * 兑换结果汇总与通知文案：把线程结果整理为落盘 attempts、最终状态与用户消息。
 * 纯函数，不读写存储、不发送通知，便于回归测试。
 */

export function summarizeAttempts (results = []) {
  return (results || []).map(r => ({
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
}

export function pickInformativeResult (allResults = [], fallback = null) {
  const list = (allResults || []).filter(Boolean)
  return list.find(r => r?.uncertain) ||
    list.find(r => r?.loginExpired) ||
    list.find(r => [-2102, -2001, 2026, -2109, -2105, 10101, -10001, -3001].includes(Number(r?.retcode))) ||
    list.find(r => ![-429, -1, -2].includes(Number(r?.retcode))) ||
    fallback ||
    list[0] ||
    null
}

export function hasConfirmedFailure (results = []) {
  return (results || []).some(r => r?.confirmed || r?.loginExpired)
}

export function resolveFinalStatus (success, results = []) {
  if (success) return 'success'
  if (results.some(r => r?.uncertain)) return 'uncertain'
  return hasConfirmedFailure(results) ? 'failed' : 'uncertain'
}

export function statusLabel (status) {
  return status === 'success' ? '成功' : (status === 'failed' ? '失败' : '未确认')
}

export function buildAttemptLog (attempts = []) {
  if (!attempts.length) return '无结果'
  return attempts.map(a => `线程${a.thread ?? '?'}:${a.retcode ?? '?'}${a.message ? `(${a.message})` : ''}`).join('；')
}

export function buildNotificationMessage ({ plan, success, result, allResults = [], uncertain = false }) {
  if (success) {
    return `🎉 兑换成功！\n` +
      `📦 商品：${plan.goodsName}\n` +
      `💰 价格：${plan.price} 米游币\n` +
      `⏱️ 耗时：${result?.elapsed || 0}ms\n` +
      `📝 消息：${result?.message || '成功'}`
  }

  const informativeResult = pickInformativeResult(allResults, result) || {}
  let errorDetail = `📝 错误：${informativeResult?.message || '未知错误'}\n` +
    `🔢 错误码：${informativeResult?.retcode ?? '?'}`
  if (informativeResult?.loginExpired || Number(informativeResult?.retcode) === -100) {
    errorDetail += '\n💡 请重新发送 #扫码绑定 后重试'
  }
  if ([-10001, -3001].includes(Number(informativeResult?.retcode))) {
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
    return `⚠️ 兑换结果未确认\n` +
      `📦 商品：${plan.goodsName}\n` +
      `💰 价格：${plan.price} 米游币\n` +
      errorDetail
  }
  return `❌ 兑换失败\n` +
    `📦 商品：${plan.goodsName}\n` +
    `💰 价格：${plan.price} 米游币\n` +
    errorDetail
}

export default {
  summarizeAttempts,
  pickInformativeResult,
  hasConfirmedFailure,
  resolveFinalStatus,
  statusLabel,
  buildAttemptLog,
  buildNotificationMessage
}
