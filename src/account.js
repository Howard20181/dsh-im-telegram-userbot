/**
 * The Telegram account on the DSH Plugins page.
 *
 * DSH's connector convention puts an account's state and its actions on the bundle page: the
 * page shows a status line, buttons that start Host operations, and the authorization page an
 * operation is waiting for. `ctx.connectorAccounts` is that registry, and it needs no browser
 * code from us — the Plugins page renders whatever a registrant presents.
 *
 * Login is the one interactive step: Telegram needs a phone number, a code and possibly a
 * two-step password. The card therefore starts a login on the daemon and offers the local
 * authorization page it serves (`<daemon>/login?token=…`), which is the same shape as the
 * vendors whose CLI opens a QR page: the browser does the typing, DSH only follows the result.
 *
 * @module dsh-im-telegram-userbot/account
 */

/** Localized text: the page renders every shipped language. */
const text = (zh, en) => ({ zh, en })

const COPY = {
  title: text('Telegram 用户会话', 'Telegram user session'),
  hint: text('使用真人账号（MTProto 用户会话）收发消息，登录后由适配器代持。', 'Signs in as a person through an MTProto user session; the adapter holds it after login.'),
  activation: {
    title: text('连接 Telegram', 'Connect Telegram'),
    body: text('登录一个 Telegram 账号，让这个 Harness 以它的身份收发消息。', 'Sign in a Telegram account so this harness reads and sends as that account.'),
    connect: text('登录', 'Sign in'),
  },
}

/**
 * Register the account while the registry is mounted.
 *
 * @param {object} bot - the adapter; it supplies the daemon client and the account identity.
 * @returns {() => void} disposer that withdraws the account.
 */
export function registerAccount(bot) {
  const source = createSource(bot)
  const registration = {
    key: 'telegram-userbot',
    packageName: 'dsh-im-telegram-userbot',
    source,
    operations: [
      { kind: 'check', notice: text('状态已刷新', 'Status refreshed') },
      { kind: 'connect', notice: text('已连接 Telegram', 'Telegram connected') },
    ],
    copy: COPY,
    present: view => present(view),
  }
  // The registry is mounted by a UI bundle, which may activate after this adapter: wait for the
  // service rather than reading it once from the store at construction time. The registration
  // belongs to this plugin's fiber, so unloading the adapter withdraws the account.
  return bot.ctx.inject(['connectorAccounts'], scope => {
    scope.effect(() => scope.connectorAccounts.register(registration))
  })
}

/** The operation outcomes the page may start, and what they do. */
const KINDS = new Set(['check', 'connect'])

/**
 * One account source: reads the daemon, starts a login, and notifies the page on every change.
 *
 * @param {object} bot - the adapter.
 * @returns {object} a `ConnectorAccountSource` view.
 */
function createSource(bot) {
  /** @type {{ me: object|null, operation: object|null, result: object|null, error: string }} */
  let state = { me: null, operation: null, result: null, error: '' }
  const listeners = new Set()
  let sequence = 0

  const publish = next => {
    state = { ...state, ...next }
    for (const listener of listeners) listener()
  }

  const settle = (kind, outcome, failure) => {
    publish({ operation: null, result: { id: `telegram-${++sequence}`, kind, outcome, ...(failure === undefined ? {} : { failure: { text: failure } }) } })
  }

  /** Read the daemon's session status and mirror it into the card. */
  const readStatus = async () => {
    const status = await bot.transport.status()
    return { me: status.me ?? null, error: status.error ?? '' }
  }

  const refresh = () => {
    void (async () => {
      try {
        const next = await readStatus()
        publish({ ...next, ...(next.me === null ? {} : { error: '' }) })
        if (next.me !== null) bot._adopt({ me: next.me })
      } catch (error) {
        publish({ me: null, error: error?.message ?? String(error) })
      }
    })()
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

  return {
    snapshot: () => ({ account: state, ...(state.operation === null ? {} : { operation: state.operation }), ...(state.result === null ? {} : { result: state.result }) }),
    observe: listener => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    refresh,
    start: kind => {
      if (!KINDS.has(kind)) throw new Error(`telegram: unknown page operation ${kind}`)
      if (state.operation !== null) throw new Error('telegram: another account operation is running')
      const id = `telegram-${++sequence}`
      if (kind === 'check') {
        publish({ operation: { id, kind, phase: 'checking', cancellable: false } })
        void (async () => {
          try {
            const next = await readStatus()
            publish({ ...next })
            if (next.me !== null) bot._adopt({ me: next.me })
            settle('check', 'succeeded')
          } catch (error) {
            settle('check', 'failed', text(error?.message ?? String(error), error?.message ?? String(error)))
          }
        })()
        return id
      }
      const url = bot.transport.loginUrl()
      if (url === null) {
        // The in-process transport has no browser page: the session file is the authorization.
        publish({ error: '请在项目目录运行 node scripts/login.mjs 授权会话后再点「检查」' })
        settle('connect', 'failed', text('需要会话文件：node scripts/login.mjs', 'A session file is required: node scripts/login.mjs'))
        return id
      }
      publish({
        operation: {
          id, kind, phase: 'connecting', cancellable: true,
          ...(url === null ? {} : { authorizationUrl: url }),
        },
        error: '',
      })
      void followLogin(id)
      return id
    },
    cancel: async id => {
      if (state.operation?.id !== id) return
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
  const { account, operation, result } = view
  const connected = account.me !== null
  const busy = operation !== undefined
  const buttons = []
  if (busy) {
    if (operation.authorizationUrl !== undefined) {
      buttons.push({ label: text('打开登录页', 'Open sign-in page'), command: { kind: 'open' }, variant: 'primary' })
    }
    if (operation.cancellable) buttons.push({ label: text('取消', 'Cancel'), command: { kind: 'cancel' } })
  } else if (connected) {
    buttons.push({ label: text('检查', 'Check'), command: { kind: 'start', operation: 'check' } })
  } else {
    buttons.push({ label: text('登录', 'Sign in'), command: { kind: 'start', operation: 'connect' }, variant: 'primary' })
    buttons.push({ label: text('检查', 'Check'), command: { kind: 'start', operation: 'check' } })
  }
  const phase = busy
    ? (operation.kind === 'connect' ? 'connecting' : 'checking')
    : connected ? 'connected' : 'disconnected'
  const status = busy
    ? (operation.kind === 'connect' ? text('等待浏览器登录', 'Waiting for the browser sign-in') : text('检查中', 'Checking'))
    : connected
      ? text(`已连接 ${account.me.name || account.me.username || account.me.id}`, `Connected as ${account.me.name || account.me.username || account.me.id}`)
      : text('未登录', 'Not signed in')
  const notes = []
  if (connected && account.me.username) {
    notes.push({ text: text(`@${account.me.username}`, `@${account.me.username}`) })
  }
  const failure = account.error !== ''
    ? { text: text(account.error, account.error) }
    : undefined
  return {
    phase,
    status,
    buttons,
    notes,
    // The activation prompt's Connect button starts the same sign-in as the page button.
    ...(busy || connected ? {} : { connect: { kind: 'start', operation: 'connect' } }),
    ...(failure === undefined ? {} : { failure }),
    ...(result?.outcome === 'succeeded' ? {} : {}),
  }
}
