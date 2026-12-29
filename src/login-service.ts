/**
 * Sign a Telegram account in by scanning a QR code on the Plugins page.
 *
 * The login runs inside DSH over the official adapter's MTProto client, so the result is the two
 * things that account needs afterwards: the grant the official adapter authorizes with, and the
 * session string this package's own client reads. One scan produces both — they are two
 * renderings of the same authorization, not two logins.
 *
 * Nothing here touches the running account: an attempt owns its own client, and it writes only
 * when Telegram confirms the login.
 *
 * @module dsh-im-telegram-userbot/login-service
 */

import { BaseTelegramClient, TelegramClient } from '@mtcute/core/client.js'
import type { MemoryTelegramStore, TelegramStorage } from '@deepseek-ai/cordis-plugin-im-adapter-telegram'

import { resolveApiCredentials, type CredentialConfig, type ServiceContext } from './credentials.ts'
import { GRANT_PREFIX, PENDING_ACCOUNT, STORAGE_LIMITS, telegramStore, userAccountId, type TelegramGrant } from './grant.ts'
import type { LeveledLogger } from './log.ts'
import { loadOfficialAdapter } from './runtime-official.ts'

/** How long a sign-in waits for the two-step password the page submits before it gives up. */
const PASSWORD_TIMEOUT_MS = 10 * 60_000

/** Phase of one attempt, as the page renders it. */
export type LoginState =
  | 'idle'
  | 'starting'
  | 'qr'
  | 'password_required'
  | 'verifying'
  | 'authorized'
  | 'failed'

/** One QR login token, as the page renders it. */
export interface LoginQrToken {
  /** `tg://login?token=…` URL the page draws as a QR code. */
  url: string
  /** Unix milliseconds the token expires at. */
  expires: number
}

/** What the page renders. */
export interface LoginStatus {
  /** Phase of the attempt. */
  state: LoginState
  /** Reason the last attempt failed. */
  error: string
  /** Two-step password hint Telegram sent. */
  hint: string
  /** The authorized account, once Telegram confirms it. */
  me: { id: number; username: string; name: string } | null
  /** Where the credentials were saved. */
  savedTo: string
  /** The live QR token, or null outside a QR round. */
  qr: LoginQrToken | null
}

/** What one attempt reads from the row configuration. */
export interface LoginConfig extends CredentialConfig {}

/** One login attempt, from the first QR token to the stored credentials. */
export class LoginService {
  /** Resolved row configuration; only the application credentials are used. */
  readonly config: LoginConfig

  /** Logger with `info` / `warn`. */
  readonly logger: LeveledLogger

  /** Plugin context, which provides the credential service. */
  readonly ctx: ServiceContext | undefined

  /** Phase of the current attempt. */
  state: LoginState

  /** Reason the last attempt failed, for the page. */
  error: string

  /** Two-step password hint Telegram sent. */
  hint: string

  /** Account the attempt authorized. */
  me: { id: number; username: string; name: string } | null

  /** Which credentials the attempt wrote. */
  savedTo: string

  /** The current QR login token, or null. */
  qr: LoginQrToken | null

  /** Client owned by this attempt. */
  client: TelegramClient | null

  /** The attempt's background work, or null once it settles. */
  pending: Promise<void> | null

  /** Resolves the two-step password the page collected; null outside a password prompt. */
  passwordWaiter: ((password: string) => void) | null

  /** Set while the page cancels: a torn-down client must not report a failure. */
  cancelling: boolean

  /**
   * @param config - row configuration, for the application credentials.
   * @param logger - logger with `info` / `warn`.
   * @param ctx - plugin context, which provides the credential service.
   */
  constructor(config: LoginConfig, logger: LeveledLogger, ctx: ServiceContext | undefined = undefined) {
    this.config = config
    this.logger = logger
    this.ctx = ctx
    this.state = 'idle'
    this.error = ''
    this.hint = ''
    this.me = null
    this.savedTo = ''
    this.qr = null
    this.client = null
    this.pending = null
    this.passwordWaiter = null
    this.cancelling = false
  }

  /**
   * What the page renders.
   *
   * @returns the current phase and whatever the page shows beside it.
   */
  status(): LoginStatus {
    return {
      state: this.state,
      error: this.error,
      hint: this.hint,
      me: this.me,
      savedTo: this.savedTo,
      qr: this.qr,
    }
  }

  /**
   * Stop the attempt and forget its client.
   *
   * @returns resolves once the client is closed.
   */
  async reset(): Promise<void> {
    this.cancelling = true
    const client = this.client
    this.client = null
    this.state = 'idle'
    this.error = ''
    this.hint = ''
    this.me = null
    this.savedTo = ''
    this.qr = null
    // A cancelled login must not leave the client waiting on a password nobody will type.
    this.passwordWaiter?.('')
    this.passwordWaiter = null
    if (client !== null) await client.destroy().catch(() => {})
    this.cancelling = false
  }

  /**
   * Start a QR login: Telegram rotates a token, the page draws it, and scanning with any signed-in
   * device authorizes this client.
   *
   * @returns the status once the first token is available.
   * @throws when the official store is unavailable or the application credentials are missing.
   */
  async startQr(): Promise<LoginStatus> {
    if (telegramStore(this.ctx) === undefined) throw new Error('官方 telegram-store 服务未就绪，无法保存登录')
    const { apiId, apiHash } = await this.#applicationCredentials()
    await this.reset()
    this.state = 'starting'

    // A login attempt's grant and tables are scratch state until Telegram confirms the account.
    // The official store persists the grant only after that, under the account's own key.
    const adapter = await loadOfficialAdapter()
    const store = new adapter.MemoryTelegramStore()
    const storage = new adapter.TelegramStorage(store, PENDING_ACCOUNT, STORAGE_LIMITS)
    await storage.load()

    const client = new TelegramClient({
      client: new BaseTelegramClient({
        apiId,
        apiHash,
        storage,
        crypto: new adapter.NodeCrypto(),
        transport: adapter.tcpTransport,
        platform: adapter.createNodePlatform(this.logger),
        testMode: false,
        updates: { catchUp: false },
      }),
      updates: { messageGroupingInterval: 500 },
    })
    this.client = client

    this.pending = (async () => {
      try {
        await client.start({
          qrCodeHandler: (url, expires) => {
            this.qr = { url, expires: expires.getTime() }
            if (this.state !== 'password_required' && this.state !== 'verifying') this.state = 'qr'
          },
          password: async () => {
            this.state = 'password_required'
            const password = await this.#awaitPassword()
            if (password === '') throw new Error('已取消')
            this.state = 'verifying'
            return password
          },
        })
        const me = await client.getMe()
        const userId = Number(me.id)
        if (!Number.isSafeInteger(userId) || userId <= 0) throw new Error('登录成功但账号 id 不可用')
        const account = userAccountId(userId)
        await this.#settleGrant(storage, store, userId)
        this.me = {
          id: userId,
          username: typeof me.username === 'string' ? me.username : '',
          name: [me.firstName, me.lastName].filter(Boolean).join(' '),
        }
        this.qr = null
        this.state = 'authorized'
        this.savedTo = `凭据记录 ${GRANT_PREFIX}${userId}`
        this.logger.info(`[telegram] 新账号已登录（扫码）：${userId} → ${account}`)
      } catch (error) {
        this.qr = null
        this.passwordWaiter = null
        if (this.cancelling) {
          this.state = 'idle'
        } else {
          this.state = 'failed'
          this.error = error instanceof Error ? error.message : String(error)
          this.logger.warn(`[telegram] 扫码登录失败：${this.error}`)
        }
      } finally {
        this.pending = null
      }
    })()

    // Wait for the first token so the page has a code to draw immediately.
    for (let attempt = 0; attempt < 50 && this.qr === null && this.state === 'starting'; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    if (this.state === 'starting') this.state = 'qr'
    return this.status()
  }

  /**
   * Deliver the two-step password the page collected.
   *
   * @param password - the account's password; an empty string abandons the attempt.
   * @returns the status after the answer.
   */
  async submitPassword(password: string): Promise<LoginStatus> {
    const value = String(password ?? '')
    if (this.passwordWaiter === null) throw new Error('现在不需要两步验证密码')
    this.passwordWaiter(value)
    this.passwordWaiter = null
    this.state = value === '' ? 'idle' : 'verifying'
    return this.status()
  }

  /**
   * Resolve the application credentials for this attempt.
   *
   * @returns the pair the MTProto client authorizes as.
   * @throws when the pair is missing or malformed.
   */
  async #applicationCredentials(): Promise<{ apiId: number; apiHash: string }> {
    const api = await resolveApiCredentials(this.ctx, this.config)
    if (api.apiId === undefined || api.apiHash === undefined) {
      throw new Error('缺少 api_id / api_hash：先在插件页本插件的行上配置')
    }
    return { apiId: api.apiId, apiHash: api.apiHash }
  }

  /**
   * Move the grant from the pending key to the account's own key and return it.
   *
   * The account id only exists after the login, so the storage was seeded with a placeholder and
   * the record moves once `getMe` answers. State tables stay behind: the adapter rebuilds them.
   *
   * @param storage - the attempt's storage, which holds the grant under the pending key.
   * @param pending - the attempt's process-local store.
   * @param userId - Telegram's numeric id of the account that just signed in.
   * @returns the grant, now stored under `account`.
   * @throws when the official store is unavailable or the login wrote no grant.
   */
  async #settleGrant(storage: TelegramStorage, pending: MemoryTelegramStore, userId: number): Promise<TelegramGrant> {
    await storage.flush()
    const store = telegramStore(this.ctx)
    if (store === undefined) throw new Error('官方 telegram-store 服务未就绪，无法保存登录')
    const grant = await pending.readGrant(PENDING_ACCOUNT)
    if (grant === undefined) throw new Error('登录没有产生授权记录')
    await store.writeGrant(userAccountId(userId), grant)
    return grant
  }

  /**
   * Wait for the page to submit a two-step password.
   *
   * @returns the password, or an empty string when the attempt was cancelled.
   */
  #awaitPassword(): Promise<string> {
    return new Promise<string>(resolve => {
      this.passwordWaiter = resolve
      setTimeout(() => {
        if (this.passwordWaiter !== null) {
          this.passwordWaiter = null
          resolve('')
        }
      }, PASSWORD_TIMEOUT_MS)
    })
  }
}
