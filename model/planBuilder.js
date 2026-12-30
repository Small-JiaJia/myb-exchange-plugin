/**
 * 兑换计划构造与“已添加”消息：把商品详情/账号/目标整理成计划数据，
 * 以及把计划数据渲染成用户可见回复。不负责余额检查、重复检查与调度。
 */
import { resolveShopTarget } from './shopTarget.js'
import { formatFullAddress, formatAddressForDisplay, maskContact } from './privacy.js'
import { formatTimestamp } from './timeFormat.js'

export function guessRegion (uid) {
  if (!uid) return ''
  const first = String(uid)[0]
  if (first === '5') return 'cn_qd01'
  return 'cn_gf01'
}

export function buildPlanData ({ goodsId, good, exchangeTime, useAccount, useUid, addr, identity }) {
  const targetType = resolveShopTarget(good)
  const planData = {
    goodsId: String(goodsId),
    goodsName: good.goods_name || good.name || '未命名',
    price: good.price || 0,
    exchangeTime,
    goodsType: Number(good.type) || 0,
    targetType,
    gameBiz: targetType === 'role' ? (good.game_biz || '') : '',
    ltuid: useAccount.ltuid,
    identity,
    route: identity.route,
    aliases: identity.aliases
  }

  // 角色商品只存 UID / 区服；实物商品只存地址；米游社账号商品使用 ltuid
  if (targetType === 'role') {
    planData.gameUid = useUid
    planData.region = guessRegion(useUid)
  }
  if (targetType === 'address') {
    planData.addressId = addr.id
    planData.addressText = formatFullAddress(addr)
    planData.addressProvince = addr.province_name || ''
    planData.addressCity = addr.city_name || ''
    planData.addressCounty = addr.county_name || ''
  }
  return planData
}

export function buildPlanAddedMessage ({ plan, planData, addr, privateChat, scheduled }) {
  let replyMsg =
    `🎉 兑换计划已添加！\n` +
    `📦 商品：${plan.goodsName}\n` +
    `💰 价格：${plan.price} 米游币\n` +
    `⏰ 开兑时间：${formatTimestamp(plan.exchangeTime)}\n`
  if (planData.targetType === 'role') replyMsg += `🎮 接收 UID：${planData.gameUid}\n`
  if (planData.targetType === 'account') replyMsg += '🎯 兑换目标：当前米游社账号\n'
  if (planData.addressText) {
    const shownAddress = addr
      ? formatAddressForDisplay(addr, privateChat)
      : formatAddressForDisplay(planData.addressText, privateChat)
    const contact = privateChat
      ? [addr?.connect_name, addr?.connect_mobile].filter(Boolean).join(' | ')
      : maskContact(addr?.connect_name, addr?.connect_mobile)
    replyMsg += `📍 收货地址：${shownAddress}${privateChat ? '' : '（已脱敏）'}\n`
    if (contact) replyMsg += `👤 收件人：${contact}\n`
  }
  replyMsg += scheduled
    ? '\n💡 将在开兑前自动开始抢兑'
    : '\n⚠️ 该商品已过开兑时间，不会自动抢兑'
  return replyMsg
}

export default { guessRegion, buildPlanData, buildPlanAddedMessage }
