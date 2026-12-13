/**
 * The settings page of one Telegram row, and the JSON it talks to.
 *
 * The route mounts on the page server DSH already runs, so the settings page is same-origin with
 * the session the browser already holds. Writes go through `configEditor`, which validates the
 * config with this row's own schema and reconciles the Loader, so a new admission rule takes effect
 * without a restart.
 *
 * Everything except reading the page and its state requires an authorized account: the pickers ask
 * Telegram, and a rule an operator cannot fill in from a list is the thing this page exists to avoid.
 *
 * @module dsh-im-telegram-userbot/settings-route
 */

import type { IncomingMessage, ServerResponse } from 'node:http'

import { withAuthorizedClient } from './authorized-client.ts'
import type { RowConfig } from './config.ts'
import { html, json, readJson } from './http.ts'
import { searchDirectory, type DirectoryEntry } from './directory.ts'
import type { LeveledLogger } from './log.ts'
import { probeAccount } from './probe.ts'

/** Absolute path of the settings page itself. */
export const SETTINGS_PATH = '/telegram-userbot/settings'

/** Absolute path the page reads its state from and posts changes to. */
export const SETTINGS_STATE_PATH = `${SETTINGS_PATH}/state`

/** Absolute path the pickers query for chats and senders. */
export const SETTINGS_SEARCH_PATH = `${SETTINGS_PATH}/search`

/** Largest number of picker entries one answer carries. */
const SEARCH_LIMIT = 25

/** Largest configuration body the page may post; a rule set is far bigger than one action. */
const MAX_CONFIG_BODY = 1 << 17

/** The route-registration surface this module uses. */
interface RouteServer {
  register(route: {
    kind: 'exact'
    path: string
    auth?: 'anonymous' | 'required' | 'deny'
    handler: (request: IncomingMessage, response: ServerResponse) => void | Promise<void>
  }): () => void
}

/** The Loader entry this plugin runs as; `configEditor` needs it to address the row. */
interface RowEntry {
  readonly options: { readonly id?: unknown }
}

/** The subset of `configEditor` this module calls. */
interface ConfigEditorService {
  edit(
    entry: RowEntry,
    change: (current: Record<string, unknown>, inherited: Record<string, unknown>) => Record<string, unknown>,
  ): Promise<void>
}

/** The context members the routes need beyond `get`. */
export interface SettingsContext {
  get(name: string): unknown
  readonly fiber?: { readonly entry?: RowEntry }
}

/** What the routes read from the row they belong to. */
export interface SettingsDeps {
  /** Plugin context, which may be absent when a helper runs outside the harness. */
  ctx: SettingsContext | undefined
  /** The configuration the running row resolved, defaults included. */
  config: () => RowConfig
  /**
   * The account the row runs, or null when nothing names one or it has no stored grant.
   *
   * Both absences gate the page the same way: a picker that cannot ask Telegram cannot offer the
   * value an admission rule stores.
   */
  authorize: () => Promise<string | null>
  /** Logger the MTProto client reports through. */
  logger: LeveledLogger
  /** The page document. */
  page: string
}

/**
 * Register the settings page and its JSON routes.
 *
 * @param deps - what the routes read.
 * @returns the disposer removing every route, or null when the profile serves no pages.
 */
export function registerSettingsRoutes(deps: SettingsDeps): (() => void) | null {
  const ctx = deps.ctx
  if (ctx === undefined || typeof ctx.get !== 'function') return null
  const server = ctx.get('webServer') as RouteServer | undefined
  if (server === undefined || typeof server.register !== 'function') {
    deps.logger.warn('[telegram] 这个 profile 不提供 webServer，设置页只能在有界面的 profile 里使用')
    return null
  }
  const disposers = [
    server.register({
      kind: 'exact',
      path: SETTINGS_PATH,
      auth: 'required',
      handler: (_request, response) => html(response, deps.page),
    }),
    server.register({
      kind: 'exact',
      path: SETTINGS_STATE_PATH,
      auth: 'required',
      handler: (request, response) => handleState(deps, request, response),
    }),
    server.register({
      kind: 'exact',
      path: SETTINGS_SEARCH_PATH,
      auth: 'required',
      handler: (request, response) => handleSearch(deps, request, response),
    }),
  ]
  return () => {
    for (const dispose of disposers) dispose()
  }
}

/** Answer the state route: GET reads the row, POST replaces part of its configuration. */
async function handleState(
  deps: SettingsDeps,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  try {
    if (request.method === 'GET' || request.method === 'HEAD') {
      json(response, 200, await state(deps))
      return
    }
    if (request.method !== 'POST') {
      json(response, 405, { message: 'method not allowed' })
      return
    }
    const body = await readJson(request, MAX_CONFIG_BODY)
    const account = await deps.authorize()
    if (account === null) {
      json(response, 403, { message: '还没有登录 Telegram 账号：先在插件页本行完成登录' })
      return
    }
    const patch = body.config
    if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
      json(response, 400, { message: 'config 必须是 JSON 对象' })
      return
    }
    // A profile without a config editor or an addressable row can never accept this write, so it is
    // answered as a failure rather than as a save that silently goes nowhere.
    const target = saveTarget(deps)
    // The write itself reconciles the Loader, which rebuilds the very row serving this request:
    // awaiting it would leave the browser waiting on a response the rebuilt plugin cannot write.
    // Answer first, then persist; a rejection lands in the log the row already writes.
    json(response, 202, { saved: true })
    void target.editor.edit(target.entry, current => ({ ...current, ...patch as Record<string, unknown> }))
      .catch(error => {
        deps.logger.warn(`[telegram] 保存设置页配置失败：${messageOf(error)}`)
      })
  } catch (error) {
    json(response, 400, { message: messageOf(error) })
  }
}

/** Answer the picker route. */
async function handleSearch(
  deps: SettingsDeps,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  try {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      json(response, 405, { message: 'method not allowed' })
      return
    }
    const account = await deps.authorize()
    if (account === null) {
      json(response, 403, { message: '还没有登录 Telegram 账号：先在插件页本行完成登录' })
      return
    }
    const query = new URL(request.url ?? SETTINGS_SEARCH_PATH, 'http://localhost').searchParams.get('q') ?? ''
    const entries: DirectoryEntry[] = await searchDirectory(
      deps.ctx,
      deps.config(),
      account,
      query,
      deps.logger,
      SEARCH_LIMIT,
    )
    json(response, 200, { entries })
  } catch (error) {
    json(response, 400, { message: messageOf(error) })
  }
}

/** The row as the page reads it: effective configuration with the secret left out. */
async function state(deps: SettingsDeps): Promise<Record<string, unknown>> {
  const config = deps.config()
  const account = await deps.authorize()
  return {
    loggedIn: account !== null,
    account,
    config: {
      account: config.account ?? null,
      apiId: config.apiId ?? null,
      // The hash never leaves the Host; the page only learns whether one is stored.
      hasApiHash: typeof config.apiHash === 'string' && config.apiHash.trim() !== '',
      projectDir: config.projectDir ?? '',
      logFile: config.logFile ?? '',
      richMessages: config.richMessages,
      debug: config.debug,
      sources: config.sources,
    },
  }
}

/** What one save needs from the Host. */
interface SaveTarget {
  /** The service that persists and reconciles the row. */
  editor: ConfigEditorService
  /** This row's Loader entry. */
  entry: RowEntry
}

/**
 * Resolve what one save needs, before anything is written.
 *
 * Both absences are profile misconfiguration rather than a failed write: a profile mounting no
 * config editor, or a row the Loader does not address, never accepts a save, so the caller reports
 * them instead of answering as if the configuration had been stored.
 *
 * @param deps - what the routes read.
 * @returns the editor and this row's entry.
 * @throws Error naming the missing piece.
 */
function saveTarget(deps: SettingsDeps): SaveTarget {
  const editor = deps.ctx?.get('configEditor') as ConfigEditorService | undefined
  if (editor === undefined || typeof editor.edit !== 'function') {
    throw new Error('当前 profile 没有挂载 configEditor，无法保存配置')
  }
  const entry = deps.ctx?.fiber?.entry
  if (entry === undefined) throw new Error('无法定位本行在 profile 中的条目，无法保存配置')
  return { editor, entry }
}

/** The message of an unknown failure. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
