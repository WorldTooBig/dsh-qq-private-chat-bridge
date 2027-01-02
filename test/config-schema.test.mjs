import assert from 'node:assert/strict'
import test from 'node:test'

import { Config } from '../index.js'
import { DEFAULT_CONFIG, MAX_CUSTOM_MESSAGE_CHARS, makeConfig } from '../src/config.js'
import { BATCH_MESSAGE_BODY_PRESET, PROACTIVE_MESSAGE_BODY_PRESET } from '../src/wake-messages.js'

test('Host Config exposes the operator fields as volatile and keeps unrelated settings permissive', () => {
  assert.ok(Config.dict.peerName)
  assert.ok(Config.dict.targetSessionId)
  for (const key of ['proactiveEnabled', 'proactiveMinPerDay', 'proactiveMaxPerDay',
    'proactiveHighWindows', 'proactiveLateNightChance', 'proactiveMinGapMs',
    'debounceMs', 'maxBatchWaitMs', 'idleIntervalMs', 'activeIntervalMs', 'activeWindowMs',
    'batchMessageBody', 'batchMessageHeaderEnabled', 'batchMessageFooterEnabled',
    'proactiveMessageBody', 'proactiveMessageHeaderEnabled', 'proactiveMessageFooterEnabled',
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
  assert.equal(blank.batchMessageBody, BATCH_MESSAGE_BODY_PRESET)
  assert.equal(blank.proactiveMessageBody, PROACTIVE_MESSAGE_BODY_PRESET)
  assert.equal(blank.proactiveMinGapMs, 1_800_000)
  assert.equal(Object.hasOwn(blank, 'proactiveMinSilenceMs'), false)
  assert.equal(Object.hasOwn(makeConfig({ proactiveMinSilenceMs: 3_600_000 }), 'proactiveMinSilenceMs'), false)
  for (const key of ['batchMessageHeaderEnabled', 'batchMessageFooterEnabled',
    'proactiveMessageHeaderEnabled', 'proactiveMessageFooterEnabled']) {
    assert.equal(blank[key], true, `${key} should default to enabled`)
    assert.equal(Config({ ...raw, [key]: false })[key].get(), false)
    assert.throws(() => makeConfig({ [key]: 'false' }), new RegExp(key))
  }
})

test('wake message bodies are validated while preserving editable text', () => {
  for (const name of ['batchMessageBody', 'proactiveMessageBody']) {
    assert.throws(() => makeConfig({ [name]: '   ' }), new RegExp(name))
    assert.throws(() => makeConfig({ [name]: 123 }), new RegExp(name))
    assert.throws(() => makeConfig({ [name]: 'x'.repeat(MAX_CUSTOM_MESSAGE_CHARS + 1) }), new RegExp(name))
  }

  const custom = makeConfig({
    batchMessageBody: '  自定义 {{peerName}}  ',
    proactiveMessageBody: '自定义 {{proactiveId}}  '
  })
  assert.equal(custom.batchMessageBody, '自定义 {{peerName}}')
  assert.equal(custom.proactiveMessageBody, '自定义 {{proactiveId}}')

  const atLimit = makeConfig({
    batchMessageBody: 'x'.repeat(MAX_CUSTOM_MESSAGE_CHARS),
    proactiveMessageBody: 'y'.repeat(MAX_CUSTOM_MESSAGE_CHARS)
  })
  assert.equal(atLimit.batchMessageBody.length, MAX_CUSTOM_MESSAGE_CHARS)
  assert.equal(atLimit.proactiveMessageBody.length, MAX_CUSTOM_MESSAGE_CHARS)
})

test('legacy preset/custom fields migrate into fixed-envelope message bodies', () => {
  const legacyBatchBody = [
    '【QQ 新消息提醒】',
    '旧正文 {{peerName}}',
    '',
    '批次 ID：{{batchId}}'
  ].join('\n')
  const legacyProactiveBody = [
    '【QQ 主动聊天机会（不是 {{peerName}} 的新消息）】',
    '旧主动正文',
    '',
    '主动机会 ID：{{proactiveId}}',
    '计划时间：{{scheduledTime}}（Asia/Shanghai）'
  ].join('\n')

  const migrated = makeConfig({
    batchMessageMode: 'custom', batchMessageCustom: legacyBatchBody,
    proactiveMessageMode: 'custom', proactiveMessageCustom: legacyProactiveBody
  })
  assert.equal(migrated.batchMessageBody, '旧正文 {{peerName}}')
  assert.equal(migrated.proactiveMessageBody, '旧主动正文')
  for (const field of ['batchMessageMode', 'batchMessageCustom', 'proactiveMessageMode', 'proactiveMessageCustom']) {
    assert.equal(Object.hasOwn(migrated, field), false)
  }

  const preset = makeConfig({
    batchMessageMode: 'preset', batchMessageCustom: legacyBatchBody,
    proactiveMessageMode: 'preset', proactiveMessageCustom: legacyProactiveBody
  })
  assert.equal(preset.batchMessageBody, BATCH_MESSAGE_BODY_PRESET)
  assert.equal(preset.proactiveMessageBody, PROACTIVE_MESSAGE_BODY_PRESET)

  const newer = makeConfig({
    batchMessageMode: 'custom', batchMessageCustom: legacyBatchBody,
    batchMessageBody: '新版正文'
  })
  assert.equal(newer.batchMessageBody, '新版正文')
})
