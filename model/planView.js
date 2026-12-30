/**
 * 兑换计划展示：按账号分组排序、补充序号与脱敏地址、生成文字版列表。
 * 只做展示层转换，不读写计划存储、不触发调度。
 */
import { formatAddressForDisplay } from './privacy.js'
import { formatTimestamp } from './timeFormat.js'

export function groupPlansByAccount (plans = [], accounts = [], privateChat = false) {
  if (!plans.length) return { groups: [], flatList: [], total: 0, accountCount: 0 }

  const ltuidOrder = accounts.map(a => a.ltuid)
  const groupsMap = {}
  for (const plan of plans) {
    const key = plan.ltuid || 'unknown'
    if (!groupsMap[key]) groupsMap[key] = []
    groupsMap[key].push(plan)
  }

  let sortedKeys = ltuidOrder.filter(k => groupsMap[k])
  if (groupsMap['unknown']) sortedKeys.push('unknown')
  // 已解绑或 listAccounts 异常时，确保计划仍显示出来
  for (const k of Object.keys(groupsMap)) {
    if (!sortedKeys.includes(k)) sortedKeys.push(k)
  }

  const groups = []
  const flatList = []
  let globalIndex = 0

  for (let i = 0; i < sortedKeys.length; i++) {
    const ltuid = sortedKeys[i]
    const groupPlansWithIndex = groupsMap[ltuid].map(p => {
      globalIndex++
      return {
        ...p,
        globalIndex,
        timeText: formatTimestamp(p.exchangeTime),
        addressText: privateChat
          ? (p.addressText || '')
          : (p.addressText
              ? formatAddressForDisplay({
                  province_name: p.addressProvince,
                  city_name: p.addressCity,
                  county_name: p.addressCounty,
                  addr_ext: p.addressText
                }, false)
              : '')
      }
    })
    groups.push({
      ltuid,
      accountLabel: `账号${i + 1}`,
      plans: groupPlansWithIndex
    })
    flatList.push(...groupPlansWithIndex)
  }

  return { groups, flatList, total: flatList.length, accountCount: groups.length }
}

export function buildTextPlanList (groups, total, accountCount) {
  let msg = '📋 我的兑换计划\n\n'
  for (let i = 0; i < groups.length; i++) {
    const group = groups[i]
    msg += `═══ ${group.accountLabel} ═══\n`
    for (const plan of group.plans) {
      const statusText = {
        pending: '⏳ 待兑换',
        success: '✅ 兑换成功',
        failed: '❌ 兑换失败',
        uncertain: '⚠️ 结果未确认'
      }[plan.status] || plan.status
      msg += `${plan.globalIndex}. 📦 ${plan.goodsName}\n`
      msg += `   💰 ${plan.price} 米游币 | ${statusText}\n`
      msg += `   ⏰ ${plan.timeText}\n`
      if (plan.gameUid) msg += `   🎮 UID：${plan.gameUid}\n`
      if (plan.addressText) msg += `   📍 地址：${plan.addressText}\n`
      if (plan.result?.message) msg += `   📝 ${plan.result.message}\n`
      msg += `   ID: ${plan.goodsId}\n\n`
    }
  }
  msg += `共 ${total} 个计划，分布在 ${accountCount} 个账号`
  return msg
}

export default { groupPlansByAccount, buildTextPlanList }
