/**
 * The Telegram row settings panel, rendered with the official DSH client primitives.
 *
 * It keeps the same state/search/options routes as the host half; only the presentation moved
 * from the self-contained HTML document into React so buttons, inputs, switches, the modal and the
 * select styling all come from DSH's own design system.
 *
 * @module dsh-im-telegram-userbot/client/settings-panel
 */

import { React, ui } from './runtime.ts'
import type { Copy } from './copy.ts'
import type { ClientContext } from './contract.ts'
import { CredentialSection } from './credential-section.ts'

/** Route answering the effective configuration and accepting a replacement. */
const STATE_PATH = '/telegram-userbot/settings/state'
/** Route searching Telegram chats and senders. */
const SEARCH_PATH = '/telegram-userbot/settings/search'
/** Route listing DSH presets, model providers and provider models. */
const OPTIONS_PATH = '/telegram-userbot/settings/options'

/** One option rendered by a select control. */
interface SelectOption {
  /** Value stored in the configuration. */
  value: string
  /** Label shown to the operator. */
  label: string
  /** Optional explanation from the source catalog. */
  description?: string
  /** Whether the option cannot be chosen. */
  disabled?: boolean
}

/** One selected chat or sender; `title` may fall back to its id. */
interface LabelEntry {
  /** Platform id stored in the rule. */
  id: string
  /** Display title when known. */
  title: string
  /** Whether the entry is a chat rather than a person. */
  group: boolean
}

/** One stored list entry before hydration: an id string or an already labelled entry. */
type StoredEntry = string | LabelEntry

/** Resolved dispatcher configuration edited by the rule card. */
interface DispatchDraft {
  agentPreset: string
  provider: string
  model: string
  cwd: string
  delivery: 'steer' | 'followup' | 'inject'
  prompt?: string
  restrict?: unknown
}

/** One admission rule in the editable draft. */
interface RuleDraft {
  id: string
  chats: StoredEntry[]
  users: StoredEntry[]
  writable: boolean
  store: 'all' | 'addressed'
  dispatch?: DispatchDraft | null
}

/** The editable configuration, including fields not shown on the row page. */
interface ConfigDraft {
  apiId?: number | null
  apiHash?: string
  projectDir?: string
  logFile?: string
  richMessages: 'auto' | 'on' | 'off'
  debug: boolean
  sources: RuleDraft[]
  [key: string]: unknown
}

/** The config route's answer. */
interface StateBody {
  loggedIn?: boolean
  account?: string | null
  config?: Record<string, unknown> & {
    hasApiHash?: boolean
    apiId?: number | null
    projectDir?: string
    logFile?: string
    richMessages?: 'auto' | 'on' | 'off'
    debug?: boolean
    sources?: RuleDraft[]
  }
  message?: string
}

/** The options route's answer. */
interface OptionsBody {
  presets?: SelectOption[]
  providers?: SelectOption[]
  models?: SelectOption[]
  message?: string
}

/** One search route answer. */
interface SearchBody {
  entries?: Array<LabelEntry & { kind?: string; username?: string }>
  message?: string
}

/** The current in-panel search state, tied to the picker that started it. */
interface SearchState {
  key: string
  loading: boolean
  entries: LabelEntry[]
  message: string
}

/** Status line under the form. */
interface StatusState {
  text: string
  kind?: 'edited' | 'error' | 'normal'
}

/** Props of the settings panel. */
export interface SettingsPanelProps {
  /** Localized dialog title and close label. */
  copy: Copy
  /** Client root context, shared with the row's outer credential form. */
  ctx: ClientContext
  /** Called by the panel's close button. */
  onClose: () => void
}

/**
 * Whether a stored list entry has a usable platform id.
 * @param entry - hydrated or raw entry.
 * @returns the id string, or empty when malformed.
 */
function entryId(entry: StoredEntry): string {
  return typeof entry === 'string' ? entry : entry.id
}

/**
 * Turn stored ids into labelled entries using the local label cache.
 * @param list - raw ids or entries from the configuration.
 * @param labels - labels remembered from directory search results.
 * @returns entries shown as chips.
 */
function hydrateList(list: unknown, labels: Record<string, LabelEntry>): LabelEntry[] {
  if (!Array.isArray(list)) return []
  const out: LabelEntry[] = []
  for (const raw of list as StoredEntry[]) {
    if (typeof raw === 'string') {
      const known = labels[raw]
      out.push({ id: raw, title: known?.title || raw, group: known?.group === true })
    } else if (raw !== null && typeof raw === 'object' && typeof raw.id === 'string') {
      const known = labels[raw.id]
      const title = raw.title && raw.title !== raw.id ? raw.title : known?.title || raw.title || raw.id
      out.push({ id: raw.id, title, group: raw.group === true || known?.group === true })
    }
  }
  return out
}

/**
 * Serialize selected chips back to the platform ids the host validates.
 * @param list - selected entries.
 * @returns non-empty id strings in selection order.
 */
function plainIds(list: StoredEntry[]): string[] {
  const out: string[] = []
  for (const item of list) {
    const id = entryId(item)
    if (id !== '') out.push(id)
  }
  return out
}

/**
 * Normalize the state route's config into the editable draft.
 * @param body - state route configuration.
 * @param labels - labels known so far.
 * @returns a detached draft safe to mutate.
 */
function normalizeConfig(body: NonNullable<StateBody['config']>, labels: Record<string, LabelEntry>): ConfigDraft {
  const config = JSON.parse(JSON.stringify(body)) as ConfigDraft
  config.apiHash = undefined
  if (!Array.isArray(config.sources)) config.sources = []
  for (const source of config.sources) {
    source.chats = hydrateList(source.chats, labels)
    source.users = hydrateList(source.users, labels)
    if (source.store !== 'all' && source.store !== 'addressed') source.store = 'addressed'
    if (source.writable !== true) source.writable = false
    if (!source.dispatch || typeof source.dispatch !== 'object') delete source.dispatch
    else {
      const dispatch = source.dispatch
      if (!dispatch.agentPreset) dispatch.agentPreset = 'chat-reply'
      if (!dispatch.provider) dispatch.provider = ''
      if (!dispatch.model) dispatch.model = ''
      if (!dispatch.cwd) dispatch.cwd = ''
      if (dispatch.delivery !== 'steer' && dispatch.delivery !== 'followup' && dispatch.delivery !== 'inject') dispatch.delivery = 'steer'
      if (dispatch.prompt === undefined) dispatch.prompt = ''
    }
  }
  return config
}

/**
 * Build the POST body from the draft, converting chips and removing absent optional fields.
 * @param draft - current editable draft.
 * @returns wire configuration accepted by the row schema.
 */
function payloadFromDraft(draft: ConfigDraft): Record<string, unknown> {
  const payload = JSON.parse(JSON.stringify(draft)) as ConfigDraft
  delete payload.apiHash
  if (payload.apiId === null || payload.apiId === undefined) delete payload.apiId
  payload.sources = (Array.isArray(payload.sources) ? payload.sources : []).map(source => {
    const out: RuleDraft = { ...source, chats: plainIds(source.chats), users: plainIds(source.users) }
    if (!out.dispatch || typeof out.dispatch !== 'object') delete out.dispatch
    return out
  })
  return payload as unknown as Record<string, unknown>
}

/**
 * Keep an existing value selectable when a catalog does not list it.
 * @param options - catalog entries.
 * @param value - currently stored value.
 * @param suffix - explanation appended to the fallback label.
 * @returns options including the current value.
 */
function withCurrentOption(options: SelectOption[], value: string | undefined, suffix: string): SelectOption[] {
  const list = options.slice()
  const current = value || ''
  if (current === '') return list
  if (list.some(option => option.value === current)) return list
  list.unshift({ value: current, label: current + suffix })
  return list
}

/**
 * Render a preference dropdown with the same official `Menu` and trigger treatment the
 * automatic-review settings page uses for model and reasoning choices.
 * @param props - current value, options and change handler.
 * @returns the trigger + official menu popup.
 */
function Select(props: {
  value: string
  options: SelectOption[]
  onChange: (value: string) => void
  ariaLabel?: string
  disabled?: boolean
}): React.ReactElement {
  const { value, options, onChange, ariaLabel, disabled = false } = props
  const [open, setOpen] = React.useState(false)
  const selected = options.find(option => option.value === value)
  const items = options.map(option => {
    const label = option.label + (option.disabled === true ? ' · 当前不可用' : '')
    return {
      id: option.value,
      disabled: option.disabled === true,
      label: option.description === undefined
        ? label
        : React.createElement('span', { className: 'dsh-telegram-menu-option' },
          React.createElement('span', null, label),
          React.createElement('small', { className: 'dsh-telegram-menu-hint' }, option.description),
        ),
    }
  })
  return React.createElement(ui.Menu, {
    open: open && !disabled,
    onClose: () => { setOpen(false) },
    items,
    selectedId: value,
    portal: true,
    autoFocus: true,
    align: 'start',
    minWidthFromAnchor: true,
    onSelect: (id: string) => { setOpen(false); onChange(id) },
    anchor: React.createElement('button', {
      type: 'button',
      className: 'dsh-telegram-menu-trigger',
      value,
      disabled,
      'aria-label': ariaLabel,
      'aria-haspopup': 'menu',
      'aria-expanded': open,
      onClick: () => { setOpen(!open) },
    },
    React.createElement('span', { className: 'dsh-telegram-menu-value' },
      selected === undefined ? (value || '请选择') : selected.label + (selected.disabled === true ? ' · 当前不可用' : '')),
    React.createElement(ui.IconChevronDownOutlineRegular, { size: 16 })),
  })
}

/**
 * Render one field label, control and optional help line.
 * @param label - visible label.
 * @param control - control atom.
 * @param help - optional help text.
 * @returns the field wrapper.
 */
function Field(props: { label: string; control: React.ReactElement; help?: string }): React.ReactElement {
  return React.createElement('div', { className: 'dsh-telegram-field' },
    React.createElement('div', { className: 'dsh-telegram-label' }, props.label),
    props.control,
    props.help ? React.createElement('div', { className: 'dsh-telegram-help' }, props.help) : null,
  )
}

/**
 * Render the in-app settings dialog body.
 * @param props - localized dialog copy and close handler.
 * @returns the panel element.
 */
export function SettingsPanel(props: SettingsPanelProps): React.ReactElement {
  const { copy, ctx, onClose } = props
  const [loggedIn, setLoggedIn] = React.useState(false)
  const [account, setAccount] = React.useState<string | null>(null)
  const [rowApiOverride, setRowApiOverride] = React.useState(false)
  const [draft, setDraft] = React.useState<ConfigDraft | null>(null)
  const [dirty, setDirty] = React.useState(false)
  const [saving, setSaving] = React.useState(false)
  const [status, setStatus] = React.useState<StatusState>({ text: '读取中…' })
  const [presets, setPresets] = React.useState<SelectOption[]>([])
  const [providers, setProviders] = React.useState<SelectOption[]>([])
  const [optionsError, setOptionsError] = React.useState('')
  const [models, setModels] = React.useState<Record<string, SelectOption[]>>({})
  const [modelErrors, setModelErrors] = React.useState<Record<string, string>>({})
  const [labels, setLabels] = React.useState<Record<string, LabelEntry>>({})
  const [queries, setQueries] = React.useState<Record<string, string>>({})
  const [search, setSearch] = React.useState<SearchState | null>(null)

  const draftRef = React.useRef<ConfigDraft | null>(null)
  const dirtyRef = React.useRef(false)
  const labelsRef = React.useRef<Record<string, LabelEntry>>({})
  const modelsRef = React.useRef<Record<string, SelectOption[]>>({})
  const modelErrorsRef = React.useRef<Record<string, string>>({})
  const pendingModelsRef = React.useRef<Record<string, Promise<void>>>({})
  const searchSeqRef = React.useRef(0)
  const searchTimersRef = React.useRef<Record<string, ReturnType<typeof setTimeout>>>({})
  const labelsWarmedRef = React.useRef(false)

  function setDraftBoth(next: ConfigDraft | null): void {
    draftRef.current = next
    setDraft(next)
  }

  function touch(): void {
    dirtyRef.current = true
    setDirty(true)
    setStatus({ text: '有未保存的改动', kind: 'edited' })
  }

  function mutate(mutator: (current: ConfigDraft) => void): void {
    const current = draftRef.current
    if (current === null) return
    mutator(current)
    setDraft({ ...current })
    touch()
  }

  function rememberLabels(entries: LabelEntry[]): void {
    if (entries.length === 0) return
    const next = { ...labelsRef.current }
    for (const entry of entries) {
      if (typeof entry?.id === 'string') next[entry.id] = { id: entry.id, title: entry.title || entry.id, group: entry.group === true }
    }
    labelsRef.current = next
    setLabels(next)
  }

  function requestModels(provider: string): Promise<void> {
    if (!provider) return Promise.resolve()
    if (Object.prototype.hasOwnProperty.call(modelsRef.current, provider)) return Promise.resolve()
    const pending = pendingModelsRef.current[provider]
    if (pending !== undefined) return pending
    const request = fetch(OPTIONS_PATH + '?provider=' + encodeURIComponent(provider))
      .then(response => response.json() as Promise<OptionsBody>)
      .then(body => {
        modelsRef.current = { ...modelsRef.current, [provider]: Array.isArray(body.models) ? body.models : [] }
        modelErrorsRef.current = { ...modelErrorsRef.current, [provider]: body.message ? String(body.message) : '' }
        setModels(modelsRef.current)
        setModelErrors(modelErrorsRef.current)
      })
      .catch(error => {
        modelsRef.current = { ...modelsRef.current, [provider]: [] }
        modelErrorsRef.current = { ...modelErrorsRef.current, [provider]: String(error) }
        setModels(modelsRef.current)
        setModelErrors(modelErrorsRef.current)
      })
      .then(() => { delete pendingModelsRef.current[provider] })
    pendingModelsRef.current = { ...pendingModelsRef.current, [provider]: request }
    return request
  }

  function syncModels(provider: string, chooseFirstIfMissing: boolean): void {
    const current = draftRef.current
    if (current === null) return
    const offered = modelsRef.current[provider] || []
    let changed = false
    if (offered.length > 0) {
      for (const source of current.sources) {
        const dispatch = source.dispatch
        if (!dispatch || dispatch.provider !== provider) continue
        const present = offered.some(option => option.value === dispatch.model)
        if (!present && (chooseFirstIfMissing || !dispatch.model)) {
          dispatch.model = offered[0]!.value
          changed = true
        }
      }
    }
    if (changed) {
      setDraft({ ...current })
      touch()
    }
  }

  function requestAndSync(provider: string, chooseFirstIfMissing: boolean): void {
    if (!provider) return
    void requestModels(provider).then(() => { syncModels(provider, chooseFirstIfMissing) })
  }

  async function loadData(silent: boolean): Promise<boolean> {
    if (!silent) setStatus({ text: '读取中…' })
    try {
      const [stateResponse, optionsResponse] = await Promise.all([fetch(STATE_PATH), fetch(OPTIONS_PATH)])
      const body = await stateResponse.json() as StateBody
      let options: OptionsBody | null = null
      try { options = await optionsResponse.json() as OptionsBody } catch { options = null }
      if (body.message && body.config === undefined) {
        if (!silent) setStatus({ text: String(body.message), kind: 'error' })
        return false
      }
      const resultConfig = body.config || {}
      const normalized = normalizeConfig(resultConfig, labelsRef.current)
      setLoggedIn(body.loggedIn === true)
      setAccount(body.account ?? null)
      setRowApiOverride((resultConfig.apiId !== undefined && resultConfig.apiId !== null) || resultConfig.hasApiHash === true)
      dirtyRef.current = false
      setDirty(false)
      setDraftBoth(normalized)
      if (options !== null) {
        setPresets(Array.isArray(options.presets) ? options.presets : [])
        setProviders(Array.isArray(options.providers) ? options.providers : [])
        setOptionsError(options.message ? String(options.message) : '')
      } else {
        setOptionsError('无法读取 DSH 的预设与模型提供方列表')
      }
      setStatus({ text: body.loggedIn === true ? `已登录：${body.account || ''} · 修改后点击保存` : '未登录 —— 只能查看' })
      const wanted = new Set<string>()
      for (const source of normalized.sources) {
        const provider = source.dispatch?.provider || ''
        if (provider) wanted.add(provider)
      }
      wanted.forEach(provider => { requestAndSync(provider, false) })
      if (body.loggedIn === true && !labelsWarmedRef.current) {
        labelsWarmedRef.current = true
        void fetch(SEARCH_PATH + '?q=')
          .then(response => response.json() as Promise<SearchBody>)
          .then(result => {
            const entries = Array.isArray(result.entries) ? result.entries : []
            rememberLabels(entries)
            if (dirtyRef.current) return
            const current = draftRef.current
            if (current === null) return
            for (const source of current.sources) {
              source.chats = hydrateList(source.chats, labelsRef.current)
              source.users = hydrateList(source.users, labelsRef.current)
            }
            setDraft({ ...current })
          })
          .catch(() => {})
      }
      return true
    } catch (error) {
      if (!silent) setStatus({ text: '读取失败：' + String(error), kind: 'error' })
      return false
    }
  }

  React.useEffect(() => { void loadData(false) }, [])

  function scheduleSearch(key: string, query: string, kind: 'chats' | 'users'): void {
    setQueries(previous => ({ ...previous, [key]: query }))
    const timer = searchTimersRef.current[key]
    if (timer !== undefined) clearTimeout(timer)
    const trimmed = query.trim()
    if (trimmed === '') {
      setSearch(previous => previous?.key === key ? null : previous)
      return
    }
    const handle = setTimeout(() => { void runSearch(key, trimmed, kind) }, 320)
    searchTimersRef.current = { ...searchTimersRef.current, [key]: handle }
  }

  async function runSearch(key: string, query: string, kind: 'chats' | 'users'): Promise<void> {
    const seq = ++searchSeqRef.current
    setSearch({ key, loading: true, entries: [], message: '' })
    try {
      const response = await fetch(SEARCH_PATH + '?q=' + encodeURIComponent(query.trim()))
      const body = await response.json() as SearchBody
      if (seq !== searchSeqRef.current) return
      if (body.message) {
        setSearch({ key, loading: false, entries: [], message: String(body.message) })
        return
      }
      const entries = (Array.isArray(body.entries) ? body.entries : []).filter(entry =>
        kind === 'users' ? entry.group !== true : entry.group === true)
      rememberLabels(entries)
      setSearch({ key, loading: false, entries, message: '' })
    } catch (error) {
      if (seq !== searchSeqRef.current) return
      setSearch({ key, loading: false, entries: [], message: String(error) })
    }
  }

  function addEntry(sourceIndex: number, field: 'chats' | 'users', entry: LabelEntry): void {
    mutate(current => {
      const source = current.sources[sourceIndex]
      if (!source) return
      const selected = hydrateList(source[field], labelsRef.current)
      if (selected.some(existing => existing.id === entry.id)) return
      selected.push({ id: entry.id, title: entry.title || entry.id, group: entry.group === true })
      source[field] = selected
    })
    rememberLabels([entry])
    const key = sourceIndex + ':' + field
    setQueries(previous => ({ ...previous, [key]: '' }))
    setSearch(previous => previous?.key === key ? null : previous)
  }

  function removeEntry(sourceIndex: number, field: 'chats' | 'users', entryIndex: number): void {
    mutate(current => {
      const source = current.sources[sourceIndex]
      if (!source) return
      const selected = hydrateList(source[field], labelsRef.current)
      selected.splice(entryIndex, 1)
      source[field] = selected
    })
  }

  async function save(): Promise<void> {
    const current = draftRef.current
    if (current === null || !dirtyRef.current) return
    for (let index = 0; index < current.sources.length; index++) {
      const id = current.sources[index]!.id
      if (!id || id.trim() === '') {
        setStatus({ text: `保存失败：第 ${index + 1} 条规则缺少规则 ID`, kind: 'error' })
        return
      }
    }
    const payload = payloadFromDraft(current)
    setStatus({ text: '保存中…' })
    setSaving(true)
    try {
      const response = await fetch(STATE_PATH, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ config: payload }),
      })
      const body = await response.json() as { message?: string }
      setSaving(false)
      if (body.message) {
        setStatus({ text: '保存失败：' + String(body.message), kind: 'error' })
        return
      }
      dirtyRef.current = false
      setDirty(false)
      setStatus({ text: '已保存，正在确认配置已生效…' })
      // The Host answers before it writes, because writing rebuilds the row serving this page.
      // Re-read shortly after so the operator sees the committed configuration, unless they have
      // already started another edit in the meantime.
      setTimeout(() => {
        if (dirtyRef.current) {
          setStatus({ text: '已保存；检测到新的改动，未自动重新读取', kind: 'edited' })
          return
        }
        void loadData(true).then(ok => {
          if (ok && !dirtyRef.current) {
            setStatus({ text: '已保存并生效 · ' + (account ? '已登录：' + account : '未登录') })
          } else if (!ok) {
            setStatus({ text: '已提交保存；本行重建中，稍后点「重新读取」确认' })
          }
        })
      }, 1400)
    } catch (error) {
      setSaving(false)
      setStatus({ text: '保存失败：' + String(error), kind: 'error' })
    }
  }

  function modelOptions(provider: string, currentModel: string): SelectOption[] {
    if (!provider) return [{ value: '', label: '请先选择模型提供方' }]
    if (!Object.prototype.hasOwnProperty.call(modelsRef.current, provider)) {
      return [{ value: currentModel, label: (currentModel || '正在读取模型列表…') + (currentModel ? '（正在读取…）' : '') }]
    }
    const list = modelsRef.current[provider] || []
    if (list.length === 0) {
      if (currentModel) {
        const failed = modelErrorsRef.current[provider]
        return [{ value: currentModel, label: currentModel + (failed ? '（当前值；未能读取模型列表）' : '（当前值；该提供方没有公布模型）') }]
      }
      return [{ value: '', label: modelErrorsRef.current[provider] ? '未能读取模型列表' : '该提供方没有可选的模型' }]
    }
    return withCurrentOption(list, currentModel, '（当前值，不在可选列表）')
  }

  function inputControl(value: string | number | undefined, placeholder: string, onChange: (next: string) => void, options: { type?: string; className?: string; ariaLabel?: string } = {}): React.ReactElement {
    return React.createElement(ui.Input, {
      className: 'dsh-telegram-input' + (options.className ? ' ' + options.className : ''),
      type: options.type || 'text',
      value: value === undefined || value === null ? '' : String(value),
      placeholder,
      'aria-label': options.ariaLabel,
      autoComplete: options.type === 'password' ? 'new-password' : 'off',
      onChange: (event: { target: { value: string } }) => { onChange(event.target.value) },
    })
  }

  function switchRow(label: string, description: string, checked: boolean, onChange: (next: boolean) => void): React.ReactElement {
    return React.createElement('div', { className: 'dsh-telegram-switch-row' },
      React.createElement('div', { className: 'dsh-telegram-switch-text' },
        React.createElement('div', { className: 'dsh-telegram-switch-label' }, label),
        React.createElement('div', { className: 'dsh-telegram-help' }, description),
      ),
      React.createElement(ui.Switch, { checked, onChange, label }),
    )
  }

  function picker(sourceIndex: number, source: RuleDraft, field: 'chats' | 'users', kind: 'chats' | 'users', placeholder: string, help: string, emptyLabel: string): React.ReactElement {
    const key = sourceIndex + ':' + field
    const query = queries[key] || ''
    const selected = hydrateList(source[field], labels)
    const currentSearch = search?.key === key ? search : null
    const chips: React.ReactElement[] = selected.length === 0
      ? [React.createElement('span', { className: 'dsh-telegram-empty-chip' }, emptyLabel)]
      : selected.map((entry, entryIndex) => {
        const title = entry.title || entry.id
        const showTitle = title !== entry.id
        return React.createElement('span', { className: 'dsh-telegram-chip', key: entry.id + ':' + String(entryIndex) },
          showTitle ? React.createElement('span', { className: 'dsh-telegram-chip-title' }, title) : null,
          showTitle && entry.group ? React.createElement('span', { className: 'dsh-telegram-chip-kind' }, '群') : null,
          React.createElement('span', { className: 'dsh-telegram-chip-id' }, entry.id),
          React.createElement(ui.Button, {
            variant: 'ghost',
            size: 'sm',
            className: 'dsh-telegram-chip-remove',
            'aria-label': '移除 ' + (title || entry.id),
            title: '移除 ' + (title || entry.id),
            onClick: () => { removeEntry(sourceIndex, field, entryIndex) },
          }, '×'),
        )
      })
    const results = currentSearch === null
      ? null
      : React.createElement('div', { className: 'dsh-telegram-results' },
        currentSearch.loading
          ? React.createElement('div', { className: 'dsh-telegram-result-empty' }, query === '' ? '正在读取最近会话与通讯录…' : '搜索中…')
          : currentSearch.message !== ''
            ? React.createElement('div', { className: 'dsh-telegram-result-empty' }, currentSearch.message)
            : currentSearch.entries.length === 0
              ? React.createElement('div', { className: 'dsh-telegram-result-empty' }, '没有匹配结果，试试名字、用户名或其他关键词')
              : currentSearch.entries.map(entry => React.createElement(ui.Button, {
                key: entry.id,
                variant: 'ghost',
                size: 'sm',
                className: 'dsh-telegram-result-item',
                onClick: () => { addEntry(sourceIndex, field, entry) },
              },
              React.createElement('span', { className: 'dsh-telegram-result-kind' }, entry.group ? '群' : '人'),
              React.createElement('span', { className: 'dsh-telegram-result-name' }, entry.title || entry.id),
              React.createElement('span', { className: 'dsh-telegram-result-id' }, entry.id))))
    return React.createElement('div', { className: 'dsh-telegram-picker' },
      React.createElement('div', { className: 'dsh-telegram-chips' }, ...chips),
      React.createElement('div', { className: 'dsh-telegram-searchline' },
        inputControl(query, placeholder, next => { scheduleSearch(key, next, kind) }, { ariaLabel: field === 'chats' ? '搜索聊天' : '搜索发送者' }),
        React.createElement(ui.Button, {
          variant: 'outline',
          size: 'sm',
          className: 'dsh-telegram-search-button',
          onClick: () => { void runSearch(key, queries[key] || '', kind) },
        }, '搜索'),
      ),
      results,
      React.createElement('div', { className: 'dsh-telegram-help' }, help),
    )
  }

  function dispatchBlock(source: RuleDraft): React.ReactElement | null {
    const dispatch = source.dispatch
    if (!dispatch) return null
    const presetOptions = withCurrentOption(presets, dispatch.agentPreset, '（当前值，不在预设列表）')
    const providerOptions = withCurrentOption(providers, dispatch.provider, '（当前值，不在提供方列表）')
    const modelList = modelOptions(dispatch.provider, dispatch.model)
    return React.createElement('div', { className: 'dsh-telegram-subcard' },
      React.createElement('div', { className: 'dsh-telegram-subcard-title' }, '自动回复的会话配置'),
      React.createElement('div', { className: 'dsh-telegram-help' }, '这些字段决定用哪个 agent 预设、模型和目录来回答消息。'),
      React.createElement('div', { className: 'dsh-telegram-grid' },
        React.createElement(Field, {
          label: 'Agent 预设（agentPreset）',
          control: React.createElement(Select, {
            value: dispatch.agentPreset,
            options: presetOptions,
            ariaLabel: 'Agent 预设（agentPreset）',
            onChange: value => { mutate(current => { current.sources.find(item => item === source)!.dispatch!.agentPreset = value }) },
          }),
          help: '来自 DSH 当前已注册的 agent 预设；读取失败时保留当前值。',
        }),
        React.createElement(Field, {
          label: '模型提供方（provider）',
          control: React.createElement(Select, {
            value: dispatch.provider,
            options: providerOptions,
            ariaLabel: '模型提供方（provider）',
            onChange: value => {
              mutate(current => { current.sources.find(item => item === source)!.dispatch!.provider = value })
              requestAndSync(value, true)
            },
          }),
          help: '来自 DSH 当前已注册的模型提供方；切换后会刷新模型列表。',
        }),
      ),
      React.createElement('div', { className: 'dsh-telegram-grid' },
        React.createElement(Field, {
          label: '模型 ID（model）',
          control: React.createElement(Select, {
            value: dispatch.model,
            options: modelList,
            ariaLabel: '模型 ID（model）',
            onChange: value => { mutate(current => { current.sources.find(item => item === source)!.dispatch!.model = value }) },
          }),
          help: '来自所选提供方公布的模型目录；读取失败时保留当前值。',
        }),
        React.createElement(Field, {
          label: '工作目录（cwd）',
          control: inputControl(dispatch.cwd, 'C:/Users/me/.dsh/im', value => { mutate(current => { current.sources.find(item => item === source)!.dispatch!.cwd = value }) }, { className: 'dsh-telegram-mono', ariaLabel: '工作目录（cwd）' }),
          help: '必须是已存在的绝对路径。',
        }),
      ),
      React.createElement('div', { className: 'dsh-telegram-grid' },
        React.createElement(Field, {
          label: '消息如何送达 agent',
          control: React.createElement(Select, {
            value: dispatch.delivery,
            options: [
              { value: 'steer', label: 'steer · 插入当前回合' },
              { value: 'followup', label: 'followup · 作为后续消息' },
              { value: 'inject', label: 'inject · 直接注入' },
            ],
            ariaLabel: '消息如何送达 agent',
            onChange: value => { mutate(current => { current.sources.find(item => item === source)!.dispatch!.delivery = value as DispatchDraft['delivery'] }) },
          }),
        }),
      ),
      React.createElement(Field, {
        label: '分派提示词',
        control: React.createElement('textarea', {
          className: 'dsh-telegram-textarea',
          value: dispatch.prompt || '',
          placeholder: '可选：给分派会话的额外说明',
          'aria-label': '分派提示词',
          onChange: (event: { target: { value: string } }) => { mutate(current => { current.sources.find(item => item === source)!.dispatch!.prompt = event.target.value }) },
        }),
      }),
    )
  }

  function ruleCard(source: RuleDraft, index: number): React.ReactElement {
    const hasDispatch = source.dispatch !== undefined && source.dispatch !== null
    const ruleKey = source.id || ('规则 ' + String(index + 1))
    return React.createElement('div', { className: 'dsh-telegram-card dsh-telegram-rule-card', key: String(index) },
      React.createElement('div', { className: 'dsh-telegram-rule-head' },
        React.createElement('div', { className: 'dsh-telegram-rule-title' },
          React.createElement('span', { className: 'dsh-telegram-rule-badge' }, '规则 ' + String(index + 1)),
          React.createElement('h3', { className: 'dsh-telegram-rule-name' }, source.id || '未命名规则'),
        ),
        React.createElement(ui.Button, {
          variant: 'ghost',
          size: 'sm',
          className: 'dsh-telegram-danger',
          onClick: () => {
            if (typeof confirm === 'function' && !confirm('删除规则「' + ruleKey + '」？删除后需要点击保存才会生效。')) return
            mutate(current => { current.sources.splice(index, 1) })
          },
        }, '删除规则'),
      ),
      React.createElement(Field, {
        label: '规则 ID',
        control: inputControl(source.id, 'telegram-home', value => { mutate(current => { current.sources[index]!.id = value }) }, { ariaLabel: '规则 ID' }),
        help: '决定会话存储与分派键；修改后会被视为一条新规则。',
      }),
      React.createElement(Field, {
        label: '接收哪些聊天',
        control: picker(index, source, 'chats', 'chats', '按群名或频道名搜索；留空点搜索可列出最近会话', '不选表示这个账号的所有聊天都准入。', '未选择 · 当前准入这个账号的所有聊天'),
      }),
      React.createElement(Field, {
        label: '接收哪些人',
        control: picker(index, source, 'users', 'users', '按联系人名字或用户名搜索', '不选表示不按发送者过滤。', '未选择 · 不限制发送者'),
      }),
      React.createElement('div', { className: 'dsh-telegram-grid' },
        React.createElement(Field, {
          label: '存储范围',
          control: React.createElement(Select, {
            value: source.store,
            options: [
              { value: 'addressed', label: '只存 @ 到本账号的消息' },
              { value: 'all', label: '存全部消息（历史需要）' },
            ],
            ariaLabel: '存储范围',
            onChange: value => { mutate(current => { current.sources[index]!.store = value as RuleDraft['store'] }) },
          }),
        }),
      ),
      switchRow('允许会话往这些聊天发消息', '关闭时仍会接收和存储，但不会发出任何回复。', source.writable === true, next => {
        mutate(current => { current.sources[index]!.writable = next })
      }),
      switchRow('交给分派会话自动回复', '关闭时消息只入库，不会交给 agent 回答。', hasDispatch, next => {
        mutate(current => {
          const target = current.sources[index]!
          if (!next) {
            target.dispatch = null
            return
          }
          let defaultPreset = 'chat-reply'
          const chatReply = presets.find(option => option.value === 'chat-reply')
          if (chatReply === undefined) defaultPreset = presets.find(option => option.disabled !== true)?.value || 'chat-reply'
          const defaultProvider = providers[0]?.value || ''
          target.dispatch = { agentPreset: defaultPreset, provider: defaultProvider, model: '', cwd: '', delivery: 'steer', prompt: '' }
        })
        if (next) {
          const refreshed = draftRef.current
          const provider = refreshed?.sources[index]?.dispatch?.provider || ''
          if (provider) requestAndSync(provider, true)
        }
      }),
      hasDispatch ? dispatchBlock(source) : null,
    )
  }

  function rulesSection(current: ConfigDraft): React.ReactElement[] {
    const out: React.ReactElement[] = []
    out.push(React.createElement('div', { className: 'dsh-telegram-section-head', key: 'section-head' },
      React.createElement('div', { className: 'dsh-telegram-section-heading' },
        React.createElement('div', { className: 'dsh-telegram-section-title' },
          React.createElement('h2', { className: 'dsh-telegram-section-title-text' }, '准入规则'),
          React.createElement('span', { className: 'dsh-telegram-count-pill' }, String(current.sources.length)),
        ),
        React.createElement('p', { className: 'dsh-telegram-section-sub' }, '决定哪些聊天、哪些人的消息会被接收，以及要不要自动回复。'),
      ),
      React.createElement(ui.Button, {
        variant: 'outline',
        size: 'sm',
        onClick: () => {
          mutate(draftCurrent => {
            draftCurrent.sources.push({ id: 'telegram-' + String(draftCurrent.sources.length + 1), chats: [], users: [], writable: false, store: 'addressed' })
          })
        },
      }, '+ 新增规则'),
    ))
    if (current.sources.length === 0) {
      out.push(React.createElement('div', { className: 'dsh-telegram-empty-state', key: 'empty' },
        React.createElement('b', null, '还没有准入规则'),
        React.createElement('span', null, '添加规则并选择聊天后，这个账号才会接收消息；不配置时消息不会入库，也不会被回答。'),
      ))
    } else {
      current.sources.forEach((source, index) => { out.push(ruleCard(source, index)) })
    }
    return out
  }

  function generalSection(current: ConfigDraft): React.ReactElement {
    return React.createElement('div', { className: 'dsh-telegram-card', key: 'general' },
      React.createElement('h2', { className: 'dsh-telegram-card-title' }, '通用设置'),
      React.createElement(Field, {
        label: '富消息（标题、列表、表格）',
        control: React.createElement(Select, {
          value: current.richMessages,
          options: [
            { value: 'auto', label: '自动 · 仅机器人账号启用' },
            { value: 'on', label: '开启' },
            { value: 'off', label: '关闭' },
          ],
          ariaLabel: '富消息',
          onChange: value => { mutate(d => { d.richMessages = value as ConfigDraft['richMessages'] }) },
        }),
        help: '用户账号如果要发送富消息，请选择「开启」。',
      }),
      React.createElement('details', { className: 'dsh-telegram-advanced' },
        React.createElement('summary', { className: 'dsh-telegram-advanced-summary' }, '路径、API 凭据与调试'),
        React.createElement('div', { className: 'dsh-telegram-advanced-body' },
          React.createElement(Field, {
            label: '项目目录',
            control: inputControl(current.projectDir, '', value => { mutate(d => { d.projectDir = value }) }, { className: 'dsh-telegram-mono', ariaLabel: '项目目录' }),
            help: '日志默认落在这个目录的 logs/ 下。',
          }),
          React.createElement(Field, {
            label: '日志文件',
            control: inputControl(current.logFile, '', value => { mutate(d => { d.logFile = value }) }, { className: 'dsh-telegram-mono', ariaLabel: '日志文件' }),
            help: '每一条连接和操作记录都会追加到这里。',
          }),
          React.createElement('div', { className: 'dsh-telegram-api-credentials' },
            React.createElement('div', { className: 'dsh-telegram-subcard-title' }, 'API 凭据（与上方凭据表单同步）'),
            React.createElement('div', { className: 'dsh-telegram-help' }, 'api_id 与 api_hash 保存在 DSH 凭据（TG_API_ID / TG_API_HASH），不是行配置；这里和插件行页面上方的凭据表单读写同一份数据。'),
            rowApiOverride
              ? React.createElement('div', { className: 'dsh-telegram-banner dsh-telegram-api-override' }, '注意：当前行配置里还固定了 apiId / apiHash 覆盖值，它们优先于 DSH 凭据。要让两处完全一致，请在 profile 的 im-telegram 行配置中删除 apiId / apiHash。')
              : null,
            React.createElement(CredentialSection, { ctx }),
          ),
          switchRow('记录卡片与按钮的调试日志', '排查挂载、扫码与设置保存问题时开启。', current.debug === true, next => {
            mutate(d => { d.debug = next })
          }),
        ),
      ),
    )
  }

  const statusClass = 'dsh-telegram-status' + (status.kind ? ' dsh-telegram-status-' + status.kind : '')
  const titleBar = React.createElement('div', { className: 'dsh-telegram-settings-bar' },
    React.createElement('strong', { className: 'dsh-telegram-settings-bar-title' }, copy.settingsDialogTitle),
    React.createElement(ui.Button, { variant: 'ghost', size: 'sm', onClick: onClose }, copy.settingsClose),
  )

  if (draft === null) {
    return React.createElement('div', { className: 'dsh-telegram-settings-view' },
      titleBar,
      React.createElement('div', { className: 'dsh-telegram-settings-scroll' },
        React.createElement('div', { className: 'dsh-telegram-empty-state' },
          React.createElement('b', null, 'Telegram 设置'),
          React.createElement('span', null, status.text),
          React.createElement('div', { className: 'dsh-telegram-retry' },
            React.createElement(ui.Button, { variant: 'outline', size: 'sm', onClick: () => { void loadData(false) } }, '重新读取'),
          ),
        ),
      ),
    )
  }

  const content = React.createElement('div', { className: 'dsh-telegram-settings-view' },
    titleBar,
    React.createElement('div', { className: 'dsh-telegram-settings-scroll' },
      !loggedIn
        ? React.createElement('div', { className: 'dsh-telegram-banner' }, '这个账号还没有登录。登录后才能读取联系人和搜索聊天——请先在插件页本行的「配置」里完成扫码登录，再回到这一页。')
        : null,
      optionsError !== ''
        ? React.createElement('div', { className: 'dsh-telegram-banner' }, '读取 DSH 预设或模型提供方列表时遇到问题：' + optionsError)
        : null,
      ...rulesSection(draft),
      generalSection(draft),
    ),
    React.createElement('div', { className: 'dsh-telegram-settings-footer' },
      React.createElement('div', { className: statusClass }, status.text),
      React.createElement(ui.Button, {
        variant: 'outline',
        size: 'md',
        disabled: saving,
        onClick: () => {
          if (dirtyRef.current && typeof confirm === 'function' && !confirm('放弃未保存的改动并重新读取？')) return
          void loadData(false)
        },
      }, '重新读取'),
      React.createElement(ui.Button, {
        variant: 'primary',
        size: 'md',
        disabled: !loggedIn || !dirty || saving,
        onClick: () => { void save() },
      }, saving ? '保存中…' : '保存更改'),
    ),
  )
  return content
}
