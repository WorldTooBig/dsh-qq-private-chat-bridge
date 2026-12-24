import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { apply } from '../index.js'
import { cleanupDir, tempDir, waitFor } from './helpers.mjs'

test('blank install loads the configuration surface without a worker; setting peer and target starts it', async t => {
  const dir = await tempDir('qq-private-onboarding-')
  t.after(() => cleanupDir(dir))
  let peerName = ''
  let targetSessionId = ''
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
    apply(ctx, {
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
      restartMaxMs: 100
    })
    await waitFor(() => fs.readFileSync(path.join(dir, 'logs', 'host.jsonl'), 'utf8')
      .includes('awaiting_configuration'), { label: 'awaiting_configuration' })
    assert.equal(fs.existsSync(path.join(dir, 'target-binding.json')), false)
    assert.equal(typeof handlers.get('loader/volatile-update'), 'function')

    peerName = '示例好友'
    targetSessionId = 'session-11111111-1111-4111-8111-111111111111'
    handlers.get('loader/volatile-update')()
    await waitFor(() => fs.existsSync(path.join(dir, 'target-binding.json')), { label: 'target binding' })
    const binding = JSON.parse(fs.readFileSync(path.join(dir, 'target-binding.json'), 'utf8'))
    assert.equal(binding.peerName, '示例好友')
    assert.equal(binding.targetSessionId, targetSessionId)
    const hostLogs = fs.readFileSync(path.join(dir, 'logs', 'host.jsonl'), 'utf8')
    assert.match(hostLogs, /"event":"plugin_apply"/)
  } finally {
    if (cleanup) await cleanup()
  }
})
