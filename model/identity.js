/**
 * 统一解析事件身份与通知路由。
 *
 * 约定：
 * - 所有 ID 都是字符串，不做 Number/parseInt 转换。
 * - QQBot 的群成员 OpenID 与 C2C OpenID 不互换。
 * - 同时保留 Lain 身份转译前后的候选 ID，供 xiaoyao 凭据查找按别名去重。
 */

function pushUnique (list, value) {
  const text = String(value ?? '').trim()
  if (text && !list.includes(text)) list.push(text)
}

export function resolveIdentity (e, fallbackUserId = 'stdin') {
  const rawUserId = String(e?.user_id ?? fallbackUserId ?? 'stdin').trim() || 'stdin'
  const adapter = String(e?.qqbot_adapter || e?.adapter || (e?.qqbot_self_id || e?.qqbot_appid ? 'QQBot' : 'unknown'))
  const botId = String(e?.qqbot_self_id || e?.qqbot_appid || (adapter === 'QQBot' ? e?.self_id : '') || '')
  const aliases = []
  pushUnique(aliases, rawUserId)
  pushUnique(aliases, e?.openid_user_id)
  pushUnique(aliases, e?.qqbot_user_id)
  if (e?.user_openid) {
    pushUnique(aliases, e.user_openid)
    if (botId) pushUnique(aliases, `${botId}-${e.user_openid}`)
  }
  if (e?.member_openid) {
    pushUnique(aliases, e.member_openid)
    if (botId) pushUnique(aliases, `${botId}-${e.member_openid}`)
  }

  const isGroup = e?.message_type === 'group' || !!(e?.group_id || e?.group_openid)
  const groupId = isGroup ? String(e?.group_openid || e?.group_id || '') : ''
  const targetId = isGroup
    ? groupId
    : String(e?.user_openid || e?.openid_user_id || e?.qqbot_user_id || rawUserId)
  const allowProactive = typeof e?.qqbot_allow_proactive_msg === 'boolean'
    ? e.qqbot_allow_proactive_msg
    : undefined

  return {
    adapter,
    botId,
    userId: rawUserId,
    rawUserId,
    aliases,
    openid: String(e?.user_openid || e?.openid_user_id || e?.member_openid || ''),
    memberOpenid: String(e?.member_openid || ''),
    groupId,
    isGroup,
    route: {
      kind: isGroup ? 'group' : 'c2c',
      adapter,
      botId,
      targetId,
      allowProactive
    }
  }
}

/** 兼容旧的纯字符串 userId 入参 */
export function normalizeIdentity (input, fallbackUserId = 'stdin') {
  if (input && typeof input === 'object' && input.userId) {
    const userId = String(input.userId)
    const aliases = []
    pushUnique(aliases, userId)
    for (const id of input.aliases || []) pushUnique(aliases, id)
    return {
      adapter: String(input.adapter || 'unknown'),
      botId: String(input.botId || ''),
      userId,
      rawUserId: String(input.rawUserId || userId),
      aliases,
      openid: String(input.openid || ''),
      memberOpenid: String(input.memberOpenid || ''),
      groupId: String(input.groupId || ''),
      isGroup: !!input.isGroup || input.route?.kind === 'group',
      route: input.route || null
    }
  }
  return resolveIdentity(null, String(input ?? fallbackUserId ?? 'stdin'))
}

/** 同一用户/同一 bot 的上下文键，避免多个适配器同 ID 串台 */
export function contextKey (identity) {
  const id = normalizeIdentity(identity)
  return `${id.adapter}:${id.botId}:${id.userId}`
}

/** 计划归属匹配用的候选 ID 集合 */
export function identityKeys (input) {
  const id = normalizeIdentity(input)
  return [...new Set([id.userId, ...(id.aliases || [])].map(String).filter(Boolean))]
}

/** 与旧计划兼容：旧计划只有 userId，没有 identity */
export function planIdentity (plan) {
  if (plan?.identity?.userId) return normalizeIdentity(plan.identity)
  return normalizeIdentity(null, plan?.userId || 'stdin')
}
