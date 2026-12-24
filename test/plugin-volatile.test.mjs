import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { apply } from '../index.js'
import { TARGET, cleanupDir, tempDir } from './helpers.mjs'

const NEXT_TARGET = 'session-00000000-0000-4000-8000-000000000999'

async function waitFor (predicate, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  throw new Error('waitFor timed out')
}

test('volatile target update stops the old supervisor, archives old state and starts with the new target', async t => {
  const dir = await tempDir('qqpb-plugin-volatile-')
  t.after(() => cleanupDir(dir))
  let peerName = '示例好友'
  let targetSessionId = TARGET
  const rawConfig = {
    peerName: { get: () => peerName },
    targetSessionId: { get: () => targetSessionId },
    stateDir: dir,
    helperPath: process.execPath,
    warmupMs: 0,
    helperStartTimeoutMs: 500,
    helperRequestTimeoutMs: 200,
    helperGraceMs: 500,
    retryBaseMs: 50,
    retryMaxMs: 100,
    restartBaseMs: 50,
    restartMaxMs: 100,
    logLevel: 'info'
  }
  const handlers = new Map()
  let cleanup
  const ctx = {
    agents: { get () {} },
    get () {},
    on (event, handler) { handlers.set(event, handler); return () => {} },
    effect (fn) {
      const disposer = fn()
      if (typeof disposer === 'function') cleanup = disposer
    }
  }
  try {
    apply(ctx, rawConfig)
    const bindingPath = path.join(dir, 'target-binding.json')
    await waitFor(() => fs.existsSync(bindingPath) &&
      JSON.parse(fs.readFileSync(bindingPath, 'utf8')).targetSessionId === TARGET)
    assert.equal(typeof handlers.get('loader/volatile-update'), 'function')

    fs.writeFileSync(path.join(dir, 'worker-state.json'), JSON.stringify({ sentinel: 'old-target-state' }))
    targetSessionId = NEXT_TARGET
    handlers.get('loader/volatile-update')()

    await waitFor(() => {
      const binding = JSON.parse(fs.readFileSync(bindingPath, 'utf8'))
      return binding.targetSessionId === NEXT_TARGET
    }, 8000)
    assert.equal(fs.existsSync(path.join(dir, 'worker-state.json')), false)
    const archives = fs.readdirSync(dir).filter(name => name.startsWith('archive-target-change-'))
    assert.equal(archives.length, 1)
    const archived = JSON.parse(fs.readFileSync(path.join(dir, archives[0], 'worker-state.json'), 'utf8'))
    assert.equal(archived.sentinel, 'old-target-state')
    const hostLogs = fs.readFileSync(path.join(dir, 'logs', 'host.jsonl'), 'utf8')
      .trim().split('\n').map(line => JSON.parse(line))
    assert.ok(hostLogs.some(entry => entry.event === 'plugin_apply' && entry.targetSessionId === NEXT_TARGET))
  } finally {
    if (cleanup) await cleanup()
  }
})
