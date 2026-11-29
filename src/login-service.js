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

import { TelegramClient } from 'telegram'
import { StringSession } from 'telegram/sessions/index.js'

/** One login attempt, from the phone number to the saved session file. */
export class LoginService {
  /**
   * @param {object} config - resolved adapter configuration (`apiId`, `apiHash`, `projectDir`).
   * @param {object} logger - logger with `info` / `warn`.
   */
  constructor(config, logger) {
    this.config = config
    this.logger = logger
    this.state = 'idle'
    this.phone = ''
    this.error = ''
    this.hint = ''
    this.me = null
    this.savedTo = ''
    this.client = null
    this.pending = null
    this.waiters = { code: null, password: null }
    /** The current QR login token: `{ url, expires }`, or null. */
    this.qr = null
    /** Set while the page cancels: a torn-down client must not report a failure. */
    this.cancelling = false
  }

  /** What the page renders. */
  status() {
    return {
      state: this.state,
      phoneMasked: mask(this.phone),
      error: this.error,
      hint: this.hint,
      me: this.me === null ? null : { id: Number(this.me.id), username: this.me.username ?? '', name: [this.me.firstName, this.me.lastName].filter(Boolean).join(' ') },
      savedTo: this.savedTo,
      qr: this.qr,
    }
  }

  /** Forget the attempt and its client. */
  async reset() {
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
    this.#wake('code', null)
    this.#wake('password', null)
    if (client !== null) await client.destroy?.().catch(() => {})
    this.cancelling = false
  }

  /**
   * Start a QR login: Telegram rotates a token and the page renders it; scanning with any
   * signed-in device authorizes this client. The phone flow stays available as a fallback.
   *
   * @returns {Promise<object>} the status once the first token is available.
   */
  async startQr() {
    await this.reset()
    this.state = 'qr'
    const client = new TelegramClient(new StringSession(''), this.config.apiId, this.config.apiHash, {
      connectionRetries: 3,
      useWSS: false,
    })
    this.client = client
    this.pending = (async () => {
      try {
        // Unlike `start`, the QR flow does not connect the client itself.
        await client.connect()
        const user = await client.signInUserWithQrCode(
          { apiId: this.config.apiId, apiHash: this.config.apiHash },
          {
            qrCode: async ({ token, expires }) => {
              this.qr = { url: qrLoginUrl(token), expires: Number(expires) * 1000 }
              this.state = 'qr'
            },
            password: async hint => {
              this.hint = hint ?? ''
              this.qr = null
              return this.#await('password', 'password_required')
            },
            onError: error => {
              this.error = error?.message ?? String(error)
              return true
            },
          },
        )
        this.me = user ?? await client.getMe()
        const saved = client.session.save()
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
          this.error = error?.message ?? String(error)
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
   * Ask Telegram to send a login code to `phone`.
   *
   * @param {string} phone - international form, e.g. `+8613800000000`.
   * @returns {Promise<object>} the status after the request.
   */
  async start(phone) {
    const number = String(phone ?? '').trim()
    if (!number.startsWith('+') || number.length < 6) {
      throw new Error('手机号要用国际格式，例如 +8613800000000')
    }
    await this.reset()
    this.phone = number
    this.state = 'starting'
    const client = new TelegramClient(new StringSession(''), this.config.apiId, this.config.apiHash, {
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
          onError: error => {
            this.error = error?.message ?? String(error)
            return true
          },
        })
        this.me = await client.getMe()
        const saved = client.session.save()
        if (!saved) throw new Error('登录没有产生会话')
        const path = await this.#save(saved)
        this.state = 'authorized'
        this.savedTo = path
        this.logger.info(`[telegram] 新账号已登录：${this.me?.id} → ${path}`)
      } catch (error) {
        // A cancelled attempt rejects the pending callback promises with a plain error.
        this.state = this.state === 'authorized' ? 'authorized' : 'failed'
        this.error = error?.message ?? String(error)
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
   * @param {string} code - digits from Telegram.
   * @returns {object} the status after delivery.
   */
  submitCode(code) {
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
   * @param {string} password - the account's 2FA password.
   * @returns {object} the status after delivery.
   */
  submitPassword(password) {
    if (this.waiters.password === null) throw new Error('当前登录不需要两步验证密码')
    this.#wake('password', String(password ?? ''))
    this.state = 'verifying'
    this.error = ''
    return this.status()
  }

  /** Resolve one login callback when the page delivers it, and record the phase. */
  #await(kind, phase) {
    this.state = phase
    return new Promise(resolve => {
      this.waiters[kind] = value => {
        this.waiters[kind] = null
        resolve(value)
      }
    })
  }

  /** Resolve one waiter, ignoring a kind nobody waits for. */
  #wake(kind, value) {
    const waiter = this.waiters[kind]
    if (waiter !== null && value !== null) waiter(value)
  }

  /** Write the session string of the freshly authorized account. */
  async #save(session) {
    const name = this.me?.username ? sanitize(this.me.username) : `account-${String(this.me?.id ?? Date.now())}`
    const dir = join(this.config.projectDir, 'state', 'accounts')
    await mkdir(dir, { recursive: true })
    const path = join(dir, `${name}.txt`)
    await writeFile(path, `${session}\n`, { encoding: 'utf8', mode: 0o600 })
    return path
  }

  /** Wait for the attempt to settle (used by the card before it refreshes). */
  async settled() {
    await this.pending?.catch(() => {})
    return this.status()
  }
}

/** Keep a Telegram username usable as a file name. */
function sanitize(name) {
  return String(name).replace(/[^A-Za-z0-9_.-]/g, '_')
}

/** Show the country code and last two digits. */
function mask(phone) {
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
 * @param {Buffer|Uint8Array} token - the token from `ExportLoginToken`.
 * @returns {string} a `tg://login?token=…` URL.
 */
function qrLoginUrl(token) {
  const base64 = Buffer.from(token).toString('base64')
  return `tg://login?token=${base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`
}
