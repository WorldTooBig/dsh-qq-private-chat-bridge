import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const directory = path.dirname(fileURLToPath(import.meta.url))
const files = fs.readdirSync(directory)
  .filter(name => name.endsWith('.test.mjs'))
  .sort()
  .map(name => path.join(directory, name))
const env = { ...process.env }
if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1'
const result = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit', env })
process.exitCode = result.status ?? 1
