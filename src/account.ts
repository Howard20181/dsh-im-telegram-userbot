/**
 * The Telegram account on the DSH Plugins page.
 *
 * DSH's connector convention puts an account's state and its actions on the bundle page: a status
 * line and buttons that start Host operations. `ctx.connectorAccounts` is that registry and needs
 * no browser code from us.
 *
 * The buttons are `检查`, which authorizes the account's grant with a one-off client and reports who
 * it is, and one `切换到 <id>` per other stored account. Switching records the id in
 * `TG_ACTIVE_ACCOUNT`; the account a running profile speaks as changes on the next start, because
 * the adapter holds the session it mounted with.
 *
 * @module dsh-im-telegram-userbot/account
 */

import type { Context } from '@deepseek-ai/cordis'

import { AccountCatalog, type CatalogAccount, type CatalogContext } from './accounts.ts'
import type { Config } from './config.ts'
import { describeApiCredentials, type CredentialSource } from './credentials.ts'
import { LoginService } from './login-service.ts'
import type { LeveledLogger } from './log.ts'
import { probeAccount, type ProbeIdentity } from './probe.ts'
import { normalizeUserId } from './selection.ts'

// The Plugins page's account types live in the browser half of `@deepseek-ai/dsh-client-ui-connector-account`,
// which this package cannot depend on. The declarations below mirror the ones this module hands to that
// registry, spelled with plain arrays and ids so a stricter browser-side type still accepts them.

/** Localized text; mirrors `LocalizedText`. */
export interface LocalizedText {
  /** Chinese text. */
  readonly zh: string
  /** English text. */
  readonly en: string
}

/** The states the page shows an account in; mirrors `ConnectorAccountPhase`. */
export type ConnectorAccountPhase = 'checking' | 'connecting' | 'connected' | 'disconnected' | 'unavailable'

/** How one operation ended; mirrors the `outcome` member of `ConnectorOperationResult`. */
export type ConnectorOutcome = 'succeeded' | 'cancelled' | 'failed'

/** The identity the page passes back to `cancel`; mirrors `ConnectorOperationId`, which is a branded string. */
export type ConnectorOperationId = string

/** The operation in progress; mirrors `ConnectorOperation`. */
export interface ConnectorOperation<Kind extends string, Phase extends string> {
  /** The operation's identity. */
  readonly id: ConnectorOperationId
  /** Which operation this is. */
  readonly kind: Kind
  /** Which of the registrant's own steps it is on. */
  readonly phase: Phase
  /** Whether the source cancels the operation in its current phase. */
  readonly cancellable: boolean
  /** The page the user authorizes in, while the operation waits for one. */
  readonly authorizationUrl?: string
}

/** The most recent finished operation; mirrors `ConnectorOperationResult`. */
export interface ConnectorOperationResult<Kind extends string, Failure = unknown> {
  /** The operation's identity. */
  readonly id: ConnectorOperationId
  /** Which operation this was. */
  readonly kind: Kind
  /** How it ended. */
  readonly outcome: ConnectorOutcome
  /** The registrant's classified failure, for its own presentation. */
  readonly failure?: Failure
}

/** The complete account view; mirrors `ConnectorAccountView`. */
export interface ConnectorAccountView<Account, Kind extends string, Phase extends string, Failure = unknown> {
  /** The account as the source last published it. */
  readonly account: Account
  /** The operation in progress. */
  readonly operation?: ConnectorOperation<Kind, Phase>
  /** The most recent finished operation. */
  readonly result?: ConnectorOperationResult<Kind, Failure>
}

/** Any registrant's account view; mirrors `AnyConnectorAccountView`. */
export type AnyConnectorAccountView = ConnectorAccountView<unknown, string, string>

/** The operation kinds a view reports; mirrors `ConnectorOperationKindOf`. */
export type ConnectorOperationKindOf<View extends AnyConnectorAccountView> = NonNullable<View['result']>['kind']

/** What a section button does; mirrors `ConnectorAccountCommand`. */
export type ConnectorAccountCommand =
  /** Start one of the operations the account registered as page actions. */
  | { readonly kind: 'start'; readonly operation: string }
  /** Cancel the operation in progress when it is cancellable. */
  | { readonly kind: 'cancel' }
  /** Open the current operation's authorization page again in this browser. */
  | { readonly kind: 'open' }

/** The question a button asks before it runs; mirrors `ConnectorAccountConfirmation`. */
export interface ConnectorAccountConfirmation {
  /** The question's title. */
  readonly title: LocalizedText
  /** The question's body. */
  readonly body: LocalizedText
  /** The confirm button's label. */
  readonly label: LocalizedText
}

/** One button in the section; mirrors `ConnectorAccountButton`. */
export interface ConnectorAccountButton {
  /** The button's label. */
  readonly label: LocalizedText
  /** What pressing it does. */
  readonly command: ConnectorAccountCommand
  /** Defaults to an outline button. */
  readonly variant?: 'primary' | 'ghost'
  /** Ask first, for an action that changes the account outside DSH. */
  readonly confirm?: ConnectorAccountConfirmation
}

/** One extra row under the status line; mirrors `ConnectorAccountNote`. */
export interface ConnectorAccountNote {
  /** The row's text. */
  readonly text: LocalizedText
  /** A button on the row, when it has one. */
  readonly button?: ConnectorAccountButton
}

/** A failed operation as the section reports it; mirrors `ConnectorAccountFailure`. */
export interface ConnectorAccountFailure {
  /** The registrant's recovery guidance. */
  readonly text: LocalizedText
  /** Untranslated diagnostic items shown after the guidance in order. */
  readonly details?: readonly string[]
}

/** What the section shows for the current view; mirrors `ConnectorAccountDisplay`. */
export interface ConnectorAccountDisplay {
  /** The account's state, as the page draws it. */
  readonly phase: ConnectorAccountPhase
  /** The status line. */
  readonly status: LocalizedText
  /** The tag beside the bundle title; absent while nothing is settled. */
  readonly badge?: LocalizedText
  /** The section's buttons, in order. */
  readonly buttons: readonly ConnectorAccountButton[]
  /** What Connect in the activation prompt starts; absent, Connect only opens the page. */
  readonly connect?: Extract<ConnectorAccountCommand, { readonly kind: 'start' }>
  /** Detail text under the status line. */
  readonly detail?: LocalizedText
  /** Extra rows under the status line. */
  readonly notes: readonly ConnectorAccountNote[]
  /** The failure the section reports. */
  readonly failure?: ConnectorAccountFailure
}

/** The section's fixed text; mirrors `ConnectorAccountCopy`. */
export interface ConnectorAccountCopy {
  /** The section's title. */
  readonly title: LocalizedText
  /** The line under the section. */
  readonly hint: LocalizedText
  /** The prompt after the bundle is switched on while the account is disconnected. */
  readonly activation: { readonly title: LocalizedText; readonly body: LocalizedText; readonly connect: LocalizedText }
}

/** One operation a page button may start; mirrors `ConnectorAccountOperation`. */
export interface ConnectorAccountOperation<Kind extends string> {
  /** The operation's kind. */
  readonly kind: Kind
  /** The text its success reports in the browser that started it. */
  readonly notice?: LocalizedText
}

/** The account a registration exposes to the page; mirrors `ConnectorAccountSource`. */
export interface ConnectorAccountSource<View extends AnyConnectorAccountView> {
  /** @returns the current view. */
  snapshot(): View
  /**
   * @param listener - runs after each change without starting a check.
   * @returns a disposer.
   */
  observe(listener: () => void): () => void
  /** Start a check unless an operation runs. */
  refresh(): void
  /**
   * @param kind - the operation to start.
   * @returns the started operation's identity, at once or after the source has started the operation.
   */
  start(kind: ConnectorOperationKindOf<View>): ConnectorOperationId | Promise<ConnectorOperationId>
  /**
   * @param id - the operation to cancel.
   * @returns after the named operation settles, or at once when it is not cancellable.
   */
  cancel(id: ConnectorOperationId): Promise<void>
}

/** One connector account registered with the Host's `ctx.connectorAccounts`; mirrors `ConnectorAccountRegistration`. */
export interface ConnectorAccountRegistration<View extends AnyConnectorAccountView> {
  /** Stable key, unique among registered accounts. */
  readonly key: string
  /** npm package whose bundle page carries the section and tag. */
  readonly packageName?: string
  /** The account source the page follows. */
  readonly source: ConnectorAccountSource<View>
  /** The operations a page button may start; the registry rejects any other. */
  readonly operations: readonly ConnectorAccountOperation<ConnectorOperationKindOf<View>>[]
  /** The section's fixed text. */
  readonly copy: ConnectorAccountCopy
  /** Map the current view to what the section shows; called on each change for each subscriber. */
  readonly present: (view: View) => ConnectorAccountDisplay
}

/** The registry the page mounts, as `ctx.inject` hands its scope over. */
export interface ConnectorAccountsScope extends Context {
  /** Accounts on the Plugins page. */
  connectorAccounts: {
    /**
     * Show one account on the Plugins page for as long as the returned disposer has not run.
     *
     * @param registration - the account, its page operations, and its presentation.
     * @returns an idempotent disposer that withdraws the account.
     */
    register<View extends AnyConnectorAccountView>(registration: ConnectorAccountRegistration<View>): () => void
  }
}

/** The plugin context the card uses: service lookup, the credential events, and the registry injection. */
export interface AccountContext extends CatalogContext {
  /**
   * Run `callback` with a context that has the named services, once they are available.
   *
   * @param names - service names to wait for.
   * @param callback - receives the scope that provides them.
   * @returns whatever the injection seam returns.
   */
  inject(names: readonly string[], callback: (scope: Context) => void): unknown
}

/** Validated row configuration, with the schema defaults applied. */
export type AccountConfig = Schemastery.TypeT<typeof Config>

/** The authorized Telegram account, as the card reports it. */
export type AccountMe = ProbeIdentity

/** What the card read about the account in effect. */
export interface AccountSessionStatus {
  /** The authorized account, or null while the session is not authorized. */
  readonly me: AccountMe | null
  /** Why there is no session; empty when the connection succeeded. */
  readonly error: string
}

/** The operation kinds the card starts: a check plus one switch per other account. */
export type AccountOperationKind = 'check' | `switch:${string}`

/** The steps a card operation reports. */
export type AccountOperationPhase = 'checking' | 'connecting'

/** The operation in progress on the card. */
export type AccountOperation = ConnectorOperation<AccountOperationKind, AccountOperationPhase>

/** The most recent finished operation, with the text the card shows for a failure. */
export type AccountOperationResult = ConnectorOperationResult<AccountOperationKind, ConnectorAccountFailure>

/** Everything the card renders the account from. */
export interface AccountState {
  /** The account in effect, or null while nothing answered for it. */
  me: AccountMe | null
  /** The operation in progress. */
  operation: AccountOperation | null
  /** The most recent finished operation. */
  result: AccountOperationResult | null
  /** Why the account is not usable; empty when nothing failed. */
  error: string
  /** Every stored account, with the one in effect marked. */
  accounts: CatalogAccount[]
  /** The account the row pins itself, which no switch can replace. */
  pinned?: string | null
  /** Whether the application credential pair is configured; `reload()` publishes it. */
  apiConfigured?: boolean
  /** Whether the page can rewrite the pair; `reload()` publishes it. */
  apiWritable?: boolean
  /** Which source supplied the pair; `reload()` publishes it. */
  apiSource?: CredentialSource
}

/** The view the page follows. */
export type AccountView = ConnectorAccountView<AccountState, AccountOperationKind, AccountOperationPhase, ConnectorAccountFailure>

/** The source this module registers: the page contract plus the catalog reads the registration needs. */
export interface AccountSource extends ConnectorAccountSource<AccountView> {
  /** @returns the state after re-reading the catalog and the account. */
  reload(): Promise<AccountState>
  /** @returns every stored account, with the one in effect marked. */
  accounts(): CatalogAccount[]
}

/** The credential state `describeApiCredentials` reports. */
export type ApiCredentialState = Awaited<ReturnType<typeof describeApiCredentials>>

/** The plugin members `registerAccount` takes. */
export interface AccountHost {
  /** Plugin context, which provides the credential service and takes the registry injection. */
  readonly ctx: AccountContext
  /** Resolved row configuration. */
  readonly config: AccountConfig
  /** Logger with `info` / `warn`; the file logger by default. */
  readonly logger: LeveledLogger
  /** The QR attempt the settings page drives. */
  readonly login: LoginService
}

/** Localized text: the page renders every shipped language. */
const text = (zh: string, en: string): LocalizedText => ({ zh, en })

const COPY: ConnectorAccountCopy = {
  title: text('Telegram 用户会话', 'Telegram user session'),
  hint: text('使用真人账号（MTProto 用户会话）收发消息；账号存在 DSH 凭据里。', 'Signs in as a person through an MTProto user session; accounts live in the DSH credential store.'),
  activation: {
    title: text('连接 Telegram', 'Connect Telegram'),
    body: text('检查已登录的账号，确认这个 Harness 能以它的身份收发消息。', 'Check the signed-in account so this harness reads and sends as it.'),
    connect: text('检查', 'Check'),
  },
}

/** The operation kind for switching to one account. */
const switchKind = (id: string): AccountOperationKind => `switch:${id}`

/** How long a successful identity read is reused before the card reads it again. */
const PROBE_TTL_MS = 10 * 60_000

/**
 * The message a thrown value carries, for a log line or the card's failure text.
 *
 * @param error - whatever a `catch` clause caught.
 * @returns its `message` when it has one, else the value as text.
 */
function messageOf(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message: unknown = error.message
    if (message !== undefined && message !== null) return String(message)
  }
  return String(error)
}

/**
 * Register the account while the registry is mounted.
 *
 * @param bot - the plugin; it supplies the context, the row configuration and the QR attempt.
 */
export function registerAccount(bot: AccountHost): void {
  const catalog = new AccountCatalog(bot.ctx, bot.config, bot.logger)
  let remount = () => {}
  const source = createSource(bot, catalog, () => remount())
  // The registry is mounted by a UI bundle, which may activate after this plugin: wait for the
  // service rather than reading it once from the store at construction time.
  bot.ctx.inject(['connectorAccounts'], injected => {
    // `connectorAccounts` is contributed by the UI bundle, which this package does not depend on.
    const scope = injected as ConnectorAccountsScope
    let dispose: (() => void) | null = null
    /** (Re)register with the operations the current catalog offers. */
    const mount = () => {
      dispose?.()
      const operations: ConnectorAccountOperation<AccountOperationKind>[] = [
        { kind: 'check', notice: text('状态已刷新', 'Status refreshed') },
      ]
      for (const account of source.accounts()) {
        if (account.active) continue
        operations.push({
          kind: switchKind(account.id),
          notice: text(`已记录账号 ${account.id}，重启 profile 后生效`, `Account ${account.id} recorded; restart the profile to use it`),
        })
      }
      dispose = scope.connectorAccounts.register({
        key: 'telegram-userbot',
        packageName: 'dsh-im-telegram-userbot',
        source,
        operations,
        copy: COPY,
        present: view => present(view),
      })
      if (bot.config.debug === true) {
        const display = present(source.snapshot())
        bot.logger.info(`[telegram] card: ${display.phase}, buttons ${display.buttons.map(item => (item.command.kind === 'start' ? item.command.operation : item.command.kind)).join(', ') || '(none)'}`)
      }
    }
    remount = mount
    scope.effect(() => {
      const stopWatching = catalog.watch(() => {
        void source.reload().then(mount).catch(error => {
          bot.logger.warn(`[telegram] 账号目录刷新失败：${messageOf(error)}`)
        })
      })
      void source.reload().then(mount).catch(error => {
        bot.logger.warn(`[telegram] 账号卡片注册失败：${messageOf(error)}`)
      })
      return () => {
        remount = () => {}
        stopWatching()
        dispose?.()
        dispose = null
      }
    }, 'telegram: Plugins page account')
  })
}

/**
 * One account source: reads the catalog, probes the account, and notifies the page on change.
 *
 * @param bot - the plugin.
 * @param catalog - the stored accounts.
 * @param onCatalogChange - called when the catalog changed and the operations must be remounted.
 * @returns a `ConnectorAccountSource` plus the catalog reads the registration needs.
 */
function createSource(bot: AccountHost, catalog: AccountCatalog, onCatalogChange: () => void): AccountSource {
  /** The published state; `publish` replaces it, so every reader sees one value. */
  let state: AccountState = { me: null, operation: null, result: null, error: '', accounts: [] }
  const listeners = new Set<() => void>()
  let sequence = 0
  /** When the identity of the account in effect was last read. */
  let probedAt = 0

  const publish = (next: Partial<AccountState>): void => {
    const changedCatalog = next.accounts !== undefined && JSON.stringify(next.accounts) !== JSON.stringify(state.accounts)
    state = { ...state, ...next }
    for (const listener of listeners) listener()
    if (changedCatalog) onCatalogChange()
  }

  const settle = (kind: AccountOperationKind, outcome: ConnectorOutcome, failure?: LocalizedText): void => {
    publish({
      operation: null,
      result: {
        id: `telegram-${++sequence}`,
        kind,
        outcome,
        ...(failure === undefined ? {} : { failure: { text: failure } }),
      },
    })
  }

  /**
   * Read the identity of the account in effect.
   *
   * @param force - read it again even when the last read is still fresh.
   * @returns the identity, or why the account could not be reached.
   */
  const readIdentity = async (force: boolean): Promise<AccountSessionStatus> => {
    const account = await catalog.active()
    if (account === null) return { me: null, error: '凭据里没有确定的 Telegram 账号' }
    if (!force && state.me !== null && Date.now() - probedAt < PROBE_TTL_MS) return { me: state.me, error: '' }
    try {
      const me = await probeAccount(bot.ctx, bot.config, account, bot.logger)
      probedAt = Date.now()
      return { me, error: '' }
    } catch (error) {
      probedAt = Date.now()
      return { me: null, error: messageOf(error) }
    }
  }

  /** Read the catalog and the account together. */
  const reload = async (): Promise<AccountState> => {
    const accounts = await catalog.list().catch(() => [] as CatalogAccount[])
    const status = await readIdentity(false).catch((error): AccountSessionStatus => ({ me: null, error: messageOf(error) }))
    const credentials = await describeApiCredentials(bot.ctx, bot.config).catch(
      (): ApiCredentialState => ({ configured: false, source: 'none', writable: false }),
    )
    publish({
      accounts,
      pinned: normalizeUserId(bot.config.account),
      me: status.me,
      error: status.error,
      // The card offers the credential page only while the pair is missing or replaceable.
      apiConfigured: credentials.configured,
      apiWritable: credentials.writable,
      apiSource: credentials.source,
    })
    return state
  }

  const refresh = (): void => {
    void reload().catch(error => {
      publish({ me: null, error: messageOf(error) })
    })
  }

  /** Read the account again and report what answered. */
  const check = async (id: string): Promise<void> => {
    publish({ operation: { id, kind: 'check', phase: 'checking', cancellable: false }, error: '' })
    try {
      const status = await readIdentity(true)
      const accounts = await catalog.list().catch(() => state.accounts)
      publish({ accounts, me: status.me, error: status.error })
      settle('check', status.me === null ? 'failed' : 'succeeded',
        status.me === null ? text(status.error || '未连接', status.error || 'Not connected') : undefined)
    } catch (error) {
      settle('check', 'failed', text(messageOf(error), messageOf(error)))
    }
  }

  /** Record one account as the chosen one. */
  const switchTo = async (account: string, id: string): Promise<void> => {
    publish({ operation: { id, kind: switchKind(account), phase: 'connecting', cancellable: false }, error: '' })
    try {
      await catalog.switchTo(account)
      const accounts = await catalog.list().catch(() => state.accounts)
      publish({ accounts })
      settle(switchKind(account), 'succeeded')
    } catch (error) {
      publish({ error: messageOf(error) })
      settle(switchKind(account), 'failed', text(messageOf(error), messageOf(error)))
    }
  }

  return {
    snapshot: () => ({
      account: state,
      ...(state.operation === null ? {} : { operation: state.operation }),
      ...(state.result === null ? {} : { result: state.result }),
    }),
    observe: listener => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    refresh,
    reload,
    accounts: () => state.accounts,
    start: kind => {
      if (state.operation !== null) throw new Error('telegram: another account operation is running')
      const id = `telegram-${++sequence}`
      if (kind === 'check') {
        void check(id)
        return id
      }
      if (kind.startsWith('switch:')) {
        void switchTo(kind.slice('switch:'.length), id)
        return id
      }
      throw new Error(`telegram: unknown page operation ${kind}`)
    },
    cancel: async () => {
      // Nothing the card starts is cancellable: a check and a switch settle on their own, and the
      // page only draws a cancel button for an operation that declares itself cancellable.
    },
  }
}

/**
 * Map the account view onto what the Plugins page shows.
 *
 * @param view - `{ account, operation?, result? }`.
 * @returns a `ConnectorAccountDisplay`.
 */
export function present(view: AccountView): ConnectorAccountDisplay {
  const { account, operation } = view
  const me = account.me
  const connected = me !== null
  const busy = operation !== undefined
  const others = (account.accounts ?? []).filter(candidate => !candidate.active)
  const apiConfigured = account.apiConfigured !== false
  const buttons: ConnectorAccountButton[] = []
  const pinned = account.pinned ?? null
  if (busy) {
    if (operation.cancellable) buttons.push({ label: text('取消', 'Cancel'), command: { kind: 'cancel' } })
  } else {
    // A row that pins an account runs it whatever `TG_ACTIVE_ACCOUNT` says, so a switch is not
    // offered at all instead of failing after the click.
    for (const candidate of pinned === null ? others : []) {
      buttons.push({
        label: text(`切换到 ${candidate.id}`, `Switch to ${candidate.id}`),
        command: { kind: 'start', operation: switchKind(candidate.id) },
        ...(connected ? {} : { variant: 'primary' }),
      })
    }
    buttons.push({ label: text('检查', 'Check'), command: { kind: 'start', operation: 'check' } })
  }
  const phase = busy
    ? (operation.kind === 'check' ? 'checking' : 'connecting')
    : connected ? 'connected' : 'disconnected'
  const who = connected ? (me.name || me.username || String(me.id)) : null
  const status = busy
    ? (operation.kind.startsWith('switch:')
      ? text(`正在记录账号 ${operation.kind.slice('switch:'.length)}`, `Recording account ${operation.kind.slice('switch:'.length)}`)
      : text('检查中', 'Checking'))
    : connected ? text(`已连接 ${who}`, `Connected as ${who}`) : text('未登录', 'Not signed in')
  const notes: ConnectorAccountNote[] = []
  if (connected && me.username !== '') notes.push({ text: text(`@${me.username}`, `@${me.username}`) })
  if (!apiConfigured) {
    notes.push({ text: text('API 凭据未配置：在本插件页的行上点「配置」填入 api_id / api_hash', 'API credentials missing: open Configure on this bundle\'s row and enter api_id / api_hash') })
  }
  if (pinned !== null) {
    notes.push({ text: text(`本行固定使用账号 ${pinned}`, `This row is pinned to account ${pinned}`) })
  }
  const active = (account.accounts ?? []).find(candidate => candidate.active)
  if (active !== undefined) {
    notes.push({ text: text(`当前账号：${active.id}`, `Account: ${active.id}`) })
  } else if ((account.accounts ?? []).length === 0) {
    notes.push({ text: text('DSH 凭据里还没有账号：在本 bundle 页的 `im-telegram` 行点「配置」扫码登录', 'No account in the DSH credential store yet: open Configure on this bundle\'s im-telegram row and scan the code') })
  }
  const failure = account.error !== '' ? { text: text(account.error, account.error) } : undefined
  return {
    phase,
    status,
    buttons,
    notes,
    ...(busy || connected ? {} : { connect: { kind: 'start', operation: 'check' } }),
    ...(failure === undefined ? {} : { failure }),
  }
}
