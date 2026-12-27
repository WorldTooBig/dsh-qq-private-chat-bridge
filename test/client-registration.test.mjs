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
