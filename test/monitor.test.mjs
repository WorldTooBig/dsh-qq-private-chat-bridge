import assert from 'node:assert/strict'
import test from 'node:test'

import { makeConfig } from '../src/config.js'
import { ConversationMonitor, initialState } from '../src/monitor.js'

const baseConfig = makeConfig({
  targetSessionId: 'session-11111111-1111-4111-8111-111111111111',
  peerName: '示例好友',
  idleIntervalMs: 15_000,
  activeIntervalMs: 2_000,
  activeWindowMs: 180_000,
  debounceMs: 4_000,
  maxBatchWaitMs: 30_000,
  resendBatchMs: 3_000
})
const incoming = text => ({ direction: 'in', text })
const outgoing = text => ({ direction: 'out', text })

function ids () {
  let n = 0
  return () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`
}

function newMonitor (config = baseConfig, state = initialState(config.peerName, undefined)) {
  const batches = []
  const states = []
  const monitor = new ConversationMonitor({
    config, state,
    newId: ids(),
    persist: snapshot => states.push(structuredClone(snapshot)),
    emit: batch => batches.push(batch)
  })
  return { monitor, batches, states }
}

test('first readable snapshot is a baseline: old history never wakes or enters the active window', () => {
  const { monitor, batches } = newMonitor()
  const old = [outgoing('旧消息'), outgoing('测试'), incoming('收到')]
  const result = monitor.observe(old, 0)
  assert.equal(result.baselined, true)
  assert.equal(monitor.phase(0), 'idle')
  assert.equal(monitor.interval(0), 15_000)
  assert.equal(monitor.advance(100_000).emitted, false)
  assert.equal(batches.length, 0)
  assert.equal(monitor.observe(old, 100_000).newIncoming, 0)
})

test('adaptive timestamp timeline: idle 15s, incoming switches to 2s, quiet debounce merges, expiry returns to 15s', () => {
  const { monitor, batches } = newMonitor()
  const log = []
  const original = [outgoing('旧消息'), incoming('收到')]
  const withOne = [...original, incoming('在吗')]
  const withTwo = [...withOne, incoming('怎么不理我')]
  let t = 0
  let nextPoll = 0
  let guard = 0
  while (t < 230_000 && guard++ < 1000) {
    t = nextPoll
    const snapshot = t < 30_000 ? original : t < 32_000 ? withOne : withTwo
    const observed = monitor.observe(snapshot, t)
    const advanced = monitor.advance(t)
    if (advanced.emitted) {
      // The test controller is the Host: acknowledge the valid outbox once.
      if (monitor.state.outbox?.batchId === advanced.batchId) {
        assert.equal(monitor.ack(advanced.batchId, t), true)
      }
    }
    const intervalMs = monitor.interval(t)
    log.push({ t, phase: monitor.phase(t), intervalMs, newIncoming: observed.newIncoming })
    nextPoll = t + intervalMs
  }
  assert.equal(batches.length, 1)
  assert.deepEqual(batches[0].messages, ['在吗', '怎么不理我'])
  assert.equal(batches[0].peerName, '示例好友')
  assert.deepEqual(log.slice(0, 3).map(entry => entry.t), [0, 15_000, 30_000])
  assert.deepEqual(log.slice(0, 2).map(entry => entry.phase), ['idle', 'idle'])
  assert.equal(log[2].phase, 'active')
  assert.equal(log[2].intervalMs, 2_000)
  const firstActive = log.findIndex(entry => entry.t === 30_000)
  const firstIdleAgain = log.findIndex(entry => entry.t > 30_000 && entry.phase === 'idle')
  assert.ok(firstIdleAgain > firstActive)
  assert.equal(log[firstIdleAgain].t, 30_000 + 2_000 + 180_000)
  for (const entry of log.slice(firstActive, firstIdleAgain)) assert.equal(entry.intervalMs, 2_000)
  for (const entry of log.slice(firstIdleAgain, firstIdleAgain + 2)) assert.equal(entry.intervalMs, 15_000)
  assert.deepEqual(log.slice(firstIdleAgain, firstIdleAgain + 2).map(entry => entry.t), [212_000, 227_000])
})

test('continuous messages debounce after the last one and cap the batch at maxBatchWaitMs', () => {
  const { monitor, batches } = newMonitor()
  monitor.observe([], 0)
  monitor.observe([incoming('一')], 1_000)
  assert.equal(monitor.state.building.dueAt, 5_000)
  monitor.observe([incoming('一'), incoming('二')], 4_000)
  assert.equal(monitor.state.building.dueAt, 8_000)
  monitor.observe([incoming('一'), incoming('二'), incoming('三')], 30_500)
  assert.equal(monitor.state.building.dueAt, 31_000) // firstSeenAt + maxBatchWaitMs, not now + debounce
  assert.equal(monitor.advance(30_999).emitted, false)
  const advanced = monitor.advance(31_000)
  assert.equal(advanced.emitted, true)
  assert.deepEqual(batches[0].messages, ['一', '二', '三'])
  assert.equal(batches[0].firstSeenAt, 1_000)
  assert.equal(batches[0].lastSeenAt, 30_500)
})

test('outgoing-only changes extend the active window and never create a wake batch', () => {
  const { monitor, batches } = newMonitor()
  const initial = [incoming('收到')]
  monitor.observe(initial, 0)
  const result = monitor.observe([...initial, outgoing('好的')], 1_000)
  assert.equal(result.newIncoming, 0)
  assert.equal(result.newOutgoing, 1)
  assert.equal(monitor.state.building, null)
  assert.equal(monitor.phase(1_000 + 180_000 - 1), 'active')
  assert.equal(monitor.phase(1_000 + 180_000), 'idle')
  assert.equal(monitor.advance(400_000).emitted, false)
  assert.equal(batches.length, 0)
})

test('the same text repeated is a new occurrence, with distinct batches and counts, while an unchanged snapshot is silent', () => {
  const { monitor, batches } = newMonitor()
  monitor.observe([], 0)
  let resolved = monitor.observe([incoming('在吗')], 1_000)
  assert.equal(resolved.newIncoming, 1)
  monitor.advance(5_000)
  assert.equal(batches.length, 1)
  assert.equal(monitor.ack(batches[0].batchId, 5_000), true)
  resolved = monitor.observe([incoming('在吗'), incoming('在吗')], 6_000)
  assert.equal(resolved.newIncoming, 1)
  assert.equal(monitor.observe([incoming('在吗'), incoming('在吗')], 7_000).newIncoming, 0)
  monitor.advance(10_000)
  assert.equal(batches.length, 2)
  assert.equal(batches[1].messages.length, 1)
  assert.equal(batches[1].messages[0], '在吗')
  assert.notEqual(batches[1].batchId, batches[0].batchId)
  assert.equal(monitor.ack(batches[1].batchId, 10_000), true)
  resolved = monitor.observe([incoming('在吗'), incoming('在吗'), incoming('在吗')], 11_000)
  assert.equal(resolved.newIncoming, 1)
  monitor.advance(15_000)
  assert.equal(batches.length, 3)
  assert.equal(batches[2].messages.length, 1)
})

test('lost ack resends the same batch id; nack retains it; a newer building batch is held until ack then leaves once', () => {
  const { monitor, batches } = newMonitor()
  monitor.observe([], 0)
  monitor.observe([incoming('一')], 1_000)
  monitor.advance(5_000)
  const firstId = batches[0].batchId
  assert.equal(monitor.advance(8_000).retry, true)
  assert.equal(batches.length, 2)
  assert.equal(batches[1].batchId, firstId)
  assert.equal(monitor.ack('wrong-batch-id', 8_500), false)
  monitor.observe([incoming('一'), incoming('二')], 9_000)
  assert.equal(monitor.state.building !== null, true)
  assert.equal(monitor.advance(13_000).retry, true)
  assert.equal(batches.at(-1).batchId, firstId)
  assert.equal(monitor.nack(firstId, 13_100), true)
  monitor.advance(16_100)
  assert.equal(batches.at(-1).batchId, firstId)
  assert.equal(monitor.ack(firstId, 20_000), true)
  assert.equal(monitor.ack(firstId, 20_001), false)
  const advanced = monitor.advance(20_001)
  assert.equal(advanced.emitted, true)
  assert.equal(batches.at(-1).messages[0], '二')
  assert.notEqual(batches.at(-1).batchId, firstId)
  assert.equal(batches.filter(batch => batch.batchId !== firstId).length, 1)
})

test('snapshot overlap loss rebaselines but still wakes the target; an existing pending batch avoids duplicate notices', () => {
  const { monitor, batches } = newMonitor()
  monitor.observe([incoming('甲'), incoming('乙')], 0)
  const result = monitor.observe([incoming('丙'), incoming('丁')], 1_000)
  assert.equal(result.resynced, true)
  assert.equal(result.newIncoming, 0)
  assert.equal(result.wakeQueued, true)
  assert.equal(monitor.state.building !== null, true)
  assert.equal(monitor.advance(30_000).emitted, true)
  assert.equal(batches.length, 1)
  assert.deepEqual(batches[0].messages, ['[列表变化提醒]'])
  assert.equal(monitor.ack(batches[0].batchId, 30_001), true)

  const appended = monitor.observe([incoming('丙'), incoming('丁'), incoming('戊')], 31_000)
  assert.equal(appended.newIncoming, 1)
  assert.equal(appended.resynced, false)
  assert.equal(monitor.state.building !== null, true)

  // A batch is already going to wake the target; don't queue a second notice for
  // another overlap loss before that batch leaves.
  const overlapWhilePending = monitor.observe([incoming('完全不同的消息')], 32_000)
  assert.equal(overlapWhilePending.resynced, true)
  assert.equal(overlapWhilePending.wakeQueued, false)
  assert.deepEqual(monitor.state.building.messages.map(item => item.text), ['戊'])
  assert.equal(monitor.advance(35_000).emitted, true)
  assert.equal(batches.length, 2)
  assert.deepEqual(batches[1].messages, ['戊'])
})

test('pending building/outbox survives state reload with the same batch id; ack clears plaintext from durable state', () => {
  const config = { ...baseConfig, debounceMs: 4_000 }
  const first = newMonitor(config).monitor
  first.observe([], 0)
  first.observe([incoming('重启前消息')], 1_000)
  first.advance(5_000)
  const saved = JSON.parse(JSON.stringify(first.state))
  assert.match(JSON.stringify(saved), /重启前消息/)
  const batches = []
  const restored = new ConversationMonitor({
    config, state: initialState(config.peerName, saved), emit: batch => batches.push(batch),
    newId: () => 'should-not-be-used'
  })
  assert.equal(restored.state.outbox.batchId, first.state.outbox.batchId)
  assert.equal(restored.advance(8_000).retry, true)
  assert.equal(batches[0].batchId, first.state.outbox.batchId)
  assert.equal(restored.ack(batches[0].batchId, 8_100), true)
  const clean = JSON.stringify(restored.state)
  assert.doesNotMatch(clean, /重启前消息/)
  assert.equal(restored.state.baseline.length, 1)
})

test('state from another peer or a damaged state file is discarded instead of replaying an old batch', () => {
  const other = initialState('示例好友', { version: 1, peerName: 'Other', baseline: [], building: null, outbox: null, activeUntil: 9 })
  assert.equal(other.baseline, null)
  const damaged = initialState('示例好友', { version: 1, peerName: '示例好友', baseline: 'garbage', building: null, outbox: null, activeUntil: 0 })
  assert.equal(damaged.baseline, null)
  assert.equal(damaged.outbox, null)
})
