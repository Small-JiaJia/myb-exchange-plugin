import path from 'node:path'
import { pathToFileURL } from 'node:url'

function getBots () {
  if (!globalThis.Bot) return []
  const out = []
  const seen = new Set()
  for (const id of globalThis.Bot.adapter || []) {
    const key = String(id)
    const bot = globalThis.Bot[key]
    if (bot && !seen.has(key)) {
      seen.add(key)
      out.push({ id: key, bot })
    }
  }
  for (const [key, bot] of Object.entries(globalThis.Bot)) {
    if (!bot || typeof bot !== 'object' || seen.has(String(key))) continue
    if (bot.pickFriend || bot.pickGroup) {
      seen.add(String(key))
      out.push({ id: String(key), bot })
    }
  }
  return out
}

function pickBot (route) {
  const bots = getBots()
  if (route?.botId) {
    const hit = bots.find(b => b.id === String(route.botId))
    if (hit) return hit
  }
  return bots.find(b => b.bot.adapter === 'QQBot') || bots[0] || null
}

async function checkGroupProactive (bot, targetId, route) {
  if (route?.allowProactive === false) return { ok: false, reason: '该群未开启机器人主动推送' }
  if (typeof bot.getGroupBotState !== 'function') return { ok: true }
  try {
    const state = await bot.getGroupBotState(targetId, { required: false })
    if (state && state.allow_proactive_msg === false) {
      return { ok: false, reason: '该群未开启机器人主动推送' }
    }
  } catch {
    // 可选接口失败不阻塞发送，由发送结果决定是否降级
  }
  return { ok: true }
}

async function sendToRoute (route, msg) {
  if (!route || !route.targetId) return { ok: false, reason: '缺少通知路由' }
  const picked = pickBot(route)
  if (!picked) return { ok: false, reason: '没有可用的机器人实例' }
  const { bot } = picked
  const targetId = String(route.targetId)

  try {
    if (route.kind === 'group') {
      const allowed = await checkGroupProactive(bot, targetId, route)
      if (!allowed.ok) return allowed
      if (typeof bot.pickGroup !== 'function') return { ok: false, reason: '当前适配器不支持群消息' }
      await bot.pickGroup(targetId).sendMsg(msg)
      return { ok: true }
    }

    if (route.allowProactive === false) return { ok: false, reason: '该用户未允许机器人主动私聊' }
    if (typeof bot.pickFriend !== 'function' && typeof bot.pickUser !== 'function') {
      return { ok: false, reason: '当前适配器不支持私聊消息' }
    }
    const user = typeof bot.pickFriend === 'function' ? bot.pickFriend(targetId) : bot.pickUser(targetId)
    await user.sendMsg(msg)
    return { ok: true }
  } catch (e) {
    return { ok: false, reason: e?.message || String(e) }
  }
}

async function notifyPlan (plan, msg) {
  const label = plan?.goodsName || plan?.id || '计划'
  const fail = (reason) => {
    const text = String(reason || '未知原因')
    logger.error(`[兑换插件]通知发送失败（${label}）：${text}`)
    return { ok: false, reason: text }
  }
  let route = plan?.route
  if (!route) {
    // 旧计划没有 route：只在能按字符串 ID 找到好友时尝试，不做 Number 转换
    const legacyId = String(plan?.identity?.userId || plan?.userId || '')
    if (!legacyId || legacyId === 'stdin') return fail('旧计划缺少通知路由')
    let lastError = ''
    for (const { bot } of getBots()) {
      if (typeof bot.pickFriend !== 'function') continue
      try {
        await bot.pickFriend(legacyId).sendMsg(msg)
        return { ok: true }
      } catch (e) {
        lastError = e?.message || String(e)
      }
    }
    return fail(`旧计划缺少通知路由，无法主动推送${lastError ? `（${lastError}）` : ''}`)
  }
  const res = await sendToRoute(route, msg)
  if (!res.ok) return fail(res.reason)
  return res
}

async function loadMasterIds () {
  try {
    const mod = await import(pathToFileURL(path.resolve(process.cwd(), 'lib/config/config.js')).href)
    const cfg = mod.default || mod
    const ids = []
    const add = (v) => {
      const s = String(v ?? '').trim()
      if (s && s !== 'stdin' && !ids.includes(s)) ids.push(s)
    }
    for (const v of cfg.masterQQ || []) add(v)
    for (const v of cfg.master || []) {
      const s = String(v ?? '')
      const idx = s.indexOf(':')
      add(idx >= 0 ? s.slice(idx + 1) : s)
    }
    return ids
  } catch (e) {
    logger.warn(`[兑换插件]读取 master 配置失败: ${e.message}`)
    return []
  }
}

async function notifyMasters (msg) {
  const ids = await loadMasterIds()
  if (!ids.length) return []
  const results = []
  const bots = getBots()
  for (const id of ids) {
    let sent = false
    for (const { bot } of bots) {
      try {
        if (typeof bot.pickFriend === 'function' && bot.adapter === 'QQBot') {
          await bot.pickFriend(id).sendMsg(msg)
          sent = true
          break
        }
        if (typeof bot.pickUser === 'function') {
          await bot.pickUser(id).sendMsg(msg)
          sent = true
          break
        }
      } catch {}
    }
    results.push({ id, ok: sent })
  }
  return results
}

async function reply (e, msg, quote = false) {
  if (!e?.reply) return { ok: false, reason: '当前事件不支持 reply' }
  try {
    await e.reply(msg, quote)
    return { ok: true }
  } catch (err) {
    logger.warn(`[兑换插件]回复失败: ${err?.message || err}`)
    return { ok: false, reason: err?.message || String(err) }
  }
}

export default { reply, sendToRoute, notifyPlan, notifyMasters, loadMasterIds }
