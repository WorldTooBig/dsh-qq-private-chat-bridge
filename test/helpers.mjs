import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

export const TARGET = 'session-11111111-1111-4111-8111-111111111111'
export const PREVIOUS_TARGET = 'session-22222222-2222-4222-8222-222222222222'
export const EARLIER_TARGET = 'session-33333333-3333-4333-8333-333333333333'
export const CREATOR_A = 'session-44444444-4444-4444-8444-444444444444'

export function fixture (name) {
  return new URL(`./fixtures/${name}`, import.meta.url)
}

export async function tempDir (prefix = 'dsh-qq-private-test-') {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix))
}

export async function cleanupDir (dir) {
  try { await fs.rm(dir, { recursive: true, force: true }) } catch {}
}

export async function waitFor (predicate, { timeoutMs = 6000, intervalMs = 20, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs
  let lastError
  while (Date.now() < deadline) {
    try {
      const value = await predicate()
      if (value) return value
    } catch (error) { lastError = error }
    await new Promise(resolve => setTimeout(resolve, intervalMs))
  }
  throw new Error(`timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`)
}

export async function readJsonLines (file) {
  try {
    const text = await fs.readFile(file, 'utf8')
    return text.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line))
  } catch (error) {
    if (error?.code === 'ENOENT') return []
    throw error
  }
}

export function arrayLogger () {
  const logs = []
  const add = level => (event, fields = {}) => logs.push({ level, event, ...fields })
  return { logs, debug: add('debug'), info: add('info'), warn: add('warn'), error: add('error') }
}
