/**
 * The Telegram account on the DSH Plugins page.
 *
 * DSH's connector convention puts an account's state and its actions on the bundle page: a
 * status line, buttons that start Host operations, and the authorization page an operation is
 * waiting for. `ctx.connectorAccounts` is that registry and needs no browser code from us.
 *
 * The buttons are: `检查` (re-read the session), one `切换到 <名字>` per prepared account in
 * `state/accounts/`, and — with the daemon transport — `登录`, which opens the daemon's local
 * authorization page. Switching copies the chosen session over the active file; the transport
 * notices and reconnects, so the card is the whole account UI.
 *
 * @module dsh-im-telegram-userbot/account
 */

import { AccountCatalog } from './accounts.js'
import { LoginService } from './login-service.js'
import { LoginServer } from './login-server.js'

/** Localized text: the page renders every shipped language. */
const text = (zh, en) => ({ zh, en })

const COPY = {
  title: text('Telegram 用户会话', 'Telegram user session'),
  hint: text('使用真人账号（MTProto 用户会话）收发消息；账号列表来自项目的 state/accounts/。', 'Signs in as a person through an MTProto user session; the account list comes from the project state/accounts/.'),
  activation: {
    title: text('连接 Telegram', 'Connect Telegram'),
    body: text('登录一个 Telegram 账号，让这个 Harness 以它的身份收发消息。', 'Sign in a Telegram account so this harness reads and sends as that account.'),
    connect: text('登录', 'Sign in'),
  },
}

/** Operation ids that are not one account switch. */
const FIXED_KINDS = new Set(['check', 'connect', 'login'])

/** The operation kind for switching to one account. */
const switchKind = name => `switch:${name}`

/**
 * Register the account while the registry is mounted.
 *
 * @param {object} bot - the adapter; it supplies the transport and the account identity.
 * @returns {void}
 */
export function registerAccount(bot) {
  const catalog = new AccountCatalog(bot.config, bot.logger)
  let remount = () => {}
  const source = createSource(bot, catalog, () => remount())
  // The registry is mounted by a UI bundle, which may activate after this adapter: wait for the
  // service rather than reading it once from the store at construction time.
  bot.ctx.inject(['connectorAccounts'], scope => {
    let dispose = null
    let mounted = null
    /** (Re)register with the operations the current catalog offers. */
    const mount = () => {
      dispose?.()
      const operations = [{ kind: 'check', notice: text('状态已刷新', 'Status refreshed') }]
      if (source.canSignInNewAccount()) operations.push({ kind: 'login', notice: text('新账号已登录', 'New account signed in') })
      if (source.canLogin()) operations.push({ kind: 'connect', notice: text('已连接 Telegram', 'Telegram connected') })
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
    }
    remount = mount
    scope.effect(() => {
      const stopWatching = catalog.watch(() => {
        void source.reload().then(mount).catch(error => {
          bot.logger.warn(`[telegram] 账号列表刷新失败：${error?.message ?? error}`)
        })
      })
      mounted = source.reload().then(mount)
      return () => {
        remount = () => {}
        stopWatching()
        dispose?.()
        dispose = null
      }
    }, 'telegram: Plugins page account')
    void mounted.catch(error => {
      bot.logger.warn(`[telegram] 账号卡片注册失败：${error?.message ?? error}`)
    })
  })
}

/**
 * One account source: reads the transport, switches accounts, and notifies the page on change.
 *
 * @param {object} bot - the adapter.
 * @param {AccountCatalog} catalog - the prepared accounts.
 * @param {() => void} onCatalogChange - called when the catalog gained an account.
 * @returns {object} a `ConnectorAccountSource` plus the catalog reads the registration needs.
 */
function createSource(bot, catalog, onCatalogChange) {
  /** @type {{ me: object|null, operation: object|null, result: object|null, error: string, accounts: object[], canLogin: boolean }} */
  let state = { me: null, operation: null, result: null, error: '', accounts: [], canLogin: false }
  const listeners = new Set()
  let sequence = 0
  /** Started on the first `login` operation; it lives with the plugin, not the process. */
  let loginServer = null
  let loginService = null

  const publish = next => {
    state = { ...state, ...next }
    for (const listener of listeners) listener()
  }

  const settle = (kind, outcome, failure) => {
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

  /** Read the transport's session status without touching the cart. */
  const readStatus = async () => {
    const status = await bot.transport.status()
    return { me: status.me ?? null, error: status.error ?? '' }
  }

  /** Read the catalog and the session together. */
  const reload = async () => {
    const accounts = await catalog.list().catch(() => [])
    let status = { me: null, error: '' }
    try {
      status = await readStatus()
    } catch (error) {
      status = { me: null, error: error?.message ?? String(error) }
    }
    publish({
      accounts,
      canLogin: bot.transport.loginUrl() !== null,
      me: status.me,
      error: status.error,
    })
    if (status.me !== null) bot._adopt({ me: status.me })
    return state
  }

  const refresh = () => {
    void reload().catch(error => {
      publish({ me: null, error: error?.message ?? String(error) })
    })
  }

  /** Switch to one prepared account and wait for the transport to reconnect with it. */
  const switchTo = async (name, id) => {
    publish({ operation: { id, kind: switchKind(name), phase: 'connecting', cancellable: false }, error: '' })
    try {
      await catalog.switchTo(name)
    } catch (error) {
      publish({ error: error?.message ?? String(error) })
      settle(switchKind(name), 'failed', text(error?.message ?? String(error), error?.message ?? String(error)))
      return
    }
    // The transport reconnects on the file change; the card follows the identity it reports.
    for (let attempt = 0; attempt < 30; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 500))
      const next = await reload().catch(() => null)
      if (next?.me !== null && next?.me !== undefined) break
    }
    settle(switchKind(name), 'succeeded')
  }

  /** Follow a login started on the daemon until the browser page settles it. */
  const followLogin = async id => {
    for (;;) {
      await new Promise(resolve => setTimeout(resolve, 2000))
      if (state.operation?.id !== id) return
      let answer
      try {
        answer = await bot.transport.loginState()
      } catch (error) {
        publish({ error: error?.message ?? String(error) })
        continue
      }
      if (answer.state === 'authorized') {
        const next = await readStatus().catch(() => ({ me: null, error: '读取会话状态失败' }))
        publish({ me: next.me, error: '' })
        if (next.me !== null) bot._adopt({ me: next.me })
        settle('connect', 'succeeded')
        return
      }
      if (answer.state === 'failed') {
        publish({ error: answer.error || '登录失败' })
        settle('connect', 'failed', text(answer.error || '登录失败', answer.error || 'Login failed'))
        return
      }
      if (answer.error) publish({ error: answer.error })
    }
  }

  /** Sign a *new* account in through the loopback page, then add it to the catalog. */
  const signInNewAccount = async id => {
    loginService ??= new LoginService(bot.config, bot.logger)
    loginServer ??= new LoginServer(loginService, bot.logger)
    const url = await loginServer.start()
    publish({ operation: { id, kind: 'login', phase: 'connecting', cancellable: true, authorizationUrl: url }, error: '' })
    // The page opens on a QR code, so signing in needs no typing unless the account uses 2FA.
    void loginService.startQr().catch(error => {
      publish({ error: error?.message ?? String(error) })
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
        await loginServer.stop()
        publish({ error: answer.error })
        settle('login', 'failed', text(answer.error || '登录失败', answer.error || 'Login failed'))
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
    canLogin: () => state.canLogin,
    canSignInNewAccount: () => typeof bot.transport.supportsNewAccountLogin === 'boolean' && bot.transport.supportsNewAccountLogin,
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
            settle('check', 'failed', text(error?.message ?? String(error), error?.message ?? String(error)))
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
          publish({ error: error?.message ?? String(error) })
          settle('login', 'failed', text(error?.message ?? String(error), error?.message ?? String(error)))
        })
        return id
      }
      const url = bot.transport.loginUrl()
      if (url === null) {
        // The in-process transport has no browser page: the session file is the authorization.
        publish({ error: '在项目的 state/accounts/ 放好会话文件，然后用「切换到 …」；新增账号用 node scripts/login.mjs' })
        settle('connect', 'failed', text('需要会话文件：node scripts/login.mjs', 'A session file is required: node scripts/login.mjs'))
        return id
      }
      publish({ operation: { id, kind, phase: 'connecting', cancellable: true, authorizationUrl: url }, error: '' })
      void followLogin(id)
      return id
    },
    cancel: async id => {
      if (state.operation?.id !== id) return
      const kind = state.operation.kind
      if (kind === 'login') {
        await loginService?.reset().catch(() => {})
        await loginServer?.stop().catch(() => {})
        settle('login', 'cancelled')
        return
      }
      await bot.transport.cancelLogin().catch(() => {})
      settle('connect', 'cancelled')
    },
  }
}

/**
 * Map the account view onto what the Plugins page shows.
 *
 * @param {object} view - `{ account, operation?, result? }`.
 * @returns {object} a `ConnectorAccountDisplay`.
 */
export function present(view) {
  const { account, operation } = view
  const connected = account.me !== null
  const busy = operation !== undefined
  const others = (account.accounts ?? []).filter(candidate => !candidate.active)
  const buttons = []
  if (busy) {
    if (operation.authorizationUrl !== undefined) {
      buttons.push({
        label: operation.kind === 'login'
          ? text('打开登录新账号页', 'Open new-account page')
          : text('打开登录页', 'Open sign-in page'),
        command: { kind: 'open' },
        variant: 'primary',
      })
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
    if (!connected && account.canLogin) {
      buttons.push({ label: text('登录', 'Sign in'), command: { kind: 'start', operation: 'connect' }, variant: 'primary' })
    }
    buttons.push({ label: text('检查', 'Check'), command: { kind: 'start', operation: 'check' } })
  }
  const phase = busy
    ? (operation.kind === 'check' ? 'checking' : 'connecting')
    : connected ? 'connected' : 'disconnected'
  const who = connected ? (account.me.name || account.me.username || account.me.id) : null
  const status = busy
    ? (operation.kind.startsWith('switch:')
      ? text(`正在切换到 ${operation.kind.slice('switch:'.length)}`, `Switching to ${operation.kind.slice('switch:'.length)}`)
      : operation.kind === 'login'
        ? text('等待在浏览器里登录新账号', 'Waiting for the new account in the browser')
        : operation.kind === 'connect' ? text('等待浏览器登录', 'Waiting for the browser sign-in') : text('检查中', 'Checking'))
    : connected ? text(`已连接 ${who}`, `Connected as ${who}`) : text('未登录', 'Not signed in')
  const notes = []
  if (connected && account.me.username) notes.push({ text: text(`@${account.me.username}`, `@${account.me.username}`) })
  const active = (account.accounts ?? []).find(candidate => candidate.active)
  if (active !== undefined) {
    notes.push({ text: text(`会话文件：${active.name}`, `Session: ${active.name}`) })
  } else if ((account.accounts ?? []).length === 0) {
    notes.push({ text: text('state/accounts/ 里还没有准备好的账号：node scripts/login.mjs --to state/accounts/<名字>.txt', 'No prepared account yet: node scripts/login.mjs --to state/accounts/<name>.txt') })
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
