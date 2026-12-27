import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'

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

test('client reset presets stay identical to the Host wake body presets', () => {
  const source = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  assert.equal(clientPreset(source, 'BATCH_BODY_PRESET').join('\n'), BATCH_MESSAGE_BODY_PRESET)
  assert.equal(clientPreset(source, 'PROACTIVE_BODY_PRESET').join('\n'), PROACTIVE_MESSAGE_BODY_PRESET)
})
