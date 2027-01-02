import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'

import { makeConfig } from './config.js'
import { createJsonlLogger, readJsonSync, writeJsonAtomicSync } from './log.js'
import { ConversationMonitor, initialState } from './monitor.js'
import { ProactiveSchedule, planUnreadCheckSchedule, unreadCheckCountForWindows } from './proactive.js'
import { HelperError, NativeHelperClient, QqDesktopObserver } from './qq-native.js'

function safeError (error) {
  if (error instanceof Error) return `${error.name}: ${error.message}`.slice(0, 1200)
  return String(error).slice(0, 1200)
}

function valueAfter (argv, flag) {
  const index = argv.indexOf(flag)
  if (index < 0 || index + 1 >= argv.length) throw new Error(`missing ${flag} <path>`)
  return argv[index + 1]
}

const defaultSleep = ms => new Promise(resolve => setTimeout(resolve, ms))

// The parser reports these states only after reading a running, logged-in QQ
// window. Proactive opportunities no longer require the target conversation to
// be the one currently selected.
const QQ_LOGGED_IN_SNAPSHOT_STATES = new Set([
  'ok', 'wrong_conversation', 'conversation_not_open'
])

export function isQqLoggedInState (state) {
  return QQ_LOGGED_IN_SNAPSHOT_STATES.has(state)
}

/**
 * The single worker-side loop. Every method that can await is inside the loop's
 * try/catch; socket/child callbacks in NativeHelperClient also contain their
 * own failures. A host decision arrives on stdin, logs go to JSONL files and
 * batch/status frames leave on stdout.
 */
export async function runWorker (argv, options = {}) {
  const configPath = valueAfter(argv, '--config')
  const raw = JSON.parse(fs.readFileSync(configPath, 'utf8'))
  const config = makeConfig(raw)
  const peerLabel = String(config.peerName).replace(/[\r\n]+/g, ' ').trim() || 'configured peer'
  if (!config.stateDir) throw new Error('worker config requires an absolute stateDir')
  const stateDir = path.resolve(config.stateDir)
  const stateFile = path.join(stateDir, 'worker-state.json')
  const logger = options.logger ?? createJsonlLogger(path.join(stateDir, 'logs', 'worker.jsonl'), config.logLevel)
  const sleep = options.sleep ?? defaultSleep
  const now = options.now ?? (() => Date.now())
  const spawnImpl = options.spawnImpl
  const createClient = options.createClient ?? (() => new NativeHelperClient({
    helperPath: config.helperPath,
    startTimeoutMs: config.helperStartTimeoutMs,
    requestTimeoutMs: config.helperRequestTimeoutMs,
    graceMs: config.helperGraceMs,
    spawnImpl,
    onDiagnostic: (event, fields) => logger.info(`native_${event}`, fields)
  }))
  const createObserver = options.createObserver ?? (client => new QqDesktopObserver({ client, config, logger }))
  const stdout = options.stdout ?? process.stdout
  const stdin = options.stdin ?? process.stdin

  let stopRequested = false
  let client
  let observer
  let writeFailed = false
  let lastStatusKey = ''
  const send = message => {
    if (writeFailed) return false
    try {
      stdout.write(JSON.stringify(message) + '\n')
      return true
    } catch (error) {
      writeFailed = true
      stopRequested = true
      logger.error('stdout_closed', { error: safeError(error) })
      return false
    }
  }
  const status = (state, detail = '') => {
    const key = `${state}\0${detail}`
    if (key === lastStatusKey) return
    lastStatusKey = key
    logger.info('status', { state, detail })
    send({ type: 'status', state, detail, ts: now(), workerPid: process.pid })
  }

  let loaded
  try {
    loaded = readJsonSync(stateFile)
  } catch (error) {
    logger.warn('state_read_failed', { error: safeError(error) })
  }
  const state = initialState(config.peerName, loaded)
  const persist = nextState => {
    try {
      writeJsonAtomicSync(stateFile, nextState)
    } catch (error) {
      logger.error('state_write_failed', { error: safeError(error) })
    }
  }
  const emit = batch => {
    send(batch)
    logger.info('batch_sent', {
      batchId: batch.batchId,
      count: batch.messages.length,
      attempt: state.outbox?.attempts ?? 1
    })
  }
  const monitor = new ConversationMonitor({ config, state, persist, emit })
  const proactiveStateFile = path.join(stateDir, 'proactive-state.json')
  let loadedProactive
  try {
    loadedProactive = readJsonSync(proactiveStateFile)
  } catch (error) {
    logger.warn('proactive_state_read_failed', { error: safeError(error) })
  }
  const proactive = new ProactiveSchedule({
    config,
    state: loadedProactive,
    persist: nextState => {
      try {
        writeJsonAtomicSync(proactiveStateFile, nextState)
      } catch (error) {
        logger.error('proactive_state_write_failed', { error: safeError(error) })
      }
    },
    random: options.random ?? Math.random,
    newNonce: options.newNonce ?? (() => randomBytes(4).toString('hex'))
  })
  const unreadCheckStateFile = path.join(stateDir, 'unread-check-state.json')
  let loadedUnreadCheck
  try {
    loadedUnreadCheck = readJsonSync(unreadCheckStateFile)
  } catch (error) {
    logger.warn('unread_check_state_read_failed', { error: safeError(error) })
  }
  const unreadCheck = new ProactiveSchedule({
    // The random unread-check schedule is independent from the proactive-chat
    // on/off switch, but reuses its daily count/windows/late-night settings.
    config: {
      ...config,
      proactiveEnabled: true,
      proactiveMinPerDay: unreadCheckCountForWindows(config.proactiveHighWindows),
      proactiveMaxPerDay: unreadCheckCountForWindows(config.proactiveHighWindows),
      proactiveLateNightChance: 0,
      proactiveMinGapMs: 0
    },
    state: loadedUnreadCheck,
    persist: nextState => {
      try {
        writeJsonAtomicSync(unreadCheckStateFile, nextState)
      } catch (error) {
        logger.error('unread_check_state_write_failed', { error: safeError(error) })
      }
    },
    random: options.random ?? Math.random,
    newNonce: options.newNonce ?? (() => randomBytes(4).toString('hex')),
    idPrefix: 'unreadcheck',
    planner: planUnreadCheckSchedule
  })
  const pump = at => {
    const result = monitor.advance(at)
    if (result.emitted) {
      logger.info(result.retry ? 'batch_resent' : 'batch_ready', {
        batchId: result.batchId,
        count: state.outbox?.messages.length ?? 0,
        attempt: state.outbox?.attempts ?? 1,
        quietMs: state.outbox?.lastIncomingAt != null ? at - state.outbox.lastIncomingAt : undefined,
        waitedMs: state.outbox?.firstSeenAt != null ? at - state.outbox.firstSeenAt : undefined
      })
    }
    return result
  }
  const settleUnreadCheck = (at, snapshot) => {
    const due = unreadCheck.peekDue(at)
    if (!due) return false
    const result = unreadCheck.takeDue(at, { canFire: true })
    for (const skipped of result.skipped) {
      logger.info('unread_check_skipped', {
        unreadCheckId: skipped.id, scheduledAt: skipped.at, reason: skipped.reason
      })
    }
    const event = result.events[0]
    if (!event) return false
    const unread = snapshot?.targetUnread === true
    logger.info('unread_check', {
      unreadCheckId: event.id, scheduledAt: event.scheduledAt,
      state: snapshot?.state, unread
    })
    if (!unread || snapshot.state === 'ok' || state.building !== null || state.outbox !== null) return false
    if (!monitor.noticeUnread(at)) return false
    state.unreadNotified = true
    monitor.save()
    logger.info('unread_check_reminder', {
      unreadCheckId: event.id, batchId: state.building?.batchId ?? null
    })
    return true
  }
  const settleProactive = (at, canFire, skipReason) => {
    const result = proactive.takeDue(at, { canFire, skipReason })
    for (const skipped of result.skipped) {
      logger.info('proactive_skipped', {
        proactiveId: skipped.id, scheduledAt: skipped.at, window: skipped.window,
        reason: skipped.reason, at
      })
    }
    for (const event of result.events) {
      logger.info('proactive_ready', { proactiveId: event.id, scheduledAt: event.scheduledAt, day: event.day })
      send(event)
    }
    return result
  }

  let inputBuffer = ''
  const onInput = chunk => {
    try {
      inputBuffer += chunk.toString('utf8')
      if (inputBuffer.length > 65536) throw new Error('worker control line exceeded 64 KiB')
      let newline
      while ((newline = inputBuffer.indexOf('\n')) >= 0) {
        const line = inputBuffer.slice(0, newline).trim()
        inputBuffer = inputBuffer.slice(newline + 1)
        if (!line) continue
        const message = JSON.parse(line)
        if (message && message.type === 'shutdown') {
          stopRequested = true
          continue
        }
        if (!message || message.type !== 'decision' || typeof message.batchId !== 'string') continue
        const proactiveId = message.batchId.startsWith('proactive-')
        if (message.action === 'ack') {
          if (proactiveId) {
            logger.info('proactive_host_ack', { proactiveId: message.batchId })
          } else {
            const matched = monitor.ack(message.batchId, now())
            logger.info('host_ack', { batchId: message.batchId, matched })
            if (matched) pump(now())
          }
        } else if (message.action === 'nack') {
          if (proactiveId) {
            logger.warn('proactive_host_nack', {
              proactiveId: message.batchId,
              code: typeof message.code === 'string' ? message.code.slice(0, 80) : undefined
            })
          } else {
            const matched = monitor.nack(message.batchId, now())
            logger.info('host_nack', {
              batchId: message.batchId, matched,
              code: typeof message.code === 'string' ? message.code.slice(0, 80) : undefined
            })
          }
        }
      }
    } catch (error) {
      logger.warn('control_frame_rejected', { error: safeError(error) })
      inputBuffer = ''
    }
  }
  stdin?.on('data', onInput)
  stdin?.on('error', error => {
    logger.warn('stdin_error', { error: safeError(error) })
    stopRequested = true
  })
  stdin?.resume?.()

  const onStop = () => { stopRequested = true }
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP']
  for (const signal of signals) process.on(signal, onStop)

  let fatalHandler
  if (options.installFatalHandlers !== false) {
    fatalHandler = error => {
      try { logger.error('fatal', { error: safeError(error) }) } catch {}
      try { process.stderr.write(`[qq-private-chat-bridge worker] ${safeError(error)}\n`) } catch {}
      stopRequested = true
      process.exitCode = 1
      // A truly unexpected bug must not leave a half-live worker behind.
      setTimeout(() => process.exit(1), 50).unref()
    }
    process.on('uncaughtException', fatalHandler)
    process.on('unhandledRejection', fatalHandler)
  }

  send({ type: 'hello', protocol: 1, workerPid: process.pid, startedAt: now() })
  status('warming_up', `waiting ${config.warmupMs}ms before the first QQ read`)
  let nextPollAt = now() + config.warmupMs
  let connectionBackoff = config.retryBaseMs
  let notReadyBackoff = config.retryBaseMs
  let failureBackoff = config.retryBaseMs

  const disposeClient = async () => {
    const old = client
    client = undefined
    observer = undefined
    if (old) {
      try { await old.dispose() } catch (error) { logger.warn('helper_dispose_failed', { error: safeError(error) }) }
    }
  }

  try {
    while (!stopRequested) {
      const at = now()
      pump(at)
      const planChange = proactive.ensureDay(at)
      if (planChange.created) logger.info('proactive_plan', { schedule: proactive.summary() })
      const dueProactive = proactive.peekDue(at)
      if (dueProactive && at - dueProactive.at <= config.proactiveLatenessMs) {
        nextPollAt = Math.min(nextPollAt, at)
      }
      const unreadCheckPlan = unreadCheck.ensureDay(at)
      if (unreadCheckPlan.created) logger.info('unread_check_plan', { schedule: unreadCheck.summary() })
      const dueUnreadCheck = unreadCheck.peekDue(at)
      if (dueUnreadCheck) {
        if (at - dueUnreadCheck.at <= config.proactiveLatenessMs) {
          nextPollAt = Math.min(nextPollAt, at)
        } else {
          const missed = unreadCheck.takeDue(at, { canFire: false })
          for (const skipped of missed.skipped) {
            logger.info('unread_check_skipped', {
              unreadCheckId: skipped.id, scheduledAt: skipped.at, reason: skipped.reason
            })
          }
        }
      }
      if (now() >= nextPollAt) {
        if (!client) {
          status('connecting_helper')
          try {
            const nextClient = createClient()
            await nextClient.connect()
            if (!nextClient) throw new Error('client factory returned no client')
            client = nextClient
            observer = createObserver(nextClient)
            connectionBackoff = config.retryBaseMs
            logger.info('helper_connected', { phase: 'connected' })
          } catch (error) {
            logger.error('helper_connect_failed', { error: safeError(error) })
            await disposeClient()
            status('helper_error', 'native helper handshake or startup failed; retrying with backoff')
            nextPollAt = now() + connectionBackoff
            logger.info('poll', { phase: monitor.phase(now()), state: 'helper_error', intervalMs: connectionBackoff })
            settleProactive(now(), false, 'helper_error')
            connectionBackoff = Math.min(connectionBackoff * 2, config.retryMaxMs)
            await sleep(Math.max(10, Math.min(250, nextPollAt - now())))
            continue
          }
        }
        let snapshot
        try {
          snapshot = await observer.read()
        } catch (error) {
          logger.error('poll_error', { error: safeError(error), phase: monitor.phase(now()) })
          status('helper_error', 'native helper read failed; reconnecting with backoff')
          await disposeClient()
          nextPollAt = now() + failureBackoff
          logger.info('poll', { phase: monitor.phase(now()), state: 'helper_error', intervalMs: failureBackoff })
          settleProactive(now(), false, 'helper_error')
          failureBackoff = Math.min(failureBackoff * 2, config.retryMaxMs)
          await sleep(Math.max(10, Math.min(250, nextPollAt - now())))
          continue
        }
        const atRead = now()
        failureBackoff = config.retryBaseMs
        const scheduledUnreadReminder = settleUnreadCheck(atRead, snapshot)
        if (snapshot.state === 'ok') {
          notReadyBackoff = config.retryBaseMs
          let result
          if (state.unreadNotified === true) {
            // An unread-list reminder already woke B; the newly opened chat
            // now exposes the same messages. Absorb them without a second wake.
            monitor.rebaseline(snapshot.messages)
            state.unreadNotified = false
            monitor.save()
            result = {
              baselined: false, resynced: false, newIncoming: 0, newOutgoing: 0,
              phase: monitor.phase(atRead), unreadRebaselined: true
            }
            logger.info('unread_snapshot_absorbed', { visibleMessages: snapshot.messages.length })
          } else {
            result = monitor.observe(snapshot.messages, atRead)
          }
          const advanced = pump(atRead)
          const phase = monitor.phase(atRead)
          const intervalMs = monitor.interval(atRead)
          nextPollAt = atRead + intervalMs
          const busy = state.building !== null || state.outbox !== null
          settleProactive(atRead, !busy, busy ? 'pending_batch' : 'eligible')
          logger.info('poll', {
            phase,
            state: 'ok',
            intervalMs,
            activeUntil: state.activeUntil > atRead ? state.activeUntil : undefined,
            visibleMessages: snapshot.messages.length,
            newIncoming: result.newIncoming,
            newOutgoing: result.newOutgoing,
            baselined: result.baselined,
            resynced: result.resynced,
            wakeQueued: result.wakeQueued === true,
            building: state.building !== null,
            outbox: state.outbox !== null,
            emitted: advanced.emitted,
            unreadRebaselined: result.unreadRebaselined === true
          })
          if (result.unreadRebaselined) status('watching', 'unread reminder already sent; conversation snapshot absorbed without a second wake')
          else if (result.baselined) status('watching', `initial ${peerLabel} conversation baseline captured; old history ignored`)
          else if (result.resynced) status('active', result.wakeQueued
            ? 'message-list overlap lost; wake queued for target to verify QQ'
            : 'message-list overlap lost; rebaselined while a wake was already pending')
          else if (result.newIncoming > 0) status('active', `observed ${result.newIncoming} new incoming message(s)`)
          else if (result.newOutgoing > 0) status('active', `observed ${result.newOutgoing} new outgoing message(s)`)
          else if (phase === 'active') status('active', 'within active window')
          else status('watching', `${peerLabel} conversation open; idle polling`)
        } else {
          let unreadNoticeCreated = scheduledUnreadReminder
          if (snapshot.targetUnread === true) {
            if (state.unreadNotified !== true && state.building === null && state.outbox === null) {
              unreadNoticeCreated = monitor.noticeUnread(atRead)
              if (unreadNoticeCreated) {
                state.unreadNotified = true
                monitor.save()
                logger.info('unread_notified', {
                  state: snapshot.state, batchId: state.building?.batchId ?? null
                })
              }
            }
          } else if (snapshot.targetUnread === false && state.unreadNotified === true) {
            state.unreadNotified = false
            monitor.save()
            logger.info('unread_cleared', { state: snapshot.state })
          }
          const detail = unreadNoticeCreated
            ? 'unread marker for the configured peer; generic reminder queued'
            : snapshot.state === 'wrong_conversation'
            ? 'top conversation title is not the configured peer; message rows ignored'
            : snapshot.state === 'qq_minimized'
              ? 'QQ window is minimized or not on screen'
              : snapshot.state === 'session_locked'
                ? 'desktop session is locked'
                : snapshot.state === 'login_page'
                  ? 'QQ is not on a logged-in conversation page'
                  : snapshot.state === 'conversation_not_open'
                    ? 'no conversation is open in QQ'
                    : snapshot.state === 'qq_not_running'
                      ? 'QQ application or window is not available'
                      : snapshot.state === 'incomplete_tree'
                        ? 'accessibility tree was truncated or partially unreadable; no state update'
                        : snapshot.state === 'tree_too_large'
                          ? 'accessibility tree exceeded the configured bound; no state update'
                          : 'conversation is not readable'
          status(snapshot.state, detail)
          nextPollAt = atRead + notReadyBackoff
          const busy = state.building !== null || state.outbox !== null
          const loggedIn = isQqLoggedInState(snapshot.state)
          settleProactive(atRead, loggedIn && !busy,
            busy ? 'pending_batch' : loggedIn ? 'eligible' : snapshot.state)
          logger.info('poll', {
            phase: monitor.phase(atRead),
            state: snapshot.state,
            intervalMs: notReadyBackoff
          })
          notReadyBackoff = Math.min(notReadyBackoff * 2, config.retryMaxMs)
        }
      }
      const wakeAt = Math.min(nextPollAt, monitor.nextWakeAt(), proactive.nextWakeAt(now()), unreadCheck.nextWakeAt(now()))
      const delay = Number.isFinite(wakeAt) ? Math.max(10, wakeAt - now()) : 250
      await sleep(Math.min(250, delay))
    }
  } finally {
    for (const signal of signals) process.off(signal, onStop)
    if (fatalHandler) {
      process.off('uncaughtException', fatalHandler)
      process.off('unhandledRejection', fatalHandler)
    }
    stdin?.off('data', onInput)
    try { stdin?.pause?.() } catch {}
    status('stopped', 'worker loop ended')
    await disposeClient()
  }
  return process.exitCode ?? 0
}
