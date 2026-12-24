import assert from 'node:assert/strict'
import test from 'node:test'

import { makeConfig } from '../src/config.js'
import {
  ProactiveSchedule, clockMinutes, localDateKey, planDaySchedule
} from '../src/proactive.js'

const base = {
  targetSessionId: 'session-11111111-1111-4111-8111-111111111111',
  proactiveEnabled: true
}
const config = makeConfig(base)
const hour = 60 * 60 * 1000

function seededRandom (seed) {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0
    return state / 2 ** 32
  }
}

function dayStart (dayKey) {
  return Date.parse(`${dayKey}T00:00:00+08:00`)
}

function localMinutes (ms) {
  return Math.floor((((ms + 8 * hour) % (24 * hour)) + 24 * hour) % (24 * hour) / 60_000)
}

test('daily plan has 2-4 random slots, keeps all windows and gaps, and limits late-night to at most one slot', () => {
  const dayKey = '2026-12-23'
  const start = dayStart(dayKey)
  const previous = start - 30 * 60_000
  let lateDays = 0
  const counts = new Set()
  for (let seed = 1; seed <= 2000; seed++) {
    const slots = planDaySchedule({
      dayKey, config, random: seededRandom(seed), previousLastAt: previous, nonce: 'abcdef12'
    })
    counts.add(slots.length)
    assert.ok(slots.length >= 2 && slots.length <= 4, `count ${slots.length}`)
    assert.equal(slots[0].at - previous >= config.proactiveMinGapMs, true)
    let late = 0
    for (let i = 0; i < slots.length; i++) {
      const minute = localMinutes(slots[i].at)
      const high = (minute >= clockMinutes('10:00') && minute < clockMinutes('11:45')) ||
        (minute >= clockMinutes('14:45') && minute < clockMinutes('22:45'))
      const low = (minute >= clockMinutes('22:45') && minute < 24 * 60) || minute < clockMinutes('05:00')
      assert.ok(high || low, `unexpected minute ${minute}`)
      assert.ok(!(minute >= clockMinutes('05:00') && minute < clockMinutes('10:00')))
      assert.ok(!(minute >= clockMinutes('11:45') && minute < clockMinutes('14:45')))
      if (slots[i].window === 'late') late++
      if (i > 0) assert.ok(slots[i].at - slots[i - 1].at >= config.proactiveMinGapMs)
      assert.match(slots[i].id, /^proactive-20261223-\d+-abcdef12$/)
    }
    assert.ok(late <= 1)
    if (late === 1) lateDays++
  }
  assert.deepEqual([...counts].sort(), [2, 3, 4])
  const rate = lateDays / 2000
  assert.ok(rate > 0.02 && rate < 0.09, `late-night day rate ${rate}`)
})

test('late-night interval is reachable through its very low probability branch', () => {
  const values = [0, 0, 0, 0.5] // count=2, includeLate=true, low slot at 00:00, high pick arbitrary
  const random = () => values.shift() ?? 0.5
  const slots = planDaySchedule({
    dayKey: '2026-12-23', config, random,
    previousLastAt: dayStart('2026-12-23') - hour, nonce: 'a1b2c3d4'
  })
  assert.equal(slots.length, 2)
  assert.equal(slots.filter(slot => slot.window === 'late').length, 1)
  const lateMinute = localMinutes(slots.find(slot => slot.window === 'late').at)
  assert.ok(lateMinute >= clockMinutes('22:45') || lateMinute < clockMinutes('05:00'))
})

test('proactive slots persist, fire at most once, skip declined/expired slots, and never catch up missed slots', () => {
  const persisted = []
  const persist = state => persisted.push(structuredClone(state))
  const schedule = new ProactiveSchedule({
    config, persist, random: () => 0.5, newNonce: () => 'deadbeef'
  })
  const begin = Date.parse('2026-12-23T09:00:00+08:00')
  const ensure = schedule.ensureDay(begin)
  assert.equal(ensure.created, true)
  assert.equal(schedule.state.slots.length, 3)
  assert.equal(persisted.length, 1)

  const [first, second, third] = schedule.state.slots
  assert.equal(schedule.nextWakeAt(begin), first.at)
  assert.equal(schedule.takeDue(begin, { canFire: true }).events.length, 0)

  const skipped = schedule.takeDue(first.at, { canFire: false, skipReason: 'recent_activity' })
  assert.equal(skipped.events.length, 0)
  assert.equal(skipped.skipped[0].reason, 'recent_activity')
  assert.equal(schedule.state.slots[0].status, 'skipped')

  const fired = schedule.takeDue(second.at, { canFire: true })
  assert.equal(fired.events.length, 1)
  assert.equal(fired.events[0].type, 'proactive')
  assert.equal(fired.events[0].id, second.id)
  assert.equal(schedule.state.slots[1].status, 'fired')
  assert.equal(schedule.takeDue(second.at, { canFire: true }).events.length, 0)

  // A restarted worker sees the same fired slot and does not emit it again.
  const reloaded = new ProactiveSchedule({ config, state: persisted.at(-1), random: () => 0.5 })
  assert.equal(reloaded.nextWakeAt(second.at), third.at)
  assert.equal(reloaded.takeDue(second.at, { canFire: true }).events.length, 0)

  const missed = reloaded.takeDue(third.at + config.proactiveLatenessMs + 1, { canFire: true })
  assert.equal(missed.events.length, 0)
  assert.equal(missed.skipped.at(-1).reason, 'missed_deadline')
  assert.equal(reloaded.state.slots[2].status, 'skipped')
})

test('proactive schedule is disabled by default, does not write state, and rolls to a new day plan', () => {
  const disabled = makeConfig({ targetSessionId: base.targetSessionId })
  let writes = 0
  const off = new ProactiveSchedule({ config: disabled, persist: () => { writes++ } })
  assert.equal(off.ensureDay(Date.parse('2026-12-23T09:00:00+08:00')).created, false)
  assert.equal(off.nextWakeAt(Date.parse('2026-12-23T09:00:00+08:00')), Infinity)
  assert.equal(off.takeDue(Date.parse('2026-12-23T09:00:00+08:00'), { canFire: true }).events.length, 0)
  assert.equal(writes, 0)

  const enabled = new ProactiveSchedule({ config, random: () => 0.5, newNonce: () => 'deadbeef' })
  const day1 = Date.parse('2026-12-23T09:00:00+08:00')
  enabled.ensureDay(day1)
  assert.equal(enabled.state.day, '2026-12-23')
  const oldIds = new Set(enabled.state.slots.map(slot => slot.id))
  const day2 = Date.parse('2026-12-24T00:01:00+08:00')
  assert.equal(enabled.ensureDay(day2).created, true)
  assert.equal(enabled.state.day, '2026-12-24')
  assert.equal(enabled.state.slots.some(slot => oldIds.has(slot.id)), false)
  assert.equal(localDateKey(day1), '2026-12-23')
})

test('an existing day plan is kept when daily count or windows are changed mid-day', () => {
  const day = Date.parse('2026-12-23T09:00:00+08:00')
  const original = new ProactiveSchedule({
    config, random: () => 0.5, newNonce: () => 'deadbeef'
  })
  original.ensureDay(day)
  assert.ok(original.state.slots.length >= 2)

  const reduced = makeConfig({
    ...base, proactiveMinPerDay: 1, proactiveMaxPerDay: 1,
    proactiveHighWindows: [{ start: '10:00', end: '10:05' }]
  })
  const afterChange = new ProactiveSchedule({ config: reduced, state: structuredClone(original.state) })
  assert.deepEqual(afterChange.state.slots, original.state.slots)
  assert.equal(afterChange.ensureDay(day).created, false)
  assert.deepEqual(afterChange.state.slots, original.state.slots)
})

test('configuration rejects impossible proactive windows, counts and probability', () => {
  assert.throws(() => makeConfig({ ...base, proactiveMinPerDay: 5, proactiveMaxPerDay: 4 }), /proactiveMinPerDay/)
  assert.throws(() => makeConfig({ ...base, proactiveLateNightChance: 1.1 }), /proactiveLateNightChance/)
  assert.throws(() => makeConfig({ ...base, proactiveHighWindows: [{ start: '11:45', end: '10:00' }] }), /start must be before end/)
  assert.throws(() => makeConfig({ ...base, proactiveHighWindows: [{ start: '9:00', end: '10:00' }] }), /invalid HH:MM/)
  const ok = makeConfig({ ...base, proactiveHighWindows: [{ start: '10:00', end: '24:00' }] })
  assert.equal(ok.proactiveHighWindows[0].end, '24:00')
})
