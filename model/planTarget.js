/**
 * 计划执行前的目标校验与兑换目标组装。
 * 规则与 shopTarget 保持同一来源，不兼容缺少 targetType 的旧计划。
 */
import { mapGameBizToKey } from './gameMap.js'
import { isSupportedShopTarget } from './shopTarget.js'

export function validatePlanTarget (plan) {
  const targetType = String(plan?.targetType || '')
  if (!isSupportedShopTarget(targetType)) {
    return { ok: false, targetType, message: '兑换计划缺少有效商品类型，请删除后重新预约' }
  }
  if (targetType === 'role' &&
      (!plan.gameBiz || !mapGameBizToKey(plan.gameBiz) ||
       !/^\d+$/.test(String(plan.gameUid || '')) || !plan.region)) {
    return { ok: false, targetType, message: '兑换计划缺少角色 UID/区服信息，请删除后重新预约' }
  }
  if (targetType === 'account' && !/^\d+$/.test(String(plan.ltuid || ''))) {
    return { ok: false, targetType, message: '兑换计划缺少米游社账号信息，请删除后重新预约' }
  }
  return { ok: true, targetType, message: '' }
}

export function buildExchangeTarget (plan, targetType = String(plan?.targetType || '')) {
  return {
    type: targetType,
    ltuid: plan.ltuid,
    addressId: plan.addressId,
    uid: plan.gameUid,
    region: plan.region,
    gameBiz: plan.gameBiz
  }
}

export default { validatePlanTarget, buildExchangeTarget }
