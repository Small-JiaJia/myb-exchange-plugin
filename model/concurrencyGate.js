/**
 * 同账号并发闸门：按 gateKey 限制同时进行中的请求数。
 * 释放时优先把名额交给排队中的等待者；队列为空才减少 active。
 */

const gates = new Map()

export async function acquireSlot (gateKey, max, signal) {
  if (signal?.aborted) return false
  let gate = gates.get(gateKey)
  if (!gate) {
    gate = { active: 0, queue: [] }
    gates.set(gateKey, gate)
  }
  if (gate.active < max) {
    gate.active++
    return true
  }
  return new Promise(resolve => {
    const grant = () => {
      signal?.removeEventListener('abort', cancel)
      resolve(true)
    }
    const cancel = () => {
      const index = gate.queue.indexOf(grant)
      if (index >= 0) gate.queue.splice(index, 1)
      resolve(false)
    }
    gate.queue.push(grant)
    signal?.addEventListener('abort', cancel, { once: true })
  })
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
