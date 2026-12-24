/**
 * 服务端时间校准：
 * 米游社接口响应自带 HTTP Date（秒级精度），用它估算本地时钟偏差。
 * 不依赖额外服务；无 Date、解析失败或偏差超过 5 分钟时保持原偏移。
 */

const MAX_OFFSET_MS = 5 * 60 * 1000

let offset = 0
let lastServerMs = 0
let lastUpdatedAt = 0

export function observeServerDate (headerValue, startedAt = Date.now(), endedAt = Date.now()) {
  const serverMs = Date.parse(String(headerValue || ''))
  if (!Number.isFinite(serverMs)) return offset
  const sample = serverMs - (Number(startedAt) + Number(endedAt)) / 2
  if (!Number.isFinite(sample) || Math.abs(sample) > MAX_OFFSET_MS) return offset
  offset = sample
  lastServerMs = serverMs
  lastUpdatedAt = Date.now()
  return offset
}

export function now () {
  return Date.now() + offset
}

export function getOffset () {
  return offset
}

export function getSnapshot () {
  return { offset, lastServerMs, lastUpdatedAt }
}

export function reset () {
  offset = 0
  lastServerMs = 0
  lastUpdatedAt = 0
}

export default { observeServerDate, now, getOffset, getSnapshot, reset }
