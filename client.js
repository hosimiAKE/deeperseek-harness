window.__ModuleLoader__.load({
  id: 'deeperseek-harness',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'deeperseekEnhancements'
    const CHANNEL = '/deeperseek-harness'

    const zh = {
      nav: '增强功能',
      'page.title': '增强功能',
      'page.intro': '控制 Deeperseek Harness 的增强能力。保存后设置立即生效；插件会重新加载以应用新的实施细节。',
      'actions.save': '保存更改',
      'actions.saving': '正在保存…',
      'actions.discard': '放弃更改',
      'actions.retry': '重试',
      'actions.restoreDefaults': '恢复此特性的默认值',
      'status.loading': '正在读取设置…',
      'status.loadError': '读取设置失败。',
      'status.saveError': '保存设置失败。',
      'status.saved': '已保存，设置已生效。',
      'status.unsaved': '有未保存的更改',
      'status.readOnly': '当前环境无法保存插件配置（需要 DSH 的配置编辑器与可写入的插件配置行）。',
      'status.fixErrors': '请先修正标出的设置值。',
      'status.empty': '没有可配置的增强特性。',
      'status.pageError': '增强功能页面出错。',
      'enabledAria': '启用此增强特性',
      'details': '实施细节',
      'validation.integer': '必须是整数。',
      'validation.range': '超出允许范围。',
      'validation.enum': '不是有效的选项。',
      'validation.boolean': '必须是布尔值。',
      'feature.hashline.title': 'Hashline 行锚点编辑',
      'feature.hashline.description': '用流式读取、整文件 revision 保护和行锚点批量编辑替换内置的 read / edit，并隐藏旧的 apply_patch 工具。',
      'feature.timeline-compact.title': '时间线更新后自动压缩',
      'feature.timeline-compact.description': '仅在 DSH 的“时间线”功能启用时生效。任务树等时间线状态发生实质更新后，在 Agent 回到空闲（本轮结束时）立即调用一次 DSH 官方 compact。只替换模型可见的旧上下文，时间线日志与投影保持完整，后续更新仍会继续触发。',
      'field.hashline.readLimit.label': '单次读取最大行数',
      'field.hashline.readLimit.help': 'read 一次最多返回的输出行数。',
      'field.hashline.readMaxLineLength.label': '单行最大显示长度',
      'field.hashline.readMaxLineLength.help': '超长行会被截断显示；完整行哈希不受影响。',
      'field.hashline.readMaxBytes.label': '单次读取字节上限',
      'field.hashline.readMaxBytes.help': 'read 输出窗口的最大字节数。',
      'field.hashline.maxEchoAnchors.label': '回显的新锚点数上限',
      'field.hashline.maxEchoAnchors.help': 'edit 成功后最多返回多少个变更行新锚点；0 表示不回显。',
      'field.hashline.maxEdits.label': '单次编辑操作数上限',
      'field.hashline.maxEdits.help': '一次 edit 调用允许的最大改动条数。',
      'field.hashline.editMaxFileBytes.label': '可编辑文件大小上限（字节）',
      'field.hashline.editMaxFileBytes.help': '超过此大小的文件会在写盘前被拒绝；edit 仍是原子整文件改写。',
      'field.hashline.hideApplyPatch.label': '隐藏旧的 apply_patch',
      'field.hashline.hideApplyPatch.help': '启用时模型不再看到旧的 apply_patch 工具；write 保持可用。',
      'field.timeline-compact.triggerOn.label': '触发范围',
      'field.timeline-compact.triggerOn.help': '选择哪些时间线状态写入算作一次“时间线更新”。',
      'option.timeline-compact.triggerOn.task-updates': '仅任务树更新（推荐）',
      'option.timeline-compact.triggerOn.all-updates': '所有时间线变更（含选择、讨论、优先级、报告）',
      'field.timeline-compact.cooldownSeconds.label': '两次压缩的最小间隔（秒）',
      'field.timeline-compact.cooldownSeconds.help': '0 表示不额外等待。同一回合内的多次时间线更新会合并为一次压缩，等待 Agent 到达安全空闲点后执行。',
    }

    const en = {
      nav: 'Enhancements',
      'page.title': 'Enhancements',
      'page.intro': 'Control Deeperseek Harness enhancements. Saved changes take effect immediately; the plugin reloads to apply the new details.',
      'actions.save': 'Save changes',
      'actions.saving': 'Saving…',
      'actions.discard': 'Discard changes',
      'actions.retry': 'Retry',
      'actions.restoreDefaults': 'Restore this feature’s defaults',
      'status.loading': 'Loading settings…',
      'status.loadError': 'Could not load settings.',
      'status.saveError': 'Could not save settings.',
      'status.saved': 'Saved. The changes are active.',
      'status.unsaved': 'Unsaved changes',
      'status.readOnly': 'Plugin configuration cannot be saved in this environment (the DSH config editor and a writable plugin row are required).',
      'status.fixErrors': 'Fix the highlighted setting values first.',
      'status.empty': 'No configurable enhancements.',
      'status.pageError': 'The Enhancements page hit an error.',
      'enabledAria': 'Enable this enhancement',
      'details': 'Implementation details',
      'validation.integer': 'Must be a whole number.',
      'validation.range': 'Out of the allowed range.',
      'validation.enum': 'Not a valid option.',
      'validation.boolean': 'Must be true or false.',
      'feature.hashline.title': 'Hashline editing',
      'feature.hashline.description': 'Replaces the built-in read / edit tools with streaming reads, whole-file revision guards, and anchor-based batch edits, and hides the legacy apply_patch tool.',
      'feature.timeline-compact.title': 'Compact after Timeline updates',
      'feature.timeline-compact.description': 'Works only while DSH’s Timeline feature is enabled. After a substantive Timeline update such as a task-tree change, one official DSH compaction runs as soon as the Agent is safely idle (normally at the end of the turn). Only older model-visible context is replaced; Timeline’s log and projection stay intact, and later updates keep triggering compactions.',
      'field.hashline.readLimit.label': 'Maximum lines per read',
      'field.hashline.readLimit.help': 'The largest number of output lines one read returns.',
      'field.hashline.readMaxLineLength.label': 'Maximum displayed line length',
      'field.hashline.readMaxLineLength.help': 'Long lines are truncated for display; the full line hash is unaffected.',
      'field.hashline.readMaxBytes.label': 'Read output byte limit',
      'field.hashline.readMaxBytes.help': 'Maximum bytes in the read output window.',
      'field.hashline.maxEchoAnchors.label': 'Maximum echoed new anchors',
      'field.hashline.maxEchoAnchors.help': 'How many changed-line anchors a successful edit returns; 0 disables echoing.',
      'field.hashline.maxEdits.label': 'Maximum edits per call',
      'field.hashline.maxEdits.help': 'Maximum number of edit operations in one edit call.',
      'field.hashline.editMaxFileBytes.label': 'Editable file size limit (bytes)',
      'field.hashline.editMaxFileBytes.help': 'Larger files are refused before writing; edit is still an atomic whole-file rewrite.',
      'field.hashline.hideApplyPatch.label': 'Hide legacy apply_patch',
      'field.hashline.hideApplyPatch.help': 'When enabled the model no longer sees the old apply_patch tool; write stays available.',
      'field.timeline-compact.triggerOn.label': 'Trigger scope',
      'field.timeline-compact.triggerOn.help': 'Choose which Timeline state writes count as a Timeline update.',
      'option.timeline-compact.triggerOn.task-updates': 'Task tree updates only (recommended)',
      'option.timeline-compact.triggerOn.all-updates': 'All Timeline changes (selection, discussions, priority, reports)',
      'field.timeline-compact.cooldownSeconds.label': 'Minimum interval between compactions (seconds)',
      'field.timeline-compact.cooldownSeconds.help': '0 adds no extra wait. Several Timeline updates in one turn coalesce into one compaction once the Agent reaches a safe idle point.',
    }

    const CSS = `
.dsh-eh { display:flex; flex-direction:column; gap:20px; width:100%; max-width:760px; min-width:0; color:var(--dsw-alias-label-primary); }
.dsh-eh * { box-sizing:border-box; }
.dsh-eh__header { display:flex; flex-direction:column; gap:6px; }
.dsh-eh__title { margin:0; font-size:20px; line-height:28px; font-weight:600; letter-spacing:-0.01em; }
.dsh-eh__intro { margin:0; font-size:13px; line-height:20px; color:var(--dsw-alias-label-secondary); }
.dsh-eh__card { display:flex; flex-direction:column; gap:14px; padding:18px; border:0.5px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l1)); border-radius:var(--dsw-radius-xl, 16px); background:var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-1)); }
.dsh-eh__cardHead { display:flex; align-items:flex-start; justify-content:space-between; gap:16px; }
.dsh-eh__cardMain { min-width:0; display:flex; flex-direction:column; gap:6px; }
.dsh-eh__cardTitle { margin:0; font-size:15px; line-height:22px; font-weight:600; }
.dsh-eh__desc { margin:0; font-size:13px; line-height:20px; color:var(--dsw-alias-label-secondary); overflow-wrap:anywhere; }
.dsh-eh__fields { display:flex; flex-direction:column; border-top:0.5px solid var(--dsw-alias-border-l1); }
.dsh-eh__field { display:flex; align-items:center; justify-content:space-between; gap:20px; padding:12px 0; border-bottom:0.5px solid var(--dsw-alias-border-l1); }
.dsh-eh__field:last-child { border-bottom:0; padding-bottom:0; }
.dsh-eh__fieldText { display:flex; flex-direction:column; gap:3px; min-width:0; }
.dsh-eh__label { font-size:13px; line-height:20px; font-weight:500; color:var(--dsw-alias-label-primary); }
.dsh-eh__help { font-size:12px; line-height:18px; color:var(--dsw-alias-label-secondary); overflow-wrap:anywhere; }
.dsh-eh__fieldError { font-size:12px; line-height:18px; color:var(--dsw-alias-state-error-primary); }
.dsh-eh__control { flex:none; display:flex; flex-direction:column; align-items:flex-end; gap:4px; }
.dsh-eh__input, .dsh-eh__select { width:190px; max-width:100%; height:32px; padding:0 10px; border:0.5px solid var(--dsw-alias-border-l2); border-radius:8px; background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); font:inherit; font-size:13px; }
.dsh-eh__select { padding-right:6px; }
.dsh-eh__input:focus-visible, .dsh-eh__select:focus-visible, .dsh-eh__switch:focus-visible, .dsh-eh__button:focus-visible, .dsh-eh__link:focus-visible { outline:2px solid var(--dsw-alias-brand-primary); outline-offset:2px; }
.dsh-eh__input:disabled, .dsh-eh__select:disabled, .dsh-eh__switch:disabled, .dsh-eh__button:disabled, .dsh-eh__link:disabled { opacity:0.5; cursor:not-allowed; }
.dsh-eh__switch { flex:none; position:relative; width:36px; height:20px; padding:0; border:0; border-radius:999px; background:var(--dsw-alias-border-l2); cursor:pointer; transition:background 120ms ease; }
.dsh-eh__switch.is-on { background:var(--dsw-alias-brand-primary); }
.dsh-eh__thumb { position:absolute; top:2px; left:2px; width:16px; height:16px; border-radius:50%; background:var(--dsw-alias-bg-base); transition:transform 120ms ease; }
.dsh-eh__switch.is-on .dsh-eh__thumb { transform:translateX(16px); }
.dsh-eh__cardFoot { display:flex; justify-content:flex-end; }
.dsh-eh__link { padding:0; border:0; background:none; color:var(--dsw-alias-brand-primary); font:inherit; font-size:12px; line-height:18px; cursor:pointer; }
.dsh-eh__link:hover:not(:disabled) { text-decoration:underline; }
.dsh-eh__actions { display:flex; align-items:center; justify-content:flex-end; flex-wrap:wrap; gap:8px; }
.dsh-eh__actionsSpacer { flex:1; min-width:0; }
.dsh-eh__button { height:32px; padding:0 14px; border-radius:8px; border:0.5px solid var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); font:inherit; font-size:13px; font-weight:500; cursor:pointer; }
.dsh-eh__button--primary { border-color:transparent; background:var(--dsw-alias-brand-primary); color:var(--dsw-alias-bg-base); }
.dsh-eh__banner { margin:0; padding:10px 12px; border-radius:10px; font-size:13px; line-height:20px; overflow-wrap:anywhere; }
.dsh-eh__banner--error { color:var(--dsw-alias-state-error-primary); background:var(--dsw-alias-bg-layer-1); border:0.5px solid var(--dsw-alias-state-error-primary); }
.dsh-eh__banner--success { color:var(--dsw-alias-state-success-primary); background:var(--dsw-alias-bg-layer-1); border:0.5px solid var(--dsw-alias-state-success-primary); }
.dsh-eh__banner--warn { color:var(--dsw-alias-label-primary); background:var(--dsw-alias-bg-layer-1); border:0.5px solid var(--dsw-alias-state-warn-primary); }
.dsh-eh__muted { margin:0; font-size:12px; line-height:18px; color:var(--dsw-alias-label-secondary); }
.dsh-eh__errorDetail { white-space:pre-wrap; overflow-wrap:anywhere; }
.dsh-eh__loading { padding:24px 0; font-size:13px; line-height:20px; color:var(--dsw-alias-label-secondary); }
@media (max-width: 600px) {
  .dsh-eh__field { align-items:flex-start; flex-direction:column; gap:8px; }
  .dsh-eh__control { width:100%; align-items:stretch; }
  .dsh-eh__input, .dsh-eh__select { width:100%; }
  .dsh-eh__cardHead { gap:10px; }
  .dsh-eh__actions { justify-content:stretch; }
  .dsh-eh__button { flex:1; }
}
`

    function tr(t, key, fallback) {
      try {
        const value = t(key)
        return typeof value === 'string' && value.length > 0 && value !== key ? value : fallback
      } catch (_error) {
        return fallback
      }
    }

    function cloneDraft(draft) {
      const next = {}
      for (const id of Object.keys(draft)) next[id] = { ...draft[id] }
      return next
    }

    function draftFromSnapshot(snapshot) {
      const draft = {}
      for (const feature of snapshot.features) {
        draft[feature.id] = { enabled: feature.enabled, ...feature.config }
      }
      return draft
    }

    function defaultsOf(feature) {
      return { enabled: feature.defaults.enabled, ...feature.defaults.config }
    }

    function errorText(t, code) {
      if (code === 'integer') return t('validation.integer')
      if (code === 'boolean') return t('validation.boolean')
      if (code === 'enum') return t('validation.enum')
      if (code === 'range') return t('validation.range')
      return code
    }

    function validateDraft(snapshot, draft) {
      const errors = {}
      const payload = {}
      for (const feature of snapshot.features) {
        const entry = draft[feature.id]
        if (entry === null || typeof entry !== 'object') {
          errors[feature.id + '.enabled'] = 'boolean'
          continue
        }
        const out = { ...entry }
        if (typeof entry.enabled !== 'boolean') errors[feature.id + '.enabled'] = 'boolean'
        for (const field of feature.fields || []) {
          const key = feature.id + '.' + field.key
          const value = entry[field.key]
          if (field.kind === 'integer') {
            const number = typeof value === 'number'
              ? value
              : (typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN)
            if (!Number.isSafeInteger(number)) {
              errors[key] = 'integer'
              continue
            }
            if ((field.min !== undefined && number < field.min) || (field.max !== undefined && number > field.max)) {
              errors[key] = 'range'
              continue
            }
            out[field.key] = number
          } else if (field.kind === 'boolean') {
            if (typeof value !== 'boolean') errors[key] = 'boolean'
          } else if (field.kind === 'enum') {
            if (!Array.isArray(field.options) || !field.options.includes(value)) errors[key] = 'enum'
          }
        }
        payload[feature.id] = out
      }
      return { errors, payload }
    }

    function Switch({ checked, onChange, label, disabled }) {
      return h('button', {
        type: 'button',
        role: 'switch',
        'aria-checked': checked,
        'aria-label': label,
        disabled: disabled || undefined,
        className: 'dsh-eh__switch' + (checked ? ' is-on' : ''),
        onClick: () => { if (!disabled) onChange(!checked) },
      }, h('span', { className: 'dsh-eh__thumb', 'aria-hidden': true }))
    }

    function FieldRow({ feature, field, value, error, disabled, t, onChange }) {
      const key = feature.id + '.' + field.key
      const inputId = 'dsh-eh-' + feature.id + '-' + field.key
      const label = tr(t, 'field.' + key + '.label', field.key)
      const help = tr(t, 'field.' + key + '.help', '')
      let control
      if (field.kind === 'boolean') {
        control = h(Switch, {
          checked: value === true,
          onChange: next => onChange(next),
          label,
          disabled,
        })
      } else if (field.kind === 'enum') {
        control = h('select', {
          id: inputId,
          className: 'dsh-eh__select',
          value: typeof value === 'string' ? value : '',
          disabled: disabled || undefined,
          'aria-label': label,
          onChange: event => onChange(event.target.value),
        }, (field.options || []).map(option => h('option', { key: option, value: option },
          tr(t, 'option.' + key + '.' + option, option))))
      } else {
        control = h('input', {
          id: inputId,
          className: 'dsh-eh__input',
          type: 'number',
          inputMode: 'numeric',
          step: 1,
          min: field.min,
          max: field.max,
          value: typeof value === 'number' ? String(value) : (value ?? ''),
          disabled: disabled || undefined,
          'aria-label': label,
          'aria-invalid': error ? 'true' : undefined,
          onChange: event => onChange(event.target.value),
        })
      }
      return h('div', { className: 'dsh-eh__field' },
        h('div', { className: 'dsh-eh__fieldText' },
          field.kind === 'boolean'
            ? h('span', { className: 'dsh-eh__label' }, label)
            : h('label', { className: 'dsh-eh__label', htmlFor: inputId }, label),
          help === '' ? null : h('span', { className: 'dsh-eh__help' }, help),
          error ? h('span', { className: 'dsh-eh__fieldError', role: 'alert' }, errorText(t, error)) : null),
        h('div', { className: 'dsh-eh__control' }, control))
    }

    function EnhancementsPage(props) {
      const { t, request } = props
      const [state, setState] = React.useState({ phase: 'loading', snapshot: null, draft: null, error: null, saved: false, fieldErrors: {} })
      const alive = React.useRef(true)
      const loadAbort = React.useRef(null)
      const saveAbort = React.useRef(null)

      const load = async () => {
        if (loadAbort.current) loadAbort.current.abort()
        const controller = new AbortController()
        loadAbort.current = controller
        setState(prev => ({ ...prev, phase: 'loading', error: null, saved: false }))
        try {
          const result = await request('settings/get', null, controller.signal)
          if (!alive.current || controller.signal.aborted) return
          if (!result || result.ok !== true) throw new Error(result && result.error && result.error.message ? result.error.message : 'Request failed')
          const snapshot = result.value
          setState({ phase: 'ready', snapshot, draft: draftFromSnapshot(snapshot), error: null, saved: false, fieldErrors: {} })
        } catch (error) {
          if (!alive.current || controller.signal.aborted) return
          setState(prev => ({ ...prev, phase: 'error', error: String(error && error.message ? error.message : error) }))
        }
      }

      React.useEffect(() => {
        alive.current = true
        void load()
        return () => {
          alive.current = false
          if (loadAbort.current) loadAbort.current.abort()
          if (saveAbort.current) saveAbort.current.abort()
        }
      }, [])

      const writable = state.snapshot !== null && state.snapshot.writable !== false
      const saving = state.phase === 'saving'
      const locked = !writable || saving
      const baseline = state.snapshot === null ? null : draftFromSnapshot(state.snapshot)
      const dirty = baseline !== null && state.draft !== null && JSON.stringify(baseline) !== JSON.stringify(state.draft)

      const patchDraft = (featureId, mutate) => {
        setState(prev => {
          if (prev.draft === null) return prev
          const entry = prev.draft[featureId]
          if (entry === undefined) return prev
          const nextEntry = mutate({ ...entry })
          return { ...prev, draft: { ...prev.draft, [featureId]: nextEntry }, error: null, saved: false }
        })
      }

      const setField = (featureId, key, value) => {
        patchDraft(featureId, entry => {
          entry[key] = value
          return entry
        })
        setState(prev => {
          if (!prev.fieldErrors) return prev
          const errorKey = featureId + '.' + key
          if (!(errorKey in prev.fieldErrors)) return prev
          const fieldErrors = { ...prev.fieldErrors }
          delete fieldErrors[errorKey]
          return { ...prev, fieldErrors }
        })
      }

      const setEnabled = (featureId, value) => patchDraft(featureId, entry => {
        entry.enabled = value
        return entry
      })

      const restoreDefaults = feature => patchDraft(feature.id, () => defaultsOf(feature))

      const discard = () => {
        if (state.snapshot === null) return
        setState(prev => ({ ...prev, draft: cloneDraft(draftFromSnapshot(prev.snapshot)), error: null, saved: false, fieldErrors: {} }))
      }

      const save = async () => {
        if (saving || state.snapshot === null || state.draft === null || !writable) return
        const checked = validateDraft(state.snapshot, state.draft)
        if (Object.keys(checked.errors).length > 0) {
          setState(prev => ({ ...prev, error: t('status.fixErrors'), saved: false, fieldErrors: checked.errors }))
          return
        }
        const controller = new AbortController()
        saveAbort.current = controller
        setState(prev => ({ ...prev, phase: 'saving', error: null, saved: false, fieldErrors: {} }))
        try {
          const result = await request('settings/save', { revision: state.snapshot.revision, features: checked.payload }, controller.signal)
          if (!alive.current || controller.signal.aborted) return
          if (!result || result.ok !== true) throw new Error(result && result.error && result.error.message ? result.error.message : 'Request failed')
          const snapshot = result.value
          setState({ phase: 'ready', snapshot, draft: draftFromSnapshot(snapshot), error: null, saved: true, fieldErrors: {} })
        } catch (error) {
          if (!alive.current || controller.signal.aborted) return
          setState(prev => ({ ...prev, phase: 'ready', saved: false, error: String(error && error.message ? error.message : error) }))
        }
      }

      const header = h('header', { className: 'dsh-eh__header' },
        h('h1', { className: 'dsh-eh__title' }, t('page.title')),
        h('p', { className: 'dsh-eh__intro' }, t('page.intro')))

      if (state.phase === 'loading' && state.snapshot === null) {
        return h('div', { className: 'dsh-eh' }, h('style', null, CSS), header,
          h('div', { className: 'dsh-eh__loading', role: 'status' }, t('status.loading')))
      }

      if (state.snapshot === null) {
        return h('div', { className: 'dsh-eh' }, h('style', null, CSS), header,
          h('div', { className: 'dsh-eh__banner dsh-eh__banner--error', role: 'alert' },
            h('div', null, t('status.loadError')),
            h('div', { className: 'dsh-eh__errorDetail' }, String(state.error || ''))),
          h('div', { className: 'dsh-eh__actions' },
            h('button', { type: 'button', className: 'dsh-eh__button dsh-eh__button--primary', onClick: () => { void load() } }, t('actions.retry'))))
      }

      const snapshot = state.snapshot
      const draft = state.draft
      const features = Array.isArray(snapshot.features) ? snapshot.features : []

      const cards = features.map(feature => {
        const entry = draft[feature.id] || {}
        const label = tr(t, 'feature.' + feature.id + '.title', feature.id)
        const description = tr(t, 'feature.' + feature.id + '.description', '')
        const fields = Array.isArray(feature.fields) ? feature.fields : []
        return h('section', { className: 'dsh-eh__card', key: feature.id, 'data-enhancement': feature.id },
          h('div', { className: 'dsh-eh__cardHead' },
            h('div', { className: 'dsh-eh__cardMain' },
              h('h2', { className: 'dsh-eh__cardTitle' }, label),
              description === '' ? null : h('p', { className: 'dsh-eh__desc' }, description)),
            h(Switch, {
              checked: entry.enabled === true,
              onChange: next => setEnabled(feature.id, next),
              label: t('enabledAria') + ': ' + label,
              disabled: locked,
            })),
          fields.length === 0
            ? null
            : h('div', { className: 'dsh-eh__fields', role: 'group', 'aria-label': t('details') + ': ' + label },
                fields.map(field => h(FieldRow, {
                  key: field.key,
                  feature,
                  field,
                  value: entry[field.key],
                  error: state.fieldErrors[feature.id + '.' + field.key],
                  disabled: locked,
                  t,
                  onChange: next => setField(feature.id, field.key, next),
                }))),
          h('div', { className: 'dsh-eh__cardFoot' },
            h('button', {
              type: 'button',
              className: 'dsh-eh__link',
              disabled: locked,
              onClick: () => restoreDefaults(feature),
            }, t('actions.restoreDefaults'))))
      })

      const hasErrors = Object.keys(state.fieldErrors || {}).length > 0
      return h('div', { className: 'dsh-eh' },
        h('style', null, CSS),
        header,
        writable ? null : h('div', { className: 'dsh-eh__banner dsh-eh__banner--warn', role: 'status' }, t('status.readOnly')),
        state.error
          ? h('div', { className: 'dsh-eh__banner dsh-eh__banner--error', role: 'alert' },
              h('div', null, state.error === t('status.fixErrors') ? state.error : t('status.saveError')),
              state.error === t('status.fixErrors') ? null : h('div', { className: 'dsh-eh__errorDetail' }, String(state.error)),
              hasErrors ? h('div', null, t('status.fixErrors')) : null)
          : null,
        state.saved
          ? h('div', { className: 'dsh-eh__banner dsh-eh__banner--success', role: 'status' }, t('status.saved'))
          : null,
        cards.length === 0 ? h('p', { className: 'dsh-eh__muted' }, t('status.empty')) : h(React.Fragment, null, cards),
        h('div', { className: 'dsh-eh__actions' },
          dirty ? h('span', { className: 'dsh-eh__muted' }, t('status.unsaved')) : null,
          h('span', { className: 'dsh-eh__actionsSpacer' }),
          h('button', {
            type: 'button',
            className: 'dsh-eh__button',
            disabled: !dirty || saving,
            onClick: discard,
          }, t('actions.discard')),
          h('button', {
            type: 'button',
            className: 'dsh-eh__button dsh-eh__button--primary',
            disabled: !dirty || locked,
            onClick: () => { void save() },
          }, saving ? t('actions.saving') : t('actions.save'))))
    }

    class EnhancementsBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { error: null }
      }

      static getDerivedStateFromError(error) {
        return { error }
      }

      render() {
        if (this.state.error) {
          const detail = this.state.error && this.state.error.stack ? this.state.error.stack : String(this.state.error)
          return h('div', { className: 'dsh-eh' },
            h('style', null, CSS),
            h('div', { className: 'dsh-eh__banner dsh-eh__banner--error', role: 'alert' },
              h('div', null, tr(this.props.t, 'status.pageError', 'The Enhancements page hit an error.')),
              h('div', { className: 'dsh-eh__errorDetail' }, detail)))
        }
        return this.props.children
      }
    }

    function EnhancementsSection(props) {
      return h(EnhancementsBoundary, { t: props.t }, h(EnhancementsPage, props))
    }

    function EnhancementsIcon({ size = 16, active = false }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: active ? 2 : 1.7,
        strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
      },
        h('path', { d: 'M12 3l1.7 4.6L18.3 9.3l-4.6 1.7L12 15.6l-1.7-4.6L5.7 9.3l4.6-1.7L12 3z' }),
        h('path', { d: 'M18.5 15.5l.8 2.1 2.1.8-2.1.8-.8 2.1-.8-2.1-2.1-.8 2.1-.8.8-2.1z' }))
    }

    return {
      inject: ['slots', 'locale', 'connection'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'deeperseek-harness: enhancements locale')
        const t = ctx.locale.bind(NS)
        const connection = ctx.get('connection')
        const request = (endpoint, payload, signal) => {
          if (connection === undefined || connection === null || connection.rpc === undefined || typeof connection.rpc.call !== 'function') {
            return Promise.resolve({ ok: false, error: { code: 'deeperseek/connection-unavailable', message: 'The DSH connection RPC is unavailable.' } })
          }
          return connection.rpc.call(CHANNEL, endpoint, payload, signal)
        }
        ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
          name: 'settings.section.icon',
          id: 'deeperseek-enhancements',
          order: 45,
          label: () => t('nav'),
        }, EnhancementsIcon))
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'deeperseek-enhancements',
          order: 45,
          label: () => t('nav'),
          locale: NS,
          inject: () => ({ request }),
        }, EnhancementsSection))
      },
    }
  },
})
