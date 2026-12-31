/**
 * 收货地址缓存唯一 owner：Redis 为热缓存，data/address_<userId>.json 为持久兜底。
 * 命令层与调度层都只通过这里读写，不再各自拼 key / 文件路径。
 */
import Cfg from './Cfg.js'

const CACHE_PREFIX = 'myb_exchange_address:'
const CACHE_TTL_SECONDS = 30 * 24 * 3600

export function addressCacheKey (userId) {
  return `${CACHE_PREFIX}${userId}`
}

export function normalizeAddress (raw) {
  if (!raw || typeof raw !== 'object') return null
  const id = String(raw.id ?? '').trim()
  if (!id) return null
  return {
    id,
    addr_ext: raw.addr_ext || raw.connect_addr || '',
    province_name: raw.province_name || '',
    city_name: raw.city_name || '',
    county_name: raw.county_name || '',
    connect_name: raw.connect_name || '',
    connect_mobile: raw.connect_mobile || ''
  }
}

export async function getAddress (userId) {
  const key = addressCacheKey(userId)
  try {
    const cached = await redis.get(key)
    if (cached) {
      const parsed = JSON.parse(cached)
      if (parsed?.id) return parsed
    }
  } catch {}
  try {
    const data = Cfg.getData(`address_${userId}.json`)
    if (data?.id) {
      try { await redis.set(key, JSON.stringify(data), { EX: CACHE_TTL_SECONDS }) } catch {}
      return data
    }
  } catch {}
  return null
}

export async function saveAddress (userId, raw) {
  const addr = normalizeAddress(raw)
  if (!addr) throw new Error('收货地址无效')
  const key = addressCacheKey(userId)
  Cfg.setData(`address_${userId}.json`, addr)
  try {
    await redis.set(key, JSON.stringify(addr), { EX: CACHE_TTL_SECONDS })
  } catch {
    try { await redis.del(key) } catch {}
    logger.warn('[兑换插件]地址已保存到文件，热缓存更新失败')
  }
  return addr
}

export default { addressCacheKey, normalizeAddress, getAddress, saveAddress }
