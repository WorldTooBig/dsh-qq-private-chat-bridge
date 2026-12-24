import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { extractConversation, extractConversationUnread } from './parser.js'
import { hideQqWindow, revealHiddenQqWindow } from './win32-qq-window.js'

export class HelperError extends Error {
  constructor (code, message, options) {
    super(`${code}: ${message}`, options)
    this.name = 'HelperError'
    this.code = code
  }
}

const HELPER_HELLO_CONFIG = Object.freeze({
  maxRequestBytes: 1024 * 1024,
  maxResponseBytes: 16 * 1024 * 1024,
  axTimeoutMs: 3000,
  textEventIntervalMs: 0.25,
  screenshotTimeoutMs: 5000,
  timeoutMs: 15000,
  graceMs: 3000,
  pollIntervalMs: 25,
  maxClickHoldMs: 5000,
  maxDiffNotifications: 50,
  recentActivityWindowMs: 'off',
  inputGap: {
    show: 'off',
    activate: { quietForMs: 1000, maxWaitMs: 4000, events: 'keyboard' },
    useSystemInput: { quietForMs: 500, maxWaitMs: 1000, events: 'all' }
  }
})

function errorOf (value) {
  return value instanceof Error ? value : new Error(String(value))
}

function appendTail (tail, chunk, limit = 8192) {
  const next = tail + chunk.toString('utf8')
  return next.length <= limit ? next : next.slice(-limit)
}

/** Read exactly one JSON line from the helper's launch stdout. */
function firstJsonLine (stream, timeoutMs) {
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0)
    let done = false
    const finish = (error, value) => {
      if (done) return
      done = true
      clearTimeout(timer)
      stream.off('data', onData)
      stream.off('error', onError)
      stream.off('end', onEnd)
      stream.off('close', onEnd)
      if (error) reject(error)
      else resolve(value)
    }
    const onData = chunk => {
      try {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        const newline = bytes.indexOf(10)
        buffer = newline >= 0 ? Buffer.concat([buffer, bytes.subarray(0, newline)]) : Buffer.concat([buffer, bytes])
        if (buffer.length > 8192) throw new HelperError('HELPER_PROTOCOL', 'helper readiness frame is too large')
        if (newline < 0) return
        if (newline < bytes.length - 1) throw new HelperError('HELPER_PROTOCOL', 'helper wrote unexpected data with its readiness frame')
        const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer)
        finish(undefined, JSON.parse(text))
      } catch (error) {
        finish(new HelperError('HELPER_PROTOCOL', `invalid helper readiness frame: ${errorOf(error).message}`))
      }
    }
    const onError = error => finish(new HelperError('HELPER_IO', `helper stdout failed: ${error.message}`, { cause: error }))
    const onEnd = () => finish(new HelperError('HELPER_EXITED', 'helper stdout ended before readiness'))
    const timer = setTimeout(() => finish(new HelperError('HELPER_START_TIMEOUT', `helper did not become ready within ${timeoutMs}ms`)), timeoutMs)
    stream.on('data', onData)
    stream.on('error', onError)
    stream.on('end', onEnd)
    stream.on('close', onEnd)
  })
}

function waitForExit (child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve()
  return new Promise(resolve => {
    let finished = false
    const done = () => { if (finished) return; finished = true; clearTimeout(timer); resolve() }
    const timer = setTimeout(done, timeoutMs)
    child.once('exit', done)
    child.once('error', done)
  })
}

function waitForConnect (socket, timeoutMs) {
  return new Promise((resolve, reject) => {
    let finished = false
    const done = error => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      socket.off('connect', onConnect)
      socket.off('error', onError)
      if (error) reject(error)
      else resolve()
    }
    const onConnect = () => done()
    const onError = error => done(new HelperError('HELPER_PIPE', `named pipe connect failed: ${error.message}`, { cause: error }))
    const timer = setTimeout(() => done(new HelperError('HELPER_PIPE_TIMEOUT', 'named pipe connect timed out')), timeoutMs)
    socket.once('connect', onConnect)
    socket.once('error', onError)
  })
}

/** A bounded JSONL reader; exactly one waiter is used because monitor calls are serial. */
class JsonLineReader {
  constructor (stream, maxBytes) {
    this.stream = stream
    this.maxBytes = maxBytes
    this.buffer = Buffer.alloc(0)
    this.queue = []
    this.waiters = []
    this.failure = undefined
    stream.on('data', chunk => this.onData(chunk))
    stream.on('error', error => this.fail(error))
    stream.on('end', () => this.fail(new Error('helper pipe ended')))
    stream.on('close', () => this.fail(new Error('helper pipe closed')))
  }

  onData (chunk) {
    if (this.failure) return
    try {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      this.buffer = this.buffer.length === 0 ? bytes : Buffer.concat([this.buffer, bytes])
      let newline
      while ((newline = this.buffer.indexOf(10)) >= 0) {
        const line = this.buffer.subarray(0, newline)
        this.buffer = this.buffer.subarray(newline + 1)
        if (line.length === 0) continue
        if (line.length > this.maxBytes) throw new Error('helper frame exceeds maxResponseBytes')
        const frame = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(line))
        this.deliver(frame)
      }
      if (this.buffer.length > this.maxBytes) throw new Error('helper response exceeds maxResponseBytes')
    } catch (error) {
      this.fail(new HelperError('HELPER_PROTOCOL', errorOf(error).message, { cause: error }))
    }
  }

  deliver (frame) {
    const waiter = this.waiters.shift()
    if (waiter) waiter.resolve(frame)
    else this.queue.push(frame)
  }

  fail (value) {
    if (this.failure) return
    this.failure = errorOf(value)
    for (const waiter of this.waiters.splice(0)) waiter.reject(this.failure)
  }

  next (timeoutMs) {
    if (this.queue.length > 0) return Promise.resolve(this.queue.shift())
    if (this.failure) return Promise.reject(this.failure)
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject }
      this.waiters.push(waiter)
      const timer = setTimeout(() => {
        const index = this.waiters.indexOf(waiter)
        if (index >= 0) this.waiters.splice(index, 1)
        reject(new HelperError('HELPER_TIMEOUT', `helper reply timed out after ${timeoutMs}ms`))
      }, timeoutMs)
      const originalResolve = waiter.resolve
      waiter.resolve = value => { clearTimeout(timer); originalResolve(value) }
      const originalReject = waiter.reject
      waiter.reject = value => { clearTimeout(timer); originalReject(value) }
    })
  }

  dispose () {
    this.fail(new Error('helper connection disposed'))
    this.queue.length = 0
  }
}

function writeJson (socket, value) {
  return new Promise((resolve, reject) => {
    if (!socket || socket.destroyed || !socket.writable) {
      reject(new HelperError('HELPER_PIPE', 'named pipe is not writable'))
      return
    }
    try {
      socket.write(JSON.stringify(value) + '\n', error => {
        if (error) reject(new HelperError('HELPER_IO', `named pipe write failed: ${error.message}`, { cause: error }))
        else resolve()
      })
    } catch (error) {
      reject(new HelperError('HELPER_IO', `named pipe write failed: ${errorOf(error).message}`, { cause: error }))
    }
  })
}

/**
 * Direct client for the already installed dsh-cua-windows native helper.
 * Handshake identity checks follow the helper's protocol:
 *   - the launch/ready frame's launcherId must equal the id we passed in
 *     `--instance-id`;
 *   - the hello reply's instanceId must equal the helper-owned instanceId
 *     returned in that ready frame.
 */
export class NativeHelperClient {
  constructor ({
    helperPath,
    cwd = process.cwd(),
    env = process.env,
    startTimeoutMs = 30000,
    requestTimeoutMs = 10000,
    graceMs = 3000,
    maxResponseBytes = 16 * 1024 * 1024,
    spawnImpl = spawn,
    onDiagnostic = () => {}
  }) {
    this.helperPath = helperPath
    this.cwd = cwd
    this.env = env
    this.startTimeoutMs = startTimeoutMs
    this.requestTimeoutMs = requestTimeoutMs
    this.graceMs = graceMs
    this.maxResponseBytes = maxResponseBytes
    this.spawnImpl = spawnImpl
    this.onDiagnostic = onDiagnostic
    this.child = undefined
    this.socket = undefined
    this.reader = undefined
    this.connected = false
    this.closing = false
    this.failure = undefined
    this.stderrTail = ''
    this.disposal = undefined
    this.pending = false
  }

  diagnostic (event, fields = {}) {
    try { this.onDiagnostic(event, fields) } catch {}
  }

  failConnection (error) {
    const failure = errorOf(error)
    if (!this.failure) this.failure = failure
    if (this.closing) return
    try { this.socket?.destroy(failure) } catch {}
    try { this.child?.kill() } catch {}
  }

  async connect () {
    if (this.child || this.socket) throw new HelperError('HELPER_STATE', 'helper client is already connected')
    this.closing = false
    this.failure = undefined
    let runtimeKey
    try {
      runtimeKey = createHash('sha256').update(await readFile(this.helperPath)).digest('hex')
    } catch (error) {
      throw new HelperError('HELPER_READ_FAILED', `cannot read native helper: ${errorOf(error).message}`, { cause: error })
    }
    const launcherId = randomUUID().replaceAll('-', '')
    const args = [
      '--serve', '--instance-id', launcherId, '--runtime-key', runtimeKey,
      '--connect-timeout-ms', String(this.startTimeoutMs), '--grace-ms', String(this.graceMs),
      '--host-pid', String(process.pid)
    ]
    let child
    try {
      child = this.spawnImpl(this.helperPath, args, {
        cwd: this.cwd, env: this.env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']
      })
    } catch (error) {
      throw new HelperError('HELPER_SPAWN_FAILED', errorOf(error).message, { cause: error })
    }
    this.child = child
    child.stdin?.on('error', () => {})
    child.stderr?.on('data', chunk => { this.stderrTail = appendTail(this.stderrTail, chunk) })
    child.on('error', error => this.failConnection(new HelperError('HELPER_SPAWN_ERROR', error.message, { cause: error })))
    child.on('exit', (code, signal) => {
      if (!this.closing) {
        this.failConnection(new HelperError('HELPER_EXITED', `helper exited (${code ?? 'null'}, ${signal ?? 'null'}): ${this.stderrTail.trim().slice(-1000)}`))
      }
    })
    let ready
    try {
      ready = await firstJsonLine(child.stdout, this.startTimeoutMs)
      if (!ready || ready.type !== 'ready' || ready.protocol !== 1 ||
          ready.runtimeKey !== runtimeKey || ready.launcherId !== launcherId ||
          typeof ready.instanceId !== 'string' || ready.instanceId.length === 0 ||
          typeof ready.endpoint !== 'string' || ready.endpoint.length === 0) {
        throw new HelperError('HELPER_HANDSHAKE', 'helper readiness identity does not match this launcher')
      }
      // This is the helper-owned identity used again in the hello reply.
      const helperInstanceId = ready.instanceId
      child.stdout.resume()
      child.stdout.on('data', () => this.failConnection(new HelperError('HELPER_PROTOCOL', 'helper wrote unsolicited stdout after readiness')))
      const socket = createConnection(ready.endpoint)
      this.socket = socket
      socket.on('error', error => {
        if (!this.closing) this.failure ??= new HelperError('HELPER_PIPE', error.message, { cause: error })
      })
      this.reader = new JsonLineReader(socket, this.maxResponseBytes)
      await waitForConnect(socket, Math.min(this.startTimeoutMs, 15000))
      const hello = {
        type: 'hello', protocol: 1, runtimeKey, config: { ...HELPER_HELLO_CONFIG, axTimeoutMs: Math.min(3000, this.requestTimeoutMs) }
      }
      await writeJson(socket, hello)
      const accepted = await this.reader.next(this.startTimeoutMs)
      if (!accepted || accepted.type !== 'ready' || accepted.protocol !== 1 ||
          accepted.runtimeKey !== runtimeKey || accepted.instanceId !== helperInstanceId) {
        throw new HelperError('HELPER_HANDSHAKE', 'hello reply belongs to another helper instance')
      }
      this.connected = true
      this.diagnostic('helper_connected', { launcherId, helperInstanceId })
      return { launcherId, helperInstanceId }
    } catch (error) {
      try { await this.dispose() } catch {}
      if (error instanceof HelperError) throw error
      throw new HelperError('HELPER_HANDSHAKE', errorOf(error).message, { cause: error })
    }
  }

  async request (method, params, timeoutMs = this.requestTimeoutMs) {
    if (!this.connected || this.closing) throw this.failure ?? new HelperError('HELPER_CLOSED', 'native helper is not connected')
    if (this.pending) throw new HelperError('HELPER_BUSY', 'native helper requests must be sequential')
    if (this.failure) throw this.failure
    const id = randomUUID()
    this.pending = true
    try {
      await writeJson(this.socket, { id, method, params })
      const reply = await this.reader.next(timeoutMs)
      if (!reply || reply.id !== id) throw new HelperError('HELPER_PROTOCOL', 'helper reply id does not match the request')
      if (reply.error) {
        throw new HelperError(typeof reply.error.code === 'string' ? reply.error.code : 'HELPER_ERROR',
          typeof reply.error.message === 'string' ? reply.error.message : 'native helper refused the request')
      }
      return reply.result
    } catch (error) {
      if (error instanceof HelperError && error.code === 'HELPER_TIMEOUT') this.failConnection(error)
      else if (!(error instanceof HelperError)) this.failConnection(error)
      throw errorOf(error)
    } finally {
      this.pending = false
    }
  }

  async dispose () {
    if (this.disposal) return this.disposal
    this.closing = true
    this.connected = false
    this.disposal = (async () => {
      const socket = this.socket
      const child = this.child
      this.socket = undefined
      this.child = undefined
      if (socket) {
        try { if (!socket.destroyed && socket.writable) socket.write('{"type":"close"}\n') } catch {}
        try { socket.end() } catch {}
        try { socket.destroy() } catch {}
      }
      if (this.reader) {
        this.reader.dispose()
        this.reader = undefined
      }
      if (child) {
        try { child.stdin?.end() } catch {}
        const exited = waitForExit(child, this.graceMs)
        try { child.kill() } catch {}
        await exited
      }
    })()
    return this.disposal
  }
}

/**
 * Read-only QQ observer built on the native helper. It first validates the
 * active conversation and only then returns parsed message rows.
 */
export class QqDesktopObserver {
  constructor ({ client, config, logger = { info () {}, warn () {} }, revealHiddenWindow = revealHiddenQqWindow, hideWindow = hideQqWindow }) {
    this.client = client
    this.config = config
    this.logger = logger
    this.appHandle = undefined
    this.revealHiddenWindow = revealHiddenWindow
    this.hideWindow = hideWindow
    this.pendingHideWindowId = undefined
  }

  async selectQq () {
    const findQq = apps => apps.find(app => {
      const name = app?.displayName ?? app?.name ?? ''
      const id = typeof app?.id === 'string' ? app.id : ''
      return name === 'QQ' && app?.isRunning !== false && /qq/i.test(id)
    })
    let apps = await this.client.request('listApps', {})
    if (!Array.isArray(apps)) throw new HelperError('HELPER_PROTOCOL', 'listApps did not return an array')
    let qq = findQq(apps)
    let revealed

    // A new helper only discovers visible top-level windows. Once it has
    // admitted an HWND it keeps listing it while hidden, so a worker started
    // after the window was closed to the tray needs one brief reveal.
    if (!qq) {
      try {
        revealed = await this.revealHiddenWindow()
      } catch (error) {
        this.logger.warn('qq_hidden_window_reveal_failed', {
          error: error instanceof Error ? error.message : String(error)
        })
        return false
      }
      if (!revealed?.shown) return false
      this.logger.info('qq_hidden_window_revealed', { windowId: revealed.windowId })
      apps = await this.client.request('listApps', {})
      if (!Array.isArray(apps)) throw new HelperError('HELPER_PROTOCOL', 'listApps did not return an array')
      qq = findQq(apps)
      if (!qq) {
        try { await this.hideWindow(revealed.windowId) } catch {}
        return false
      }
    }

    let selected
    try {
      selected = await this.client.request('getApp', { selector: qq.id })
    } catch (error) {
      if (revealed?.shown) {
        try { await this.hideWindow(revealed.windowId) } catch {}
      }
      throw error
    }
    if (!selected || typeof selected.appHandle !== 'string' || selected.appHandle.length === 0) {
      if (revealed?.shown) {
        try { await this.hideWindow(revealed.windowId) } catch {}
      }
      throw new HelperError('HELPER_PROTOCOL', 'getApp did not return an app handle')
    }
    this.appHandle = selected.appHandle
    if (revealed?.shown) this.pendingHideWindowId = revealed.windowId
    return true
  }

  async hideRevealedWindow () {
    const windowId = this.pendingHideWindowId
    if (!windowId) return
    this.pendingHideWindowId = undefined
    try {
      await this.hideWindow(windowId)
      this.logger.info('qq_hidden_window_rehidden', { windowId })
    } catch (error) {
      this.logger.warn('qq_hidden_window_hide_failed', {
        windowId, error: error instanceof Error ? error.message : String(error)
      })
    }
  }

  async read () {
    const capabilities = await this.client.request('getCapabilities', {})
    if (capabilities?.sessionLocked === true) return { state: 'session_locked' }
    if (!this.appHandle && !(await this.selectQq())) return { state: 'qq_not_running' }
    try {
      return await this.readAfterSelect()
    } finally {
      await this.hideRevealedWindow()
    }
  }

  async readAfterSelect () {
    let windows
    try {
      windows = await this.client.request('listWindows', { appHandle: this.appHandle })
    } catch (error) {
      this.appHandle = undefined
      throw error
    }
    if (!Array.isArray(windows)) throw new HelperError('HELPER_PROTOCOL', 'listWindows did not return an array')
    const window = windows.find(win => win && (win.appName === 'QQ' || win.title === 'QQ'))
    if (!window) {
      this.appHandle = undefined
      return { state: 'qq_not_running' }
    }
    const raw = await this.client.request('getState', {
      appHandle: this.appHandle,
      windowId: window.windowId,
      includeMenus: false,
      details: true,
      showDiff: false,
      maxElements: this.config.maxElements,
      maxDepth: this.config.maxDepth
    })
    if (!raw || typeof raw.tree !== 'string') throw new HelperError('HELPER_PROTOCOL', 'getState did not return a tree')
    if (raw.truncated === true || raw.hasUnreadableElements === true) return { state: 'incomplete_tree', windowId: window.windowId }
    if (Buffer.byteLength(raw.tree, 'utf8') > this.config.maxTreeBytes) return { state: 'tree_too_large', windowId: window.windowId }
    const parsed = extractConversation(raw.tree, { peerName: this.config.peerName, selfNames: this.config.selfNames })
    const unread = extractConversationUnread(raw.tree, { peerName: this.config.peerName })
    const unreadField = unread.state === 'ok' ? { targetUnread: unread.unread } : {}
    if (parsed.state !== 'ok') return { ...parsed, windowId: window.windowId, ...unreadField }
    return {
      ...parsed,
      windowId: window.windowId,
      snapshotId: raw.snapshotId,
      messages: parsed.messages.slice(-this.config.maxMessagesPerSnapshot),
      ...unreadField
    }
  }
}
