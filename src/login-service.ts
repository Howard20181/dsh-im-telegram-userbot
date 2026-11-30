/**
 * Sign a *new* Telegram account in from the Plugins page, while another account is running.
 *
 * The card has no text input, so the page DSH opens does the typing: a loopback HTTP server in
 * this process serves the form and relays phone / code / two-step password into gramjs' login
 * callbacks. Nothing here touches the running account: the login uses its own client and only
 * writes `state/accounts/<name>.txt` when Telegram confirms it.
 *
 * @module dsh-im-telegram-userbot/login-service
 */

import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { TelegramClient, Api } from 'telegram'
import { computeCheck } from 'telegram/Password.js'
import { StringSession } from 'telegram/sessions/index.js'

import { isCredentialService, type ServiceContext } from './credentials.ts'
import type { LeveledLogger } from './log.ts'
import { SessionStore } from './sessions.ts'

/** How long one QR round waits before asking for the next token. */
const QR_POLL_MS = 5000
/** Wrong two-step passwords allowed before the attempt is abandoned. */
const MAX_PASSWORD_ATTEMPTS = 5

/** Phase of one attempt, as the page renders it. */
type LoginState =
  | 'idle'
  | 'starting'
  | 'code_sent'
  | 'qr'
  | 'verifying'
  | 'password_required'
  | 'authorized'
  | 'failed'

/** Which login callback a waiter answers. */
type WaiterKind = 'code' | 'password'

/** Row configuration fields one attempt reads. */
interface LoginConfig {
  /** Telegram `api_id`. */
  apiId: number
  /** Telegram `api_hash`. */
  apiHash: string
  /** Directory holding `state/`; the file fallback writes `state/accounts/<name>.txt` under it. */
  projectDir: string
}

/** The fields of the signed-in account the page renders. */
interface LoginAccount {
  /** Numeric account id. */
  id: Api.User['id']
  /** Telegram username, absent when the account has none. */
  username?: string
  /** First name, absent when the account has none. */
  firstName?: string
  /** Last name, absent when the account has none. */
  lastName?: string
}

/** One QR login token, as the page renders it. */
interface LoginQrToken {
  /** `tg://login?token=…` URL the page draws as a QR code. */
  url: string
  /** Unix milliseconds the token expires at. */
  expires: number
}

/** What the page renders. */
interface LoginStatus {
  /** Phase of the attempt. */
  state: LoginState
  /** Country code plus last two digits, or `''` before a number is known. */
  phoneMasked: string
  /** Reason the last attempt failed. */
  error: string
  /** Two-step password hint Telegram sent. */
  hint: string
  /** The authorized account, once Telegram confirms it. */
  me: { id: number; username: string; name: string } | null
  /** Where the session was saved. */
  savedTo: string
  /** The live QR token, or null outside a QR round. */
  qr: LoginQrToken | null
  /** Which two-step password try the page is on. */
  attempts: number
  /** Wrong passwords allowed before the attempt is abandoned. */
  maxAttempts: number
}

/** One login attempt, from the phone number to the saved session file. */
export class LoginService {
  /** Resolved adapter configuration. */
  readonly config: LoginConfig

  /** Logger with `info` / `warn`. */
  readonly logger: LeveledLogger

  /** Plugin context, or null when the attempt runs outside the harness. */
  readonly ctx: ServiceContext | null

  /** Phase of the current attempt. */
  state: LoginState

  /** Number being signed in, in international form. */
  phone: string

  /** Reason the last attempt failed, for the page. */
  error: string

  /** Two-step password hint Telegram sent. */
  hint: string

  /** Account the attempt authorized. */
  me: LoginAccount | null

  /** Where the session was saved. */
  savedTo: string

  /** Client owned by this attempt. */
  client: TelegramClient | null

  /** The attempt's background work, or null once it settles. */
  pending: Promise<void> | null

  /** The page's answer for each login step, while one is waited for. */
  waiters: Record<WaiterKind, ((value: string) => void) | null>

  /** The current QR login token: `{ url, expires }`, or null. */
  qr: LoginQrToken | null

  /** Which two-step password try the page is on. */
  attempts: number

  /** Set while the page cancels: a torn-down client must not report a failure. */
  cancelling: boolean

  /**
   * @param config - resolved adapter configuration (`apiId`, `apiHash`, `projectDir`).
   * @param logger - logger with `info` / `warn`.
   * @param ctx - plugin context, which may provide the credential service.
   */
  constructor(config: LoginConfig, logger: LeveledLogger, ctx: ServiceContext | null = null) {
    this.config = config
    this.logger = logger
    this.ctx = ctx
    this.state = 'idle'
    this.phone = ''
    this.error = ''
    this.hint = ''
    this.me = null
    this.savedTo = ''
    this.client = null
    this.pending = null
    this.waiters = { code: null, password: null }
    this.qr = null
    this.attempts = 0
    this.cancelling = false
  }

  /** What the page renders. */
  status(): LoginStatus {
    return {
      state: this.state,
      phoneMasked: mask(this.phone),
      error: this.error,
      hint: this.hint,
      me: this.me === null ? null : { id: Number(this.me.id), username: this.me.username ?? '', name: [this.me.firstName, this.me.lastName].filter(Boolean).join(' ') },
      savedTo: this.savedTo,
      qr: this.qr,
      attempts: this.attempts,
      maxAttempts: MAX_PASSWORD_ATTEMPTS,
    }
  }

  /** Forget the attempt and its client. */
  async reset(): Promise<void> {
    this.cancelling = true
    const client = this.client
    this.client = null
    this.state = 'idle'
    this.phone = ''
    this.error = ''
    this.hint = ''
    this.me = null
    this.savedTo = ''
    this.qr = null
    this.attempts = 0
    // Resolve any pending callback with an empty answer: a cancelled login must not leave
    // gramjs waiting on a promise nobody will settle.
    this.#wake('code', '')
    this.#wake('password', '')
    if (client !== null) await client.destroy?.().catch(() => {})
    this.cancelling = false
  }

  /**
   * Start a QR login: Telegram rotates a token and the page renders it; scanning with any
   * signed-in device authorizes this client. The phone flow stays available as a fallback.
   *
   * @returns the status once the first token is available.
   */
  async startQr(): Promise<LoginStatus> {
    await this.reset()
    this.state = 'qr'
    const session = new StringSession('')
    const client = new TelegramClient(session, this.config.apiId, this.config.apiHash, {
      connectionRetries: 3,
      useWSS: false,
    })
    this.client = client
    this.pending = (async () => {
      try {
        // Unlike `start`, the QR flow does not connect the client itself.
        await client.connect()
        this.me = await this.#qrLogin(client)
        const saved = session.save()
        if (!saved) throw new Error('登录没有产生会话')
        const path = await this.#save(saved)
        this.qr = null
        this.state = 'authorized'
        this.savedTo = path
        this.logger.info(`[telegram] 新账号已登录（扫码）：${this.me?.id} → ${path}`)
      } catch (error) {
        this.qr = null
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
    // Wait for the first token so the page has something to render immediately.
    for (let attempt = 0; attempt < 50 && this.qr === null && this.state === 'qr'; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    return this.status()
  }

  /**
   * Run the QR login loop and return the authorized account.
   *
   * gramjs' own `signInUserWithQrCode` cannot be used here: after the phone approves the
   * token, its next `ExportLoginToken` call answers `LoginTokenSuccess` and that helper
   * throws "Unexpected" instead of finishing. This loop handles every answer itself.
   *
   * @param client - a connected client with no session.
   * @returns the authorized user.
   */
  async #qrLogin(client: TelegramClient): Promise<LoginAccount> {
    try {
      return await this.#qrLoop(client)
    } catch (error) {
      // Two-step verification shows up on whichever call notices the scanned token; the
      // `ImportLoginToken` path (a token for another data center) raises it too.
      if ((error instanceof Error ? error.message : '').includes('SESSION_PASSWORD_NEEDED')) {
        return await this.#passwordLogin(client)
      }
      throw error
    }
  }

  /**
   * Poll for login tokens until the phone approves one.
   *
   * @param client - a connected client with no session.
   * @returns the authorized user.
   */
  async #qrLoop(client: TelegramClient): Promise<LoginAccount> {
    const credentials = { apiId: this.config.apiId, apiHash: this.config.apiHash }
    for (;;) {
      if (this.cancelling) throw new Error('已取消')
      const result = await client.invoke(new Api.auth.ExportLoginToken({
        apiId: credentials.apiId,
        apiHash: credentials.apiHash,
        // `exceptIds` takes int64 token ids, not the token bytes; asking fresh each round is enough.
        exceptIds: [],
      }))
      if (result.className === 'auth.LoginTokenSuccess') {
        this.qr = null
        // `LoginTokenSuccess` answers the signed-in authorization; the sign-up variant, the only
        // member without `user`, cannot appear because this flow never signs up.
        return (result.authorization as Api.auth.Authorization | undefined)?.user ?? await client.getMe()
      }
      if (result.className === 'auth.LoginTokenMigrateTo') {
        // The token belongs to another data center: move there and import it.
        await client._switchDC?.(result.dcId)
        const imported = await client.invoke(new Api.auth.ImportLoginToken({ token: result.token }))
        if (imported.className === 'auth.LoginTokenSuccess') {
          this.qr = null
          // The imported answer has the same authorized shape as the one above.
          return (imported.authorization as Api.auth.Authorization | undefined)?.user ?? await client.getMe()
        }
        if (imported.className === 'auth.LoginTokenMigrateTo') {
          throw new Error('登录 token 迁移循环，请重试')
        }
        throw new Error(`登录失败：${imported.className}`)
      }
      if (result.className !== 'auth.LoginToken') {
        // The answer types exclude this branch, so the narrowing above already saw `LoginToken`;
        // a newer server can still answer a token variant this API layer predates.
        throw new Error(`未预期的登录响应：${(result as Api.auth.TypeLoginToken).className}`)
      }
      this.qr = { url: qrLoginUrl(result.token), expires: Number(result.expires) * 1000 }
      this.state = 'qr'
      await this.#waitForScan(result.expires)
    }
  }

  /**
   * Finish a login that needs the account's two-step password.
   *
   * A wrong password is an expected answer, not a dead end: the page keeps its field and the
   * attempt counter climbs, because a typo should not cost a whole new QR scan.
   *
   * @param client - the client whose token was just approved.
   * @returns the authorized user.
   */
  async #passwordLogin(client: TelegramClient): Promise<LoginAccount> {
    this.qr = null
    let srpRetries = 0
    for (let attempt = 1; attempt <= MAX_PASSWORD_ATTEMPTS; attempt++) {
      this.attempts = attempt
      const password = await this.#await('password', 'password_required')
      if (password === '') throw new Error('已取消')
      this.state = 'verifying'
      try {
        // `srpId` and `srpB` expire, and a failed check consumes them: every attempt needs a
        // fresh challenge, taken right before the password is used.
        const passwordInfo = await client.invoke(new Api.account.GetPassword())
        const result = await client.invoke(new Api.auth.CheckPassword({
          password: await computeCheck(passwordInfo, password),
        }))
        // `CheckPassword` answers the signed-in authorization; the sign-up variant, the only
        // member without `user`, cannot appear here.
        return (result as Api.auth.Authorization).user
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (message.includes('SRP_ID_INVALID')) {
          // The challenge expired while the page waited; asking again is the whole fix, and this
          // round costs no wrong-password attempt.
          srpRetries += 1
          if (srpRetries > 3) throw new Error('密码校验反复超时，请重新扫码登录')
          this.error = '密码校验超时，请再输一次'
          this.state = 'password_required'
          attempt -= 1
          continue
        }
        if (!message.includes('PASSWORD_HASH_INVALID')) throw error
        this.error = `密码不正确（第 ${attempt}/${MAX_PASSWORD_ATTEMPTS} 次），可以再试`
        this.state = 'password_required'
      }
    }
    throw new Error(`密码连续 ${MAX_PASSWORD_ATTEMPTS} 次不正确，请重新扫码登录`)
  }

  /**
   * Wait one token round: the platform rotates the code every ~30 seconds.
   *
   * While the token is live, a scanned-but-unconfirmed phone has not answered yet, so polling
   * faster than the expiry is what notices the approval quickly.
   *
   * @param expires - unix seconds the current token expires at.
   * @returns resolves when the next round should ask again.
   */
  async #waitForScan(expires: number): Promise<void> {
    const deadline = Math.min(Number(expires) * 1000, Date.now() + QR_POLL_MS)
    for (;;) {
      if (this.cancelling) throw new Error('已取消')
      const remaining = deadline - Date.now()
      if (remaining <= 0) return
      await new Promise(resolve => setTimeout(resolve, Math.min(remaining, 1000)))
    }
  }

  /**
   * Ask Telegram to send a login code to `phone`.
   *
   * @param phone - international form, e.g. `+8613800000000`.
   * @returns the status after the request.
   */
  async start(phone: string | undefined): Promise<LoginStatus> {
    const number = String(phone ?? '').trim()
    if (!number.startsWith('+') || number.length < 6) {
      throw new Error('手机号要用国际格式，例如 +8613800000000')
    }
    await this.reset()
    this.phone = number
    this.state = 'starting'
    const session = new StringSession('')
    const client = new TelegramClient(session, this.config.apiId, this.config.apiHash, {
      connectionRetries: 3,
      useWSS: false,
    })
    this.client = client
    this.pending = (async () => {
      try {
        await client.start({
          phoneNumber: async () => this.phone,
          phoneCode: () => this.#await('code', 'code_sent'),
          password: async hint => {
            this.hint = hint ?? ''
            return this.#await('password', 'password_required')
          },
          onError: async error => {
            this.error = error?.message ?? String(error)
            return true
          },
        })
        this.me = await client.getMe()
        const saved = session.save()
        if (!saved) throw new Error('登录没有产生会话')
        const path = await this.#save(saved)
        this.state = 'authorized'
        this.savedTo = path
        this.logger.info(`[telegram] 新账号已登录：${this.me?.id} → ${path}`)
      } catch (error) {
        // A cancelled attempt rejects the pending callback promises with a plain error.
        this.state = this.state === 'authorized' ? 'authorized' : 'failed'
        this.error = error instanceof Error ? error.message : String(error)
        this.logger.warn(`[telegram] 新账号登录失败：${this.error}`)
      } finally {
        this.pending = null
      }
    })()
    // Let `start()` reach `sendCode` before the page starts polling.
    await new Promise(resolve => setTimeout(resolve, 100))
    if (this.state === 'starting') this.state = 'code_sent'
    return this.status()
  }

  /**
   * Deliver the login code the page collected.
   *
   * @param code - digits from Telegram.
   * @returns the status after delivery.
   */
  submitCode(code: string | undefined): LoginStatus {
    const digits = String(code ?? '').replace(/\D/g, '')
    if (digits === '') throw new Error('验证码必须是数字')
    if (this.waiters.code === null) throw new Error('当前没有等待验证码的登录')
    this.#wake('code', digits)
    this.state = 'verifying'
    this.error = ''
    return this.status()
  }

  /**
   * Deliver the two-step password the page collected.
   *
   * @param password - the account's 2FA password.
   * @returns the status after delivery.
   */
  submitPassword(password: string | undefined): LoginStatus {
    if (this.waiters.password === null) throw new Error('当前登录不需要两步验证密码')
    this.#wake('password', String(password ?? ''))
    this.state = 'verifying'
    this.error = ''
    return this.status()
  }

  /** Resolve one login callback when the page delivers it, and record the phase. */
  #await(kind: WaiterKind, phase: LoginState): Promise<string> {
    this.state = phase
    return new Promise<string>(resolve => {
      this.waiters[kind] = value => {
        this.waiters[kind] = null
        resolve(value)
      }
    })
  }

  /**
   * Resolve one waiter, ignoring a kind nobody waits for.
   *
   * @param kind - which callback to resolve.
   * @param value - the page's answer; `null` is ignored.
   */
  #wake(kind: WaiterKind, value: string | null): void {
    const waiter = this.waiters[kind]
    if (waiter !== null && value !== null) waiter(value)
  }

  /** Write the session string of the freshly authorized account. */
  async #save(session: string): Promise<string> {
    const name = sanitize(this.me?.username ?? '') || `account-${String(this.me?.id ?? Date.now())}`
    // A session is a bearer credential: it goes to the harness store, and only a profile without
    // that service falls back to the old file, which the catalog imports on its next read.
    if (this.ctx !== null && isCredentialService(this.ctx)) {
      const store = new SessionStore(this.ctx, this.config, this.logger)
      await store.add(name, session, { makeActive: true })
      return `凭据存储：${name}`
    }
    const dir = join(this.config.projectDir, 'state', 'accounts')
    await mkdir(dir, { recursive: true })
    const path = join(dir, `${name}.txt`)
    await writeFile(path, `${session}\n`, { encoding: 'utf8', mode: 0o600 })
    return path
  }

  /** Wait for the attempt to settle (used by the card before it refreshes). */
  async settled(): Promise<LoginStatus> {
    await this.pending?.catch(() => {})
    return this.status()
  }
}

/** Keep a Telegram username usable as a file name. */
function sanitize(name: string): string {
  return String(name).replace(/[^A-Za-z0-9_.-]/g, '_')
}

/** Show the country code and last two digits. */
function mask(phone: string): string {
  const digits = String(phone).replace(/\D/g, '')
  if (digits.length < 5) return ''
  return `+${digits.slice(0, 3)}***${digits.slice(-2)}`
}

/**
 * The URL a Telegram client scans, from the raw login token.
 *
 * Telegram expects base64url without padding; the token is binary so it must not be re-encoded
 * as text.
 *
 * @param token - the token from `ExportLoginToken`.
 * @returns a `tg://login?token=…` URL.
 */
function qrLoginUrl(token: Buffer | Uint8Array): string {
  const base64 = Buffer.from(token).toString('base64')
  return `tg://login?token=${base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`
}
