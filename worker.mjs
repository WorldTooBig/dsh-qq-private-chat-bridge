#!/usr/bin/env node
import { runWorker } from './src/worker-main.js'

runWorker(process.argv.slice(2)).then(code => {
  process.exitCode = code
}).catch(error => {
  try {
    process.stderr.write(`[qq-private-chat-bridge worker] startup failed: ${error?.stack ?? error}\n`)
  } catch {}
  process.exitCode = 1
})
