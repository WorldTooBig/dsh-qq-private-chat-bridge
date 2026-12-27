import { createHash, randomUUID } from 'node:crypto'

export const STATE_VERSION = 1

function digest (direction, text) {
  return createHash('sha256').update(`${direction}\0${text}`, 'utf8').digest('hex').slice(0, 32)
}

export function sequenceOf (messages) {
  return messages.map(message => ({
    d: message.direction,
    h: digest(message.direction, message.text)
  }))
}

function sameSequence (a, b) {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i].d !== b[i].d || a[i].h !== b[i].h) return false
  return true
}

function largestTailPrefixOverlap (previous, current) {
  const limit = Math.min(previous.length, current.length)
  for (let size = limit; size >= 1; size--) {
    let matches = true
    for (let i = 0; i < size; i++) {
      const left = previous[previous.length - size + i]
      const right = current[i]
      if (left.d !== right.d || left.h !== right.h) { matches = false; break }
    }
    if (matches) return size
  }
  return 0
}

function validSequence (value) {
  return Array.isArray(value) && value.length <= 2000 && value.every(entry =>
    entry && (entry.d === 'in' || entry.d === 'out') &&
    typeof entry.h === 'string' && /^[0-9a-f]{32}$/.test(entry.h))
}

function validBuilding (value) {
  return value === null || (value && typeof value === 'object' &&
    typeof value.batchId === 'string' && value.batchId.length >= 8 && value.batchId.length <= 80 &&
    Array.isArray(value.messages) && value.messages.length > 0 && value.messages.length <= 500 &&
    value.messages.every(message => message && typeof message.text === 'string' && message.text.length > 0) &&
    Number.isFinite(value.firstSeenAt) && Number.isFinite(value.lastIncomingAt) && Number.isFinite(value.dueAt))
}

function validOutbox (value) {
  return value === null || (value && typeof value === 'object' &&
    typeof value.batchId === 'string' && value.batchId.length >= 8 && value.batchId.length <= 80 &&
    Array.isArray(value.messages) && value.messages.length > 0 && value.messages.length <= 500 &&
    value.messages.every(message => message && typeof message.text === 'string' && message.text.length > 0) &&
    Number.isFinite(value.createdAt) && Number.isFinite(value.resendAt))
}

/**
 * Load only data that belongs to this peer. Anything damaged is discarded; a
 * discarded baseline/pending batch can never cause an old wake.
 */
export function initialState (peerName, loaded) {
  const blank = { version: STATE_VERSION, peerName, baseline: null, building: null, outbox: null, activeUntil: 0, unreadNotified: false }
  if (!loaded || loaded.version !== STATE_VERSION || loaded.peerName !== peerName) return blank
  if (loaded.baseline !== null && !validSequence(loaded.baseline)) return blank
  if (!validBuilding(loaded.building) || !validOutbox(loaded.outbox)) return blank
  return {
    version: STATE_VERSION,
    peerName,
    baseline: loaded.baseline === null ? null : loaded.baseline.map(({ d, h }) => ({ d, h })),
    building: loaded.building ?? null,
    outbox: loaded.outbox ?? null,
    activeUntil: Number.isFinite(loaded.activeUntil) ? loaded.activeUntil : 0,
    unreadNotified: loaded.unreadNotified === true
  }
}

/**
 * Pure-ish adaptive monitor with an injectable clock and persistence/emit
 * callbacks. It never talks to QQ or DSH; the worker daemon owns those.
 */
export class ConversationMonitor {
  constructor ({ config, state, persist = () => {}, emit = () => {}, newId = randomUUID }) {
    this.config = config
    this.state = state
    this.persist = persist
    this.emit = emit
    this.newId = newId
  }

  save () {
    this.persist(this.state)
  }

  phase (now) {
    return now < this.state.activeUntil || this.state.building !== null || this.state.outbox !== null
      ? 'active'
      : 'idle'
  }

  interval (now) {
    return this.phase(now) === 'active' ? this.config.activeIntervalMs : this.config.idleIntervalMs
  }

  touchActive (now) {
    this.state.activeUntil = Math.max(this.state.activeUntil, now + this.config.activeWindowMs)
  }

  /**
   * Compare one freshly parsed, already peer-validated snapshot against the
   * previous snapshot. Only the appended tail can be new. If the overlap is
   * lost (for example a large scroll jump), the snapshot is rebaselined and a
   * generic wake is still queued: the target session checks QQ itself, so
   * waking on old messages is preferable to missing a real one.
   */
  observe (messages, now) {
    const current = sequenceOf(messages)
    const previous = this.state.baseline
    if (previous === null) {
      this.state.baseline = current
      this.save()
      return { baselined: true, resynced: false, newIncoming: 0, newOutgoing: 0, phase: this.phase(now) }
    }
    if (sameSequence(previous, current)) {
      return { baselined: false, resynced: false, newIncoming: 0, newOutgoing: 0, phase: this.phase(now) }
    }

    const overlap = largestTailPrefixOverlap(previous, current)
    if (overlap === 0 && previous.length > 0 && current.length > 0) {
      this.state.baseline = current
      this.touchActive(now)
      let wakeQueued = false
      if (this.state.building === null) {
        this.state.building = {
          batchId: `qqpb-${this.newId()}`,
          firstSeenAt: now,
          lastIncomingAt: now,
          maxWaitAt: now + this.config.maxBatchWaitMs,
          dueAt: now + Math.min(this.config.debounceMs, this.config.maxBatchWaitMs),
          messages: [{ text: '[列表变化提醒]', hash: '0'.repeat(32) }]
        }
        wakeQueued = true
      }
      this.save()
      return {
        baselined: false, resynced: true, newIncoming: 0, newOutgoing: 0,
        wakeQueued, phase: this.phase(now)
      }
    }

    const newMessages = messages.slice(overlap)
    let newIncoming = 0
    let newOutgoing = 0
    for (const message of newMessages) {
      if (message.direction === 'out') {
        this.touchActive(now)
        newOutgoing++
        continue
      }
      this.touchActive(now)
      newIncoming++
      const messageHash = digest('in', message.text)
      if (this.state.building === null) {
        this.state.building = {
          batchId: `qqpb-${this.newId()}`,
          firstSeenAt: now,
          lastIncomingAt: now,
          maxWaitAt: now + this.config.maxBatchWaitMs,
          dueAt: Math.min(now + this.config.debounceMs, now + this.config.maxBatchWaitMs),
          messages: []
        }
      }
      const building = this.state.building
      building.messages.push({ text: message.text, hash: messageHash })
      building.lastIncomingAt = now
      building.dueAt = Math.min(now + this.config.debounceMs, building.maxWaitAt)
    }
    this.state.baseline = current
    this.save()
    return { baselined: false, resynced: false, newIncoming, newOutgoing, phase: this.phase(now) }
  }

  /**
   * Queue one generic reminder for a conversation-list unread marker. The
   * marker contains no message body, so the batch uses an internal placeholder
   * that the Host no longer includes in the notification sent to B.
   */
  noticeUnread (now) {
    if (this.state.building !== null || this.state.outbox !== null) return false
    this.state.building = {
      batchId: `qqpb-${this.newId()}`,
      firstSeenAt: now,
      lastIncomingAt: now,
      maxWaitAt: now + this.config.maxBatchWaitMs,
      dueAt: now + Math.min(this.config.debounceMs, this.config.maxBatchWaitMs),
      messages: [{ text: '[未读提醒]', hash: '0'.repeat(32) }]
    }
    this.touchActive(now)
    this.save()
    return true
  }

  /**
   * After an unread reminder wakes B, the target conversation may be opened
   * and its messages become readable. Absorb that snapshot silently so the
   * same arrival does not produce a second wake.
   */
  rebaseline (messages) {
    this.state.baseline = sequenceOf(messages)
    this.state.building = null
    this.save()
  }

  nextWakeAt () {
    if (this.state.outbox !== null) return this.state.outbox.resendAt
    if (this.state.building !== null) return this.state.building.dueAt
    return Number.POSITIVE_INFINITY
  }

  batchEvent (batch) {
    return {
      type: 'batch',
      batchId: batch.batchId,
      peerName: this.config.peerName,
      messages: batch.messages.map(message => message.text),
      firstSeenAt: batch.firstSeenAt ?? batch.createdAt,
      lastSeenAt: batch.lastIncomingAt ?? batch.lastSeenAt ?? batch.createdAt
    }
  }

  /**
   * Flush a due debounce batch, or resend an unacknowledged outbox batch. A
   * building batch stays held while an older outbox is awaiting a decision so
   * the Host never has more than one active batch from this worker.
   */
  advance (now) {
    let outbox = this.state.outbox
    if (outbox !== null && now >= outbox.resendAt) {
      outbox.attempts = (outbox.attempts ?? 1) + 1
      outbox.resendAt = now + this.config.resendBatchMs
      this.save()
      this.emit(this.batchEvent(outbox))
      return { emitted: true, retry: true, batchId: outbox.batchId }
    }
    const building = this.state.building
    if (outbox === null && building !== null && now >= building.dueAt) {
      this.state.building = null
      outbox = {
        batchId: building.batchId,
        messages: building.messages,
        firstSeenAt: building.firstSeenAt,
        lastIncomingAt: building.lastIncomingAt,
        createdAt: now,
        attempts: 1,
        resendAt: now + this.config.resendBatchMs
      }
      this.state.outbox = outbox
      this.save()
      this.emit(this.batchEvent(outbox))
      return { emitted: true, retry: false, batchId: outbox.batchId }
    }
    return { emitted: false, retry: false }
  }

  ack (batchId, now) {
    if (this.state.outbox === null || this.state.outbox.batchId !== batchId) return false
    this.state.outbox = null
    this.save()
    return true
  }

  nack (batchId, now) {
    if (this.state.outbox === null || this.state.outbox.batchId !== batchId) return false
    this.state.outbox.resendAt = now + this.config.resendBatchMs
    this.save()
    return true
  }
}
