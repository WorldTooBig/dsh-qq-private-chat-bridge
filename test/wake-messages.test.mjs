import assert from 'node:assert/strict'
import test from 'node:test'

import { makeConfig } from '../src/config.js'
import { makeHostMessage, makeProactiveMessage } from '../src/supervisor.js'
import {
  BATCH_MESSAGE_TEMPLATE, PROACTIVE_MESSAGE_TEMPLATE, renderMessageTemplate
} from '../src/wake-messages.js'

const batch = {
  batchId: 'qqpb-00000000-0000-4000-8000-000000000001',
  peerName: '示例好友',
  messages: ['消息'],
  firstSeenAt: 1,
  lastSeenAt: 2
}
const proactiveEvent = {
  id: 'proactive-20261228-1-abcdef12',
  scheduledAt: Date.parse('2026-12-28T02:15:00Z')
}
const messageText = message => message.content[0].text

test('batch wake body defaults to the preset and custom bodies keep the fixed batch markers', () => {
  const preset = messageText(makeHostMessage(batch, makeConfig({ peerName: '示例好友' })))
  assert.equal(preset, [
    `[dsh-qq-private-batch:${batch.batchId}]`,
    renderMessageTemplate(BATCH_MESSAGE_TEMPLATE, { peerName: '示例好友', batchId: batch.batchId }),
    `[批次结束 dsh-qq-private-batch:${batch.batchId}]`
  ].join('\n'))
  assert.match(preset, /【QQ 新消息提醒】/)
  assert.match(preset, /批次 ID：qqpb-/)

  const custom = messageText(makeHostMessage(batch, makeConfig({
    peerName: '示例好友',
    batchMessageMode: 'custom',
    batchMessageCustom: '自定义正文：{{peerName}} / {{batchId}} / {{unknown}}'
  })))
  assert.equal(custom, [
    `[dsh-qq-private-batch:${batch.batchId}]`,
    `自定义正文：示例好友 / ${batch.batchId} / {{unknown}}`,
    `[批次结束 dsh-qq-private-batch:${batch.batchId}]`
  ].join('\n'))

  const presetIgnoresCustomText = messageText(makeHostMessage(batch, makeConfig({
    peerName: '示例好友', batchMessageMode: 'preset', batchMessageCustom: '不应发送'
  })))
  assert.equal(presetIgnoresCustomText, preset)
})

test('proactive wake body defaults to the preset and custom bodies keep the fixed opportunity markers', () => {
  const preset = messageText(makeProactiveMessage(proactiveEvent, makeConfig({ peerName: '示例好友' })))
  assert.equal(preset, [
    `[dsh-qq-proactive:${proactiveEvent.id}]`,
    renderMessageTemplate(PROACTIVE_MESSAGE_TEMPLATE, {
      peerName: '示例好友', proactiveId: proactiveEvent.id, scheduledTime: '2026-12-28 10:15'
    }),
    `[主动机会结束 dsh-qq-proactive:${proactiveEvent.id}]`
  ].join('\n'))
  assert.match(preset, /【QQ 主动聊天机会（不是 示例好友 的新消息）】/)

  const custom = messageText(makeProactiveMessage(proactiveEvent, makeConfig({
    peerName: '示例好友',
    proactiveMessageMode: 'custom',
    proactiveMessageCustom: '自定义：{{peerName}} | {{proactiveId}} | {{scheduledTime}}'
  })))
  assert.equal(custom, [
    `[dsh-qq-proactive:${proactiveEvent.id}]`,
    `自定义：示例好友 | ${proactiveEvent.id} | 2026-12-28 10:15`,
    `[主动机会结束 dsh-qq-proactive:${proactiveEvent.id}]`
  ].join('\n'))

  const presetIgnoresCustomText = messageText(makeProactiveMessage(proactiveEvent, makeConfig({
    peerName: '示例好友', proactiveMessageMode: 'preset', proactiveMessageCustom: '不应发送'
  })))
  assert.equal(presetIgnoresCustomText, preset)
})
