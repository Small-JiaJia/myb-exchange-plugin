/** 判断当前事件是否私聊；群聊一律不展示收货地址等敏感信息 */
export function isPrivateEvent (e) {
  if (!e) return false
  if (e.isPrivate === true) return true
  if (e.message_type === 'private') return true
  return !(e.group_id || e.group_openid || e.message_type === 'group')
}

export function hiddenAddressText () {
  return '已脱敏'
}

/** 无结构化省市区时的兜底脱敏：只保留极短尾号 */
export function maskAddress (text) {
  const s = String(text || '').trim()
  if (!s) return ''
  if (s.length <= 4) return '******'
  return `******${s.slice(-2)}`
}

function addrPart (value) {
  return String(value || '').trim()
}

/** 结构化省市区：省市同名（直辖市）只保留一次，避免“上海省上海市”这种拼接 */
export function formatRegion (addr) {
  const province = addrPart(addr?.province_name || addr?.province)
  const city = addrPart(addr?.city_name || addr?.city)
  const county = addrPart(addr?.county_name || addr?.county)
  const parts = []
  if (province) parts.push(province)
  if (city && city !== province) parts.push(city)
  if (county) parts.push(county)
  return parts.join('')
}

export function formatFullAddress (addr) {
  if (typeof addr === 'string') return addr.trim()
  const region = formatRegion(addr)
  const detail = addrPart(addr?.addr_ext || addr?.connect_addr || addr?.addressText)
  if (!region) return detail
  if (!detail) return region
  return detail.startsWith(region) ? detail : `${region}${detail}`
}

/**
 * 参考快递隐私面单：群聊只显示省/市/区县，详细地址（街道/小区/单元/户室）全部隐藏；
 * 私聊显示完整地址。
 */
export function formatAddressForDisplay (addr, isPrivate) {
  if (typeof addr === 'string') {
    const text = addr.trim()
    return isPrivate ? text : maskAddress(text)
  }
  if (isPrivate) return formatFullAddress(addr)
  const region = formatRegion(addr)
  return region ? `${region}****（详细地址已隐藏）` : '******（详细地址已隐藏）'
}

/** 兼容旧调用：仅按是否私聊选择完整/脱敏 */
export function addressForDisplay (text, isPrivate) {
  return isPrivate ? String(text || '') : maskAddress(text)
}

/** 收件人姓名：保留首字，其余打码（张* / 张**） */
export function maskName (name) {
  const s = String(name || '').trim()
  if (!s) return ''
  if (s.length <= 1) return '*'
  return `${s.slice(0, 1)}${'*'.repeat(Math.min(s.length - 1, 4))}`
}

/** 手机号：参考丰密面单，只显示后 4 位（隐藏 7 位，满足隐藏 6 位以上） */
export function maskMobile (mobile) {
  const digits = String(mobile || '').replace(/\D/g, '')
  if (!digits) return ''
  if (digits.length <= 4) return '****'
  return `****${digits.slice(-4)}`
}

/** 群聊联系人信息：姓名 + 手机号分别脱敏 */
export function maskContact (name, mobile) {
  const n = maskName(name)
  const m = maskMobile(mobile)
  if (n && m) return `${n} | ${m}`
  return n || m
}

export default {
  isPrivateEvent,
  hiddenAddressText,
  maskAddress,
  addressForDisplay,
  formatRegion,
  formatFullAddress,
  formatAddressForDisplay,
  maskName,
  maskMobile,
  maskContact
}
