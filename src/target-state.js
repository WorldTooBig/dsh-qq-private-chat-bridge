import fs from 'node:fs'
import path from 'node:path'

import { writeJsonAtomicSync } from './log.js'

const BINDING_FILE = 'target-binding.json'
const TARGET_STATE_FILES = ['worker-state.json', 'host-state.json', 'proactive-state.json', 'unread-check-state.json']

/**
 * Remember which target a state directory belongs to. When the operator moves
 * targetSessionId through the config form, archive all target-specific state
 * first so an old baseline, pending batch, or delivered ledger can never leak
 * into the new target. A peerName change is already detected by initialState().
 */
export function prepareTargetBinding ({ stateDir, targetSessionId, peerName, now = Date.now }) {
  fs.mkdirSync(stateDir, { recursive: true })
  const bindingFile = path.join(stateDir, BINDING_FILE)
  let previous = null
  let damaged = false
  try {
    const parsed = JSON.parse(fs.readFileSync(bindingFile, 'utf8'))
    if (parsed && typeof parsed === 'object' && typeof parsed.targetSessionId === 'string') {
      previous = parsed
    } else {
      damaged = true
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') damaged = true
  }
  const changed = previous !== null && previous.targetSessionId !== targetSessionId
  const reset = damaged || changed
  let archiveDir = null
  if (reset) {
    archiveDir = path.join(stateDir, `archive-target-change-${new Date(now()).toISOString().replace(/[:.]/g, '-')}`)
    fs.mkdirSync(archiveDir, { recursive: true })
    for (const name of TARGET_STATE_FILES) {
      const source = path.join(stateDir, name)
      if (fs.existsSync(source)) fs.renameSync(source, path.join(archiveDir, name))
    }
  }
  writeJsonAtomicSync(bindingFile, {
    version: 1,
    targetSessionId,
    peerName,
    updatedAt: new Date(now()).toISOString()
  })
  return {
    changed: reset,
    reason: damaged ? 'binding_damaged' : changed ? 'target_changed' : null,
    previousTargetSessionId: previous?.targetSessionId ?? null,
    archiveDir
  }
}
