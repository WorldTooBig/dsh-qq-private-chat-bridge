import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

import { DEFAULT_CONFIG, makeConfig, resolveStateDir } from './src/config.js'
import { createJsonlLogger } from './src/log.js'
import { createSupervisor } from './src/supervisor.js'
import { prepareTargetBinding } from './src/target-state.js'

export const name = 'qq-private-chat-bridge'
export const inject = ['agents']

const PACKAGE_ROOT = path.dirname(fileURLToPath(import.meta.url))

function loadSchemaBuilder () {
  const candidates = [createRequire(import.meta.url)]
  const installDirs = new Set()
  if (process.env.DSH_INSTALL_DIR) installDirs.add(process.env.DSH_INSTALL_DIR)
  if (process.resourcesPath) {
    installDirs.add(path.join(process.resourcesPath, 'app.asar', 'dsh'))
    installDirs.add(path.join(process.resourcesPath, 'app.asar.unpacked', 'dsh'))
  }
  for (const dir of installDirs) {
    candidates.push(createRequire(path.join(dir, 'package.json')))
  }
  let firstError
  for (const require of candidates) {
    try {
      return require('@deepseek-ai/schemastery')
    } catch (error) {
      firstError ??= error
    }
  }
  throw firstError
}

const Schema = loadSchemaBuilder()
const editableConfigSchema = {
  peerName: Schema.string().default(DEFAULT_CONFIG.peerName)
    .description('顶部私聊标题中要匹配的好友名').volatile(),
  targetSessionId: Schema.string().default(DEFAULT_CONFIG.targetSessionId)
    .description('允许被唤醒的 DSH 会话 ID（必须为标准模式；聊天模式没有电脑操作工具）').volatile(),
  proactiveEnabled: Schema.boolean().default(DEFAULT_CONFIG.proactiveEnabled)
    .description('启用每日随机主动聊天机会').volatile(),
  proactiveMinPerDay: Schema.number().default(DEFAULT_CONFIG.proactiveMinPerDay)
    .description('每天最少主动次数').volatile(),
  proactiveMaxPerDay: Schema.number().default(DEFAULT_CONFIG.proactiveMaxPerDay)
    .description('每天最多主动次数').volatile(),
  proactiveHighWindows: Schema.array(Schema.object({
    start: Schema.string(), end: Schema.string()
  })).default(DEFAULT_CONFIG.proactiveHighWindows)
    .description('常规主动时段；深夜时段仍固定为 22:45–次日05:00').volatile(),
  proactiveLateNightChance: Schema.number().min(0).max(1).default(DEFAULT_CONFIG.proactiveLateNightChance)
    .description('每天至少一个主动时段落在深夜的概率（0–1）').volatile(),
  proactiveMinSilenceMs: Schema.number().default(DEFAULT_CONFIG.proactiveMinSilenceMs)
    .description('最近多久有好友或自己收发时跳过主动机会（毫秒）').volatile(),
  proactiveMinGapMs: Schema.number().default(DEFAULT_CONFIG.proactiveMinGapMs)
    .description('每日主动计划相邻时段的最小间隔（毫秒）').volatile(),
  debounceMs: Schema.number().default(DEFAULT_CONFIG.debounceMs)
    .description('最后一条新消息后的去抖等待（毫秒）').volatile(),
  maxBatchWaitMs: Schema.number().default(DEFAULT_CONFIG.maxBatchWaitMs)
    .description('一个批次从首条来信起的最长等待（毫秒）').volatile(),
  batchMessageBody: Schema.string()
    .description('QQ 唤醒正文；固定头尾可分别开关，可用 {{peerName}}、{{batchId}}').volatile(),
  batchMessageHeaderEnabled: Schema.boolean().default(DEFAULT_CONFIG.batchMessageHeaderEnabled)
    .description('QQ 消息唤醒是否包含固定头（批次标记与【QQ 新消息提醒】）').volatile(),
  batchMessageFooterEnabled: Schema.boolean().default(DEFAULT_CONFIG.batchMessageFooterEnabled)
    .description('QQ 消息唤醒是否包含固定尾（批次 ID 与结束标记）').volatile(),
  proactiveMessageBody: Schema.string()
    .description('主动聊天机会正文；固定头尾可分别开关，可用 {{peerName}}、{{proactiveId}}、{{scheduledTime}}').volatile(),
  proactiveMessageHeaderEnabled: Schema.boolean().default(DEFAULT_CONFIG.proactiveMessageHeaderEnabled)
    .description('主动聊天机会唤醒是否包含固定头（机会标记与标题）').volatile(),
  proactiveMessageFooterEnabled: Schema.boolean().default(DEFAULT_CONFIG.proactiveMessageFooterEnabled)
    .description('主动聊天机会唤醒是否包含固定尾（机会 ID、计划时间与结束标记）').volatile(),
  idleIntervalMs: Schema.number().default(DEFAULT_CONFIG.idleIntervalMs)
    .description('空闲时轮询间隔（毫秒）').volatile(),
  activeIntervalMs: Schema.number().default(DEFAULT_CONFIG.activeIntervalMs)
    .description('活跃窗口内轮询间隔（毫秒）').volatile(),
  activeWindowMs: Schema.number().default(DEFAULT_CONFIG.activeWindowMs)
    .description('每次新收发后的活跃保持时间（毫秒）').volatile(),
  targetSessionTitle: Schema.string().default(DEFAULT_CONFIG.targetSessionTitle)
    .description('可选的严格目标标题检查；留空关闭').volatile(),
  expectedAgentPreset: Schema.string().min(1).default(DEFAULT_CONFIG.expectedAgentPreset)
    .description('目标会话应有的 DSH preset；必须为 standard（标准模式），聊天模式没有电脑操作工具').volatile(),
  proactiveLatenessMs: Schema.number().default(DEFAULT_CONFIG.proactiveLatenessMs)
    .description('主动时段到点后允许延迟触发的上限（毫秒）').volatile(),
  logLevel: Schema.string().default(DEFAULT_CONFIG.logLevel)
    .description('日志级别：debug/info/warn/error').volatile(),
  retryBaseMs: Schema.number().default(DEFAULT_CONFIG.retryBaseMs)
    .description('重试退避起始间隔（毫秒）').volatile(),
  retryMaxMs: Schema.number().default(DEFAULT_CONFIG.retryMaxMs)
    .description('重试退避最大间隔（毫秒）').volatile(),
  resendBatchMs: Schema.number().default(DEFAULT_CONFIG.resendBatchMs)
    .description('未 ack 批次的重新发送间隔（毫秒）').volatile(),
  restartBaseMs: Schema.number().default(DEFAULT_CONFIG.restartBaseMs)
    .description('worker 重启退避起始间隔（毫秒）').volatile(),
  restartMaxMs: Schema.number().default(DEFAULT_CONFIG.restartMaxMs)
    .description('worker 重启退避最大间隔（毫秒）').volatile(),
  // Kept out of the visible form, but live so the client can reject a forbidden target
  // before asking the Host to persist it.
  forbiddenSessionIds: Schema.array(Schema.string()).default(DEFAULT_CONFIG.forbiddenSessionIds)
    .description('禁止作为目标的会话 ID').volatile()
}
const passiveConfigSchema = Object.fromEntries(Object.keys(DEFAULT_CONFIG)
  .filter(key => !Object.hasOwn(editableConfigSchema, key))
  .map(key => [key, Schema.any()]))

/**
 * Expose the operator-facing fields as editable in the Plugins page form.
 * Other settings stay permissive; makeConfig continues to perform complete
 * validation at activation and for every live update.
 */
export const Config = Schema.object({
  ...passiveConfigSchema,
  ...editableConfigSchema
})

/**
 * Resolve the installed Windows helper without extracting or modifying asar.
 * An explicit config.helperPath wins so local diagnostics can point at the
 * same verified payload.
 */
export function resolveHelperPath (config, {
  env = process.env,
  resourcesPath = process.resourcesPath,
  arch = process.arch
} = {}) {
  if (config.helperPath) {
    if (!fs.existsSync(config.helperPath)) throw new Error(`qq-private-chat-bridge: helperPath does not exist: ${config.helperPath}`)
    return config.helperPath
  }
  const architecture = arch === 'arm64' ? 'arm64' : 'x64'
  const file = path.join('native', 'bin', `win-${architecture}`, 'dsh-cua-windows.exe')
  const candidates = []
  if (resourcesPath) {
    candidates.push(path.join(resourcesPath, 'app.asar.unpacked', 'dsh', 'node_modules', '@deepseek-ai',
      'dsh-cua-windows', file))
  }
  if (env.DSH_INSTALL_DIR) {
    const unpacked = env.DSH_INSTALL_DIR.replace(/([\\/])app\.asar(?=[\\/])/u, '$1app.asar.unpacked')
    candidates.push(path.resolve(unpacked, '..', '..', '@deepseek-ai', 'dsh-cua-windows', file))
  }
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate
  }
  throw new Error('qq-private-chat-bridge: installed @deepseek-ai/dsh-cua-windows native helper was not found; set config.helperPath')
}

/**
 * Host-only plugin entry. Native helper communication exists exclusively in
 * the child worker. This function never opens a socket or reads QQ itself.
 */
export function apply (ctx, rawConfig = {}) {
  const operatorValue = value =>
    value !== null && typeof value === 'object' && typeof value.get === 'function' ? value.get() : value
  const readOperatorConfig = () => {
    const plain = { ...rawConfig }
    for (const [key, value] of Object.entries(rawConfig)) {
      const current = operatorValue(value)
      if (current === undefined) delete plain[key]
      else plain[key] = current
    }
    return plain
  }
  const config = makeConfig(readOperatorConfig())
  const assertOperational = candidate => {
    if (!candidate.targetSessionId) {
      return false
    }
    if (!candidate.peerName) {
      throw new Error('qq-private-chat-bridge: peerName is required when targetSessionId is configured')
    }
    if (candidate.forbiddenSessionIds.includes(candidate.targetSessionId)) {
      throw new Error('qq-private-chat-bridge: targetSessionId is on the forbidden-session list (creator session A and old conversations are protected)')
    }
    if (candidate.expectedAgentPreset === 'cordis') {
      throw new Error('qq-private-chat-bridge: expectedAgentPreset must identify the standard preset, not cordis creator mode')
    }
    return true
  }
  if (config.targetSessionId) assertOperational(config)
  const stateDir = resolveStateDir(config)
  let logger = createJsonlLogger(path.join(stateDir, 'logs', 'host.jsonl'), config.logLevel)
  const sessionServices = {}
  try {
    const sessionProjections = ctx.get?.('sessionProjections')
    const sessionQuery = ctx.get?.('sessionQuery')
    if (sessionProjections) sessionServices.sessionProjections = sessionProjections
    if (sessionQuery) sessionServices.sessionQuery = sessionQuery
  } catch (error) {
    logger.warn('optional_session_services_unavailable', { error: String(error?.message ?? error).slice(0, 300) })
  }
  let active
  let disposed = false
  let transition = Promise.resolve()
  const errorText = error => String(error?.message ?? error).slice(0, 600)

  const activate = async nextConfig => {
    if (disposed || !nextConfig.targetSessionId) return
    const helperPath = resolveHelperPath(nextConfig)
    const targetBinding = prepareTargetBinding({
      stateDir, targetSessionId: nextConfig.targetSessionId, peerName: nextConfig.peerName
    })
    if (targetBinding.changed) {
      logger.warn('target_change_state_archived', {
        reason: targetBinding.reason,
        previousTargetSessionId: targetBinding.previousTargetSessionId,
        targetSessionId: nextConfig.targetSessionId,
        archiveDir: targetBinding.archiveDir
      })
    }
    const supervisor = createSupervisor({
      config: nextConfig,
      stateDir,
      helperPath,
      workerPath: path.join(PACKAGE_ROOT, 'worker.mjs'),
      agents: ctx.agents,
      sessionServices,
      logger,
      execPath: process.execPath,
      env: process.env
    })
    active = { supervisor, config: nextConfig }
    logger.info('plugin_apply', {
      targetSessionId: nextConfig.targetSessionId,
      targetSessionTitle: nextConfig.targetSessionTitle || null,
      expectedAgentPreset: nextConfig.expectedAgentPreset,
      helperPath,
      stateDir
    })
    try {
      await supervisor.start()
    } catch (error) {
      logger.error('supervisor_start_failed', { error: errorText(error) })
    }
  }

  const reconcile = async nextConfig => {
    if (disposed) return
    if (active && isDeepStrictEqual(active.config, nextConfig)) return
    const previous = active
    active = undefined
    if (previous) {
      try {
        await previous.supervisor.stop()
      } catch (error) {
        logger.error('supervisor_stop_failed', { error: errorText(error) })
        return
      }
    }
    if (disposed) return
    logger = createJsonlLogger(path.join(stateDir, 'logs', 'host.jsonl'), nextConfig.logLevel)
    if (nextConfig.targetSessionId) {
      await activate(nextConfig)
    } else {
      logger.info('awaiting_configuration', { message: 'set peerName and targetSessionId in the plugin settings page' })
    }
  }

  const onVolatileUpdate = () => {
    let nextConfig
    try {
      nextConfig = makeConfig(readOperatorConfig())
      if (nextConfig.targetSessionId) assertOperational(nextConfig)
    } catch (error) {
      logger.error('config_update_invalid', { error: errorText(error) })
      return
    }
    transition = transition.then(() => reconcile(nextConfig))
      .catch(error => logger.error('supervisor_reconfigure_failed', { error: errorText(error) }))
  }
  ctx.on('loader/volatile-update', onVolatileUpdate)

  ctx.effect(() => {
    transition = transition.then(() => reconcile(config))
      .catch(error => logger.error('supervisor_start_failed', { error: errorText(error) }))
    return async () => {
      if (disposed) return
      disposed = true
      await transition.catch(() => {})
      const current = active
      active = undefined
      if (current) {
        await current.supervisor.stop().catch(error => {
          logger.error('supervisor_stop_failed', { error: errorText(error) })
        })
      }
    }
  }, 'qq-private-chat-bridge.supervisor')
}
