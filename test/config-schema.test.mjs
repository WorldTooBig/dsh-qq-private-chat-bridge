import assert from 'node:assert/strict'
import test from 'node:test'

import { Config } from '../index.js'
import { DEFAULT_CONFIG, MAX_CUSTOM_MESSAGE_CHARS, makeConfig } from '../src/config.js'
import { BATCH_MESSAGE_TEMPLATE, PROACTIVE_MESSAGE_TEMPLATE } from '../src/wake-messages.js'

test('Host Config exposes the operator fields as volatile and keeps unrelated settings permissive', () => {
  assert.ok(Config.dict.peerName)
  assert.ok(Config.dict.targetSessionId)
  for (const key of ['proactiveEnabled', 'proactiveMinPerDay', 'proactiveMaxPerDay',
    'proactiveHighWindows', 'proactiveLateNightChance', 'proactiveMinSilenceMs', 'proactiveMinGapMs',
    'debounceMs', 'maxBatchWaitMs', 'idleIntervalMs', 'activeIntervalMs', 'activeWindowMs',
    'batchMessageMode', 'batchMessageCustom', 'proactiveMessageMode', 'proactiveMessageCustom',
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
  assert.equal(blank.batchMessageMode, 'preset')
  assert.equal(blank.batchMessageCustom, BATCH_MESSAGE_TEMPLATE)
  assert.equal(blank.proactiveMessageMode, 'preset')
  assert.equal(blank.proactiveMessageCustom, PROACTIVE_MESSAGE_TEMPLATE)
})

test('wake message settings use preset or custom and validate custom bodies', () => {
  assert.throws(() => makeConfig({ batchMessageMode: 'other' }), /batchMessageMode/)
  assert.throws(() => makeConfig({ proactiveMessageMode: 'other' }), /proactiveMessageMode/)
  assert.throws(() => makeConfig({ batchMessageMode: 'custom', batchMessageCustom: '   ' }), /batchMessageCustom/)
  assert.throws(() => makeConfig({ proactiveMessageMode: 'custom', proactiveMessageCustom: '' }), /proactiveMessageCustom/)
  assert.throws(() => makeConfig({
    batchMessageMode: 'custom', batchMessageCustom: 'x'.repeat(MAX_CUSTOM_MESSAGE_CHARS + 1)
  }), /batchMessageCustom/)
  assert.throws(() => makeConfig({
    proactiveMessageMode: 'custom', proactiveMessageCustom: 'x'.repeat(MAX_CUSTOM_MESSAGE_CHARS + 1)
  }), /proactiveMessageCustom/)

  const preset = makeConfig({
    batchMessageMode: 'preset', batchMessageCustom: '',
    proactiveMessageMode: 'preset', proactiveMessageCustom: ''
  })
  assert.equal(preset.batchMessageCustom, '')
  assert.equal(preset.proactiveMessageCustom, '')

  const custom = makeConfig({
    batchMessageMode: 'custom', batchMessageCustom: '  自定义 {{peerName}}  ',
    proactiveMessageMode: 'custom', proactiveMessageCustom: '自定义 {{proactiveId}}  '
  })
  assert.equal(custom.batchMessageCustom, '自定义 {{peerName}}')
  assert.equal(custom.proactiveMessageCustom, '自定义 {{proactiveId}}')

  const atLimit = makeConfig({
    batchMessageMode: 'custom', batchMessageCustom: 'x'.repeat(MAX_CUSTOM_MESSAGE_CHARS),
    proactiveMessageMode: 'custom', proactiveMessageCustom: 'y'.repeat(MAX_CUSTOM_MESSAGE_CHARS)
  })
  assert.equal(atLimit.batchMessageCustom.length, MAX_CUSTOM_MESSAGE_CHARS)
  assert.equal(atLimit.proactiveMessageCustom.length, MAX_CUSTOM_MESSAGE_CHARS)
})
