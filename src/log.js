import fs from 'node:fs'
import path from 'node:path'

const PRIORITY = { debug: 10, info: 20, warn: 30, error: 40 }

/**
 * Deliberately small JSONL logger. Logging must never throw into a socket,
 * worker-exit, or timer callback, so every operation is contained here.
 */
export function createJsonlLogger (filePath, level = 'info') {
  const threshold = PRIORITY[level] ?? PRIORITY.info
  let prepared = false
  const prepare = () => {
    if (prepared) return
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    prepared = true
  }
  const emit = (name, event, fields = {}) => {
    if ((PRIORITY[name] ?? PRIORITY.info) < threshold) return
    try {
      prepare()
      const record = { ts: new Date().toISOString(), level: name, event, ...fields }
      fs.appendFileSync(filePath, JSON.stringify(record) + '\n', 'utf8')
    } catch {
      // A broken log file must not affect the supervisor or worker loop.
    }
  }
  return {
    filePath,
    debug: (event, fields) => emit('debug', event, fields),
    info: (event, fields) => emit('info', event, fields),
    warn: (event, fields) => emit('warn', event, fields),
    error: (event, fields) => emit('error', event, fields)
  }
}

/**
 * Write atomically with synchronous rename. Used for the small durable ledger
 * and worker state before a protocol frame is emitted.
 */
export function writeJsonAtomicSync (filePath, value) {
  const directory = path.dirname(filePath)
  fs.mkdirSync(directory, { recursive: true })
  const temporary = `${filePath}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', 'utf8')
  fs.renameSync(temporary, filePath)
}

export function readJsonSync (filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'))
  } catch (error) {
    if (error && error.code === 'ENOENT') return undefined
    throw error
  }
}
