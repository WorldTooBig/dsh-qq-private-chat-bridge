import assert from 'node:assert/strict'
import test from 'node:test'

import { makeConfig } from '../src/config.js'
import { makeHostMessage, makeProactiveMessage } from '../src/supervisor.js'
import {
  BATCH_MESSAGE_BODY_PRESET, PROACTIVE_MESSAGE_BODY_PRESET, renderMessageTemplate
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
    '【QQ 新消息提醒】',
    renderMessageTemplate(BATCH_MESSAGE_BODY_PRESET, { peerName: '示例好友', batchId: batch.batchId }),
    '',
    `批次 ID：${batch.batchId}`,
    `[批次结束 dsh-qq-private-batch:${batch.batchId}]`
  ].join('\n'))

  const custom = messageText(makeHostMessage(batch, makeConfig({
    peerName: '示例好友',
    batchMessageBody: '自定义正文：{{peerName}} / {{batchId}} / {{unknown}}'
  })))
  assert.equal(custom, [
    `[dsh-qq-private-batch:${batch.batchId}]`,
    '【QQ 新消息提醒】',
    `自定义正文：示例好友 / ${batch.batchId} / {{unknown}}`,
    '',
    `批次 ID：${batch.batchId}`,
    `[批次结束 dsh-qq-private-batch:${batch.batchId}]`
  ].join('\n'))
})

test('proactive wake body defaults to the preset and custom bodies keep the fixed opportunity markers', () => {
  const preset = messageText(makeProactiveMessage(proactiveEvent, makeConfig({ peerName: '示例好友' })))
  assert.equal(preset, [
    `[dsh-qq-proactive:${proactiveEvent.id}]`,
    '【QQ 主动聊天机会（不是 示例好友 的新消息）】',
    renderMessageTemplate(PROACTIVE_MESSAGE_BODY_PRESET, {
      peerName: '示例好友', proactiveId: proactiveEvent.id, scheduledTime: '2026-12-28 10:15'
    }),
    '',
    `主动机会 ID：${proactiveEvent.id}`,
    '计划时间：2026-12-28 10:15（Asia/Shanghai）',
    `[主动机会结束 dsh-qq-proactive:${proactiveEvent.id}]`
  ].join('\n'))

  const custom = messageText(makeProactiveMessage(proactiveEvent, makeConfig({
    peerName: '示例好友',
    proactiveMessageBody: '自定义：{{peerName}} | {{proactiveId}} | {{scheduledTime}}'
  })))
  assert.equal(custom, [
    `[dsh-qq-proactive:${proactiveEvent.id}]`,
    '【QQ 主动聊天机会（不是 示例好友 的新消息）】',
    `自定义：示例好友 | ${proactiveEvent.id} | 2026-12-28 10:15`,
    '',
    `主动机会 ID：${proactiveEvent.id}`,
    '计划时间：2026-12-28 10:15（Asia/Shanghai）',
    `[主动机会结束 dsh-qq-proactive:${proactiveEvent.id}]`
  ].join('\n'))
})

test('each fixed batch and proactive header/footer can be omitted independently', () => {
  const peerName = '示例好友'
  const batchBody = renderMessageTemplate(BATCH_MESSAGE_BODY_PRESET, {
    peerName, batchId: batch.batchId
  })
  const batchHeader = [
    `[dsh-qq-private-batch:${batch.batchId}]`,
    '【QQ 新消息提醒】'
  ]
  const batchFooter = [
    `批次 ID：${batch.batchId}`,
    `[批次结束 dsh-qq-private-batch:${batch.batchId}]`
  ]

  const batchNoHeader = messageText(makeHostMessage(batch, makeConfig({
    peerName, batchMessageHeaderEnabled: false
  })))
  assert.equal(batchNoHeader, [...batchBody.split('\n'), '', ...batchFooter].join('\n'))

  const batchNoFooter = messageText(makeHostMessage(batch, makeConfig({
    peerName, batchMessageFooterEnabled: false
  })))
  assert.equal(batchNoFooter, [...batchHeader, batchBody].join('\n'))

  const batchBodyOnly = messageText(makeHostMessage(batch, makeConfig({
    peerName, batchMessageHeaderEnabled: false, batchMessageFooterEnabled: false
  })))
  assert.equal(batchBodyOnly, batchBody)

  const proactiveBody = renderMessageTemplate(PROACTIVE_MESSAGE_BODY_PRESET, {
    peerName, proactiveId: proactiveEvent.id, scheduledTime: '2026-12-28 10:15'
  })
  const proactiveHeader = [
    `[dsh-qq-proactive:${proactiveEvent.id}]`,
    `【QQ 主动聊天机会（不是 ${peerName} 的新消息）】`
  ]
  const proactiveFooter = [
    `主动机会 ID：${proactiveEvent.id}`,
    '计划时间：2026-12-28 10:15（Asia/Shanghai）',
    `[主动机会结束 dsh-qq-proactive:${proactiveEvent.id}]`
  ]

  const proactiveNoHeader = messageText(makeProactiveMessage(proactiveEvent, makeConfig({
    peerName, proactiveMessageHeaderEnabled: false
  })))
  assert.equal(proactiveNoHeader, [...proactiveBody.split('\n'), '', ...proactiveFooter].join('\n'))

  const proactiveNoFooter = messageText(makeProactiveMessage(proactiveEvent, makeConfig({
    peerName, proactiveMessageFooterEnabled: false
  })))
  assert.equal(proactiveNoFooter, [...proactiveHeader, proactiveBody].join('\n'))

  const proactiveBodyOnly = messageText(makeProactiveMessage(proactiveEvent, makeConfig({
    peerName, proactiveMessageHeaderEnabled: false, proactiveMessageFooterEnabled: false
  })))
  assert.equal(proactiveBodyOnly, proactiveBody)
})
