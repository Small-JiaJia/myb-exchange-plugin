import crypto from 'node:crypto'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

let deviceStore = null
let providerGetDeviceFp = null
let loadPromise = null

function fallbackDeviceFp (deviceId) {
  const seed = String(deviceId || 'mhy-device')
  return crypto.createHash('sha256').update(`mhy-device-fp:${seed}`).digest('hex').slice(0, 13)
}

async function loadDeps () {
  if (loadPromise) return loadPromise
  loadPromise = (async () => {
    try {
      const mod = await import(pathToFileURL(path.resolve(process.cwd(), 'plugins/xiaoyao-cvs-plugin/model/mys/device.js')).href)
      const DeviceStore = mod.default
      deviceStore = new DeviceStore(path.resolve(process.cwd(), 'plugins/xiaoyao-cvs-plugin/data/device'))
    } catch (e) {
      logger.warn(`[兑换插件]加载 xiaoyao 设备模块失败: ${e.message}`)
    }
    try {
      const mod = await import(pathToFileURL(path.resolve(process.cwd(), 'plugins/Eevee-plugin/model/plugin-api.js')).href)
      if (typeof mod.getDeviceFp === 'function') providerGetDeviceFp = mod.getDeviceFp
    } catch {
      // 验证码服务未安装或版本较旧时允许回落到同算法派生
    }
  })()
  return loadPromise
}

/**
 * 取某个米游社账号（ltuid）的设备信息。
 * 设备归属 xiaoyao 的 DeviceStore；fp 与验证码服务使用同一派生规则。
 */
export async function getAccountDevice (ltuid) {
  await loadDeps()
  let info = null
  if (deviceStore) {
    try {
      info = deviceStore.get(String(ltuid || ''))
    } catch (e) {
      logger.warn(`[兑换插件]读取 xiaoyao 设备失败: ${e.message}`)
    }
  }
  if (!info) {
    const key = /^\d{3,}$/.test(String(ltuid || '')) ? String(ltuid) : '_global'
    const digest = (s) => crypto.createHash('sha256').update(s).digest('hex')
    info = {
      device_id: digest(`mhy-device-id:${key}`).toUpperCase().slice(0, 32),
      device_name: 'mihoyo',
      device_model: 'Mi 10',
      device_brand: 'Xiaomi',
      sys_version: '13'
    }
  }
  const fp = info.device_fp || (providerGetDeviceFp ? providerGetDeviceFp(info.device_id) : fallbackDeviceFp(info.device_id))
  return {
    device_id: String(info.device_id || ''),
    device_name: String(info.device_name || ''),
    device_model: String(info.device_model || ''),
    device_brand: String(info.device_brand || ''),
    sys_version: String(info.sys_version || ''),
    device_fp: String(fp || '')
  }
}

export default { getAccountDevice }
