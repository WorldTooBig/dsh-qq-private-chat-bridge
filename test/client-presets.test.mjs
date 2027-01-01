import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'

import { DEFAULT_CONFIG } from '../src/config.js'
import { BATCH_MESSAGE_BODY_PRESET, PROACTIVE_MESSAGE_BODY_PRESET } from '../src/wake-messages.js'

function clientPreset (source, name) {
  const start = source.indexOf(`const ${name} = [`)
  assert.notEqual(start, -1, `${name} array not found in client.js`)
  const arrayStart = source.indexOf('[', start)
  const arrayEnd = source.indexOf("].join('\\n')", arrayStart)
  assert.notEqual(arrayEnd, -1, `${name} join terminator not found in client.js`)
  const literal = source.slice(arrayStart, arrayEnd + 1)
  return Function(`"use strict"; return (${literal})`)()
}

function clientObject (source, marker, names, values) {
  const start = source.indexOf(marker)
  assert.notEqual(start, -1, `${marker} not found in client.js`)
  const open = source.indexOf('{', start)
  let depth = 0
  let quote = null
  let escaped = false
  for (let index = open; index < source.length; index++) {
    const char = source[index]
    if (quote !== null) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === quote) quote = null
      continue
    }
    if (char === "'" || char === '"' || char === '`') {
      quote = char
      continue
    }
    if (char === '{') depth++
    if (char === '}') {
      depth--
      if (depth === 0) {
        const literal = source.slice(open, index + 1)
        return Function(...names, `"use strict"; return (${literal})`)(...values)
      }
    }
  }
  throw new Error(`${marker} object is not closed in client.js`)
}

test('client reset presets stay identical to the Host wake body presets', () => {
  const source = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  assert.equal(clientPreset(source, 'BATCH_BODY_PRESET').join('\n'), BATCH_MESSAGE_BODY_PRESET)
  assert.equal(clientPreset(source, 'PROACTIVE_BODY_PRESET').join('\n'), PROACTIVE_MESSAGE_BODY_PRESET)
})

test('client reset defaults mirror the Host form defaults', () => {
  const source = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const defaults = clientObject(
    source,
    'const INITIAL_SETTINGS =',
    ['BATCH_BODY_PRESET', 'PROACTIVE_BODY_PRESET'],
    [BATCH_MESSAGE_BODY_PRESET, PROACTIVE_MESSAGE_BODY_PRESET]
  )
  const fields = [
    'peerName', 'targetSessionId', 'proactiveEnabled', 'proactiveMinPerDay', 'proactiveMaxPerDay',
    'proactiveHighWindows', 'proactiveLateNightChance', 'proactiveMinSilenceMs', 'proactiveMinGapMs',
    'debounceMs', 'maxBatchWaitMs', 'batchMessageBody', 'proactiveMessageBody', 'idleIntervalMs',
    'batchMessageHeaderEnabled', 'batchMessageFooterEnabled',
    'proactiveMessageHeaderEnabled', 'proactiveMessageFooterEnabled',
    'activeIntervalMs', 'activeWindowMs', 'targetSessionTitle', 'expectedAgentPreset',
    'proactiveLatenessMs', 'logLevel', 'retryBaseMs', 'retryMaxMs', 'resendBatchMs',
    'restartBaseMs', 'restartMaxMs'
  ]
  assert.deepEqual(Object.keys(defaults).sort(), [...fields].sort())
  for (const field of fields) assert.deepEqual(defaults[field], DEFAULT_CONFIG[field], field)
  assert.match(source, /const defaults = initialDraft\(\)/)
  assert.match(source, /重置为初始值/)
})
