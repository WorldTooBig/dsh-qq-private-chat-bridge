import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'

import { makeConfig, workerConfigOf } from '../src/config.js'
import { isQqLoggedInState, runWorker } from '../src/worker-main.js'
import { TARGET, arrayLogger, cleanupDir, tempDir } from './helpers.mjs'

test('worker emits a proactive frame at its persisted random slot, not from a QQ inbound batch', async t => {
  const dir = await tempDir('qqpb-proactive-worker-')
  t.after(() => cleanupDir(dir))
  const config = makeConfig({
    targetSessionId: TARGET, stateDir: dir,
    warmupMs: 0, idleIntervalMs: 15_000, activeIntervalMs: 2_000, activeWindowMs: 180_000,
    debounceMs: 4_000, maxBatchWaitMs: 30_000,
    proactiveEnabled: true, proactiveMinPerDay: 1, proactiveMaxPerDay: 1,
    proactiveHighWindows: [{ start: '10:00', end: '11:45' }],
    proactiveLateNightChance: 0, proactiveMinGapMs: 1,
    proactiveLatenessMs: 90_000, logLevel: 'debug'
  })
  const configPath = path.join(dir, 'worker-config.json')
  fs.writeFileSync(configPath, JSON.stringify(workerConfigOf(config, {
    stateDir: dir, helperPath: path.join(dir, 'unused-helper.exe')
  })))
  let fakeNow = Date.parse('2026-12-23T09:59:00+08:00')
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
  const observer = { async read () { return { state: 'ok', messages: [] } } }
  const stop = new Error('STOP_AFTER_PROACTIVE')
  const sleep = async ms => {
    fakeNow += Math.max(1, ms)
    if (frames.some(frame => frame.type === 'proactive')) throw stop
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
  const proactive = frames.filter(frame => frame.type === 'proactive')
  assert.equal(proactive.length, 1)
  assert.equal(proactive[0].id, 'proactive-20261223-1-aabbccdd')
  assert.equal(proactive[0].scheduledAt, Date.parse('2026-12-23T10:00:00+08:00'))
  assert.equal(frames.some(frame => frame.type === 'batch'), false)
  assert.ok(logger.logs.some(entry => entry.event === 'proactive_plan'))
  assert.ok(logger.logs.some(entry => entry.event === 'proactive_ready'))
  const schedule = JSON.parse(fs.readFileSync(path.join(dir, 'proactive-state.json'), 'utf8'))
  assert.equal(schedule.slots[0].status, 'fired')
})

test('proactive eligibility requires a running, readable, logged-in QQ window', () => {
  for (const state of ['ok', 'wrong_conversation', 'conversation_not_open']) {
    assert.equal(isQqLoggedInState(state), true, state)
  }
  for (const state of ['qq_not_running', 'login_page', 'session_locked', 'incomplete_tree', 'tree_too_large', 'helper_error']) {
    assert.equal(isQqLoggedInState(state), false, state)
  }
})

test('worker emits proactive while QQ is logged in without the target chat selected', async t => {
  for (const snapshotState of ['wrong_conversation', 'conversation_not_open']) {
    const dir = await tempDir(`qqpb-proactive-${snapshotState}-`)
    t.after(() => cleanupDir(dir))
    const config = makeConfig({
      targetSessionId: TARGET, stateDir: dir,
      warmupMs: 0, idleIntervalMs: 15_000, activeIntervalMs: 2_000, activeWindowMs: 180_000,
      debounceMs: 4_000, maxBatchWaitMs: 30_000,
      proactiveEnabled: true, proactiveMinPerDay: 1, proactiveMaxPerDay: 1,
      proactiveHighWindows: [{ start: '10:00', end: '11:45' }],
      proactiveLateNightChance: 0, proactiveMinGapMs: 1,
      proactiveLatenessMs: 90_000, logLevel: 'debug'
    })
    const configPath = path.join(dir, 'worker-config.json')
    fs.writeFileSync(configPath, JSON.stringify(workerConfigOf(config, {
      stateDir: dir, helperPath: path.join(dir, 'unused-helper.exe')
    })))
    let fakeNow = Date.parse('2026-12-23T09:59:00+08:00')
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
    const observer = { async read () { return { state: snapshotState } } }
    const stop = new Error('STOP_AFTER_PROACTIVE')
    const sleep = async ms => {
      fakeNow += Math.max(1, ms)
      if (frames.some(frame => frame.type === 'proactive')) throw stop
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
    assert.equal(caught, stop, snapshotState)
    const proactive = frames.filter(frame => frame.type === 'proactive')
    assert.equal(proactive.length, 1, snapshotState)
    assert.equal(proactive[0].scheduledAt, Date.parse('2026-12-23T10:00:00+08:00'), snapshotState)
    assert.ok(logger.logs.some(entry => entry.event === 'proactive_ready'), snapshotState)
  }
})
