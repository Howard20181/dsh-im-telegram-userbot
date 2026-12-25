import assert from 'node:assert/strict'
import { test } from 'node:test'

import { Config, type RowConfig } from '../lib/config.js'
import {
  registerSettingsRoutes,
  SETTINGS_OPTIONS_PATH,
  SETTINGS_PATH,
  SETTINGS_SEARCH_PATH,
  SETTINGS_STATE_PATH,
  type SettingsContext,
} from '../lib/settings-route.js'
import { callRoute, FakeRequest, FakeWebServer, flushPending, recordingLogger, type Route } from './route-harness.ts'

/** The page document the routes serve; the real one comes from `renderSettingsPage`. */
const PAGE = '<!doctype html><title>telegram settings</title>'

/** The Loader entry the routes address; `configEditor.edit` reconciles the row through it. */
const ENTRY = { options: { id: 'im-telegram-userbot:0' } }

/** One application hash, long enough to be recognisable inside a response body. */
const API_HASH = 'f'.repeat(32)

/**
 * The row as the Loader holds it, with every field an operator can set.
 *
 * @returns a fresh copy, so one test cannot change what the next one reads.
 */
function storedRow(): Record<string, unknown> {
  return {
    account: '4242',
    apiId: 123456,
    apiHash: API_HASH,
    projectDir: '/srv/dsh',
    logFile: '/srv/dsh/logs/telegram.log',
    richMessages: 'off',
    sources: [{ id: 'team', chats: [], users: [], writable: false, store: 'addressed' }],
    debug: false,
  }
}

/** One `configEditor.edit` call: the entry it addressed and the configuration it wrote. */
interface EditCall {
  entry: unknown
  next: Record<string, unknown>
}

/**
 * The stand-in for `configEditor`: it applies the change the route hands it to the stored row and
 * records what it was asked to write.
 *
 * @param stored - the row the Loader holds; the fake replaces it in place.
 * @param failWith - message the write rejects with, for the failure path.
 * @returns the service and the calls it answered.
 */
function fakeConfigEditor(stored: Record<string, unknown>, failWith?: string) {
  const calls: EditCall[] = []
  return {
    calls,
    async edit(
      entry: { readonly options: { readonly id?: unknown } },
      change: (current: Record<string, unknown>, inherited: Record<string, unknown>) => Record<string, unknown>,
    ): Promise<void> {
      if (failWith !== undefined) throw new Error(failWith)
      const next = change({ ...stored }, {})
      Object.assign(stored, next)
      calls.push({ entry, next })
    },
  }
}

/** What one test wants the profile and the row to look like. */
interface MountOptions {
  /** What `authorize()` answers; null is an account that never signed in. */
  account?: string | null
  /** The row as the Loader holds it. */
  stored?: Record<string, unknown>
  /** Whether the profile serves pages; when false, `webServer` is absent from the context. */
  webServer?: boolean
  /** How the profile mounts `configEditor`: with `edit`, without it, or not at all. */
  editor?: 'present' | 'no-edit' | 'absent'
  /** Whether the row is addressable through `ctx.fiber.entry`. */
  entry?: boolean
  /** Whether the plugin runs inside a context at all. */
  ctx?: boolean
  /** Message the Loader's write rejects with, for the write-failure path. */
  failWrite?: string
  /** How the profile mounts the credential service: without one, or without this account's grant. */
  credentials?: 'present' | 'no-grant'
  /** Agent presets the fake registry lists. */
  presets?: Array<{ id: string; name?: string; description?: string; broken?: string }>
  /** Model providers the fake LLM service lists. */
  providers?: Array<{ id: string; name: string }>
  /** Models each provider advertises. */
  models?: Record<string, Array<{ id: string; name: string; description?: string }>>
  /** Failure reason returned by every model listing. */
  modelFailure?: string
}

/**
 * Register the settings routes against a fake page server and a fake Loader.
 *
 * @param options - what the profile and the row look like.
 * @returns the server, the log, the editor, the call counter and the registered routes.
 */
function mountSettings(options: MountOptions = {}) {
  const server = new FakeWebServer()
  const warnings: string[] = []
  const logger = recordingLogger(warnings)
  const stored = options.stored ?? storedRow()
  const editor = fakeConfigEditor(stored, options.failWrite)
  const authorizeState = { calls: 0 }
  const services: Record<string, unknown> = {}
  if (options.webServer ?? true) services.webServer = server
  if ((options.editor ?? 'present') === 'present') services.configEditor = editor
  if (options.editor === 'no-edit') services.configEditor = {}
  if (options.credentials === 'no-grant') services['telegram-store'] = { readGrant: async () => undefined }
  services.agentPresets = { list: async () => options.presets ?? [] }
  services.llm = {
    listProviders: () => options.providers ?? [],
    listModels: async (provider: string) => {
      if (options.modelFailure !== undefined) throw new Error(options.modelFailure)
      return options.models?.[provider] ?? []
    },
  }
  const context: SettingsContext = {
    get: (name: string) => services[name],
    ...(options.entry ?? true ? { fiber: { entry: ENTRY } } : {}),
  }
  const dispose = registerSettingsRoutes({
    ctx: (options.ctx ?? true) ? context : undefined,
    config: () => Config(stored) as RowConfig,
    authorize: async () => {
      authorizeState.calls += 1
      return options.account === undefined ? '4242' : options.account
    },
    logger,
    page: PAGE,
  })
  return {
    server,
    warnings,
    editor,
    authorizeState,
    stored,
    dispose,
    /**
     * Find one registered route.
     *
     * @param path - absolute path to look for.
     * @returns the route registered there.
     */
    route(path: string): Route {
      const found = server.route(path)
      assert.ok(found !== undefined, `no route is registered at ${path}`)
      return found
    },
  }
}

test('the page, its state and the picker mount as authenticated exact routes', () => {
  const { server, dispose } = mountSettings()
  assert.deepEqual(server.routes.map(route => [route.kind, route.path, route.auth]), [
    ['exact', SETTINGS_PATH, 'required'],
    ['exact', SETTINGS_STATE_PATH, 'required'],
    ['exact', SETTINGS_SEARCH_PATH, 'required'],
    ['exact', SETTINGS_OPTIONS_PATH, 'required'],
  ])
  assert.equal(typeof dispose, 'function')
})

test('disposing the registration removes every route', () => {
  const { server, dispose } = mountSettings()
  assert.equal(server.routes.length, 4)
  dispose?.()
  assert.deepEqual(server.routes, [])
})

test('the profile that serves no pages mounts nothing and says where the page can run', () => {
  const { dispose, warnings, server } = mountSettings({ webServer: false })
  assert.equal(dispose, null)
  assert.deepEqual(server.routes, [])
  assert.match(warnings.join(' '), /webServer/)
})

test('a context without service lookup mounts nothing and stays silent', () => {
  const { dispose, warnings } = mountSettings({ ctx: false })
  assert.equal(dispose, null)
  assert.deepEqual(warnings, [])
})

test('the options route lists readable agent presets and model providers', async () => {
  const { route } = mountSettings({
    presets: [
      { id: 'chat-reply', name: '聊天回复', description: '读群与私聊、按本人语气代回' },
      { id: 'standard', name: 'Standard' },
      { id: 'broken-preset', broken: 'workflow-ptc: never started' },
    ],
    providers: [
      { id: 'command-code', name: 'Command Code' },
      { id: 'deepseek-account', name: 'deepseek-account' },
    ],
  })
  const response = await callRoute(route(SETTINGS_OPTIONS_PATH), new FakeRequest('GET'))
  assert.equal(response.status, 200)
  assert.deepEqual(response.json(), {
    presets: [
      { value: 'chat-reply', label: '聊天回复 · chat-reply', description: '读群与私聊、按本人语气代回' },
      { value: 'standard', label: 'Standard · standard' },
      { value: 'broken-preset', label: 'broken-preset', description: '当前不可用：workflow-ptc: never started', disabled: true },
    ],
    providers: [
      { value: 'command-code', label: 'Command Code · command-code' },
      { value: 'deepseek-account', label: 'deepseek-account' },
    ],
  })
})

test('the options route lists the models advertised by the requested provider', async () => {
  const { route } = mountSettings({
    models: {
      'command-code': [
        { id: 'deepseek/deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', description: 'Chat' },
        { id: 'plain-id', name: 'plain-id' },
      ],
    },
  })
  const response = await callRoute(
    route(SETTINGS_OPTIONS_PATH),
    new FakeRequest('GET', undefined, `${SETTINGS_OPTIONS_PATH}?provider=command-code`),
  )
  assert.equal(response.status, 200)
  assert.deepEqual(response.json(), {
    models: [
      { value: 'deepseek/deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash · deepseek/deepseek-v4.1-flash', description: 'Chat' },
      { value: 'plain-id', label: 'plain-id' },
    ],
  })
})

test('a provider whose model list cannot be read answers with the reason instead of failing', async () => {
  const { route } = mountSettings({ modelFailure: 'catalog unavailable' })
  const response = await callRoute(
    route(SETTINGS_OPTIONS_PATH),
    new FakeRequest('GET', undefined, `${SETTINGS_OPTIONS_PATH}?provider=command-code`),
  )
  assert.equal(response.status, 200)
  assert.deepEqual(response.json(), { models: [], message: 'catalog unavailable' })
})

test('the options route refuses methods other than GET and HEAD', async () => {
  const { route } = mountSettings()
  const response = await callRoute(route(SETTINGS_OPTIONS_PATH), new FakeRequest('POST'))
  assert.equal(response.status, 405)
  assert.deepEqual(response.json(), { message: 'method not allowed' })
})

test('GET on the page path answers the document as HTML', async () => {
  const { route } = mountSettings()
  const response = await callRoute(route(SETTINGS_PATH), new FakeRequest('GET'))
  assert.equal(response.status, 200)
  assert.equal(response.headers['content-type'], 'text/html; charset=utf-8')
  assert.equal(response.body, PAGE)
})

test('an account that never signed in still reads its state, marked as signed out', async () => {
  const { route } = mountSettings({ account: null })
  const response = await callRoute(route(SETTINGS_STATE_PATH), new FakeRequest('GET'))
  assert.equal(response.status, 200)
  const body = response.json()
  assert.equal(body.loggedIn, false)
  assert.equal(body.account, null)
})

test('a signed-in account reads its configuration without the application hash', async () => {
  const { route } = mountSettings()
  const response = await callRoute(route(SETTINGS_STATE_PATH), new FakeRequest('GET'))
  assert.equal(response.status, 200)
  const body = response.json()
  assert.equal(body.loggedIn, true)
  assert.equal(body.account, '4242')
  const config = body.config as Record<string, unknown>
  assert.equal(config.account, '4242')
  assert.equal(config.apiId, 123456)
  assert.equal(config.projectDir, '/srv/dsh')
  assert.equal(config.logFile, '/srv/dsh/logs/telegram.log')
  assert.equal(config.richMessages, 'off')
  assert.equal(config.debug, false)
  assert.deepEqual(config.sources, [{ id: 'team', chats: [], users: [], writable: false, store: 'addressed' }])
  // The hash is the one value the page must never learn; only its presence travels.
  assert.equal('apiHash' in config, false)
  assert.equal(config.hasApiHash, true)
  assert.equal(response.body.includes(API_HASH), false)
})

test('a row without a stored hash reports its absence rather than a value', async () => {
  const stored = storedRow()
  delete stored.apiHash
  const { route } = mountSettings({ stored })
  const body = (await callRoute(route(SETTINGS_STATE_PATH), new FakeRequest('GET'))).json()
  const config = body.config as Record<string, unknown>
  assert.equal(config.hasApiHash, false)
  assert.equal('apiHash' in config, false)
})

test('a signed-out account is refused a write, and the Loader is untouched', async () => {
  const { route, editor } = mountSettings({ account: null })
  const response = await callRoute(
    route(SETTINGS_STATE_PATH),
    new FakeRequest('POST', JSON.stringify({ config: { richMessages: 'on' } })),
  )
  assert.equal(response.status, 403)
  assert.equal(typeof response.json().message, 'string')
  assert.deepEqual(editor.calls, [])
})

test('a signed-out account is refused the picker, and no search runs', async () => {
  const { route } = mountSettings({ account: null })
  const response = await callRoute(
    route(SETTINGS_SEARCH_PATH),
    new FakeRequest('GET', undefined, `${SETTINGS_SEARCH_PATH}?q=team`),
  )
  assert.equal(response.status, 403)
  assert.equal(typeof response.json().message, 'string')
})

test('a posted patch is accepted, then written through the Loader without losing unnamed fields', async () => {
  const { route, editor } = mountSettings()
  const response = await callRoute(
    route(SETTINGS_STATE_PATH),
    new FakeRequest('POST', JSON.stringify({ config: { richMessages: 'on' } })),
  )
  // The answer precedes the write: reconciling the Loader rebuilds the row serving this request.
  assert.equal(response.status, 202)
  assert.deepEqual(response.json(), { saved: true })
  await flushPending()
  assert.equal(editor.calls.length, 1)
  assert.deepEqual(editor.calls[0]?.entry, ENTRY)
  assert.deepEqual(editor.calls[0]?.next, { ...storedRow(), richMessages: 'on' })
})

test('a written patch is what the next read answers', async () => {
  const { route, stored } = mountSettings()
  await callRoute(
    route(SETTINGS_STATE_PATH),
    new FakeRequest('POST', JSON.stringify({ config: { richMessages: 'on' } })),
  )
  await flushPending()
  assert.equal(stored.richMessages, 'on')
  const body = (await callRoute(route(SETTINGS_STATE_PATH), new FakeRequest('GET'))).json()
  assert.equal((body.config as Record<string, unknown>).richMessages, 'on')
})

test('a posted patch replaces only the fields it names', async () => {
  const { route, editor } = mountSettings()
  await callRoute(
    route(SETTINGS_STATE_PATH),
    new FakeRequest('POST', JSON.stringify({ config: { projectDir: '/srv/elsewhere' } })),
  )
  await flushPending()
  const next = editor.calls[0]?.next ?? {}
  assert.equal(next.projectDir, '/srv/elsewhere')
  assert.equal(next.logFile, '/srv/dsh/logs/telegram.log')
  assert.equal(next.debug, false)
  assert.equal(next.apiId, 123456)
})

test('a body that is not a JSON object is refused before anything is written', async () => {
  const { route, editor, authorizeState } = mountSettings()
  const response = await callRoute(route(SETTINGS_STATE_PATH), new FakeRequest('POST', '[]'))
  assert.equal(response.status, 400)
  assert.equal(response.json().message, '请求体必须是 JSON 对象')
  assert.deepEqual(editor.calls, [])
  assert.equal(authorizeState.calls, 0)
})

test('a body without a config object is refused, naming the field', async () => {
  const { route, editor } = mountSettings()
  const response = await callRoute(route(SETTINGS_STATE_PATH), new FakeRequest('POST', '{}'))
  assert.equal(response.status, 400)
  assert.equal(response.json().message, 'config 必须是 JSON 对象')
  assert.deepEqual(editor.calls, [])
})

test('a patch that is not an object is refused, naming the field', async () => {
  const { route, editor } = mountSettings()
  const response = await callRoute(route(SETTINGS_STATE_PATH), new FakeRequest('POST', '{"config":[]}'))
  assert.equal(response.status, 400)
  assert.equal(response.json().message, 'config 必须是 JSON 对象')
  assert.deepEqual(editor.calls, [])
})

test('a body over the size limit is refused before anything is written', async () => {
  const { route, editor } = mountSettings()
  const oversized = JSON.stringify({ config: { projectDir: 'a'.repeat(140_000) } })
  const response = await callRoute(route(SETTINGS_STATE_PATH), new FakeRequest('POST', oversized))
  assert.equal(response.status, 400)
  assert.equal(response.json().message, '请求体过大')
  assert.deepEqual(editor.calls, [])
})

test('a profile without a config editor refuses the write before anything is stored', async () => {
  const { route, stored } = mountSettings({ editor: 'absent' })
  const response = await callRoute(
    route(SETTINGS_STATE_PATH),
    new FakeRequest('POST', JSON.stringify({ config: { richMessages: 'on' } })),
  )
  assert.equal(response.status, 400)
  assert.match(String(response.json().message), /configEditor/)
  assert.equal(stored.richMessages, 'off')
})

test('a config editor that cannot edit refuses the write the same way', async () => {
  const { route, stored } = mountSettings({ editor: 'no-edit' })
  const response = await callRoute(
    route(SETTINGS_STATE_PATH),
    new FakeRequest('POST', JSON.stringify({ config: { richMessages: 'on' } })),
  )
  assert.equal(response.status, 400)
  assert.match(String(response.json().message), /configEditor/)
  assert.equal(stored.richMessages, 'off')
})

test('a row the Loader cannot address refuses the write before anything is stored', async () => {
  const { route, editor, stored } = mountSettings({ entry: false })
  const response = await callRoute(
    route(SETTINGS_STATE_PATH),
    new FakeRequest('POST', JSON.stringify({ config: { richMessages: 'on' } })),
  )
  assert.equal(response.status, 400)
  assert.match(String(response.json().message), /条目/)
  await flushPending()
  assert.deepEqual(editor.calls, [])
  assert.equal(stored.richMessages, 'off')
})

test('a write the Loader refuses lands in the log, and the answer is not an unhandled rejection', async () => {
  const rejections: unknown[] = []
  const record = (reason: unknown): void => { rejections.push(reason) }
  process.on('unhandledRejection', record)
  try {
    const { route, editor, warnings } = mountSettings({ failWrite: 'Loader 拒绝了这次写入' })
    const response = await callRoute(
      route(SETTINGS_STATE_PATH),
      new FakeRequest('POST', JSON.stringify({ config: { richMessages: 'on' } })),
    )
    // The answer precedes the write, so a refusal can only surface in the log.
    assert.equal(response.status, 202)
    assert.deepEqual(response.json(), { saved: true })
    await flushPending()
    await flushPending()
    assert.deepEqual(editor.calls, [])
    assert.match(warnings.join(' '), /保存设置页配置失败/)
    assert.match(warnings.join(' '), /Loader 拒绝了这次写入/)
  } finally {
    process.off('unhandledRejection', record)
  }
  assert.deepEqual(rejections, [])
})

test('the picker reports a profile without the credential service instead of searching', async () => {
  const { route } = mountSettings()
  const response = await callRoute(
    route(SETTINGS_SEARCH_PATH),
    new FakeRequest('GET', undefined, `${SETTINGS_SEARCH_PATH}?q=team`),
  )
  assert.equal(response.status, 400)
  assert.match(String(response.json().message), /凭据服务/)
})

test('the picker names the account whose grant is missing instead of searching', async () => {
  const { route } = mountSettings({ credentials: 'no-grant' })
  const response = await callRoute(
    route(SETTINGS_SEARCH_PATH),
    new FakeRequest('GET', undefined, `${SETTINGS_SEARCH_PATH}?q=team`),
  )
  assert.equal(response.status, 400)
  assert.match(String(response.json().message), /4242/)
  assert.match(String(response.json().message), /授权记录/)
})

test('a method neither route serves is refused', async () => {
  const { route } = mountSettings()
  const state = await callRoute(route(SETTINGS_STATE_PATH), new FakeRequest('PUT'))
  assert.equal(state.status, 405)
  assert.deepEqual(state.json(), { message: 'method not allowed' })
  const search = await callRoute(route(SETTINGS_SEARCH_PATH), new FakeRequest('POST'))
  assert.equal(search.status, 405)
  assert.deepEqual(search.json(), { message: 'method not allowed' })
})
