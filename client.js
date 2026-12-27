window.__ModuleLoader__.load({
  id: 'dsh-qq-private-chat-bridge',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useState } = React
    const TARGET_PATTERN = /^session-[0-9a-f-]+$/i
    const LOG_LEVELS = ['debug', 'info', 'warn', 'error']
    const MAX_CUSTOM_MESSAGE_CHARS = 12_000
    const INSTALL_ADDRESS = 'https://github.com/WorldTooBig/dsh-qq-private-chat-bridge'
    const MESSAGE_MODE_OPTIONS = [
      { value: 'preset', label: '预设（当前文案）' },
      { value: 'custom', label: '自定义' }
    ]

    const styles = {
      section: {
        display: 'grid', gap: '14px', padding: '16px 0', color: 'inherit'
      },
      intro: {
        margin: 0, color: 'var(--dsh-text-secondary, #777)', fontSize: '13px', lineHeight: 1.55
      },
      heading: { margin: '10px 0 0', fontSize: '15px', fontWeight: 700 },
      grid: {
        display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '12px 16px'
      },
      field: { display: 'grid', gap: '6px', alignContent: 'start' },
      checkboxField: { display: 'flex', alignItems: 'flex-start', gap: '8px', lineHeight: 1.5 },
      label: { fontWeight: 600, fontSize: '13px' },
      hint: { margin: 0, color: 'var(--dsh-text-secondary, #777)', fontSize: '12px', lineHeight: 1.45 },
      input: {
        width: '100%', boxSizing: 'border-box', padding: '8px 10px', borderRadius: '6px',
        border: '1px solid var(--dsh-border, rgba(127, 127, 127, 0.45))',
        background: 'var(--dsh-surface, transparent)', color: 'inherit', font: 'inherit'
      },
      select: {
        width: '100%', boxSizing: 'border-box', padding: '8px 10px', borderRadius: '6px',
        border: '1px solid var(--dsh-border, rgba(127, 127, 127, 0.45))',
        background: 'var(--dsh-surface, transparent)', color: 'inherit', font: 'inherit'
      },
      details: {
        border: '1px solid var(--dsh-border, rgba(127, 127, 127, 0.3))',
        borderRadius: '8px', padding: '10px 12px'
      },
      summary: { cursor: 'pointer', fontWeight: 600, fontSize: '13px' },
      actions: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' },
      button: {
        padding: '6px 14px', borderRadius: '6px', border: '1px solid var(--dsh-accent, #247bbf)',
        background: 'var(--dsh-accent, #247bbf)', color: 'var(--dsh-on-accent, #fff)',
        fontWeight: 600, cursor: 'pointer'
      },
      status: { fontSize: '12px', lineHeight: 1.45 },
      error: { fontSize: '12px', lineHeight: 1.45, color: 'var(--dsh-danger, #c43b3b)' }
    }

    const installStyles = {
      section: {
        display: 'grid', gap: '8px', marginTop: '24px', padding: '14px 16px',
        border: '1px solid var(--dsh-border, rgba(127, 127, 127, 0.3))', borderRadius: '8px'
      },
      title: { margin: 0, fontSize: '14px', fontWeight: 700 },
      row: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
      address: {
        flex: '1 1 320px', minWidth: 0, padding: '8px 10px', borderRadius: '6px',
        border: '1px solid var(--dsh-border, rgba(127, 127, 127, 0.4))',
        background: 'var(--dsh-surface, transparent)', color: 'inherit',
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: '12px',
        overflowWrap: 'anywhere', userSelect: 'all'
      }
    }

    const numberText = (value, divisor = 1) => {
      if (typeof value !== 'number' || !Number.isFinite(value)) return ''
      return String(Number((value / divisor).toFixed(6)))
    }
    const plainText = value => typeof value === 'string' ? value : (value === undefined || value === null ? '' : String(value))

    function windowsToText (windows) {
      if (!Array.isArray(windows)) return ''
      return windows.map(window => `${window.start}-${window.end}`).join(', ')
    }

    function toDraft (value) {
      const current = value && typeof value === 'object' ? value : {}
      return {
        peerName: plainText(current.peerName),
        targetSessionId: plainText(current.targetSessionId),
        proactiveEnabled: current.proactiveEnabled === true,
        proactiveMinPerDay: plainText(current.proactiveMinPerDay),
        proactiveMaxPerDay: plainText(current.proactiveMaxPerDay),
        proactiveHighWindows: windowsToText(current.proactiveHighWindows),
        proactiveLateNightChancePct: typeof current.proactiveLateNightChance === 'number'
          ? String(Number((current.proactiveLateNightChance * 100).toFixed(4))) : '',
        proactiveMinSilenceMinutes: numberText(current.proactiveMinSilenceMs, 60_000),
        proactiveMinGapMinutes: numberText(current.proactiveMinGapMs, 60_000),
        debounceSeconds: numberText(current.debounceMs, 1_000),
        maxBatchWaitSeconds: numberText(current.maxBatchWaitMs, 1_000),
        batchMessageMode: current.batchMessageMode === 'custom' ? 'custom' : 'preset',
        batchMessageCustom: plainText(current.batchMessageCustom),
        proactiveMessageMode: current.proactiveMessageMode === 'custom' ? 'custom' : 'preset',
        proactiveMessageCustom: plainText(current.proactiveMessageCustom),
        idleSeconds: numberText(current.idleIntervalMs, 1_000),
        activeSeconds: numberText(current.activeIntervalMs, 1_000),
        activeWindowSeconds: numberText(current.activeWindowMs, 1_000),
        targetSessionTitle: plainText(current.targetSessionTitle),
        expectedAgentPreset: plainText(current.expectedAgentPreset),
        proactiveLatenessSeconds: numberText(current.proactiveLatenessMs, 1_000),
        logLevel: plainText(current.logLevel) || 'info',
        retryBaseMs: plainText(current.retryBaseMs),
        retryMaxMs: plainText(current.retryMaxMs),
        resendBatchMs: plainText(current.resendBatchMs),
        restartBaseMs: plainText(current.restartBaseMs),
        restartMaxMs: plainText(current.restartMaxMs)
      }
    }

    function numberFrom (draft, key, label, min, max, { integer = false } = {}) {
      const raw = String(draft[key] ?? '').trim()
      if (!/^\d+(\.\d+)?$/.test(raw)) throw new Error(`${label} 必须是非负数字。`)
      const value = Number(raw)
      if (!Number.isFinite(value) || value < min || value > max) {
        throw new Error(`${label} 必须在 ${min} 到 ${max} 之间。`)
      }
      if (integer && !Number.isInteger(value)) throw new Error(`${label} 必须是整数。`)
      return value
    }

    function windowsFrom (text) {
      const parts = String(text ?? '').split(/[，,;；\n]+/).map(part => part.trim()).filter(Boolean)
      if (parts.length === 0) throw new Error('常规主动时段至少需要一个时段。')
      return parts.map(part => {
        const match = /^([01]\d|2[0-3]):[0-5]\d\s*-\s*(([01]\d|2[0-3]):[0-5]\d|24:00)$/.exec(part)
        if (!match) throw new Error('主动时段格式应为 HH:MM-HH:MM，多个时段用逗号分隔。')
        const pieces = part.split('-').map(piece => piece.trim())
        const toMinutes = clock => clock === '24:00' ? 24 * 60 : Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5))
        if (toMinutes(pieces[0]) >= toMinutes(pieces[1])) throw new Error('主动时段的开始时间必须早于结束时间。')
        return { start: pieces[0], end: pieces[1] }
      })
    }

    function buildUpdates (draft, accepted) {
      const peerName = String(draft.peerName ?? '').trim()
      const targetSessionId = String(draft.targetSessionId ?? '').trim()
      if (!peerName) throw new Error('好友名不能为空。')
      if (!TARGET_PATTERN.test(targetSessionId)) throw new Error('目标会话 ID 格式应为 session-<uuid>。')
      if (Array.isArray(accepted?.forbiddenSessionIds) && accepted.forbiddenSessionIds.includes(targetSessionId)) {
        throw new Error('该会话在插件的禁用列表中，不能作为目标。')
      }

      const proactiveMinPerDay = numberFrom(draft, 'proactiveMinPerDay', '每天最少主动次数', 1, 100, { integer: true })
      const proactiveMaxPerDay = numberFrom(draft, 'proactiveMaxPerDay', '每天最多主动次数', 1, 100, { integer: true })
      if (proactiveMinPerDay > proactiveMaxPerDay) throw new Error('每天最少主动次数不能大于最多主动次数。')
      const highWindows = windowsFrom(draft.proactiveHighWindows)
      const lateNightChance = numberFrom(draft, 'proactiveLateNightChancePct', '深夜主动概率', 0, 100) / 100
      const minSilenceMs = Math.round(numberFrom(draft, 'proactiveMinSilenceMinutes', '主动前安静时间', 0.01, 100000) * 60_000)
      const minGapMs = Math.round(numberFrom(draft, 'proactiveMinGapMinutes', '主动计划最小间隔', 0.01, 100000) * 60_000)
      const debounceMs = Math.round(numberFrom(draft, 'debounceSeconds', '最后一条消息后等待', 0, 100000) * 1_000)
      const maxBatchWaitMs = Math.round(numberFrom(draft, 'maxBatchWaitSeconds', '最长合并等待', 0.001, 100000) * 1_000)
      if (maxBatchWaitMs < debounceMs) throw new Error('最长合并等待不能小于最后一条消息后的等待。')

      const batchMessageMode = String(draft.batchMessageMode ?? 'preset')
      if (!['preset', 'custom'].includes(batchMessageMode)) throw new Error('QQ 消息唤醒文案模式无效。')
      const batchMessageCustom = String(draft.batchMessageCustom ?? '').trim()
      if (batchMessageMode === 'custom' && batchMessageCustom.length === 0) throw new Error('QQ 消息唤醒自定义文案不能为空。')
      if (batchMessageCustom.length > MAX_CUSTOM_MESSAGE_CHARS) {
        throw new Error(`QQ 消息唤醒自定义文案不能超过 ${MAX_CUSTOM_MESSAGE_CHARS} 个字符。`)
      }
      const proactiveMessageMode = String(draft.proactiveMessageMode ?? 'preset')
      if (!['preset', 'custom'].includes(proactiveMessageMode)) throw new Error('主动聊天机会文案模式无效。')
      const proactiveMessageCustom = String(draft.proactiveMessageCustom ?? '').trim()
      if (proactiveMessageMode === 'custom' && proactiveMessageCustom.length === 0) {
        throw new Error('主动聊天机会自定义文案不能为空。')
      }
      if (proactiveMessageCustom.length > MAX_CUSTOM_MESSAGE_CHARS) {
        throw new Error(`主动聊天机会自定义文案不能超过 ${MAX_CUSTOM_MESSAGE_CHARS} 个字符。`)
      }

      const idleIntervalMs = Math.round(numberFrom(draft, 'idleSeconds', '空闲轮询间隔', 0.001, 100000) * 1_000)
      const activeIntervalMs = Math.round(numberFrom(draft, 'activeSeconds', '活跃轮询间隔', 0.001, 100000) * 1_000)
      if (activeIntervalMs > idleIntervalMs) throw new Error('活跃轮询间隔不能大于空闲轮询间隔。')
      const activeWindowMs = Math.round(numberFrom(draft, 'activeWindowSeconds', '活跃保持时间', 0.001, 100000) * 1_000)
      const proactiveLatenessMs = Math.round(numberFrom(draft, 'proactiveLatenessSeconds', '主动延迟容忍', 0.001, 100000) * 1_000)

      const expectedAgentPreset = String(draft.expectedAgentPreset ?? '').trim()
      if (!expectedAgentPreset) throw new Error('目标会话模式不能为空。')
      if (expectedAgentPreset === 'cordis') throw new Error('目标会话模式不能是 cordis 创造模式。')
      const logLevel = String(draft.logLevel ?? '')
      if (!LOG_LEVELS.includes(logLevel)) throw new Error('日志级别必须是 debug、info、warn 或 error。')
      const retryBaseMs = numberFrom(draft, 'retryBaseMs', '重试起始间隔', 1, 2 ** 31 - 1, { integer: true })
      const retryMaxMs = numberFrom(draft, 'retryMaxMs', '重试最大间隔', 1, 2 ** 31 - 1, { integer: true })
      const resendBatchMs = numberFrom(draft, 'resendBatchMs', '未 ack 重发间隔', 1, 2 ** 31 - 1, { integer: true })
      const restartBaseMs = numberFrom(draft, 'restartBaseMs', 'worker 重启起始间隔', 1, 2 ** 31 - 1, { integer: true })
      const restartMaxMs = numberFrom(draft, 'restartMaxMs', 'worker 重启最大间隔', 1, 2 ** 31 - 1, { integer: true })
      if (retryBaseMs > retryMaxMs) throw new Error('重试起始间隔不能大于重试最大间隔。')
      if (restartBaseMs > restartMaxMs) throw new Error('worker 重启起始间隔不能大于重启最大间隔。')

      return {
        peerName,
        targetSessionId,
        proactiveEnabled: draft.proactiveEnabled === true,
        proactiveMinPerDay,
        proactiveMaxPerDay,
        proactiveHighWindows: highWindows,
        proactiveLateNightChance: lateNightChance,
        proactiveMinSilenceMs: minSilenceMs,
        proactiveMinGapMs: minGapMs,
        debounceMs,
        maxBatchWaitMs,
        batchMessageMode,
        batchMessageCustom,
        proactiveMessageMode,
        proactiveMessageCustom,
        idleIntervalMs,
        activeIntervalMs,
        activeWindowMs,
        targetSessionTitle: String(draft.targetSessionTitle ?? '').trim(),
        expectedAgentPreset,
        proactiveLatenessMs,
        logLevel,
        retryBaseMs,
        retryMaxMs,
        resendBatchMs,
        restartBaseMs,
        restartMaxMs
      }
    }

    function InputField ({ label, hint, type = 'text', value, onChange, ...rest }) {
      return h('label', { style: styles.field },
        h('span', { style: styles.label }, label),
        h('input', {
          style: styles.input, type, value, onChange: event => onChange(event.target.value),
          autoComplete: 'off', spellCheck: false, ...rest
        }),
        hint ? h('p', { style: styles.hint }, hint) : null
      )
    }

    function CheckField ({ label, hint, checked, onChange }) {
      return h('div', { style: styles.field },
        h('label', { style: styles.checkboxField },
          h('input', { type: 'checkbox', checked, onChange: event => onChange(event.target.checked) }),
          h('span', { style: styles.label }, label)
        ),
        hint ? h('p', { style: styles.hint }, hint) : null
      )
    }

    function SelectField ({ label, hint, value, onChange, options }) {
      return h('label', { style: styles.field },
        h('span', { style: styles.label }, label),
        h('select', { style: styles.select, value, onChange: event => onChange(event.target.value) },
          options.map(option => {
            const optionValue = typeof option === 'object' ? option.value : option
            const optionLabel = typeof option === 'object' ? option.label : option
            return h('option', { key: optionValue, value: optionValue }, optionLabel)
          })
        ),
        hint ? h('p', { style: styles.hint }, hint) : null
      )
    }

    function TextAreaField ({ label, hint, value, onChange, rows = 8, ...rest }) {
      return h('label', { style: styles.field },
        h('span', { style: styles.label }, label),
        h('textarea', {
          style: { ...styles.input, minHeight: '160px', resize: 'vertical', lineHeight: 1.45 },
          rows, value, onChange: event => onChange(event.target.value), spellCheck: false, ...rest
        }),
        hint ? h('p', { style: styles.hint }, hint) : null
      )
    }

    function ConfigPage (props) {
      const { form, view } = props
      const snapshot = form?.state
      const value = snapshot?.value ?? {}
      const acceptedSignature = JSON.stringify(value)
      const [draft, setDraft] = useState(() => toDraft(value))
      const [busy, setBusy] = useState(false)
      const [notice, setNotice] = useState(null)

      useEffect(() => {
        setDraft(toDraft(JSON.parse(acceptedSignature)))
      }, [acceptedSignature])

      if (view === 'summary') return h('span', null, '好友名、目标会话、行为与唤醒文案设置')
      if (!form || !snapshot || snapshot.value === undefined) {
        return h('p', { style: styles.intro }, '配置正在加载；若持续不可用，请重新启用插件或刷新页面。')
      }

      const current = toDraft(value)
      const dirty = JSON.stringify(draft) !== JSON.stringify(current)
      const writable = snapshot.writable !== false
      const set = (key, next) => { setDraft(previous => ({ ...previous, [key]: next })); setNotice(null) }

      async function save (event) {
        event.preventDefault()
        let updates
        try {
          updates = buildUpdates(draft, value)
        } catch (error) {
          setNotice({ error: true, text: String(error?.message ?? error) })
          return
        }
        setBusy(true)
        setNotice(null)
        const targetChanged = updates.targetSessionId !== current.targetSessionId
        try {
          const operations = Object.entries(updates).map(([field, next]) => ({ op: 'set', path: [field], value: next }))
          const ok = await form.mutate(operations, snapshot.revision)
          if (ok) {
            setDraft(toDraft({ ...value, ...updates }))
            setNotice({
              error: false,
              text: targetChanged
                ? '已保存。目标会话已改变，旧状态已归档；插件正在重启并建立新基线。'
                : '已保存，配置正在应用；当前消息基线会保留。'
            })
          } else {
            setNotice({ error: true, text: '保存被 Host 拒绝，请检查填写内容。' })
          }
        } catch (error) {
          setNotice({ error: true, text: '保存失败：' + String(error?.message ?? error) })
        } finally {
          setBusy(false)
        }
      }

      return h('form', { style: styles.section, onSubmit: save },
        h('p', { style: styles.intro },
          '修改后会保存到 DSH profile，并自动应用。目标 ID 改到另一个会话时，会先归档旧基线、待处理批次和主动计划，避免旧聊天内容误唤醒新目标。'),
        h('div', { style: styles.grid },
          h(InputField, {
            label: '好友名（顶部私聊标题）', value: draft.peerName,
            hint: '只有顶部聊天标题精确等于这个名字时才会读取消息和唤醒 B。',
            'aria-label': '好友名', onChange: next => set('peerName', next)
          }),
          h(InputField, {
            label: '目标会话 ID', value: draft.targetSessionId, placeholder: 'session-…',
            hint: '运行中的标准模式（standard）DSH 会话 ID；不要选聊天模式（没有电脑操作工具），不要填写 A（创造模式）或旧会话。',
            'aria-label': '目标会话 ID', onChange: next => set('targetSessionId', next)
          })
        ),

        h('h3', { style: styles.heading }, '主动聊天'),
        h(CheckField, {
          label: '启用每日主动聊天机会', checked: draft.proactiveEnabled === true,
          hint: '关闭后仍会处理好友来信；只是不再按随机时段主动唤醒 B。',
          onChange: next => set('proactiveEnabled', next)
        }),
        h('div', { style: styles.grid },
          h(InputField, {
            label: '每天最少次数', type: 'number', min: 1, max: 100, step: 'any', value: draft.proactiveMinPerDay,
            hint: '每天随机计划的最少主动次数。', onChange: next => set('proactiveMinPerDay', next)
          }),
          h(InputField, {
            label: '每天最多次数', type: 'number', min: 1, max: 100, step: 'any', value: draft.proactiveMaxPerDay,
            hint: '每天随机计划的最多主动次数。', onChange: next => set('proactiveMaxPerDay', next)
          }),
          h(InputField, {
            label: '深夜主动概率（%）', type: 'number', min: 0, max: 100, step: 'any', value: draft.proactiveLateNightChancePct,
            hint: '0–100；5 表示每天 5% 概率把最多一个时段放在 22:45–次日 05:00。',
            onChange: next => set('proactiveLateNightChancePct', next)
          }),
          h(InputField, {
            label: '主动前安静时间（分钟）', type: 'number', min: 0.01, step: 'any', value: draft.proactiveMinSilenceMinutes,
            hint: '最近这段时间有好友或自己收发时，到点的主动机会会跳过。',
            onChange: next => set('proactiveMinSilenceMinutes', next)
          }),
          h(InputField, {
            label: '主动计划最小间隔（分钟）', type: 'number', min: 0.01, step: 'any', value: draft.proactiveMinGapMinutes,
            hint: '相邻主动时段之间至少间隔这么久。', onChange: next => set('proactiveMinGapMinutes', next)
          })
        ),
        h(InputField, {
          label: '常规主动时段', value: draft.proactiveHighWindows,
          placeholder: '10:00-11:45, 14:45-22:45',
          hint: '用逗号分隔多个 HH:MM-HH:MM 时段。深夜低概率时段仍固定为 22:45–次日 05:00。',
          onChange: next => set('proactiveHighWindows', next)
        }),
        h('p', { style: styles.hint },
          '开关、安静时间和延迟容忍会立即影响当前计划；每天次数、时段、深夜概率和最小间隔用于新生成的每日计划，当天已有计划保留，避免重复或超发。'),

        h('h3', { style: styles.heading }, '回复等待'),
        h('div', { style: styles.grid },
          h(InputField, {
            label: '最后一条消息后等待（秒）', type: 'number', min: 0, step: 'any', value: draft.debounceSeconds,
            hint: '最后一条新消息后等这么久，把连续消息合并成一个批次。',
            onChange: next => set('debounceSeconds', next)
          }),
          h(InputField, {
            label: '最长合并等待（秒）', type: 'number', min: 0.001, step: 'any', value: draft.maxBatchWaitSeconds,
            hint: '从第一条新消息起最多等这么久；必须不小于左侧等待。',
            onChange: next => set('maxBatchWaitSeconds', next)
          })
        ),

        h('h3', { style: styles.heading }, '唤醒文案'),
        h('p', { style: styles.hint },
          '发给目标会话的唤醒消息。头尾的 dsh-qq-private-batch / dsh-qq-proactive 标记由插件自动添加，中间正文可选预设或自定义。'),
        h(SelectField, {
          label: 'QQ 消息唤醒文案', value: draft.batchMessageMode, options: MESSAGE_MODE_OPTIONS,
          hint: '用于 QQ 新消息、未读巡检提醒和消息列表变化检查；预设即当前文案，切换到自定义时会带入预设正文。',
          onChange: next => set('batchMessageMode', next)
        }),
        draft.batchMessageMode === 'custom'
          ? h(TextAreaField, {
              label: '自定义 QQ 消息唤醒正文', value: draft.batchMessageCustom, rows: 12,
              maxLength: MAX_CUSTOM_MESSAGE_CHARS,
              hint: `可用变量：{{peerName}}（好友名）、{{batchId}}（批次 ID）。最多 ${MAX_CUSTOM_MESSAGE_CHARS} 个字符；头尾批次标记自动保留。`,
              onChange: next => set('batchMessageCustom', next)
            })
          : null,
        h(SelectField, {
          label: '主动聊天机会唤醒文案', value: draft.proactiveMessageMode, options: MESSAGE_MODE_OPTIONS,
          hint: '用于每日主动聊天机会；预设即当前文案，切换到自定义时会带入预设正文。',
          onChange: next => set('proactiveMessageMode', next)
        }),
        draft.proactiveMessageMode === 'custom'
          ? h(TextAreaField, {
              label: '自定义主动聊天机会正文', value: draft.proactiveMessageCustom, rows: 12,
              maxLength: MAX_CUSTOM_MESSAGE_CHARS,
              hint: `可用变量：{{peerName}}（好友名）、{{proactiveId}}（主动机会 ID）、{{scheduledTime}}（计划时间，Asia/Shanghai，格式 YYYY-MM-DD HH:MM）。最多 ${MAX_CUSTOM_MESSAGE_CHARS} 个字符；头尾主动机会标记自动保留。`,
              onChange: next => set('proactiveMessageCustom', next)
            })
          : null,

        h('details', { style: styles.details },
          h('summary', { style: styles.summary }, '高级设置（轮询、超时、重试与标题检查）'),
          h('p', { style: styles.hint },
            '这些设置很少需要改。修改后会重启 worker；当前 peerName 和 targetSessionId 不变时，消息基线会保留。'),
          h('div', { style: { ...styles.grid, marginTop: '12px' } },
            h(InputField, {
              label: '空闲轮询间隔（秒）', type: 'number', min: 0.001, step: 'any', value: draft.idleSeconds,
              onChange: next => set('idleSeconds', next)
            }),
            h(InputField, {
              label: '活跃轮询间隔（秒）', type: 'number', min: 0.001, step: 'any', value: draft.activeSeconds,
              onChange: next => set('activeSeconds', next)
            }),
            h(InputField, {
              label: '收到消息后保持活跃（秒）', type: 'number', min: 0.001, step: 'any', value: draft.activeWindowSeconds,
              onChange: next => set('activeWindowSeconds', next)
            }),
            h(InputField, {
              label: '主动时段延迟容忍（秒）', type: 'number', min: 0.001, step: 'any', value: draft.proactiveLatenessSeconds,
              hint: '超过这个时间才轮到检查的主动时段会直接跳过，不补发。',
              onChange: next => set('proactiveLatenessSeconds', next)
            }),
            h(InputField, {
              label: '严格目标标题检查（可选）', value: draft.targetSessionTitle,
              hint: '留空关闭；填写后目标会话的当前标题必须精确等于它才允许投递。',
              onChange: next => set('targetSessionTitle', next)
            }),
            h(InputField, {
              label: '目标会话模式（expectedAgentPreset）', value: draft.expectedAgentPreset,
              hint: '必须保持 standard（标准模式）。聊天模式没有电脑操作工具，不能用；填写 cordis 会被拒绝。',
              onChange: next => set('expectedAgentPreset', next)
            }),
            h(SelectField, {
              label: '日志级别', value: draft.logLevel, options: LOG_LEVELS,
              onChange: next => set('logLevel', next)
            }),
            h(InputField, {
              label: '重试起始间隔（毫秒）', type: 'number', min: 1, step: 'any', value: draft.retryBaseMs,
              onChange: next => set('retryBaseMs', next)
            }),
            h(InputField, {
              label: '重试最大间隔（毫秒）', type: 'number', min: 1, step: 'any', value: draft.retryMaxMs,
              onChange: next => set('retryMaxMs', next)
            }),
            h(InputField, {
              label: '未 ack 批次重发间隔（毫秒）', type: 'number', min: 1, step: 'any', value: draft.resendBatchMs,
              onChange: next => set('resendBatchMs', next)
            }),
            h(InputField, {
              label: 'worker 重启起始退避（毫秒）', type: 'number', min: 1, step: 'any', value: draft.restartBaseMs,
              onChange: next => set('restartBaseMs', next)
            }),
            h(InputField, {
              label: 'worker 重启最大退避（毫秒）', type: 'number', min: 1, step: 'any', value: draft.restartMaxMs,
              onChange: next => set('restartMaxMs', next)
            })
          )
        ),

        h('div', { style: styles.actions },
          h('button', {
            type: 'submit', style: styles.button, disabled: busy || !dirty || !writable,
            'aria-busy': busy ? 'true' : undefined
          }, busy ? '保存中…' : '保存'),
          h('span', { style: styles.status }, dirty ? '有尚未保存的修改' : '当前显示的是已生效值')
        ),
        dirty && draft.targetSessionId.trim() !== current.targetSessionId
          ? h('p', { style: styles.hint }, '注意：保存后目标会话 ID 会改变，旧目标的状态会归档，worker 将重新加载。')
          : null,
        writable ? null : h('p', { style: styles.error }, '当前配置在此 profile 中不可写。'),
        notice ? h('p', { style: notice.error ? styles.error : styles.status }, notice.text) : null
      )
    }

    function InstallAddressSection (props) {
      const [copyState, setCopyState] = useState('idle')
      const subject = props.subject
      if (!(subject && subject.kind === 'bundle' && subject.pkg && subject.pkg.name === 'dsh-qq-private-chat-bridge')) return null

      async function copy () {
        try {
          if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') throw new Error('clipboard unavailable')
          await navigator.clipboard.writeText(INSTALL_ADDRESS)
          setCopyState('copied')
          return
        } catch {}
        try {
          const area = document.createElement('textarea')
          area.value = INSTALL_ADDRESS
          area.setAttribute('readonly', '')
          area.style.position = 'fixed'
          area.style.opacity = '0'
          document.body.appendChild(area)
          area.select()
          const ok = document.execCommand('copy')
          area.remove()
          setCopyState(ok ? 'copied' : 'error')
        } catch {
          setCopyState('error')
        }
      }

      return h('section', { style: installStyles.section, 'aria-label': '安装地址' },
        h('h3', { style: installStyles.title }, '安装地址'),
        h('p', { style: styles.hint }, '复制此地址到 DSH 的“插件 → 添加插件”，可直接安装或重装本插件。'),
        h('div', { style: installStyles.row },
          h('code', { style: installStyles.address }, INSTALL_ADDRESS),
          h('button', {
            type: 'button', style: { ...styles.button, padding: '6px 12px', fontSize: '12px', flexShrink: 0 },
            onClick: copy, title: '复制安装地址'
          }, copyState === 'copied' ? '已复制' : '复制地址')
        ),
        copyState === 'error' ? h('p', { style: styles.error }, '复制失败，请手动选中地址复制。') : null
      )
    }

    return {
      inject: ['slots', 'configForms'],
      apply(ctx) {
        const configForm = ctx.configForms.get('qq-private-chat-bridge')
        function BundleConfigPage (props) {
          const [state, setState] = useState(() => configForm.getSnapshot())
          useEffect(() => {
            const sync = () => setState(configForm.getSnapshot())
            sync()
            return configForm.subscribe(sync)
          }, [configForm])
          return h(ConfigPage, {
            view: props.view,
            form: {
              state,
              mutate: (operations, revision) => configForm.mutate(operations, revision)
            }
          })
        }
        ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
          name: 'plugins.bundle.config',
          key: 'dsh-qq-private-chat-bridge'
        }, BundleConfigPage))
        ctx.slots.inject('plugins.detail.section', () => ctx.slots.register({
          name: 'plugins.detail.section',
          id: 'dsh-qq-private-chat-bridge-install-address'
        }, InstallAddressSection))
      }
    }
  }
})
