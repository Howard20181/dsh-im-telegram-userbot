/**
 * The Telegram account on the DSH Plugins page.
 *
 * DSH's connector convention puts an account's state and its actions on the bundle page: a
 * status line, buttons that start Host operations, and the authorization page an operation is
 * waiting for. `ctx.connectorAccounts` is that registry and needs no browser code from us.
 *
 * The buttons are: `检查` (re-read the session), `登录新账号` (opens a loopback page that signs
 * a new account in), and one `切换到 <名字>` per account stored in the DSH credential store.
 * Switching writes `TG_ACTIVE_ACCOUNT`; the transport notices and reconnects, so the card is the
 * whole account UI.
 *
 * @module dsh-im-telegram-userbot/account
 */

import type { Context } from '@deepseek-ai/cordis'

import { AccountCatalog, type CatalogAccount, type CatalogContext } from './accounts.ts'
import type { Config } from './config.ts'
import { describeApiCredentials, type CredentialSource } from './credentials.ts'
import { LoginService } from './login-service.ts'
import { LoginServer } from './login-server.ts'
import type { LeveledLogger } from './log.ts'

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

/** The plugin context the card uses: service lookup, the credentials event, and the registry injection. */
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

/** The authorized Telegram account, as every transport reports it. */
export interface AccountMe {
  /** Numeric account id; absent while the platform reported none. */
  readonly id?: number
  /** The account's username, empty when it has none. */
  readonly username: string
  /** Display name, assembled from the first and last name. */
  readonly name: string
}

/** What a transport reports about the current session. */
export interface AccountSessionStatus {
  /** The authorized account, or null while the session is not authorized. */
  readonly me: AccountMe | null
  /** Why there is no session; empty when the transport reports none. */
  readonly error: string
}

/** The transport members the card reads. */
export interface AccountTransport {
  /** Whether this transport signs a new account in from a loopback page it owns. */
  readonly supportsNewAccountLogin?: boolean
  /** @returns the current session status. */
  status(): AccountSessionStatus | Promise<AccountSessionStatus>
}

/** The operation kinds the card starts: the fixed operations plus one switch per account. */
export type AccountOperationKind = 'check' | 'login' | `switch:${string}`

/** The steps a card operation reports. */
export type AccountOperationPhase = 'checking' | 'connecting'

/** The operation in progress on the card. */
export type AccountOperation = ConnectorOperation<AccountOperationKind, AccountOperationPhase>

/** The most recent finished operation, with the text the card shows for a failure. */
export type AccountOperationResult = ConnectorOperationResult<AccountOperationKind, ConnectorAccountFailure>

/** Everything the card renders the account from. */
export interface AccountState {
  /** The authorized account, or null while no session is authorized. */
  me: AccountMe | null
  /** The operation in progress. */
  operation: AccountOperation | null
  /** The most recent finished operation. */
  result: AccountOperationResult | null
  /** Why the account is not connected; empty when nothing failed. */
  error: string
  /** Every prepared account, with the one in effect marked. */
  accounts: CatalogAccount[]
  /** Whether a new account can be signed in; `reload()` publishes it. */
  canSignInNewAccount?: boolean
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
  /** @returns the state after re-reading the catalog and the session. */
  reload(): Promise<AccountState>
  /** @returns every prepared account, with the one in effect marked. */
  accounts(): CatalogAccount[]
  /** @returns whether a new account can be signed in from the loopback page. */
  canSignInNewAccount(): boolean
}

/** The credential state `describeApiCredentials` reports. */
export type ApiCredentialState = Awaited<ReturnType<typeof describeApiCredentials>>

/** The adapter `registerAccount` takes: its context, row configuration, logger, and transport. */
export interface AccountHost {
  /** Plugin context, which provides the credential service and takes the registry injection. */
  readonly ctx: AccountContext
  /** Resolved row configuration. */
  readonly config: AccountConfig
  /** Logger with `info` / `warn`; the file logger by default. */
  readonly logger: LeveledLogger
  /** The MTProto transport the card reads and switches accounts through. */
  readonly transport: AccountTransport
  /**
   * Take over the identity the transport reported.
   *
   * @param patch - the account identity.
   */
  _adopt(patch: { me: AccountMe }): void
}

/** Localized text: the page renders every shipped language. */
const text = (zh: string, en: string): LocalizedText => ({ zh, en })

const COPY: ConnectorAccountCopy = {
  title: text('Telegram 用户会话', 'Telegram user session'),
  hint: text('使用真人账号（MTProto 用户会话）收发消息；账号存在 DSH 凭据里。', 'Signs in as a person through an MTProto user session; accounts live in the DSH credential store.'),
  activation: {
    title: text('连接 Telegram', 'Connect Telegram'),
    body: text('登录一个 Telegram 账号，让这个 Harness 以它的身份收发消息。', 'Sign in a Telegram account so this harness reads and sends as that account.'),
    connect: text('登录', 'Sign in'),
  },
}

/** Operation ids that are not one account switch. */
const FIXED_KINDS = new Set(['check', 'login'])

/** The operation kind for switching to one account. */
const switchKind = (name: string): AccountOperationKind => `switch:${name}`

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
 * @param bot - the adapter; it supplies the transport and the account identity.
 */
export function registerAccount(bot: AccountHost): void {
  const catalog = new AccountCatalog(bot.ctx, bot.config, bot.logger)
  let remount = () => {}
  const source = createSource(bot, catalog, () => remount())
  // The registry is mounted by a UI bundle, which may activate after this adapter: wait for the
  // service rather than reading it once from the store at construction time.
  bot.ctx.inject(['connectorAccounts'], injected => {
    // `connectorAccounts` is contributed by the UI bundle, which this package does not depend on.
    const scope = injected as ConnectorAccountsScope
    let dispose: (() => void) | null = null
    /** (Re)register with the operations the current catalog offers. */
    const mount = () => {
      dispose?.()
      const operations: ConnectorAccountOperation<AccountOperationKind>[] = [{ kind: 'check', notice: text('状态已刷新', 'Status refreshed') }]
      if (source.canSignInNewAccount()) operations.push({ kind: 'login', notice: text('新账号已登录', 'New account signed in') })
      for (const account of source.accounts()) {
        if (!account.active) operations.push({ kind: switchKind(account.name), notice: text(`已切换到 ${account.name}`, `Switched to ${account.name}`) })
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
          bot.logger.warn(`[telegram] 账号列表刷新失败：${messageOf(error)}`)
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
 * One account source: reads the transport, switches accounts, and notifies the page on change.
 *
 * @param bot - the adapter.
 * @param catalog - the prepared accounts.
 * @param onCatalogChange - called when the catalog gained an account.
 * @returns a `ConnectorAccountSource` plus the catalog reads the registration needs.
 */
function createSource(bot: AccountHost, catalog: AccountCatalog, onCatalogChange: () => void): AccountSource {
  /** The published state; `publish` replaces it, so every reader sees one value. */
  let state: AccountState = { me: null, operation: null, result: null, error: '', accounts: [] }
  const listeners = new Set<() => void>()
  let sequence = 0
  /** Started on the first `login` operation; it lives with the plugin, not the process. */
  let loginServer: LoginServer | null = null
  let loginService: LoginService | null = null

  const publish = (next: Partial<AccountState>): void => {
    state = { ...state, ...next }
    for (const listener of listeners) listener()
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

  /** Whether a new account can be signed in from the loopback page. */
  const supportsNewAccountLogin = (): boolean => bot.transport.supportsNewAccountLogin === true

  /** Read the transport's session status without touching the cart. */
  const readStatus = async (): Promise<AccountSessionStatus> => {
    const status = await bot.transport.status()
    return { me: status.me ?? null, error: status.error ?? '' }
  }

  /** Read the catalog and the session together. */
  const reload = async (): Promise<AccountState> => {
    const accounts = await catalog.list().catch(() => [])
    let status: AccountSessionStatus = { me: null, error: '' }
    try {
      status = await readStatus()
    } catch (error) {
      status = { me: null, error: messageOf(error) }
    }
    const credentials = await describeApiCredentials(bot.ctx, bot.config).catch((): ApiCredentialState => ({ configured: false, source: 'none', writable: false }))
    publish({
      accounts,
      // Present() decides the `登录新账号` button from the view, so the flag travels with it.
      canSignInNewAccount: supportsNewAccountLogin(),
      me: status.me,
      error: status.error,
      // The card offers the credential page only while the pair is missing or replaceable.
      apiConfigured: credentials.configured,
      apiWritable: credentials.writable,
      apiSource: credentials.source,
    })
    if (status.me !== null) bot._adopt({ me: status.me })
    return state
  }

  const refresh = (): void => {
    void reload().catch(error => {
      publish({ me: null, error: messageOf(error) })
    })
  }

  /** Switch to one prepared account and wait for the transport to reconnect with it. */
  const switchTo = async (name: string, id: string): Promise<void> => {
    publish({ operation: { id, kind: switchKind(name), phase: 'connecting', cancellable: false }, error: '' })
    try {
      await catalog.switchTo(name)
    } catch (error) {
      publish({ error: messageOf(error) })
      settle(switchKind(name), 'failed', text(messageOf(error), messageOf(error)))
      return
    }
    // The transport reconnects when the active account changes; the card follows the identity it reports.
    for (let attempt = 0; attempt < 30; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 500))
      const next = await reload().catch(() => null)
      if (next?.me !== null && next?.me !== undefined) break
    }
    settle(switchKind(name), 'succeeded')
  }

  /** Sign a *new* account in through the loopback page, then add it to the catalog. */
  const signInNewAccount = async (id: string): Promise<void> => {
    loginService ??= new LoginService(bot.config, bot.logger, bot.ctx)
    loginServer ??= new LoginServer(loginService, bot.logger)
    const url = await loginServer.start()
    publish({ operation: { id, kind: 'login', phase: 'connecting', cancellable: true, authorizationUrl: url ?? undefined }, error: '' })
    // The page opens on a QR code, so signing in needs no typing unless the account uses 2FA.
    void loginService.startQr().catch(error => {
      publish({ error: messageOf(error) })
    })
    for (;;) {
      await new Promise(resolve => setTimeout(resolve, 1500))
      if (state.operation?.id !== id) return
      const answer = loginService.status()
      if (answer.state === 'authorized') {
        await loginServer.stop()
        // The new session is a catalog entry now: the card gains its switch button.
        await reload().catch(() => null)
        onCatalogChange()
        publish({ error: '' })
        settle('login', 'succeeded')
        return
      }
      if (answer.state === 'failed') {
        // Keep the page reachable for a minute: closing it at once turns the browser's next
        // poll into a bare "Failed to fetch" instead of the actual reason.
        publish({ error: answer.error })
        settle('login', 'failed', text(answer.error || '登录失败', answer.error || 'Login failed'))
        const doomed = loginServer
        setTimeout(() => {
          if (loginServer === doomed && state.operation === null) void loginServer.stop()
        }, 60_000)
        return
      }
      if (answer.error) publish({ error: answer.error })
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
    canSignInNewAccount: supportsNewAccountLogin,
    start: kind => {
      if (state.operation !== null) throw new Error('telegram: another account operation is running')
      if (!FIXED_KINDS.has(kind) && !kind.startsWith('switch:')) {
        throw new Error(`telegram: unknown page operation ${kind}`)
      }
      const id = `telegram-${++sequence}`
      if (kind === 'check') {
        publish({ operation: { id, kind, phase: 'checking', cancellable: false } })
        void (async () => {
          try {
            const next = await reload()
            settle('check', next.me === null ? 'failed' : 'succeeded',
              next.me === null ? text(next.error || '未连接', next.error || 'Not connected') : undefined)
          } catch (error) {
            settle('check', 'failed', text(messageOf(error), messageOf(error)))
          }
        })()
        return id
      }
      if (kind.startsWith('switch:')) {
        void switchTo(kind.slice('switch:'.length), id)
        return id
      }
      if (kind === 'login') {
        void signInNewAccount(id).catch(error => {
          publish({ error: messageOf(error) })
          settle('login', 'failed', text(messageOf(error), messageOf(error)))
        })
        return id
      }
      throw new Error(`telegram: unknown page operation ${kind}`)
    },
    cancel: async id => {
      if (state.operation?.id !== id) return
      await loginService?.reset().catch(() => {})
      await loginServer?.stop().catch(() => {})
      settle('login', 'cancelled')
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
  if (busy) {
    if (operation.authorizationUrl !== undefined) {
      buttons.push({ label: text('打开登录新账号页', 'Open new-account page'), command: { kind: 'open' }, variant: 'primary' })
    }
    if (operation.cancellable) buttons.push({ label: text('取消', 'Cancel'), command: { kind: 'cancel' } })
  } else {
    if (account.canSignInNewAccount) {
      buttons.push({
        label: text('登录新账号', 'Sign in another account'),
        command: { kind: 'start', operation: 'login' },
        variant: others.length === 0 && !connected ? 'primary' : undefined,
      })
    }
    for (const candidate of others) {
      buttons.push({
        label: text(`切换到 ${candidate.name}`, `Switch to ${candidate.name}`),
        command: { kind: 'start', operation: switchKind(candidate.name) },
        ...(connected || account.canSignInNewAccount ? {} : { variant: 'primary' }),
      })
    }
    buttons.push({ label: text('检查', 'Check'), command: { kind: 'start', operation: 'check' } })
  }
  const phase = busy
    ? (operation.kind === 'check' ? 'checking' : 'connecting')
    : connected ? 'connected' : 'disconnected'
  const who = connected ? (me.name || me.username || me.id) : null
  const status = busy
    ? (operation.kind.startsWith('switch:')
      ? text(`正在切换到 ${operation.kind.slice('switch:'.length)}`, `Switching to ${operation.kind.slice('switch:'.length)}`)
      : operation.kind === 'login'
        ? text('等待在浏览器里登录新账号', 'Waiting for the new account in the browser')
        : text('检查中', 'Checking'))
    : connected ? text(`已连接 ${who}`, `Connected as ${who}`) : text('未登录', 'Not signed in')
  const notes: ConnectorAccountNote[] = []
  if (connected && me.username) notes.push({ text: text(`@${me.username}`, `@${me.username}`) })
  if (!apiConfigured) {
    notes.push({ text: text('API 凭据未配置：在本插件页的行上点「配置」填入 api_id / api_hash', 'API credentials missing: open Configure on this bundle\'s row and enter api_id / api_hash') })
  }
  const active = (account.accounts ?? []).find(candidate => candidate.active)
  if (active !== undefined) {
    notes.push({ text: text(`当前账号：${active.name}`, `Account: ${active.name}`) })
  } else if ((account.accounts ?? []).length === 0) {
    notes.push({ text: text('DSH 凭据里还没有账号：点「登录新账号」扫码登录，会话会存进凭据存储', 'No account in the DSH credential store yet: use Sign in another account') })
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
