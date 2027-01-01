import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import path from 'node:path'

import { workerConfigOf } from './config.js'
import { readJsonSync, writeJsonAtomicSync } from './log.js'
import { BATCH_MESSAGE_BODY_PRESET, PROACTIVE_MESSAGE_BODY_PRESET, renderMessageTemplate } from './wake-messages.js'

function safeError (error) {
  if (error instanceof Error) return `${error.name}: ${error.message}`.slice(0, 1000)
  return String(error).slice(0, 1000)
}

function validMillis (value) {
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined
}

/** Validate a worker batch before it is allowed anywhere near agent.followup. */
export function validateBatch (raw, config) {
  if (!raw || typeof raw !== 'object' || raw.type !== 'batch') throw new Error('not a batch frame')
  if (typeof raw.batchId !== 'string' || !/^[A-Za-z0-9_.:-]{8,80}$/.test(raw.batchId)) {
    throw new Error('invalid batchId')
  }
  if (raw.peerName !== config.peerName) throw new Error('batch peer does not match configured peer')
  if (!Array.isArray(raw.messages) || raw.messages.length < 1 || raw.messages.length > config.maxBatchMessages) {
    throw new Error('invalid batch message count')
  }
  const messages = raw.messages.map((text, index) => {
    if (typeof text !== 'string') throw new Error(`batch message ${index} is not text`)
    const trimmed = text.trim()
    if (trimmed.length === 0) throw new Error(`batch message ${index} is empty`)
    if (trimmed.length > config.maxMessageChars) throw new Error(`batch message ${index} is too long`)
    return trimmed
  })
  return {
    batchId: raw.batchId,
    peerName: raw.peerName,
    messages,
    firstSeenAt: validMillis(raw.firstSeenAt),
    lastSeenAt: validMillis(raw.lastSeenAt)
  }
}

/** Deterministic message id lets a restarted Host recognise a wake already in the target log. */
export function messageIdForBatch (batchId) {
  const hex = createHash('sha256').update(`dsh-qq-private-message:${batchId}`, 'utf8').digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

/** The notification is a regular, fully identified user-role message — never a bare content object. */
export function makeHostMessage (batch, config = {}) {
  const peer = typeof batch.peerName === 'string' && batch.peerName.trim()
    ? batch.peerName.trim().replace(/[\r\n]+/g, ' ')
    : '对方'
  const custom = typeof config.batchMessageBody === 'string' ? config.batchMessageBody.trim() : ''
  const bodyTemplate = custom.length > 0 ? custom : BATCH_MESSAGE_BODY_PRESET
  const body = renderMessageTemplate(bodyTemplate, {
    peerName: peer,
    batchId: batch.batchId
  }).trim()
  const marker = `[dsh-qq-private-batch:${batch.batchId}]`
  const includeHeader = config.batchMessageHeaderEnabled !== false
  const includeFooter = config.batchMessageFooterEnabled !== false
  const text = [
    ...(includeHeader ? [`${marker}\n【QQ 新消息提醒】\n`] : []),
    body,
    ...(includeFooter
      ? [`\n\n批次 ID：${batch.batchId}\n[批次结束 dsh-qq-private-batch:${batch.batchId}]`]
      : [])
  ].join('')
  return {
    id: messageIdForBatch(batch.batchId),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'user' }
  }
}

function shanghaiMinuteLabel (ms) {
  const date = new Date(ms + 8 * 60 * 60 * 1000)
  const pad = value => String(value).padStart(2, '0')
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`
}

/** Validate a worker-scheduled proactive opportunity before it reaches followup. */
export function validateProactiveFrame (raw) {
  if (!raw || typeof raw !== 'object' || raw.type !== 'proactive') throw new Error('not a proactive frame')
  if (typeof raw.id !== 'string' || !/^proactive-\d{8}-\d{1,2}-[0-9a-f]{6,32}$/.test(raw.id)) {
    throw new Error('invalid proactive id')
  }
  if (!Number.isFinite(raw.scheduledAt) || raw.scheduledAt <= 0) throw new Error('invalid proactive scheduledAt')
  return { type: 'proactive', id: raw.id, scheduledAt: Math.floor(raw.scheduledAt) }
}

/**
 * A proactive opportunity is explicitly NOT a new peer message. The target still
 * has to inspect QQ and may choose not to send anything.
 */
export function makeProactiveMessage (event, config = {}) {
  const options = typeof config === 'string' ? { peerName: config } : (config ?? {})
  const peer = typeof options.peerName === 'string' && options.peerName.trim()
    ? options.peerName.trim().replace(/[\r\n]+/g, ' ')
    : '对方'
  const scheduledTime = shanghaiMinuteLabel(event.scheduledAt)
  const custom = typeof options.proactiveMessageBody === 'string' ? options.proactiveMessageBody.trim() : ''
  const bodyTemplate = custom.length > 0 ? custom : PROACTIVE_MESSAGE_BODY_PRESET
  const body = renderMessageTemplate(bodyTemplate, {
    peerName: peer,
    proactiveId: event.id,
    scheduledTime
  }).trim()
  const marker = `[dsh-qq-proactive:${event.id}]`
  const includeHeader = options.proactiveMessageHeaderEnabled !== false
  const includeFooter = options.proactiveMessageFooterEnabled !== false
  const text = [
    ...(includeHeader ? [`${marker}\n【QQ 主动聊天机会（不是 ${peer} 的新消息）】\n`] : []),
    body,
    ...(includeFooter
      ? [`\n\n主动机会 ID：${event.id}\n计划时间：${scheduledTime}（Asia/Shanghai）\n[主动机会结束 dsh-qq-proactive:${event.id}]`]
      : [])
  ].join('')
  return {
    id: messageIdForBatch(event.id),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'user' }
  }
}

function textOfMessage (message) {
  if (!message || !Array.isArray(message.content)) return ''
  return message.content.filter(block => block && block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text).join('\n')
}

/** Search only the configured target agent's inbox/log for this deterministic message id. */
export function agentAlreadyHasMessage (agent, messageId) {
  try {
    const inbox = agent?.inbox
    for (const queue of [inbox?.nextTurn, inbox?.nextStep]) {
      if (Array.isArray(queue) && queue.some(message => message?.id === messageId)) return true
    }
    const events = agent?.session?.ownEvents?.()
    if (Array.isArray(events)) {
      for (const event of events) {
        if (event?.type !== 'user/message' && event?.type !== 'inbox/spliced') continue
        const data = event.data
        if (data?.id === messageId) return true
        if (Array.isArray(data?.messages) && data.messages.some(message => message?.id === messageId)) return true
      }
    }
  } catch {
    // The durable ledger is still checked first; an unexpected session shape
    // must not crash the host callback.
  }
  return false
}

/**
 * Host-side supervisor. It owns worker lifecycle, protocol validation, durable
 * delivery ledger, followup calls, acknowledgements and restart backoff. It
 * never imports or exposes the native helper protocol from this process.
 */
export class Supervisor {
  constructor ({
    config,
    stateDir,
    helperPath,
    workerPath,
    agents,
    sessionServices = {},
    logger,
    spawnImpl = spawn,
    execPath = process.execPath,
    env = process.env,
    now = () => Date.now(),
    timer = setTimeout,
    clearTimer = clearTimeout
  }) {
    this.config = config
    this.stateDir = stateDir
    this.helperPath = helperPath
    this.workerPath = workerPath
    this.agents = agents
    this.sessionServices = sessionServices
    this.logger = logger
    this.spawnImpl = spawnImpl
    this.execPath = execPath
    this.env = env
    this.now = now
    this.timer = timer
    this.clearTimer = clearTimer
    this.workerConfigPath = path.join(stateDir, 'worker-config.json')
    this.ledgerPath = path.join(stateDir, 'host-state.json')
    this.delivered = new Map()
    this.processing = new Set()
    this.child = undefined
    this.generation = 0
    this.stdoutBuffers = new Map()
    this.restartTimer = undefined
    this.restartAttempts = 0
    this.started = false
    this.stopping = false
    this.stopPromise = undefined
    this.lastStatus = undefined
    this.loadLedger()
  }

  loadLedger () {
    try {
      const raw = readJsonSync(this.ledgerPath)
      if (raw && raw.version === 1 && raw.delivered && typeof raw.delivered === 'object') {
        for (const [batchId, entry] of Object.entries(raw.delivered)) {
          if (typeof batchId === 'string' && entry && typeof entry === 'object') this.delivered.set(batchId, entry)
        }
      }
    } catch (error) {
      this.logger?.warn?.('host_ledger_unreadable', { error: safeError(error) })
    }
  }

  saveLedger () {
    try {
      const entries = [...this.delivered.entries()]
        .sort((a, b) => String(a[1].deliveredAt).localeCompare(String(b[1].deliveredAt)))
        .slice(-500)
      this.delivered = new Map(entries)
      writeJsonAtomicSync(this.ledgerPath, {
        version: 1,
        delivered: Object.fromEntries(this.delivered)
      })
      return true
    } catch (error) {
      this.logger?.error?.('host_ledger_write_failed', { error: safeError(error) })
      return false
    }
  }

  recordDelivered (batchId, entry) {
    this.delivered.set(batchId, { ...entry, deliveredAt: new Date(this.now()).toISOString() })
    return this.saveLedger()
  }

  writeWorkerConfig () {
    try {
      writeJsonAtomicSync(this.workerConfigPath, workerConfigOf(this.config, {
        stateDir: this.stateDir,
        helperPath: this.helperPath
      }))
      return true
    } catch (error) {
      this.logger?.error?.('worker_config_write_failed', { error: safeError(error) })
      return false
    }
  }

  async start () {
    if (this.started) return
    this.started = true
    this.stopping = false
    if (!this.writeWorkerConfig()) {
      this.started = false
      return
    }
    this.spawnWorker('start')
  }

  spawnWorker (reason) {
    if (this.stopping || this.child || !this.started) return
    const generation = ++this.generation
    let child
    try {
      child = this.spawnImpl(this.execPath, [this.workerPath, '--config', this.workerConfigPath], {
        cwd: path.dirname(this.workerPath),
        env: {
          ...this.env,
          ELECTRON_RUN_AS_NODE: '1',
          DSH_QQ_PRIVATE_CHAT_WORKER: '1'
        },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true
      })
    } catch (error) {
      this.logger?.error?.('worker_spawn_failed', { reason, error: safeError(error) })
      this.scheduleRestart('spawn_failed')
      return
    }
    this.child = child
    this.lastStatus = undefined
    this.stdoutBuffers.set(generation, '')
    this.logger?.info?.('worker_spawned', {
      generation, workerPid: child.pid, reason,
      execPath: path.basename(this.execPath)
    })
    try {
      child.stdout?.setEncoding?.('utf8')
      child.stderr?.setEncoding?.('utf8')
      child.stdout?.on('data', chunk => {
        try { this.onStdout(generation, chunk) } catch (error) {
          this.logger?.error?.('worker_stdout_handler_failed', { error: safeError(error) })
        }
      })
      child.stderr?.on('data', chunk => {
        try {
          const text = String(chunk).trim()
          if (text) this.logger?.warn?.('worker_stderr', { generation, text: text.slice(-1000) })
        } catch (error) { this.logger?.error?.('worker_stderr_handler_failed', { error: safeError(error) }) }
      })
      child.stdin?.on('error', error => {
        try { this.logger?.warn?.('worker_stdin_error', { generation, error: safeError(error) }) } catch {}
      })
      child.on('error', error => {
        try {
          this.logger?.error?.('worker_process_error', { generation, error: safeError(error) })
          if (this.child === child) this.child = undefined
          if (!this.stopping) this.scheduleRestart('process_error')
        } catch {}
      })
      child.on('exit', (code, signal) => {
        try {
          this.logger?.warn?.('worker_exited', { generation, code, signal, stopping: this.stopping })
          this.stdoutBuffers.delete(generation)
          if (this.child === child) this.child = undefined
          if (!this.stopping) this.scheduleRestart('exited')
        } catch (error) { this.logger?.error?.('worker_exit_handler_failed', { error: safeError(error) }) }
      })
    } catch (error) {
      this.logger?.error?.('worker_listener_setup_failed', { generation, error: safeError(error) })
      this.child = undefined
      try { child.kill() } catch {}
      if (!this.stopping) this.scheduleRestart('listener_setup_failed')
    }
  }

  scheduleRestart (reason) {
    if (this.stopping || this.restartTimer || !this.started) return
    const delayMs = Math.min(this.config.restartBaseMs * (2 ** Math.min(this.restartAttempts, 10)), this.config.restartMaxMs)
    this.restartAttempts++
    this.logger?.warn?.('worker_restart_scheduled', { reason, delayMs, attempt: this.restartAttempts })
    this.restartTimer = this.timer(() => {
      this.restartTimer = undefined
      try { this.spawnWorker('restart') } catch (error) { this.logger?.error?.('worker_restart_throw', { error: safeError(error) }) }
    }, delayMs)
  }

  onStdout (generation, chunk) {
    if (generation !== this.generation) return
    let buffer = (this.stdoutBuffers.get(generation) ?? '') + String(chunk)
    if (buffer.length > 1024 * 1024) {
      this.logger?.error?.('worker_protocol_overflow', { generation })
      this.stdoutBuffers.set(generation, '')
      this.invalidateWorker(generation, 'stdout_overflow')
      return
    }
    let newline
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline).trim()
      buffer = buffer.slice(newline + 1)
      if (!line) continue
      let message
      try {
        message = JSON.parse(line)
      } catch (error) {
        this.logger?.error?.('worker_protocol_invalid_json', { generation, error: safeError(error) })
        this.stdoutBuffers.set(generation, '')
        this.invalidateWorker(generation, 'invalid_json')
        return
      }
      this.handleFrame(generation, message)
    }
    this.stdoutBuffers.set(generation, buffer)
  }

  invalidateWorker (generation, reason) {
    if (generation !== this.generation) return
    this.logger?.error?.('worker_invalid', { generation, reason })
    try { this.child?.kill() } catch {}
  }

  handleFrame (generation, message) {
    if (generation !== this.generation) return
    if (!message || typeof message !== 'object') {
      this.invalidateWorker(generation, 'non_object_frame')
      return
    }
    try {
      if (message.type === 'hello') {
        if (message.protocol !== 1) { this.invalidateWorker(generation, 'unsupported_worker_protocol'); return }
        this.logger?.info?.('worker_hello', { generation, workerPid: message.workerPid, startedAt: message.startedAt })
        return
      }
      if (message.type === 'status') {
        if (typeof message.state !== 'string' || message.state.length > 80) return
        const detail = typeof message.detail === 'string' ? message.detail.slice(0, 300) : ''
        const key = `${message.state}\0${detail}`
        if (key !== this.lastStatus) {
          this.lastStatus = key
          this.logger?.info?.('worker_status', { state: message.state, detail, workerPid: message.workerPid })
        }
        // Backoff resets only after the worker has reached a healthy QQ read,
        // not merely after it managed to print hello before crash-looping.
        if (message.state === 'watching' || message.state === 'active') this.restartAttempts = 0
        return
      }
      if (message.type === 'batch') {
        void this.handleBatch(message).catch(error => {
          this.logger?.error?.('batch_unexpected_error', { batchId: message.batchId, error: safeError(error) })
        })
        return
      }
      if (message.type === 'proactive') {
        void this.handleProactive(message).catch(error => {
          this.logger?.error?.('proactive_unexpected_error', { proactiveId: message.id, error: safeError(error) })
        })
        return
      }
      this.logger?.warn?.('worker_frame_ignored', { frameType: typeof message.type === 'string' ? message.type.slice(0, 80) : 'unknown' })
    } catch (error) {
      this.logger?.error?.('worker_frame_handler_failed', { error: safeError(error) })
    }
  }

  sendToWorker (message) {
    const child = this.child
    if (!child?.stdin || child.stdin.destroyed || !child.stdin.writable) return false
    try {
      child.stdin.write(JSON.stringify(message) + '\n', error => {
        if (error) {
          try { this.logger?.warn?.('worker_decision_write_failed', { error: safeError(error) }) } catch {}
        }
      })
      return true
    } catch (error) {
      this.logger?.warn?.('worker_decision_write_throw', { error: safeError(error) })
      return false
    }
  }

  ack (batchId) {
    const sent = this.sendToWorker({ type: 'decision', action: 'ack', batchId })
    this.logger?.info?.('host_ack', { batchId, sent })
    return sent
  }

  nack (batchId, code) {
    const sent = this.sendToWorker({ type: 'decision', action: 'nack', batchId, code })
    this.logger?.info?.('host_nack', { batchId, code, sent })
    return sent
  }

  presetAndTitle (agent) {
    try {
      const projection = this.sessionServices?.sessionProjections?.getProjections?.(agent?.session)
      const values = projection?.values ?? {}
      return {
        preset: typeof values.agentPreset === 'string' ? values.agentPreset : undefined,
        title: typeof values.title === 'string' ? values.title : undefined
      }
    } catch (error) {
      this.logger?.warn?.('target_projection_read_failed', { error: safeError(error) })
      return {}
    }
  }

  async handleBatch (raw) {
    let batch
    try {
      batch = validateBatch(raw, this.config)
    } catch (error) {
      this.logger?.error?.('batch_rejected', { error: safeError(error), batchId: typeof raw?.batchId === 'string' ? raw.batchId.slice(0, 80) : undefined })
      if (raw && typeof raw.batchId === 'string' && /^[A-Za-z0-9_.:-]{8,80}$/.test(raw.batchId)) this.nack(raw.batchId, 'invalid_batch')
      return
    }
    const batchId = batch.batchId
    if (this.stopping) return
    if (this.delivered.has(batchId)) {
      this.ack(batchId)
      this.logger?.info?.('batch_deduplicated_by_ledger', { batchId, targetSessionId: this.config.targetSessionId })
      return
    }
    if (this.processing.has(batchId)) {
      this.logger?.info?.('batch_duplicate_inflight', { batchId })
      return
    }
    this.processing.add(batchId)
    try {
      let agent
      try {
        // This is the ONLY agent lookup in the plugin. It never iterates live
        // agents and never falls back to the current/initiating agent.
        agent = this.agents?.get?.(this.config.targetSessionId)
      } catch (error) {
        this.logger?.error?.('target_lookup_failed', { error: safeError(error) })
      }
      if (!agent) {
        this.nack(batchId, 'target_not_live')
        this.logger?.warn?.('batch_target_not_live', { batchId, targetSessionId: this.config.targetSessionId })
        return
      }
      if (typeof agent.followup !== 'function') {
        this.nack(batchId, 'target_followup_missing')
        this.logger?.error?.('batch_target_followup_missing', { batchId })
        return
      }
      const { preset, title } = this.presetAndTitle(agent)
      if (preset !== undefined && preset !== this.config.expectedAgentPreset) {
        this.nack(batchId, 'wrong_agent_preset')
        this.logger?.error?.('batch_wrong_agent_preset', {
          batchId, targetSessionId: this.config.targetSessionId, preset
        })
        return
      }
      if (this.config.targetSessionTitle && title !== undefined && title !== this.config.targetSessionTitle) {
        this.nack(batchId, 'target_title_mismatch')
        this.logger?.error?.('batch_target_title_mismatch', { batchId, targetSessionId: this.config.targetSessionId })
        return
      }
      const messageId = messageIdForBatch(batchId)
      if (agentAlreadyHasMessage(agent, messageId)) {
        this.recordDelivered(batchId, {
          messageId, targetSessionId: this.config.targetSessionId, source: 'target-session-marker'
        })
        this.ack(batchId)
        this.logger?.info?.('batch_deduplicated_in_target_session', {
          batchId, messageId, targetSessionId: this.config.targetSessionId
        })
        return
      }

      try {
        await Promise.resolve(agent.followup(makeHostMessage(batch, this.config)))
      } catch (error) {
        this.nack(batchId, 'followup_failed')
        this.logger?.error?.('batch_followup_failed', {
          batchId, targetSessionId: this.config.targetSessionId, error: safeError(error)
        })
        return
      }
      this.recordDelivered(batchId, {
        messageId, targetSessionId: this.config.targetSessionId, source: 'followup-accepted'
      })
      this.ack(batchId)
      this.logger?.info?.('batch_woke_target', {
        batchId, targetSessionId: this.config.targetSessionId,
        messageId, incomingCount: batch.messages.length
      })
    } catch (error) {
      this.logger?.error?.('batch_handler_failed', { batchId, error: safeError(error) })
      try { this.nack(batchId, 'handler_error') } catch {}
    } finally {
      this.processing.delete(batchId)
    }
  }

  async handleProactive (raw) {
    let event
    try {
      event = validateProactiveFrame(raw)
    } catch (error) {
      this.logger?.error?.('proactive_rejected', {
        error: safeError(error),
        proactiveId: typeof raw?.id === 'string' ? raw.id.slice(0, 100) : undefined
      })
      return
    }
    const id = event.id
    if (this.stopping) return
    if (!this.config.proactiveEnabled) {
      this.logger?.warn?.('proactive_ignored_disabled', { proactiveId: id })
      return
    }
    if (this.delivered.has(id)) {
      this.ack(id)
      this.logger?.info?.('proactive_deduplicated_by_ledger', { proactiveId: id, targetSessionId: this.config.targetSessionId })
      return
    }
    if (this.processing.has(id)) {
      this.logger?.info?.('proactive_duplicate_inflight', { proactiveId: id })
      return
    }
    this.processing.add(id)
    try {
      let agent
      try {
        // Same unique lookup as an inbound batch: never the current/creator agent.
        agent = this.agents?.get?.(this.config.targetSessionId)
      } catch (error) {
        this.logger?.error?.('proactive_target_lookup_failed', { error: safeError(error) })
      }
      if (!agent) {
        this.ack(id)
        this.logger?.warn?.('proactive_skipped_target_not_live', { proactiveId: id, targetSessionId: this.config.targetSessionId })
        return
      }
      if (typeof agent.followup !== 'function') {
        this.ack(id)
        this.logger?.error?.('proactive_target_followup_missing', { proactiveId: id })
        return
      }
      const { preset, title } = this.presetAndTitle(agent)
      if (preset !== undefined && preset !== this.config.expectedAgentPreset) {
        this.ack(id)
        this.logger?.error?.('proactive_wrong_agent_preset', {
          proactiveId: id, targetSessionId: this.config.targetSessionId, preset
        })
        return
      }
      if (this.config.targetSessionTitle && title !== undefined && title !== this.config.targetSessionTitle) {
        this.ack(id)
        this.logger?.error?.('proactive_target_title_mismatch', { proactiveId: id, targetSessionId: this.config.targetSessionId })
        return
      }
      const messageId = messageIdForBatch(id)
      if (agentAlreadyHasMessage(agent, messageId)) {
        this.recordDelivered(id, {
          messageId, targetSessionId: this.config.targetSessionId, source: 'proactive-target-session-marker',
          scheduledAt: event.scheduledAt
        })
        this.ack(id)
        this.logger?.info?.('proactive_deduplicated_in_target_session', {
          proactiveId: id, messageId, targetSessionId: this.config.targetSessionId
        })
        return
      }

      try {
        await Promise.resolve(agent.followup(makeProactiveMessage(event, this.config)))
      } catch (error) {
        this.nack(id, 'proactive_followup_failed')
        this.logger?.error?.('proactive_followup_failed', {
          proactiveId: id, targetSessionId: this.config.targetSessionId, error: safeError(error)
        })
        return
      }
      this.recordDelivered(id, {
        messageId, targetSessionId: this.config.targetSessionId,
        source: 'proactive-followup-accepted', scheduledAt: event.scheduledAt
      })
      this.ack(id)
      this.logger?.info?.('proactive_woke_target', {
        proactiveId: id, targetSessionId: this.config.targetSessionId,
        messageId, scheduledAt: event.scheduledAt
      })
    } catch (error) {
      this.logger?.error?.('proactive_handler_failed', { proactiveId: id, error: safeError(error) })
      try { this.nack(id, 'handler_error') } catch {}
    } finally {
      this.processing.delete(id)
    }
  }

  async stop () {
    if (this.stopPromise) return this.stopPromise
    this.stopping = true
    this.started = false
    if (this.restartTimer) {
      this.clearTimer(this.restartTimer)
      this.restartTimer = undefined
    }
    const child = this.child
    this.child = undefined
    this.stopPromise = (async () => {
      if (!child) return
      try { child.stdin?.write('{"type":"shutdown"}\n') } catch {}
      try { child.stdin?.end() } catch {}
      const exited = new Promise(resolve => {
        if (child.exitCode !== null || child.signalCode !== null) { resolve(); return }
        let settled = false
        const done = () => { if (settled) return; settled = true; this.clearTimer(timer); resolve() }
        const timer = this.timer(() => {
          try { child.kill() } catch {}
          done()
        }, Math.max(1000, this.config.helperGraceMs))
        child.once('exit', done)
        child.once('error', done)
      })
      await exited
    })()
    return this.stopPromise
  }
}

export function createSupervisor (options) {
  return new Supervisor(options)
}
