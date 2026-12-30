import Cfg from '../model/Cfg.js'
import MysApi from '../model/mys/mysApi.js'
import Account from '../model/account.js'
import { GAME_MAP } from '../model/gameMap.js'
import { resolveIdentity } from '../model/identity.js'
import { fetchAllGoods, selectDisplayGoods, buildGoodsRenderList, buildGoodsTextList } from '../model/goodsCatalog.js'

export class Goods extends plugin {
  constructor () {
    super({
      name: '米游币兑换:商品',
      dsc: '米游社商品列表查询',
      event: 'message',
      priority: Cfg.get('plugin.priority', 100),
      rule: [
        { reg: '^#米游币商品(.+)?$', fnc: 'goodsCmd', permission: 'all' }
      ]
    })
  }

  get _userId () {
    return this._identity.userId
  }

  get _identity () {
    return this.e?.user_id ? resolveIdentity(this.e) : resolveIdentity(null, Account.getDefaultUserId())
  }

  async goodsCmd () {
    const e = this.e
    const msg = e.msg.replace(/^#?米游币商品\s*/, '').trim()

    if (!msg) {
      await this.reply('请输入商品类别：\n原神、崩坏3、星铁、未定、绝区零、米游社、崩坏2\n\n例如：#米游币商品 原神')
      return false
    }

    const gameKey = GAME_MAP[msg] || msg
    const account = await Account.get(this._identity)
    if (!account?.cookie) {
      await this.reply('❌ 未找到 Cookie，请先使用 #扫码绑定 绑定账号')
      return false
    }

    await this.reply('⏳ 正在获取商品列表...')

    const mysApi = new MysApi(account.cookie, account.deviceId, account.deviceFp, account.deviceInfo)
    const allGoods = await fetchAllGoods(mysApi, gameKey)

    if (!allGoods.length) {
      await this.reply(`暂无 ${msg} 类别的可兑换商品`)
      return false
    }

    const displayGoods = selectDisplayGoods(allGoods)
    // 预处理时间字段，避免在模板中调用方法
    const renderGoods = buildGoodsRenderList(displayGoods)

    if (!e.runtime) {
      await this.reply(buildGoodsTextList(msg, renderGoods), true)
      return false
    }

    try {
      await e.runtime.render('myb-exchange-plugin', 'goods/index', {
        catName: msg,
        goods: renderGoods,
        saveId: 'index'
      })
    } catch (err) {
      logger.error(`[兑换插件]商品图片渲染失败: ${err.message}`)
      await this.reply(buildGoodsTextList(msg, renderGoods), true)
      return false
    }
    // 图片之后附带文字版，方便直接复制商品 ID
    await this.reply(buildGoodsTextList(msg, renderGoods), true)
    return false
  }
}
