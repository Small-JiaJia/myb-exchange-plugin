/**
 * 米游币商品兑换目标类型：
 * - type=1：实物商品，需要收货地址
 * - type=2 且 game_biz=bbs_cn：米游社账号商品，使用当前账号 UID + game_biz=bbs
 * - type=2 且其他游戏：游戏角色商品，需要 UID / region / game_biz
 * - 其他 type：不支持
 */
export function resolveShopTarget (good) {
  const type = Number(good?.type)
  const gameBiz = String(good?.game_biz || '')
  if (type === 1) return 'address'
  if (type === 2) {
    if (gameBiz === 'bbs_cn') return 'account'
    if (gameBiz) return 'role'
  }
  return 'unsupported'
}

export function isSupportedShopTarget (targetType) {
  return targetType === 'address' || targetType === 'role' || targetType === 'account'
}

export default { resolveShopTarget, isSupportedShopTarget }
