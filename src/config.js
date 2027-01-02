import os from 'node:os'
import path from 'node:path'

import { BATCH_MESSAGE_BODY_PRESET, PROACTIVE_MESSAGE_BODY_PRESET } from './wake-messages.js'

export const MAX_CUSTOM_MESSAGE_CHARS = 12_000

/** Distribution defaults: peer name AAA, proactive off, target session left for setup. */
export const DEFAULT_CONFIG = Object.freeze({
  peerName: 'AAA',
  selfNames: [],
  idleIntervalMs: 15_000,
  activeIntervalMs: 2_000,
  activeWindowMs: 180_000,
  debounceMs: 4_000,
  maxBatchWaitMs: 30_000,
  batchMessageBody: BATCH_MESSAGE_BODY_PRESET,
  batchMessageHeaderEnabled: true,
  batchMessageFooterEnabled: true,
  warmupMs: 6_000,
  proactiveEnabled: false,
  proactiveMinPerDay: 2,
  proactiveMaxPerDay: 4,
  proactiveHighWindows: [
    { start: '10:00', end: '11:45' },
    { start: '14:45', end: '22:45' }
  ],
  proactiveLowWindows: [
    { start: '22:45', end: '24:00' },
    { start: '00:00', end: '05:00' }
  ],
  proactiveLateNightChance: 0.05,
  proactiveMinGapMs: 1_800_000,
  proactiveLatenessMs: 90_000,
  proactiveMessageBody: PROACTIVE_MESSAGE_BODY_PRESET,
  proactiveMessageHeaderEnabled: true,
  proactiveMessageFooterEnabled: true,
  retryBaseMs: 1_000,
  retryMaxMs: 15_000,
  resendBatchMs: 3_000,
  restartBaseMs: 1_000,
  restartMaxMs: 30_000,
  targetSessionId: '',
  // Leave empty when the target has no stored title yet. A non-empty value
  // enables an additional metadata check before delivery.
  targetSessionTitle: '',
  expectedAgentPreset: 'standard',
  forbiddenSessionIds: [],
  helperPath: '',
  stateDir: '',
  maxElements: 6_000,
  maxDepth: 80,
  maxTreeBytes: 1_048_576,
  maxMessagesPerSnapshot: 200,
  maxBatchMessages: 100,
  maxMessageChars: 8_000,
  helperStartTimeoutMs: 30_000,
  helperRequestTimeoutMs: 10_000,
  helperGraceMs: 3_000,
  logLevel: 'info'
})

const CONFIG_KEYS = new Set(Object.keys(DEFAULT_CONFIG))
const LEGACY_MESSAGE_FIELDS = [
  'batchMessageMode', 'batchMessageCustom', 'proactiveMessageMode', 'proactiveMessageCustom'
]
const REMOVED_CONFIG_FIELDS = ['proactiveMinSilenceMs']

function integer (name, value, min, max = 2 ** 31 - 1) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`qq-private-chat-bridge: ${name} must be an integer between ${min} and ${max}`)
  }
  return value
}

function stripLegacyBatchEnvelope (text) {
  const lines = String(text).replace(/\r\n?/g, '\n').trim().split('\n')
  if (lines[0]?.trim() === '【QQ 新消息提醒】') lines.shift()
  while (lines.length > 0) {
    const last = lines[lines.length - 1].trim()
    if (last === '' || /^批次 ID：/.test(last)) {
      lines.pop()
      continue
    }
    break
  }
  return lines.join('\n').trim()
}

function stripLegacyProactiveEnvelope (text) {
  const lines = String(text).replace(/\r\n?/g, '\n').trim().split('\n')
  const first = lines[0]?.trim() ?? ''
  if (first.startsWith('【QQ 主动聊天机会（不是 ') && first.endsWith(' 的新消息）】')) lines.shift()
  while (lines.length > 0) {
    const last = lines[lines.length - 1].trim()
    if (last === '' || /^主动机会 ID：/.test(last) || /^计划时间：.*（Asia\/Shanghai）$/.test(last)) {
      lines.pop()
      continue
    }
    break
  }
  return lines.join('\n').trim()
}

/**
 * Migrate the 0.1.7/0.1.8 mode + custom fields without dropping a user's
 * custom text. Fixed heading/ID/time lines were inside those old custom
 * bodies; strip only a matching envelope so 0.1.9 can generate it once.
 */
function migrateLegacyMessageConfig (raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw
  const input = { ...raw }
  const hasLegacy = LEGACY_MESSAGE_FIELDS.some(key => Object.hasOwn(input, key))
  if (hasLegacy) {
    const migrate = (bodyKey, modeKey, customKey, strip) => {
      const existing = typeof input[bodyKey] === 'string' ? input[bodyKey].trim() : ''
      if (existing) return
      const custom = input[modeKey] === 'custom' && typeof input[customKey] === 'string'
        ? strip(input[customKey])
        : ''
      if (custom) input[bodyKey] = custom
      else delete input[bodyKey]
    }
    migrate('batchMessageBody', 'batchMessageMode', 'batchMessageCustom', stripLegacyBatchEnvelope)
    migrate('proactiveMessageBody', 'proactiveMessageMode', 'proactiveMessageCustom', stripLegacyProactiveEnvelope)
    for (const key of LEGACY_MESSAGE_FIELDS) delete input[key]
  }
  if (input.batchMessageBody === undefined) delete input.batchMessageBody
  if (input.proactiveMessageBody === undefined) delete input.proactiveMessageBody
  return input
}

/**
 * Validate and detach one plugin configuration. Unknown keys are rejected so a
 * typo in the profile patch cannot silently leave a safety value disabled.
 */
export function makeConfig (raw = {}) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('qq-private-chat-bridge: config must be an object')
  }
  const source = migrateLegacyMessageConfig(raw)
  // Removed setting: accept old profiles without silently restoring it.
  for (const key of REMOVED_CONFIG_FIELDS) delete source[key]
  for (const key of Object.keys(source)) {
    if (!CONFIG_KEYS.has(key)) throw new Error(`qq-private-chat-bridge: unknown config key "${key}"`)
  }
  const merged = { ...DEFAULT_CONFIG, ...source }
  const config = /** @type {Record<string, any>} */ ({
    ...merged,
    selfNames: [...merged.selfNames],
    forbiddenSessionIds: [...merged.forbiddenSessionIds],
    proactiveHighWindows: Array.isArray(merged.proactiveHighWindows)
      ? merged.proactiveHighWindows.map(window => window && typeof window === 'object' ? { ...window } : window)
      : merged.proactiveHighWindows,
    proactiveLowWindows: Array.isArray(merged.proactiveLowWindows)
      ? merged.proactiveLowWindows.map(window => window && typeof window === 'object' ? { ...window } : window)
      : merged.proactiveLowWindows
  })
  if (typeof config.peerName !== 'string') {
    throw new Error('qq-private-chat-bridge: peerName must be a string')
  }
  config.peerName = config.peerName.trim()
  if (!Array.isArray(config.selfNames) ||
      config.selfNames.some(name => typeof name !== 'string' || name.trim().length === 0)) {
    throw new Error('qq-private-chat-bridge: selfNames must be an array of non-empty strings (it may be empty)')
  }
  config.selfNames = [...new Set(config.selfNames.map(name => name.trim()))]
  if (typeof config.targetSessionId !== 'string') throw new Error('qq-private-chat-bridge: targetSessionId must be a string')
  config.targetSessionId = config.targetSessionId.trim()
  if (config.targetSessionId && !/^session-[0-9a-f-]+$/i.test(config.targetSessionId)) {
    throw new Error('qq-private-chat-bridge: targetSessionId must be a DSH session id like session-<uuid>')
  }
  if (typeof config.targetSessionTitle !== 'string') throw new Error('qq-private-chat-bridge: targetSessionTitle must be a string')
  if (typeof config.expectedAgentPreset !== 'string' || config.expectedAgentPreset.trim().length === 0) {
    throw new Error('qq-private-chat-bridge: expectedAgentPreset must be a non-empty string')
  }
  if (!Array.isArray(config.forbiddenSessionIds) || config.forbiddenSessionIds.some(id => typeof id !== 'string')) {
    throw new Error('qq-private-chat-bridge: forbiddenSessionIds must be an array of strings')
  }
  for (const name of ['helperPath', 'stateDir']) {
    if (typeof config[name] !== 'string') throw new Error(`qq-private-chat-bridge: ${name} must be a string`)
  }
  if (config.helperPath && !path.isAbsolute(config.helperPath)) {
    throw new Error('qq-private-chat-bridge: helperPath must be absolute when supplied')
  }
  if (config.stateDir && !path.isAbsolute(config.stateDir)) {
    throw new Error('qq-private-chat-bridge: stateDir must be absolute when supplied')
  }
  for (const name of ['proactiveEnabled', 'batchMessageHeaderEnabled', 'batchMessageFooterEnabled',
    'proactiveMessageHeaderEnabled', 'proactiveMessageFooterEnabled']) {
    if (typeof config[name] !== 'boolean') {
      throw new Error(`qq-private-chat-bridge: ${name} must be a boolean`)
    }
  }
  for (const name of ['proactiveHighWindows', 'proactiveLowWindows']) {
    if (!Array.isArray(config[name]) || config[name].length === 0) {
      throw new Error(`qq-private-chat-bridge: ${name} must be a non-empty array of {start, end} windows`)
    }
    for (const window of config[name]) {
      const start = typeof window?.start === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(window.start)
      const end = typeof window?.end === 'string' && /^(([01]\d|2[0-3]):[0-5]\d|24:00)$/.test(window.end)
      if (!start || !end) throw new Error(`qq-private-chat-bridge: ${name} has an invalid HH:MM boundary`)
      const minutes = value => value === '24:00' ? 24 * 60 : Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5))
      if (minutes(window.start) >= minutes(window.end)) {
        throw new Error(`qq-private-chat-bridge: ${name} start must be before end`)
      }
    }
  }
  for (const name of ['idleIntervalMs', 'activeIntervalMs', 'activeWindowMs', 'retryBaseMs', 'retryMaxMs',
    'resendBatchMs', 'restartBaseMs', 'restartMaxMs', 'maxElements', 'maxDepth', 'maxTreeBytes',
    'maxMessagesPerSnapshot', 'maxBatchMessages', 'maxMessageChars', 'helperStartTimeoutMs',
    'helperRequestTimeoutMs', 'helperGraceMs', 'proactiveMinPerDay', 'proactiveMaxPerDay',
    'proactiveMinGapMs', 'proactiveLatenessMs']) {
    integer(name, config[name], 1)
  }
  if (config.proactiveMinPerDay > config.proactiveMaxPerDay) {
    throw new Error('qq-private-chat-bridge: proactiveMinPerDay exceeds proactiveMaxPerDay')
  }
  if (typeof config.proactiveLateNightChance !== 'number' || !Number.isFinite(config.proactiveLateNightChance) ||
      config.proactiveLateNightChance < 0 || config.proactiveLateNightChance > 1) {
    throw new Error('qq-private-chat-bridge: proactiveLateNightChance must be between 0 and 1')
  }
  for (const name of ['debounceMs', 'warmupMs']) integer(name, config[name], 0)
  if (config.activeIntervalMs > config.idleIntervalMs) {
    throw new Error('qq-private-chat-bridge: activeIntervalMs must not exceed idleIntervalMs')
  }
  if (config.maxBatchWaitMs < config.debounceMs) {
    throw new Error('qq-private-chat-bridge: maxBatchWaitMs must be at least debounceMs')
  }
  integer('maxBatchWaitMs', config.maxBatchWaitMs, 1)
  if (config.retryBaseMs > config.retryMaxMs) throw new Error('qq-private-chat-bridge: retryBaseMs exceeds retryMaxMs')
  if (config.restartBaseMs > config.restartMaxMs) throw new Error('qq-private-chat-bridge: restartBaseMs exceeds restartMaxMs')
  if (!['debug', 'info', 'warn', 'error'].includes(config.logLevel)) {
    throw new Error('qq-private-chat-bridge: logLevel must be debug, info, warn or error')
  }
  for (const name of ['batchMessageBody', 'proactiveMessageBody']) {
    if (typeof config[name] !== 'string') {
      throw new Error(`qq-private-chat-bridge: ${name} must be a string`)
    }
    config[name] = config[name].trim()
    if (config[name].length === 0) {
      throw new Error(`qq-private-chat-bridge: ${name} must not be empty`)
    }
    if (config[name].length > MAX_CUSTOM_MESSAGE_CHARS) {
      throw new Error(`qq-private-chat-bridge: ${name} must be at most ${MAX_CUSTOM_MESSAGE_CHARS} characters`)
    }
  }
  return config
}

/** Resolve the durable state directory independently of the cwd. */
export function resolveStateDir (config, env = process.env) {
  if (config.stateDir) return path.resolve(config.stateDir)
  const home = env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return path.join(home, 'plugin-state', 'dsh-qq-private-chat-bridge')
}

/** Only the worker needs these settings; target session identity stays in Host memory. */
export function workerConfigOf (config, { stateDir, helperPath }) {
  return {
    peerName: config.peerName,
    selfNames: [...config.selfNames],
    idleIntervalMs: config.idleIntervalMs,
    activeIntervalMs: config.activeIntervalMs,
    activeWindowMs: config.activeWindowMs,
    debounceMs: config.debounceMs,
    maxBatchWaitMs: config.maxBatchWaitMs,
    warmupMs: config.warmupMs,
    proactiveEnabled: config.proactiveEnabled,
    proactiveMinPerDay: config.proactiveMinPerDay,
    proactiveMaxPerDay: config.proactiveMaxPerDay,
    proactiveHighWindows: config.proactiveHighWindows.map(window => ({ ...window })),
    proactiveLowWindows: config.proactiveLowWindows.map(window => ({ ...window })),
    proactiveLateNightChance: config.proactiveLateNightChance,
    proactiveMinGapMs: config.proactiveMinGapMs,
    proactiveLatenessMs: config.proactiveLatenessMs,
    retryBaseMs: config.retryBaseMs,
    retryMaxMs: config.retryMaxMs,
    resendBatchMs: config.resendBatchMs,
    maxElements: config.maxElements,
    maxDepth: config.maxDepth,
    maxTreeBytes: config.maxTreeBytes,
    maxMessagesPerSnapshot: config.maxMessagesPerSnapshot,
    maxBatchMessages: config.maxBatchMessages,
    maxMessageChars: config.maxMessageChars,
    helperStartTimeoutMs: config.helperStartTimeoutMs,
    helperRequestTimeoutMs: config.helperRequestTimeoutMs,
    helperGraceMs: config.helperGraceMs,
    helperPath,
    stateDir,
    logLevel: config.logLevel
  }
}
