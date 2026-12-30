/** 时间戳格式化：统一本地时区展示，避免各命令层各写一份 pad。 */

function pad (n) {
  return String(n).padStart(2, '0')
}

export function formatTimestamp (timestamp) {
  if (!timestamp) return '未知'
  const d = new Date(Number(timestamp) * 1000)
  if (Number.isNaN(d.getTime())) return '未知'
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

export function formatTimestampShort (timestamp) {
  if (!timestamp) return '未知'
  const d = new Date(Number(timestamp) * 1000)
  if (Number.isNaN(d.getTime())) return '未知'
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export default { formatTimestamp, formatTimestampShort }
