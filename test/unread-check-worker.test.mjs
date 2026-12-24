import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'

import { makeConfig, workerConfigOf } from '../src/config.js'
import { runWorker } from '../src/worker-main.js'
import { TARGET, arrayLogger, cleanupDir, tempDir } from './helpers.mjs'

test('daily random unread check re-reminds a still-unread target even when the first unread reminder was already sent', async t => {
  const dir = await tempDir('qqpb-unread-check-worker-')
  t.after(() => cleanupDir(dir))
  const config = makeConfig({
    targetSessionId: TARGET, stateDir: dir,
    warmupMs: 0, idleIntervalMs: 15_000, activeIntervalMs: 2_000, activeWindowMs: 180_000,
    debounceMs: 4_000, maxBatchWaitMs: 30_000,
    proactiveEnabled: false, proactiveMinPerDay: 1, proactiveMaxPerDay: 1,
    proactiveHighWindows: [{ start: '10:00', end: '11:00' }],
    proactiveLateNightChance: 0, proactiveMinGapMs: 1, proactiveMinSilenceMs: 1,
    proactiveLatenessMs: 90_000, logLevel: 'debug'
  })
  const configPath = path.join(dir, 'worker-config.json')
  fs.writeFileSync(configPath, JSON.stringify(workerConfigOf(config, {
    stateDir: dir, helperPath: path.join(dir, 'unused-helper.exe')
  })))
  fs.writeFileSync(path.join(dir, 'worker-state.json'), JSON.stringify({
    version: 1, peerName: config.peerName, baseline: [], building: null,
    outbox: null, activeUntil: 0, unreadNotified: true
  }))
  let fakeNow = Date.parse('2026-12-24T09:59:50+08:00')
  const frames = []
  const stdout = {
    write (text) {
      for (const line of text.split('\n').filter(Boolean)) frames.push(JSON.parse(line))
      return true
    }
  }
  const stdin = new PassThrough()
  const logger = arrayLogger()
  const client = { async connect () {}, async dispose () {} }
  const observer = { async read () { return { state: 'conversation_not_open', targetUnread: true } } }
  const stop = new Error('STOP_AFTER_UNREAD_CHECK')
  const sleep = async ms => {
    fakeNow += Math.max(1, ms)
    if (frames.some(frame => frame.type === 'batch')) throw stop
  }
  let caught
  try {
    await runWorker(['--config', configPath], {
      logger, stdout, stdin, now: () => fakeNow, sleep,
      random: () => 0, newNonce: () => 'aabbccdd',
      createClient: () => client, createObserver: () => observer,
      installFatalHandlers: false
    })
  } catch (error) {
    caught = error
  } finally {
    stdin.destroy()
  }
  assert.equal(caught, stop)
  const batches = frames.filter(frame => frame.type === 'batch')
  assert.equal(batches.length, 1)
  assert.deepEqual(batches[0].messages, ['[未读提醒]'])
  assert.match(batches[0].batchId, /^qqpb-/)
  assert.ok(logger.logs.some(entry => entry.event === 'unread_check_plan'))
  assert.ok(logger.logs.some(entry => entry.event === 'unread_check_reminder'))
  const plan = JSON.parse(fs.readFileSync(path.join(dir, 'unread-check-state.json'), 'utf8'))
  assert.match(plan.slots[0].id, /^unreadcheck-20261224-1-/)
  assert.equal(plan.slots[0].status, 'fired')
  assert.equal(logger.logs.some(entry => entry.event === 'proactive_plan'), false)
})
