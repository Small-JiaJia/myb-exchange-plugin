/**
 * 同账号并发闸门：按 gateKey 限制同时进行中的请求数。
 * 释放时优先把名额交给排队中的等待者；队列为空才减少 active。
 */

const gates = new Map()

export async function acquireSlot (gateKey, max) {
  let gate = gates.get(gateKey)
  if (!gate) {
    gate = { active: 0, queue: [] }
    gates.set(gateKey, gate)
  }
  if (gate.active < max) {
    gate.active++
    return
  }
  await new Promise(resolve => gate.queue.push(resolve))
}

export function releaseSlot (gateKey) {
  const gate = gates.get(gateKey)
  if (!gate) return
  const next = gate.queue.shift()
  if (next) next()
  else {
    gate.active--
    if (gate.active <= 0) gates.delete(gateKey)
  }
}

/** 仅供测试清理状态，生产代码不调用 */
export function resetGates () {
  gates.clear()
}

export default { acquireSlot, releaseSlot, resetGates }
