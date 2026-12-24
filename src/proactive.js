import { randomBytes } from 'node:crypto'

const DAY_MS = 24 * 60 * 60 * 1000
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000

/** Calendar date in Asia/Shanghai (no DST in modern Shanghai). */
export function localDateKey (ms) {
  return new Date(ms + SHANGHAI_OFFSET_MS).toISOString().slice(0, 10)
}

/** Clock minutes since local midnight; 24:00 is accepted only as an end boundary. */
export function clockMinutes (clock) {
  if (typeof clock !== 'string') return Number.NaN
  if (clock === '24:00') return 24 * 60
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(clock)
  return match ? Number(match[1]) * 60 + Number(match[2]) : Number.NaN
}

/** One random unread-check slot per started hour of active-chat windows. */
export function unreadCheckCountForWindows (windows) {
  let minutes = 0
  for (const window of windows ?? []) {
    const start = clockMinutes(window?.start)
    const end = clockMinutes(window?.end)
    if (Number.isFinite(start) && Number.isFinite(end) && end > start) minutes += end - start
  }
  return Math.max(1, Math.ceil(minutes / 60))
}

function dayStart (dayKey) {
  return Date.parse(`${dayKey}T00:00:00+08:00`)
}

function rangesFor (dayKey, windows) {
  const base = dayStart(dayKey)
  return windows.map(window => ({
    startMs: base + clockMinutes(window.start) * 60_000,
    endMs: base + clockMinutes(window.end) * 60_000
  }))
}

function randomUnit (random) {
  const value = Number(random())
  return Number.isFinite(value) ? Math.min(0.999999999, Math.max(0, value)) : 0
}

function pickFromRanges (ranges, random) {
  const total = ranges.reduce((sum, range) => sum + (range.endMs - range.startMs), 0)
  let offset = Math.floor(randomUnit(random) * total)
  for (const range of ranges) {
    const length = range.endMs - range.startMs
    if (offset < length) return range.startMs + offset
    offset -= length
  }
  return ranges[ranges.length - 1].endMs - 1
}

function inRanges (at, ranges) {
  return ranges.some(range => at >= range.startMs && at < range.endMs)
}

function validGaps (times, minGapMs, previousLastAt) {
  for (let i = 1; i < times.length; i++) {
    if (times[i] - times[i - 1] < minGapMs) return false
  }
  if (previousLastAt !== null && times.length > 0 && times[0] - previousLastAt < minGapMs) return false
  return true
}

function fallbackHighTimes (highRanges, count) {
  // Stratified across all high-window minutes; used only if rejection sampling
  // somehow exhausts its attempts. It intentionally never forces a late-night slot.
  const minutes = []
  for (const range of highRanges) {
    for (let at = range.startMs + 60_000; at < range.endMs; at += 60_000) minutes.push(at)
  }
  const picks = []
  for (let i = 0; i < count; i++) picks.push(minutes[Math.floor((i + 0.5) * minutes.length / count)])
  return picks.sort((a, b) => a - b)
}

/**
 * Create one day's random proactive slots.
 *
 * The two high-probability windows cover the morning and afternoon/evening.
 * With proactiveLateNightChance per day, at most one of the 2-4 slots is drawn
 * from the late-night windows (22:45-24:00 and 00:00-05:00, which together
 * represent 22:45 through 05:00 next morning). Every gap is at least minGapMs.
 */
export function planDaySchedule ({
  dayKey, config, random = Math.random, previousLastAt = null,
  nonce = randomBytes(4).toString('hex'), idPrefix = 'proactive'
}) {
  const min = config.proactiveMinPerDay
  const max = config.proactiveMaxPerDay
  const count = min + Math.floor(randomUnit(random) * (max - min + 1))
  const includeLate = randomUnit(random) < config.proactiveLateNightChance
  const highRanges = rangesFor(dayKey, config.proactiveHighWindows)
  const lowRanges = rangesFor(dayKey, config.proactiveLowWindows)
  let picks = []
  let found = false
  for (let attempt = 0; attempt < 5000; attempt++) {
    const candidate = []
    if (includeLate) candidate.push(pickFromRanges(lowRanges, random))
    for (let i = includeLate ? 1 : 0; i < count; i++) candidate.push(pickFromRanges(highRanges, random))
    candidate.sort((a, b) => a - b)
    if (validGaps(candidate, config.proactiveMinGapMs, previousLastAt)) {
      picks = candidate
      found = true
      break
    }
  }
  if (!found) {
    const fallback = fallbackHighTimes(highRanges, count)
    if (!validGaps(fallback, config.proactiveMinGapMs, previousLastAt)) {
      throw new Error('qq-private-chat-bridge: unable to generate a valid proactive schedule')
    }
    picks = fallback
  }
  picks.sort((a, b) => a - b)
  const compact = dayKey.replaceAll('-', '')
  return picks.map((at, index) => ({
    id: `${idPrefix}-${compact}-${index + 1}-${nonce}`,
    at,
    status: 'pending',
    window: inRanges(at, lowRanges) ? 'late' : 'high'
  }))
}

/**
 * Spread unread checks across the active-chat windows in equal slices of
 * active time. With one slot per started hour, every slice is at most an
 * hour; a window break (e.g. lunch) is skipped rather than treated as time.
 */
export function planUnreadCheckSchedule ({
  dayKey, config, random = Math.random, nonce = randomBytes(4).toString('hex'),
  idPrefix = 'unreadcheck'
}) {
  const ranges = rangesFor(dayKey, config.proactiveHighWindows)
  const total = ranges.reduce((sum, range) => sum + Math.max(0, range.endMs - range.startMs), 0)
  if (total <= 0) return []
  const count = unreadCheckCountForWindows(config.proactiveHighWindows)
  const compact = dayKey.replaceAll('-', '')
  const slots = []
  for (let index = 0; index < count; index++) {
    const segmentStart = total * index / count
    const segmentEnd = total * (index + 1) / count
    const width = segmentEnd - segmentStart
    const jitter = (randomUnit(random) - 0.5) * 2 * Math.min(width * 0.1, 5 * 60_000)
    let offset = Math.floor(segmentStart + width / 2 + jitter)
    offset = Math.min(total - 1, Math.max(0, offset))
    let at = ranges[ranges.length - 1].endMs - 1
    for (const range of ranges) {
      const length = range.endMs - range.startMs
      if (offset < length) { at = range.startMs + offset; break }
      offset -= length
    }
    slots.push({
      id: `${idPrefix}-${compact}-${index + 1}-${nonce}`,
      at, status: 'pending', window: 'high'
    })
  }
  return slots.sort((a, b) => a.at - b.at)
}

function validState (state) {
  if (!state || state.version !== 1 || typeof state.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(state.day)) return false
  // Keep an already planned day intact when the operator changes the daily
  // count/window settings. The new settings shape the next fresh plan; it must
  // not retroactively add or drop today's slots and cause surprise messages.
  if (!Array.isArray(state.slots) || state.slots.length < 1 || state.slots.length > 96) return false
  return state.slots.every(slot => slot && typeof slot.id === 'string' &&
    Number.isFinite(slot.at) && localDateKey(slot.at) === state.day &&
    ['pending', 'fired', 'skipped'].includes(slot.status))
}

function slotSummary (slot) {
  return {
    id: slot.id, at: slot.at, status: slot.status,
    window: slot.window, reason: slot.reason
  }
}

/**
 * Persistent daily proactive plan + at-most-once firing state. It is owned by
 * the worker only; the Host receives a validated `proactive` frame and never
 * schedules or invents a slot itself.
 */
export class ProactiveSchedule {
  constructor ({
    config, state, persist = () => {},
    random = Math.random, newNonce = () => randomBytes(4).toString('hex'),
    idPrefix = 'proactive', planner = planDaySchedule
  }) {
    this.config = config
    this.state = validState(state) ? structuredClone(state) : null
    this.persist = persist
    this.random = random
    this.newNonce = newNonce
    this.idPrefix = idPrefix
    this.planner = planner
  }

  save () {
    this.persist(this.state)
  }

  /** Build the local day's plan once (after midnight rollover or first enable). */
  ensureDay (now) {
    if (!this.config.proactiveEnabled) return { created: false }
    const day = localDateKey(now)
    if (this.state && this.state.day === day) return { created: false }
    const previousLastAt = this.state
      ? this.state.slots.reduce((latest, slot) => Math.max(latest, slot.at), null)
      : null
    const slots = this.planner({
      dayKey: day, config: this.config, random: this.random,
      previousLastAt, nonce: this.newNonce(), idPrefix: this.idPrefix
    })
    this.state = {
      version: 1, day, createdAt: now, slots,
      lastScheduledAt: slots.reduce((latest, slot) => Math.max(latest, slot.at), previousLastAt),
      lastFiredAt: this.state?.lastFiredAt ?? null
    }
    this.save()
    return { created: true }
  }

  nextPending (now) {
    if (!this.config.proactiveEnabled) return undefined
    this.ensureDay(now)
    return this.state?.slots.find(slot => slot.status === 'pending')
  }

  peekDue (now) {
    const slot = this.nextPending(now)
    return slot && slot.at <= now ? slot : undefined
  }

  nextWakeAt (now) {
    const slot = this.nextPending(now)
    return slot ? slot.at : Number.POSITIVE_INFINITY
  }

  /**
   * Consume due slots. Late slots (> proactiveLatenessMs) and slots declined by
   * canFire are marked skipped permanently; they are never queued or caught up.
   * A fired slot is persisted before the returned event is sent to the Host.
   */
  takeDue (now, { canFire = false, skipReason = 'ineligible' } = {}) {
    const result = { events: [], skipped: [] }
    if (!this.config.proactiveEnabled) return result
    this.ensureDay(now)
    for (let guard = 0; guard < 20; guard++) {
      const slot = this.state.slots.find(candidate => candidate.status === 'pending')
      if (!slot || slot.at > now) break
      if (now - slot.at > this.config.proactiveLatenessMs) {
        slot.status = 'skipped'
        slot.reason = 'missed_deadline'
        result.skipped.push(slotSummary(slot))
        this.save()
        continue
      }
      if (!canFire) {
        slot.status = 'skipped'
        slot.reason = skipReason
        result.skipped.push(slotSummary(slot))
        this.save()
        continue
      }
      slot.status = 'fired'
      slot.firedAt = now
      this.state.lastFiredAt = now
      this.save()
      result.events.push({ type: 'proactive', id: slot.id, scheduledAt: slot.at, day: this.state.day })
      break
    }
    return result
  }

  summary () {
    if (!this.state) return null
    return {
      day: this.state.day,
      planned: this.state.slots.length,
      fired: this.state.slots.filter(slot => slot.status === 'fired').length,
      pending: this.state.slots.filter(slot => slot.status === 'pending').length,
      skipped: this.state.slots.filter(slot => slot.status === 'skipped').length,
      slots: this.state.slots.map(slotSummary)
    }
  }
}
