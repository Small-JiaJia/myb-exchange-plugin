import Cfg from './model/Cfg.js'

/**
 * 锅巴面板适配：只读写本插件 config/config.yaml。
 * 米游社凭据由 xiaoyao-cvs-plugin 管理，不在本面板配置。
 */

const toBool = (v) => {
  if (v === true || v === 1 || v === '1' || String(v).toLowerCase() === 'true') return true
  if (v === false || v === 0 || v === '0' || String(v).toLowerCase() === 'false') return false
  return undefined
}

const GAME_OPTIONS = [
  { label: '原神', value: 'hk4e' },
  { label: '星铁', value: 'hkrpg' },
  { label: '崩坏3', value: 'bh3' },
  { label: '绝区零', value: 'nap' },
  { label: '崩坏2', value: 'bh2' },
  { label: '未定事件簿', value: 'nxx' },
  { label: '米游社', value: 'bbs' }
]

const FIELDS = [
  { field: 'plugin.priority', type: 'int', min: 0, max: 1000, default: 100 },
  {
    field: 'plugin.logLevel',
    type: 'select',
    options: ['debug', 'info', 'warn', 'error'],
    default: 'info'
  },
  { field: 'exchange.threadCount', type: 'int', min: 1, max: 10, default: 3 },
  { field: 'exchange.accountConcurrency', type: 'int', min: 1, max: 10, default: 1 },
  { field: 'exchange.retryCount', type: 'int', min: 0, max: 20, default: 2 },
  { field: 'exchange.retryInterval', type: 'int', min: 50, max: 10000, default: 200 },
  { field: 'exchange.timeout', type: 'number', min: 1, max: 120, default: 15 },
  { field: 'exchange.prewarmBeforeMs', type: 'int', min: 0, max: 600000, default: 90000 },
  { field: 'exchange.preExchangeTime', type: 'int', min: 0, max: 60000, default: 2000 },
  { field: 'exchange.sleepTime', type: 'int', min: 0, max: 5000, default: 100 },
  { field: 'exchange.exchangeWindowMs', type: 'int', min: 1000, max: 60000, default: 5000 },
  { field: 'exchange.boundaryGraceMs', type: 'int', min: 0, max: 10000, default: 3000 },
  { field: 'exchange.expireAfterMin', type: 'int', min: 1, max: 1440, default: 5 },
  { field: 'exchange.commandTimeoutMs', type: 'int', min: 1000, max: 600000, default: 60000 },
  { field: 'healthCheck.enable', type: 'bool', default: true },
  { field: 'healthCheck.intervalDays', type: 'int', min: 1, max: 30, default: 3 },
  { field: 'healthCheck.hour', type: 'int', min: 0, max: 23, default: 4 },
  { field: 'healthCheck.game', type: 'select', options: GAME_OPTIONS.map(o => o.value), default: 'hk4e' },
  { field: 'healthCheck.notifyOnRecover', type: 'bool', default: true }
]

function fieldDefsByKey () {
  return new Map(FIELDS.map(def => [def.field, def]))
}

function normalizeValue (def, value, label) {
  if (def.type === 'bool') {
    const bool = toBool(value)
    if (bool === undefined) throw new Error(`${label} 必须为开启或关闭`)
    return bool
  }
  if (def.type === 'select') {
    const text = String(value)
    if (!def.options.includes(text)) throw new Error(`${label} 不在可选范围内`)
    return text
  }
  const num = Number(value)
  if (!Number.isFinite(num)) throw new Error(`${label} 必须是数字`)
  if (def.type === 'int' && !Number.isInteger(num)) throw new Error(`${label} 必须是整数`)
  if (num < def.min || num > def.max) {
    throw new Error(`${label} 需在 ${def.min} ~ ${def.max} 之间`)
  }
  return num
}

export function supportGuoba () {
  return {
    pluginInfo: {
      name: 'myb-exchange-plugin',
      title: '米游币自动兑换',
      author: '@Small-JiaJia',
      authorLink: 'https://github.com/Small-JiaJia',
      link: 'https://github.com/Small-JiaJia/myb-exchange-plugin',
      isV3: true,
      isV2: false,
      description: '米游币商品兑换计划、到点抢兑、余额查询与地址管理（米游社凭据由 xiaoyao 管理）',
      icon: 'mdi:gift-open-outline',
      iconColor: '#f5a623'
    },
    configInfo: {
      schemas: [
        { component: 'Divider', label: '基础（修改优先级/日志等级后需重启）' },
        {
          field: 'plugin.priority',
          label: '指令优先级',
          bottomHelpMessage: '数字越小越先匹配，默认 100；改完需重启',
          component: 'InputNumber',
          componentProps: { min: 0, max: 1000, step: 1 }
        },
        {
          field: 'plugin.logLevel',
          label: '日志等级',
          bottomHelpMessage: 'debug / info / warn / error；改完需重启',
          component: 'Select',
          componentProps: {
            options: [
              { label: 'debug', value: 'debug' },
              { label: 'info', value: 'info' },
              { label: 'warn', value: 'warn' },
              { label: 'error', value: 'error' }
            ]
          }
        },
        { component: 'Divider', label: '兑换与抢兑（修改后一般即时生效）' },
        {
          field: 'exchange.threadCount',
          label: '兑换线程数',
          bottomHelpMessage: '启动的兑换线程数量，默认 3；同账号真正并发还受“同账号并发上限”限制',
          component: 'InputNumber',
          componentProps: { min: 1, max: 10, step: 1 }
        },
        {
          field: 'exchange.accountConcurrency',
          label: '同账号并发上限',
          bottomHelpMessage: '同一米游社账号同时发出的请求数，默认 1；超过线程数时按线程数上限执行',
          component: 'InputNumber',
          componentProps: { min: 1, max: 10, step: 1 }
        },
        {
          field: 'exchange.retryCount',
          label: '重试次数',
          bottomHelpMessage: '在开售窗口内额外尝试的次数，默认 2',
          component: 'InputNumber',
          componentProps: { min: 0, max: 20, step: 1 }
        },
        {
          field: 'exchange.retryInterval',
          label: '重试间隔（毫秒）',
          bottomHelpMessage: '失败后的基础等待时间，默认 200ms',
          component: 'InputNumber',
          componentProps: { min: 50, max: 10000, step: 50 }
        },
        {
          field: 'exchange.timeout',
          label: '单次请求超时（秒）',
          bottomHelpMessage: '单个 HTTP 请求的超时时间，默认 15 秒',
          component: 'InputNumber',
          componentProps: { min: 1, max: 120, step: 1 }
        },
        {
          field: 'exchange.prewarmBeforeMs',
          label: '开售前预热提前量（毫秒）',
          bottomHelpMessage: '开售前多久预热待执行计划的账号/设备；默认 90000ms（90 秒），0 为关闭',
          component: 'InputNumber',
          componentProps: { min: 0, max: 600000, step: 1000 }
        },
        {
          field: 'exchange.preExchangeTime',
          label: '提前进入执行（毫秒）',
          bottomHelpMessage: '默认提前 2000ms 做凭据/预热/地址准备',
          component: 'InputNumber',
          componentProps: { min: 0, max: 60000, step: 100 }
        },
        {
          field: 'exchange.sleepTime',
          label: '线程启动间隔（毫秒）',
          bottomHelpMessage: '默认 100ms，错开并发线程',
          component: 'InputNumber',
          componentProps: { min: 0, max: 5000, step: 50 }
        },
        {
          field: 'exchange.exchangeWindowMs',
          label: '开售窗口持续时间（毫秒）',
          bottomHelpMessage: '开售后的持续尝试窗口，默认 5000ms；不会被指令超时影响',
          component: 'InputNumber',
          componentProps: { min: 1000, max: 60000, step: 500 }
        },
        {
          field: 'exchange.boundaryGraceMs',
          label: '开售边界容错（毫秒）',
          bottomHelpMessage: '开售后该时间内收到 -2102/-2001/2026 暂不判定失败，继续按原节奏尝试；默认 3000ms',
          component: 'InputNumber',
          componentProps: { min: 0, max: 10000, step: 500 }
        },
        {
          field: 'exchange.expireAfterMin',
          label: '过期计划清理（分钟）',
          bottomHelpMessage: '计划开售时间过后超过该分钟数自动清理，默认 5 分钟',
          component: 'InputNumber',
          componentProps: { min: 1, max: 1440, step: 1 }
        },
        {
          field: 'exchange.commandTimeoutMs',
          label: '兑换指令超时（毫秒）',
          bottomHelpMessage: '仅限制 #米游币兑换 指令处理时间，默认 60000ms；不影响开售窗口持续尝试',
          component: 'InputNumber',
          componentProps: { min: 1000, max: 600000, step: 1000 }
        },
        { component: 'Divider', label: '接口健康检查（修改周期/时间后需重启）' },
        {
          field: 'healthCheck.enable',
          label: '启用健康检查',
          bottomHelpMessage: '定时检查商品列表与米游币查询接口',
          component: 'Switch'
        },
        {
          field: 'healthCheck.intervalDays',
          label: '检查间隔（天）',
          bottomHelpMessage: '默认 3 天',
          component: 'InputNumber',
          componentProps: { min: 1, max: 30, step: 1 }
        },
        {
          field: 'healthCheck.hour',
          label: '检查时间（小时）',
          bottomHelpMessage: '0-23，默认 4 点',
          component: 'InputNumber',
          componentProps: { min: 0, max: 23, step: 1 }
        },
        {
          field: 'healthCheck.game',
          label: '健康检查商品类别',
          bottomHelpMessage: '默认原神（hk4e）',
          component: 'Select',
          componentProps: { options: GAME_OPTIONS }
        },
        {
          field: 'healthCheck.notifyOnRecover',
          label: '恢复时通知',
          bottomHelpMessage: '异常恢复后给主人发送通知',
          component: 'Switch'
        },
        { component: 'Divider', label: '说明：米游社凭据由 xiaoyao-cvs-plugin 管理；本面板只写本插件 config.yaml' }
      ],
      getConfigData () {
        Cfg.init()
        const data = {}
        for (const def of FIELDS) {
          data[def.field] = Cfg.get(def.field, def.default)
        }
        return data
      },
      setConfigData (data = {}, { Result } = {}) {
        const resultApi = Result || {
          ok: (payload, message) => ({ status: 'ok', payload, message }),
          error: (message) => ({ status: 'error', message })
        }
        try {
          Cfg.init()
          const defs = fieldDefsByKey()
          const fields = {}
          const labels = Object.fromEntries(FIELDS.map(def => [def.field, def.label || def.field]))
          for (const [key, value] of Object.entries(data)) {
            const def = defs.get(key)
            if (!def) continue
            fields[key] = normalizeValue(def, value, labels[key] || key)
          }
          Cfg.setMany(fields)
          return resultApi.ok({}, '保存成功~')
        } catch (e) {
          return resultApi.error(`保存失败：${e.message}`)
        }
      }
    }
  }
}

export default { supportGuoba }
