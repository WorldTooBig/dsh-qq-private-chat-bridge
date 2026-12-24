import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { prepareTargetBinding } from '../src/target-state.js'
import { cleanupDir, tempDir } from './helpers.mjs'

const oldTarget = 'session-11111111-1111-4111-8111-111111111111'
const newTarget = 'session-00000000-0000-4000-8000-000000000123'
const files = ['worker-state.json', 'host-state.json', 'proactive-state.json']

function seed (dir) {
  for (const file of files) fs.writeFileSync(path.join(dir, file), JSON.stringify({ file }))
}

test('first binding preserves existing state; unchanged target does not archive', async t => {
  const dir = await tempDir('qqpb-target-state-')
  t.after(() => cleanupDir(dir))
  seed(dir)
  const first = prepareTargetBinding({ stateDir: dir, targetSessionId: oldTarget, peerName: '示例好友', now: () => 1000 })
  assert.equal(first.changed, false)
  for (const file of files) assert.equal(fs.existsSync(path.join(dir, file)), true)
  const second = prepareTargetBinding({ stateDir: dir, targetSessionId: oldTarget, peerName: '好友', now: () => 2000 })
  assert.equal(second.changed, false)
  for (const file of files) assert.equal(fs.existsSync(path.join(dir, file)), true)
  const binding = JSON.parse(fs.readFileSync(path.join(dir, 'target-binding.json'), 'utf8'))
  assert.equal(binding.targetSessionId, oldTarget)
  assert.equal(binding.peerName, '好友')
})

test('changing targetSessionId archives old worker/host/proactive state before writing the new binding', async t => {
  const dir = await tempDir('qqpb-target-change-')
  t.after(() => cleanupDir(dir))
  seed(dir)
  prepareTargetBinding({ stateDir: dir, targetSessionId: oldTarget, peerName: '示例好友', now: () => 1000 })
  const changed = prepareTargetBinding({ stateDir: dir, targetSessionId: newTarget, peerName: '示例好友', now: () => 3000 })
  assert.equal(changed.changed, true)
  assert.equal(changed.reason, 'target_changed')
  assert.ok(changed.archiveDir && fs.existsSync(changed.archiveDir))
  for (const file of files) {
    assert.equal(fs.existsSync(path.join(dir, file)), false)
    assert.equal(fs.existsSync(path.join(changed.archiveDir, file)), true)
  }
  const binding = JSON.parse(fs.readFileSync(path.join(dir, 'target-binding.json'), 'utf8'))
  assert.equal(binding.targetSessionId, newTarget)
})

test('damaged binding resets state rather than risking old-target state reuse', async t => {
  const dir = await tempDir('qqpb-target-damaged-')
  t.after(() => cleanupDir(dir))
  seed(dir)
  fs.writeFileSync(path.join(dir, 'target-binding.json'), '{not json')
  const result = prepareTargetBinding({ stateDir: dir, targetSessionId: oldTarget, peerName: '示例好友', now: () => 4000 })
  assert.equal(result.changed, true)
  assert.equal(result.reason, 'binding_damaged')
  for (const file of files) assert.equal(fs.existsSync(path.join(dir, file)), false)
})
