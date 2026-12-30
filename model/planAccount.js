import Account from './credentials.js'
import { mapGameBizToKey } from './gameMap.js'

/**
 * 按计划目标类型解析执行账号：
 * - role：按游戏 UID 查对应账号；
 * - address/account：按计划 ltuid 找账号。
 * 调度器与预热器共用同一路径，避免预热热了 A、执行却冷加载 B。
 */
export async function resolvePlanAccount (plan, identity) {
  const targetType = String(plan?.targetType || '')
  if (targetType === 'role') {
    const game = mapGameBizToKey(plan.gameBiz)
    if (!game) return { account: null, source: '' }
    const acc = await Account.getByUid(identity, plan.gameUid, game)
    return { account: acc, source: acc ? `UID ${plan.gameUid} (${game})` : '' }
  }
  const accounts = await Account.listAccounts(identity)
  const acc = accounts.find(a => String(a.ltuid) === String(plan.ltuid))
  return { account: acc || null, source: acc ? `账号 ${plan.ltuid}` : '' }
}

export default { resolvePlanAccount }
