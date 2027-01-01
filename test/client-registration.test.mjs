import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'

test('client settings are mounted on the Host component row config slot', () => {
  const source = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  assert.match(source, /name: 'plugins\.row\.config'/)
  assert.match(source, /key: 'dsh-qq-private-chat-bridge#qq-private-chat-bridge'/)
  assert.match(source, /name: 'plugins\.detail\.section'/)
  assert.doesNotMatch(source, /plugins\.bundle\.config/)
  assert.doesNotMatch(source, /ctx\.configForms/)
})

test('client settings place reply waiting before the collapsed proactive section', () => {
  const source = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const replyIndex = source.indexOf("h('h3', { style: styles.heading }, '回复等待')")
  const proactiveIndex = source.indexOf("h('details', { style: styles.details },\n          h('summary', { style: styles.summary }, '主动聊天')")
  const advancedIndex = source.indexOf('高级设置（轮询、超时、重试与标题检查）')
  const wakeIndex = source.indexOf('唤醒文案（头尾可选，仅正文可编辑）')
  assert.ok(replyIndex >= 0, '回复等待 section not found')
  assert.ok(proactiveIndex > replyIndex, '主动聊天 should be after 回复等待')
  assert.ok(advancedIndex > proactiveIndex, '高级设置 should be after 主动聊天')
  assert.ok(wakeIndex > advancedIndex, '唤醒文案 should be after 高级设置')
  assert.doesNotMatch(source, /h\('h3', \{ style: styles\.heading \}, '主动聊天'\)/)
  for (const key of ['batchMessageHeaderEnabled', 'batchMessageFooterEnabled',
    'proactiveMessageHeaderEnabled', 'proactiveMessageFooterEnabled']) {
    assert.ok(source.includes(key), `${key} toggle not found in client.js`)
  }
  assert.equal((source.match(/label: '发送时包含固定[头尾]'/g) ?? []).length, 2)
})

test('bundle settings tab points readers to the component configuration', () => {
  const source = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  assert.match(source, /name: 'plugins\.bundle\.settings'/)
  assert.match(source, /id: 'dsh-qq-private-chat-bridge-settings-moved'/)
  assert.match(source, /设置已移到组件/)
  assert.match(source, /请点击“包含的组件”中的“QQ 私聊桥接”打开组件配置页/)
})
