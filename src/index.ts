/**
 * `dsh-im-telegram-userbot`: a Telegram **user** account for the official IM adapter.
 *
 * The connection, the modes, streaming and media transfer belong to
 * `@deepseek-ai/cordis-plugin-im-adapter-telegram`. This plugin supplies what that adapter cannot
 * decide on its own: which account the DSH credential store holds, the mtcute session string of
 * its stored grant, and the QR panel that signs an account in. The adapter is mounted as a child
 * plugin of this row, so the row stays the one place an operator configures.
 *
 * @module dsh-im-telegram-userbot
 */

import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import type { Context } from '@deepseek-ai/cordis'
import type { TelegramConfig } from '@deepseek-ai/cordis-plugin-im-adapter-telegram'

import { registerAccount } from './account.ts'
import { loadOfficialAdapter } from './adapter-runtime.ts'
import type { RowConfig } from './config.ts'
import { resolveApiCredentials, type ResolvedApiCredentials } from './credentials.ts'
import { telegramStore, userAccountId, type TelegramStore } from './grant.ts'
import { FileLogger } from './log.ts'
import { LoginService } from './login-service.ts'
import { registerLoginRoutes } from './login-route.ts'
import { selectAccount } from './selection.ts'
import { registerSettingsRoutes, SETTINGS_OPTIONS_PATH, SETTINGS_SEARCH_PATH, SETTINGS_STATE_PATH, type SettingsContext } from './settings-route.ts'
import { registerTelegramTools } from './tools.ts'
import { registerTelegramActionTools } from './telegram-tools.ts'
import { registerBundledSkills } from './skill.ts'
import { sessionStringFromGrant } from './session-string.ts'
import { createStore, telegramDomain, type TelegramDomain } from './telegram-store.ts'

export { Config } from './config.ts'

/** Plugin name; a fiber of this row is named after it in the profile log. */
export const name = 'im-telegram-userbot'

/** The credential store decides the account; storageDomain holds the adapter's rebuildable state. */
export const inject = ['credentials', 'storageDomain']

// The IM host is experimental and this package ships without depending on it, so the one call the
// row makes is restated here instead of imported.

/**
 * The dispatcher session of one admission rule, taken from the row configuration the schema
 * validates: the four fields the host has no default for, plus `delivery`.
 */
type ProvidedDispatch = NonNullable<RowConfig['sources'][number]['dispatch']>

/** One admission rule, as the IM host takes it from `ctx.im.sources.provide`. */
interface ProvidedSource {
  /** Stable id of the rule. */
  id: string
  /** Bot id the rule admits; for this plugin, the account's adapter id. */
  bot: string
  /** Platform chat ids it admits; empty admits any chat of the bot. */
  chats: string[]
  /** Sender allowlist of platform user ids; empty admits any sender. */
  users: string[]
  /** Whether sessions may publish into the admitted chats. */
  writable: boolean
  /** `all` keeps chat history, `addressed` stores only messages that address the account. */
  store: 'all' | 'addressed'
  /** Absent, admitted messages are stored and never answered. */
  dispatch?: ProvidedDispatch | undefined
}

/** The part of the IM host service this plugin calls. */
interface ImHost {
  /** The admission rules plugins provide. */
  sources: {
    /**
     * Add one rule until the returned function withdraws it.
     * @param source - the rule.
     * @returns the function that withdraws the rule.
     */
    provide(source: ProvidedSource): () => void
  }
}

/** Package root, which holds `logs/`; the row config may override it. */
const PACKAGE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..')

/** Row configuration after this plugin has filled in its own defaults. */
export type ResolvedConfig = RowConfig & {
  /** Directory holding `logs/`. */
  projectDir: string
  /** File this plugin appends its log to, when the row did not name one. */
  logFile: string
}

/**
 * Fill in the row's own defaults.
 *
 * @param config - validated row configuration.
 * @returns the configuration with `projectDir` and `logFile` resolved.
 */
function resolveRow(config: RowConfig): ResolvedConfig {
  const projectDir = config.projectDir ?? PACKAGE_DIR
  return {
    ...config,
    projectDir,
    logFile: config.logFile ?? join(projectDir, 'logs', `telegram-${String(config.account ?? 'default')}.log`),
  }
}

/**
 * Render a thrown value as the text an operator reads in the log.
 *
 * @param error - whatever was thrown.
 * @returns its message, or the value itself when it is not an `Error`.
 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Mount the account card and the QR panel, then the official adapter for the selected account.
 *
 * The card and the panel are mounted either way: an account signed in from the panel is written
 * where the next start of the profile finds it, and a row without credentials or an account keeps
 * a usable card instead of disappearing.
 *
 * @param ctx - plugin context, which provides `credentials`.
 * @param config - validated row configuration.
 * @returns resolves once the card, the panel and the adapter were handed to their seams.
 */
export async function apply(ctx: Context, config: RowConfig): Promise<void> {
  const resolved = resolveRow(config)
  // One file the operator can tail: a protocol failure has no other trace in a profile.
  const logger = new FileLogger(resolved.logFile, ctx.logger, resolved.logEnabled !== false)
  // Provide the official adapter's `telegram-store` service inside this row. Keeping the record
  // and domain layout in this package avoids a separate store row whose peer versions must track
  // every DSH release.
  const storageDomain = ctx.get('storageDomain') as { open(spec: typeof telegramDomain): Promise<TelegramDomain> } | undefined
  if (storageDomain === undefined) {
    logger.warn('[telegram] 当前 profile 没有 storageDomain 服务，无法提供 telegram-store')
    return
  }
  const domain = await storageDomain.open(telegramDomain)
  ctx.effect(function* () {
    yield ctx.effect(() => () => domain.close())
    yield ctx.provide('telegram-store', createStore(ctx, domain))
  }, 'im-telegram-store')
  // The row's configuration page scans the QR code this login produces.
  const login = new LoginService(resolved, logger, ctx)
  // The page server mounts on its own schedule, so the routes wait for it instead of asking once:
  // a row mounted before the server would otherwise never serve the panel.
  ctx.inject(['webServer'], scope => {
    const dispose = registerLoginRoutes(scope, login, logger)
    if (dispose !== null) scope.effect(() => dispose, 'dsh-im-telegram-userbot: login routes')
  })
  // Both the settings page and the tools act on the account this row runs, and both must answer
  // before one is signed in, so the lookup is one closure they share.
  const authorize = async (): Promise<string | null> => {
    const id = await selectAccount(ctx, resolved).catch(() => null)
    if (id === null) return null
    const store = telegramStore(ctx)
    if (store === undefined) return null
    const grant = await store.readGrant(userAccountId(Number(id))).catch(() => undefined)
    return grant === undefined ? null : id
  }
  // The settings page edits this row's own configuration, so it registers whether or not an account
  // is signed in yet: without one the page still explains which step is missing.
  const disposeSettings = registerSettingsRoutes({
    ctx: ctx as unknown as SettingsContext,
    config: () => resolved,
    authorize,
    logger,
  })
  if (disposeSettings !== null) ctx.effect(() => disposeSettings, 'dsh-im-telegram-userbot: settings routes')
  // The contact and block tools answer with a readable refusal before a sign-in rather than
  // disappearing, so a model that has them described is never left guessing why they are absent.
  registerTelegramTools({ ctx, config: () => resolved, authorize, logger })
  registerTelegramActionTools({ ctx, config: () => resolved, authorize, logger })
  registerBundledSkills(ctx, logger)
  registerAccount({ ctx, config: resolved, logger, login })

  const api = await resolveApiCredentials(ctx, resolved).catch(error => {
    logger.warn(`[telegram] 读取 api_id / api_hash 失败：${messageOf(error)}`)
    return undefined
  })
  if (api === undefined || api.apiId === undefined || api.apiHash === undefined) {
    logger.warn('[telegram] 没有 api_id / api_hash，未挂载适配器：在插件页本行填一次')
    return
  }
  const accountId = await selectAccount(ctx, resolved).catch(error => {
    logger.warn(`[telegram] 读取账号目录失败：${messageOf(error)}`)
    return null
  })
  if (accountId === null) {
    logger.warn('[telegram] 凭据里没有确定的 Telegram 账号，未挂载适配器：先在插件页本行扫码登录')
    return
  }
  // Grants and state are provided by this row's embedded store service. The adapter mounts once
  // that service exists, and the store is its only source of grants.
  ctx.inject(['telegram-store'], scope => {
    const store = telegramStore(scope)
    if (store === undefined) return
    logger.info(`[telegram] telegram-store 已就绪：账号 ${accountId} 可以连接`)
    void mountOfficialBot(scope, store, resolved, api, accountId, logger).catch(error => {
      logger.warn(`[telegram] 挂载官方适配器失败：${messageOf(error)}`)
    })
  })
}

/**
 * Read the selected account's grant from the official store and mount the adapter for it.
 *
 * @param ctx - context providing `telegram-store`.
 * @param store - the mounted official store service.
 * @param config - resolved row configuration.
 * @param api - the application credential pair.
 * @param accountId - Telegram user id the row runs.
 * @param logger - logger with `info` and `warn`.
 * @returns resolves once the adapter and the admission rules are handed to their seams.
 */
async function mountOfficialBot(
  ctx: Context,
  store: TelegramStore,
  config: ResolvedConfig,
  api: ResolvedApiCredentials,
  accountId: string,
  logger: FileLogger,
): Promise<void> {
  const grant = await store.readGrant(userAccountId(Number(accountId)))
  if (grant === undefined) {
    logger.warn(`[telegram] 账号 ${accountId} 没有授权记录，未挂载适配器：先在插件页本行扫码登录`)
    return
  }
  const session = sessionStringFromGrant(grant, Number(accountId))
  if (session === undefined) {
    logger.warn(`[telegram] 账号 ${accountId} 的授权记录没有可用的主数据中心或密钥，未挂载适配器`)
    return
  }
  // Cordis validates this row against the adapter's own `Config` before the adapter starts, and
  // that schema fills every field left out here: the modes, streaming windows, callback deadline
  // and link previews stay the adapter's defaults, since this row does not offer them.
  const mounted = {
    apiId: api.apiId,
    apiHash: api.apiHash,
    account: { type: 'user', session },
    richMessages: config.richMessages,
  } as TelegramConfig
  // Not awaited: the adapter also waits for `satori` and `http`, and its fiber reports its own
  // failures. `telegram-store` is already present on this context.
  const adapter = await loadOfficialAdapter()
  ctx.plugin(adapter.default, mounted)
  logger.info(`[telegram] 已挂载官方适配器：账号 ${accountId}`)
  provideSources(ctx, config, accountId, logger)
}

/**
 * Provide this row's admission rules to the IM host.
 *
 * The host admits nothing on its own: an inbound message is stored and answered only when a rule a
 * plugin provided matches its bot, chat and sender. The rules wait for the `im` service, which the
 * profile may compose after this row.
 *
 * @param ctx - plugin context.
 * @param config - resolved row configuration, which names the rules.
 * @param accountId - Telegram user id of the account the adapter runs.
 * @param logger - logger with `info` and `warn`.
 */
export function provideSources(ctx: Context, config: ResolvedConfig, accountId: string, logger: FileLogger): void {
  if (config.sources.length === 0) {
    logger.warn('[telegram] 行配置没有 sources，dsh-im 不会准入这个账号的任何消息')
    return
  }
  ctx.inject(['im'], scope => {
    const im = scope.get('im') as ImHost | undefined
    if (im === undefined) return
    for (const source of config.sources) {
      const rule: ProvidedSource = {
        id: source.id,
        bot: userAccountId(Number(accountId)),
        chats: source.chats,
        users: source.users,
        writable: source.writable,
        store: source.store,
        ...source.dispatch === undefined ? {} : { dispatch: source.dispatch },
      }
      const withdraw = im.sources.provide(rule)
      scope.effect(() => withdraw, `dsh-im-telegram-userbot: source ${rule.id}`)
      logger.info(`[telegram] 已提供准入规则 ${rule.id}：bot=${rule.bot} chats=${JSON.stringify(rule.chats)} users=${JSON.stringify(rule.users)} store=${rule.store} writable=${String(rule.writable)} dispatch=${rule.dispatch === undefined ? '无' : rule.dispatch.agentPreset}`)
    }
  })
}
