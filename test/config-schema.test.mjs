import assert from 'node:assert/strict'
import test from 'node:test'

import { Config } from '../index.js'
import { DEFAULT_CONFIG, makeConfig } from '../src/config.js'

test('Host Config exposes the operator fields as volatile and keeps unrelated settings permissive', () => {
  assert.ok(Config.dict.peerName)
  assert.ok(Config.dict.targetSessionId)
  for (const key of ['proactiveEnabled', 'proactiveMinPerDay', 'proactiveMaxPerDay',
    'proactiveHighWindows', 'proactiveLateNightChance', 'proactiveMinSilenceMs', 'proactiveMinGapMs',
    'debounceMs', 'maxBatchWaitMs', 'idleIntervalMs', 'activeIntervalMs', 'activeWindowMs',
    'targetSessionTitle', 'expectedAgentPreset', 'proactiveLatenessMs', 'logLevel',
    'retryBaseMs', 'retryMaxMs', 'resendBatchMs', 'restartBaseMs', 'restartMaxMs']) {
    assert.equal(Config.dict[key]?.meta.volatile, true, `${key} should be volatile`)
  }
  assert.equal(Object.keys(Config.dict).length, Object.keys(DEFAULT_CONFIG).length)
  const raw = {
    ...DEFAULT_CONFIG,
    targetSessionId: 'session-11111111-1111-4111-8111-111111111111',
    proactiveEnabled: true,
    peerName: '示例好友'
  }
  const parsed = Config(raw)
  assert.equal(parsed.peerName.get(), '示例好友')
  assert.equal(parsed.targetSessionId.get(), raw.targetSessionId)
  assert.equal(parsed.proactiveEnabled.get(), true)
  assert.equal(parsed.idleIntervalMs.get(), DEFAULT_CONFIG.idleIntervalMs)
  assert.deepEqual(parsed.proactiveHighWindows.get(), DEFAULT_CONFIG.proactiveHighWindows)
  assert.equal(parsed.forbiddenSessionIds.get().length, DEFAULT_CONFIG.forbiddenSessionIds.length)
  assert.equal(Config({ ...raw, peerName: '' }).peerName.get(), '')
  const blank = makeConfig({})
  assert.equal(blank.targetSessionId, '')
  assert.equal(blank.peerName, 'AAA')
  assert.deepEqual(blank.selfNames, [])
  assert.deepEqual(blank.forbiddenSessionIds, [])
})
