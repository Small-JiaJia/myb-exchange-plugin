import Cfg from '../model/Cfg.js'
import ExchangePlanManager from '../model/exchangePlan.js'
import MysApi from '../model/mys/mysApi.js'
import Scheduler from '../model/scheduler.js'
import Account from '../model/account.js'
import { GAME_MAP, mapGameBizToKey, gameLabel } from '../model/gameMap.js'
import { resolveIdentity, contextKey } from '../model/identity.js'
import { validateGoodForPlan, resolveExchangeTime } from '../model/goodsTime.js'
import { resolveShopTarget } from '../model/shopTarget.js'
import { isPrivateEvent, maskContact, formatAddressForDisplay, formatFullAddress } from '../model/privacy.js'

// TRSSYz 的 setContext/getContext/finish 不生效，用内存 Map 替代
const pendingExchangeConfirmMap = new Map() // adapter:botId:userId -> context

export class Exchange extends plugin {
  constructor () {
    super({
      name: '米游币兑换:计划',
      dsc: '米游社商品兑换计划管理',
      event: 'message',
      priority: Cfg.get('plugin.priority', 100),
      rule: [
        { reg: '^#米游币兑换(.+)?$', fnc: 'exchangeCmd', permission: 'all' },
        { reg: '^#兑换计划删除(.+)?$', fnc: 'removePlanByIndex', permission: 'all' },
        { reg: '^#兑换计划$', fnc: 'listPlans', permission: 'all' },
        // 兜底规则：处理多地址确认时的用户输入
        { reg: /.*/, fnc: 'handlePendingExchangeConfirm', permission: 'all' }
      ]
    })
  }

  get _userId () {
    return this._identity.userId
  }

  get _identity () {
    return this.e?.user_id ? resolveIdentity(this.e) : resolveIdentity(null, Account.getDefaultUserId())
  }

  get _ctxKey () {
    return contextKey(this._identity)
  }

  async _withCommandTimeout (task, label = '商品兑换', timeoutMs) {
    const ms = Math.max(500, Number(timeoutMs ?? Cfg.get('exchange.commandTimeoutMs', 60000)) || 60000)
    this._commandTimedOut = false
    this._commandDeadline = Date.now() + ms
    let timer
    let timedOut = false
    const timeoutPromise = new Promise(resolve => {
      timer = setTimeout(() => {
        timedOut = true
        this._commandTimedOut = true
        resolve({ __commandTimeout: true })
      }, ms)
      timer.unref?.()
    })
    try {
      const result = await Promise.race([
        Promise.resolve().then(task),
        timeoutPromise
      ])
      if (timedOut || result?.__commandTimeout) {
        await this.reply(`⏱️ ${label}处理超时（超过 ${Math.max(1, Math.round(ms / 1000))} 秒），本次操作已结束，请稍后重试`)
        return false
      }
      return result
    } finally {
      clearTimeout(timer)
      this._commandDeadline = 0
    }
  }

  _commandExpired () {
    return !!this._commandTimedOut || (!!this._commandDeadline && Date.now() >= this._commandDeadline)
  }

  async _reply (msg, quote = false) {
    if (this._commandTimedOut) return
    return this.reply(msg, quote)
  }

  async exchangeCmd () {
    return this._withCommandTimeout(() => this._exchangeCmdInner(), '商品兑换')
  }

  async _exchangeCmdInner () {
    const msg = this.e.msg.replace(/^#?米游币兑换\s*/, '').trim()
    if (!msg) return false

    if (msg === '列表' || msg === 'list') return this.listPlans()

    const quick = this._parseQuickAdd(msg)
    if (quick) return this._quickAdd(quick.gameKey, quick.index)

    // 直接按商品 ID 添加，避免列表序号变化导致加错商品
    if (/^\d+(?:\s+\d+)?$/.test(msg)) return this._addPlan(msg)

    return false
  }

  _parseQuickAdd (msg) {
    // 匹配：类别名 + 数字序号，例如 "原神1"、"星铁3"、"ys2"
    const catKeys = Object.keys(GAME_MAP).sort((a, b) => b.length - a.length)
    for (const cat of catKeys) {
      if (msg.startsWith(cat)) {
        const rest = msg.slice(cat.length)
        const m = /^(\d+)/.exec(rest)
        if (m) {
          return {
            gameKey: GAME_MAP[cat],
            gameLabel: cat,
            index: parseInt(m[1])
          }
        }
      }
    }
    return null
  }

  async _quickAdd (gameKey, index) {
    if (index < 1 || index > 99) {
      await this._reply('⚠️ 序号无效')
      return false
    }
    const userId = this._userId
    const account = await Account.get(this._identity)
    if (!account?.cookie) {
      await this._reply('❌ 未找到 Cookie，请先使用 #扫码绑定 绑定账号')
      return false
    }

    await this._reply('⏳ 正在获取商品列表...')
    if (this._commandExpired()) return false

    const mysApi = new MysApi(account.cookie, account.deviceId, account.deviceFp, account.deviceInfo)
    const allGoods = []
    let page = 1
    while (page <= 5) {
      const res = await mysApi.getGoodList(gameKey, page, 20)
      if (this._commandExpired()) return false
      if (res.retcode !== 0 || !res.data?.list) break
      const list = res.data.list
      if (!list.length) break
      allGoods.push(...list)
      const total = res.data.total
      if (total && allGoods.length >= total) break
      page++
    }

    if (!allGoods.length) {
      await this._reply('❌ 未找到商品列表')
      return false
    }

    const timeGoods = allGoods.filter(g => resolveExchangeTime(g) > 0)
    const displayGoods = (timeGoods.length ? timeGoods : allGoods.slice(0, 20)).slice(0, 20)

    if (index > displayGoods.length) {
      await this._reply(`❌ 序号超出范围，当前共 ${displayGoods.length} 个限时商品`)
      return false
    }

    const goodsId = displayGoods[index - 1].goods_id
    if (this._commandExpired()) return false
    return this._addPlan(String(goodsId))
  }

  async _addPlan (args) {
    // 支持：商品ID   或   商品ID UID
    const parts = args.split(/\s+/).filter(Boolean)
    const goodsId = parts[0]
    const specifiedUid = parts[1] || ''

    if (!/^\d+$/.test(goodsId)) {
      await this._reply('⚠️ 商品ID必须为数字')
      return false
    }

    const userId = this._userId
    const account = await Account.get(this._identity)
    if (!account?.cookie) {
      await this._reply('❌ 未找到 Cookie，请先使用 #扫码绑定 绑定账号')
      return false
    }

    await this._reply('⏳ 正在获取商品详情...')
    if (this._commandExpired()) return false

    try {
      const mysApi = new MysApi(account.cookie, account.deviceId, account.deviceFp, account.deviceInfo)
      const detailRes = await mysApi.getGoodDetail(goodsId)
      if (this._commandExpired()) return false

      if (detailRes.retcode !== 0 || !detailRes.data) {
        await this._reply(`❌ 获取商品详情失败：${detailRes.message || '未知错误'}`)
        return false
      }

      const good = detailRes.data
      const checked = validateGoodForPlan(good)
      if (!checked.ok) {
        await this._reply(`❌ ${checked.reason}`)
        return false
      }
      const exchangeTime = checked.exchangeTime
      const targetType = resolveShopTarget(good)
      if (targetType === 'unsupported') {
        await this._reply('❌ 该商品类型暂不支持兑换（仅支持实物商品、游戏角色商品和米游社账号商品）')
        return false
      }

      // 先确定使用哪个账号，再做重复/余额检查
      let useAccount = account
      let useUid = ''
      let addr = null

      if (targetType === 'role') {
        // 游戏角色商品：自动用当前游戏的主 UID；用户也可在指令中带 UID 指定
        const gameKey = mapGameBizToKey(good.game_biz || '')
        if (!gameKey) {
          await this._reply(`❌ 暂不支持该游戏商品（game_biz=${good.game_biz || '未知'}）`)
          return false
        }
        if (specifiedUid) {
          // 校验用户指定的 UID 是否在该用户绑定列表里
          const verifyAccount = await Account.getByUid(this._identity, specifiedUid, gameKey)
          if (!verifyAccount?.cookie) {
            await this._reply(`❌ 未找到 UID ${specifiedUid} 对应的账号 Cookie\n请确认该 UID 已通过 #绑定uid 绑定`)
            return false
          }
          useUid = String(specifiedUid)
          useAccount = verifyAccount
        } else {
          // 直接读取本体绑定的当前游戏主 UID
          const gameAccount = await Account.get(this._identity, gameKey || 'gs')
          if (!gameAccount?.cookie) {
            await this._reply(`❌ 未找到当前${gameLabel(gameKey)}账号\n请先使用 #绑定uid 切换账号，或在指令中带上 UID`)
            return false
          }
          if (!gameAccount.uid) {
            await this._reply('❌ 未找到当前选中 UID\n请先使用 #绑定uid 切换账号')
            return false
          }
          useUid = String(gameAccount.uid)
          useAccount = gameAccount
        }
      } else if (targetType === 'account') {
        // 米游社账号商品：使用当前米游社账号，不需要游戏 UID
        if (specifiedUid) {
          await this._reply('❌ 米游社账号商品无需指定游戏 UID')
          return false
        }
        if (!/^\d+$/.test(String(useAccount.ltuid || ''))) {
          await this._reply('❌ 未找到有效的米游社账号信息，请先使用 #扫码绑定 绑定账号')
          return false
        }
      } else if (targetType === 'address') {
        // 实物商品：必须有收货地址
        if (specifiedUid) {
          await this._reply('❌ 实物商品无需指定游戏 UID')
          return false
        }
        const mysApi2 = new MysApi(account.cookie, account.deviceId, account.deviceFp, account.deviceInfo)
        const addrRes = await mysApi2.getAddress(Math.round(Date.now()))
        if (this._commandExpired()) return false
        if (addrRes.retcode !== 0) {
          logger.warn(`[兑换插件]获取收货地址失败，尝试使用本地缓存: retcode=${addrRes.retcode}, msg=${addrRes.message}`)
        }
        const addrList = addrRes.retcode === 0 ? (addrRes.data?.list || []) : []
        if (addrList.length) {
          if (addrList.length === 1) {
            // 只有一个地址，直接使用
            addr = {
              id: String(addrList[0].id),
              addr_ext: addrList[0].addr_ext || addrList[0].connect_addr || '',
              province_name: addrList[0].province_name || '',
              city_name: addrList[0].city_name || '',
              county_name: addrList[0].county_name || '',
              connect_name: addrList[0].connect_name || '',
              connect_mobile: addrList[0].connect_mobile || ''
            }
          } else {
            const cachedAddr = await this._getAddress()
            const privateChat = isPrivateEvent(this.e)
            // 群聊不展示完整地址与收件人/手机号；只展示脱敏信息并允许按序号选择
            let addrMsg = privateChat
              ? '📍 检测到多个收货地址，请确认使用哪个：\n\n'
              : '📍 检测到多个收货地址（群内仅显示脱敏信息），请发送序号选择：\n\n'
            addrList.forEach((a, i) => {
              const isCurrent = cachedAddr && String(a.id) === String(cachedAddr.id)
              const addrText = formatAddressForDisplay(a, privateChat)
              addrMsg += `${i + 1}. ${isCurrent ? '【当前】' : ''}${addrText}\n`
              const contact = privateChat
                ? [a.connect_name, a.connect_mobile].filter(Boolean).join(' | ')
                : maskContact(a.connect_name, a.connect_mobile)
              if (contact) addrMsg += `   收件人：${contact}\n`
              addrMsg += '\n'
            })
            addrMsg += '发送序号选择地址，或发送"取消"退出'
            await this._reply(addrMsg, true)
            // 用内存 Map 存储待确认上下文（TRSSYz 的 setContext 不生效）
            const key = this._ctxKey
            this._clearPendingExchangeConfirm(key)
            const timer = setTimeout(() => {
              pendingExchangeConfirmMap.delete(key)
            }, 10 * 60 * 1000)
            timer.unref?.()
            pendingExchangeConfirmMap.set(key, {
              addrList, goodsId, good, exchangeTime,
              useAccount, useUid, timer
            })
            return true
          }
        } else {
          // 官方地址列表为空或读取失败时，尝试本地缓存
          const cachedAddr = await this._getAddress()
          if (cachedAddr?.id) {
            addr = cachedAddr
          } else {
            await this._reply('❌ 未获取到收货地址，请先在米游社官方商城添加收货地址，或执行 #米游币地址 设置')
            return false
          }
        }
      }

      // 单地址或虚拟商品：直接进入公共创建流程
      if (this._commandExpired()) return false
      await this._finalizePlan({ goodsId, good, exchangeTime, useAccount, useUid, addr })
      return false
    } catch (e) {
      logger.error(`[兑换插件]添加兑换计划异常: ${e.message}`)
      await this._reply(`❌ 添加兑换计划时发生错误：${e.message}\n请检查账号状态或稍后再试`)
      return false
    }
  }

  _guessRegion (uid) {
    if (!uid) return ''
    uid = String(uid)
    const first = uid[0]
    if (first === '5') return 'cn_qd01'
    return 'cn_gf01'
  }

  /** 用户多地址时的确认回调（原 setContext 方式，现改为兜底规则触发） */
  async handlePendingExchangeConfirm () {
    const key = this._ctxKey
    if (!pendingExchangeConfirmMap.has(key)) return false

    const input = this.e.msg.trim()
    // 如果用户发送了其他命令，取消待处理并放行
    if (input.startsWith('#')) {
      this._clearPendingExchangeConfirm(key)
      return false
    }

    return this._confirmExchangeAddress(input)
  }

  _clearPendingExchangeConfirm (userId) {
    const pending = pendingExchangeConfirmMap.get(userId)
    if (pending) {
      clearTimeout(pending.timer)
      pendingExchangeConfirmMap.delete(userId)
    }
  }

  async _confirmExchangeAddress (input) {
    const key = this._ctxKey
    const ctx = pendingExchangeConfirmMap.get(key)
    if (!ctx) return false

    if (input === '取消') {
      this._clearPendingExchangeConfirm(key)
      await this._reply('❌ 已取消添加兑换计划')
      return false
    }

    const idx = parseInt(input) - 1
    const { addrList, goodsId, good, exchangeTime, useAccount, useUid } = ctx

    if (isNaN(idx) || idx < 0 || idx >= addrList.length) {
      await this._reply(`⚠️ 序号无效，请输入 1~${addrList.length} 或发送"取消"`)
      return true
    }

    const chosen = addrList[idx]
    const addr = {
      id: String(chosen.id),
      addr_ext: chosen.addr_ext || chosen.connect_addr || '',
      province_name: chosen.province_name || '',
      city_name: chosen.city_name || '',
      county_name: chosen.county_name || '',
      connect_name: chosen.connect_name || '',
      connect_mobile: chosen.connect_mobile || ''
    }

    // 同时更新地址缓存
    const addrKey = `myb_exchange_address:${this._userId}`
    await redis.set(addrKey, JSON.stringify(addr), { EX: 30 * 24 * 3600 })
    Cfg.setData(`address_${this._userId}.json`, addr)

    this._clearPendingExchangeConfirm(key)

    try {
      await this._finalizePlan({ goodsId, good, exchangeTime, useAccount, useUid, addr })
    } catch (e) {
      logger.error(`[兑换插件]确认地址后创建计划异常: ${e.message}`)
      await this._reply(`❌ 创建计划时发生错误：${e.message}`)
    }
    return false
  }

  /**
   * 完成计划创建的公共逻辑（重复检查、余额检查、写入、调度）
   * 供 _addPlan（单地址/虚拟）和 confirmExchangeAddress（多地址确认后）共用
   */
  async _finalizePlan ({ goodsId, good, exchangeTime, useAccount, useUid, addr }) {
    const userId = this._userId
    const identity = this._identity
    const targetType = resolveShopTarget(good)
    if (targetType === 'unsupported') {
      await this._reply('❌ 该商品类型暂不支持兑换')
      return
    }
    if (targetType === 'role' && !useUid) {
      await this._reply('❌ 角色商品缺少接收 UID，请重新添加计划')
      return
    }
    if (targetType === 'address' && !addr) {
      await this._reply('❌ 实物商品缺少收货地址，请先执行 #米游币地址 设置')
      return
    }

    if (ExchangePlanManager.hasPendingByGoodsId(identity, goodsId, useAccount.ltuid)) {
      await this._reply(
        `❌ 该账号已添加过该商品的兑换计划，不能重复添加\n\n` +
        `📦 商品：${good.goods_name || '未命名'}\n` +
        `💰 价格：${good.price} 米游币\n` +
        `⏰ 开兑时间：${this._formatTime(exchangeTime)}`
      )
      return
    }

    const balanceMysApi = new MysApi(useAccount.cookie, useAccount.deviceId, useAccount.deviceFp, useAccount.deviceInfo)
    const balanceRes = await balanceMysApi.getMybBalance()
    if (this._commandExpired()) return
    if (balanceRes.retcode === 0 && balanceRes.data) {
      const currentBalance = balanceRes.data.total_points ?? 0
      const pendingPlans = ExchangePlanManager.listPendingByLtuid(useAccount.ltuid)
      const occupied = pendingPlans.reduce((sum, p) => sum + (Number(p.price) || 0), 0)
      const available = currentBalance - occupied
      if (good.price > available) {
        await this._reply(
          `❌ 当前米游币数量不足以兑换该商品，添加失败\n\n` +
          `💰 当前余额：${currentBalance}\n` +
          `📌 已占用：${occupied}（${pendingPlans.length} 个待兑换计划）\n` +
          `✨ 可用：${available}\n` +
          `📦 商品需要：${good.price}`
        )
        return
      }
    } else {
      logger.warn(`[兑换插件]查询余额失败，跳过余额检查: retcode=${balanceRes.retcode}, msg=${balanceRes.message}`)
    }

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
      planData.region = this._guessRegion(useUid)
    }
    if (targetType === 'address') {
      planData.addressId = addr.id
      planData.addressText = formatFullAddress(addr)
      planData.addressProvince = addr.province_name || ''
      planData.addressCity = addr.city_name || ''
      planData.addressCounty = addr.county_name || ''
    }

    if (this._commandExpired()) return
    const plan = ExchangePlanManager.addPlan(identity, planData)
    const scheduled = Scheduler.schedulePlan(plan)

    let replyMsg =
      `🎉 兑换计划已添加！\n` +
      `📦 商品：${plan.goodsName}\n` +
      `💰 价格：${plan.price} 米游币\n` +
      `⏰ 开兑时间：${this._formatTime(plan.exchangeTime)}\n`
    if (planData.targetType === 'role') replyMsg += `🎮 接收 UID：${planData.gameUid}\n`
    if (planData.targetType === 'account') replyMsg += '🎯 兑换目标：当前米游社账号\n'
    if (planData.addressText) {
      const privateChat = isPrivateEvent(this.e)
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
    await this._reply(replyMsg, true)
  }

  async _getOrderedPlans (userId) {
    const privateChat = isPrivateEvent(this.e)
    const plans = ExchangePlanManager.listUserPlans(this._identity)
    if (!plans.length) {
      return { groups: [], flatList: [], total: 0, accountCount: 0 }
    }

    const accounts = await Account.listAccounts(this._identity)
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
      const groupPlans = groupsMap[ltuid]
      const groupPlansWithIndex = groupPlans.map(p => {
        globalIndex++
        return {
          ...p,
          globalIndex,
          timeText: this._formatTime(p.exchangeTime),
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

  async removePlanByIndex () {
    const msg = this.e.msg.replace(/^#?兑换计划删除\s*/, '').trim()
    const idx = parseInt(msg)
    if (isNaN(idx) || idx < 1) {
      await this._reply('⚠️ 请输入正确的序号\n例如：#兑换计划删除2')
      return false
    }
    const { flatList, total } = await this._getOrderedPlans(this._userId)
    if (!total) {
      await this._reply('📋 你还没有兑换计划')
      return false
    }
    if (idx > total) {
      await this._reply(`❌ 序号超出范围，当前共 ${total} 个兑换计划`)
      return false
    }
    const plan = flatList[idx - 1]
    Scheduler.cancelPlan(plan.id)
    ExchangePlanManager.removePlan(this._identity, plan.id)
    await this._reply(`🗑️ 已删除第 ${idx} 个兑换计划：${plan.goodsName}`)
    return false
  }

  async listPlans () {
    const { groups, total, accountCount } = await this._getOrderedPlans(this._userId)
    if (!total) {
      await this._reply('📋 你还没有兑换计划\n使用 #米游币商品 <类别> 查看商品，再用 #米游币兑换<类别><序号> 添加')
      return false
    }

    const e = this.e
    if (!e.runtime) {
      await this._reply(this._buildTextPlanList(groups, total, accountCount), true)
      return false
    }

    try {
      await e.runtime.render('myb-exchange-plugin', 'plans/index', {
        groups,
        total,
        accountCount,
        saveId: 'index'
      })
    } catch (err) {
      logger.error(`[兑换插件]计划图片渲染失败: ${err.message}`)
      await this._reply(this._buildTextPlanList(groups, total, accountCount), true)
    }
    return false
  }

  _buildTextPlanList (groups, total, accountCount) {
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

  async _getAddress () {
    const key = `myb_exchange_address:${this._userId}`
    const addrStr = await redis.get(key)
    if (addrStr) {
      try { return JSON.parse(addrStr) } catch { return null }
    }
    // Redis 为空时从文件兜底读取，并回写 Redis
    try {
      const data = Cfg.getData(`address_${this._userId}.json`)
      if (data?.id) {
        await redis.set(key, JSON.stringify(data), { EX: 30 * 24 * 3600 })
        return data
      }
    } catch {}
    return null
  }

  _formatTime (timestamp) {
    if (!timestamp) return '未知'
    const d = new Date(timestamp * 1000)
    const pad = n => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  }
}
