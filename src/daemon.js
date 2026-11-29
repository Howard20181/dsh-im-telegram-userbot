/**
 * HTTP client and process supervisor for the Python userbot daemon.
 *
 * The adapter and the daemon are separate processes: Telethon is Python, the Cordis
 * plugin is Node, and the DSH host's sandbox refuses a parent's piped stdio to a child
 * (see `~/.dsh/im/tg-presence/README.md`). Loopback HTTP is the channel, and the child's
 * stdio is `ignore`, so nothing depends on pipes in either direction.
 *
 * Every call carries the bearer token generated here, and the daemon binds `127.0.0.1`
 * only: a neighbouring local process must not be able to drive the account.
 *
 * @module dsh-im-telegram-userbot/daemon
 */

import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** How long the supervisor waits for the daemon to publish its port and answer `/v1/health`. */
const START_TIMEOUT_MS = 60_000

/** One refused daemon call. */
export class DaemonError extends Error {
  /**
   * @param {string} code - stable code (`network`, `timeout`, `flood_wait`, `forbidden`, …).
   * @param {string} message - human-readable detail for logs and tool results.
   * @param {{ status?: number, retryAfterMs?: number, sent?: boolean }} [details]
   *   `sent` is true when the request may have reached the daemon (the outcome is unknown).
   */
  constructor(code, message, details = {}) {
    super(message)
    this.name = 'DaemonError'
    this.code = code
    this.status = details.status ?? 0
    this.retryAfterMs = details.retryAfterMs
    this.sent = details.sent ?? false
  }
}

/** Supervisor + typed client of one daemon process. */
export class DaemonClient {
  /**
   * @param {object} config - resolved adapter configuration (see `config.js`).
   * @param {import('@deepseek-ai/cordis-plugin-im-core').Context} ctx - plugin context, for the logger.
   */
  constructor(config, ctx) {
    this.config = config
    this.ctx = ctx
    this.token = config.token ?? randomBytes(16).toString('hex')
    this.base = null
    this.child = null
    this.exited = null
    /** Single-flight start: a reload can call `connect()` twice before the first daemon answers. */
    this.starting = null
    this.portFile = join(tmpdir(), `dsh-tg-userbot-${process.pid}.port.json`)
    /** Published by a running daemon as `{port, pid, token}`, so a second adapter attaches to it. */
    this.stateFile = join(config.projectDir, 'state', 'daemon.json')
  }

  /** @returns {string} absolute path of the staged daemon log. */
  get logFile() {
    return this.config.logFile ?? join(this.config.projectDir, 'logs', 'daemon.log')
  }

  /**
   * The daemon's local authorization page, which the DSH Plugins page opens for a sign-in.
   * It carries the bearer token in its query string, so no browser has to hold it elsewhere.
   *
   * @returns {string | null} the URL, or null before the daemon published its port.
   */
  loginUrl() {
    if (this.base === null) return null
    return `${this.base}/login?token=${encodeURIComponent(this.token)}`
  }

  /**
   * Start (or attach to) the daemon and return its session status.
   *
   * @returns {Promise<object>} the `status` object of `/v1/health`.
   */
  start() {
    this.starting ??= this.#start()
    return this.starting
  }

  /** Spawn or attach, then return the session status. */
  async #start() {
    const attached = await this.#attach()
    if (attached !== null) return attached
    if (this.config.autostart) await this.#spawn()
    try {
      await this.#resolveBase()
    } catch (error) {
      // A reload mounts the plugin twice: the loser of the daemon's singleton lock exits at
      // once, and must attach to the winner instead of reporting a failed start.
      const winner = await this.#attach()
      if (winner !== null) return winner
      throw error
    }
    const status = await this.#waitHealthy()
    return status
  }

  /** Reuse the daemon a previous adapter instance started, when it still answers with its token. */
  async #attach() {
    let state
    try {
      state = JSON.parse(await readFile(this.stateFile, 'utf8'))
    } catch {
      return null
    }
    if (typeof state?.port !== 'number' || typeof state?.token !== 'string') return null
    const base = `http://${this.config.host}:${state.port}`
    try {
      const response = await fetch(`${base}/v1/health`, {
        headers: { Authorization: `Bearer ${state.token}` },
        signal: AbortSignal.timeout(3000),
      })
      if (!response.ok) return null
      const answer = await response.json()
      this.base = base
      this.token = state.token
      this.ctx.logger.info(`[telegram] attached to the running daemon on ${base}`)
      return answer.status
    } catch {
      return null
    }
  }

  /** Ask the daemon to exit, then make sure the child is gone. */
  async stop() {
    // The daemon is shared by every adapter instance that resolves the same state file, so a
    // reload must not kill it: it exits on its own idle timeout once nobody polls it.
    this.base = null
    this.starting = null
  }

  /** Ask the daemon to exit now (one-shot scripts and tooling; a profile only detaches). */
  async shutdown() {
    if (this.base !== null) {
      await this.request('/v1/shutdown', { method: 'POST', timeoutMs: 5000 }).catch(() => {})
    }
    this.child = null
    this.base = null
    this.starting = null
    await rm(this.portFile, { force: true })
  }

  /** Spawn the daemon and capture its exit for diagnostics. */
  async #spawn() {
    if (this.child !== null && this.child.exitCode === null) return
    await rm(this.portFile, { force: true })
    const env = {
      ...process.env,
      PYTHONIOENCODING: 'utf-8',
      PYTHONPATH: this.config.projectDir,
      DSH_TG_API_ID: String(this.config.apiId),
      DSH_TG_API_HASH: this.config.apiHash,
      DSH_TG_SESSION: this.config.sessionFile,
      DSH_TG_TOKEN: this.token,
      DSH_TG_HOST: this.config.host,
      DSH_TG_PORT: String(this.config.port),
      DSH_TG_PORT_FILE: this.portFile,
      DSH_TG_STATE_FILE: this.stateFile,
      DSH_TG_LOG_FILE: this.logFile,
      DSH_TG_PER_CHAT_RATE: String(this.config.perChatRate),
      DSH_TG_GLOBAL_RATE: String(this.config.globalRate),
      DSH_TG_EVENT_BUFFER: String(this.config.eventBuffer),
      ...(this.config.mediaDir === undefined ? {} : { DSH_TG_MEDIA_DIR: this.config.mediaDir }),
    }
    const child = spawn(this.config.python, ['-m', 'daemon.main'], {
      cwd: this.config.projectDir,
      env,
      // Pipes to a child are denied under the DSH sandbox; the daemon logs to its own file.
      stdio: 'ignore',
      windowsHide: true,
    })
    this.exited = new Promise(resolve => child.once('exit', code => resolve(code)))
    child.once('error', error => {
      this.ctx.logger.error(`[telegram] cannot start the daemon: ${error.message}`)
    })
    this.child = child
  }

  /** Resolve the base URL from the configured port or the port file the daemon publishes. */
  async #resolveBase() {
    if (this.config.port) {
      this.base = `http://${this.config.host}:${this.config.port}`
      return
    }
    const deadline = Date.now() + START_TIMEOUT_MS
    while (Date.now() < deadline) {
      const port = await this.#readPort()
      if (port !== null) {
        this.base = `http://${this.config.host}:${port}`
        return
      }
      const code = await this.#exitedCode()
      if (code !== null) throw new DaemonError('daemon_exit', await this.#diagnosis(code))
      await sleep(200)
    }
    throw new DaemonError('timeout', `the daemon published no port within ${START_TIMEOUT_MS} ms${await this.#tailLog()}`)
  }

  /** @returns {Promise<number|null>} the port the daemon published, or null while it has not. */
  async #readPort() {
    try {
      const text = await readFile(this.portFile, 'utf8')
      const parsed = JSON.parse(text)
      return typeof parsed.port === 'number' ? parsed.port : null
    } catch {
      return null
    }
  }

  /** @returns {Promise<number|null>} the child exit code, or null while it is running. */
  async #exitedCode() {
    if (this.exited === null) return null
    return await Promise.race([this.exited, Promise.resolve(null)])
  }

  /** Poll `/v1/health` until the daemon answers. */
  async #waitHealthy() {
    const deadline = Date.now() + START_TIMEOUT_MS
    let lastError = null
    while (Date.now() < deadline) {
      try {
        const answer = await this.request('/v1/health', { timeoutMs: 5000 })
        return answer.status
      } catch (error) {
        lastError = error
        const code = await this.#exitedCode()
        if (code !== null) throw new DaemonError('daemon_exit', await this.#diagnosis(code))
        await sleep(250)
      }
    }
    throw new DaemonError('timeout', `the daemon did not become healthy: ${lastError?.message}${await this.#tailLog()}`)
  }

  /** @param {number} code - child exit code. @returns {Promise<string>} an operator-facing reason. */
  async #diagnosis(code) {
    return `the daemon exited with code ${code}${await this.#tailLog()}`
  }

  /** @returns {Promise<string>} the last log lines, for an error message. */
  async #tailLog() {
    try {
      const text = await readFile(this.logFile, 'utf8')
      const lines = text.trimEnd().split('\n').slice(-8).join(' | ')
      return lines ? `; log: ${lines}` : ''
    } catch {
      return ''
    }
  }

  // -- HTTP ----------------------------------------------------------------------------------------------

  /**
   * One authenticated JSON request.
   *
   * @param {string} path - daemon path, `/v1/...`.
   * @param {{ method?: string, body?: unknown, timeoutMs?: number, signal?: AbortSignal }} [init]
   * @returns {Promise<any>} parsed JSON body.
   */
  async request(path, init = {}) {
    const url = `${this.base}${path}`
    const timeoutMs = init.timeoutMs ?? this.config.requestTimeoutMs
    const signals = [AbortSignal.timeout(timeoutMs)]
    if (init.signal !== undefined) signals.push(init.signal)
    let response
    try {
      response = await fetch(url, {
        method: init.method ?? 'GET',
        headers: {
          Authorization: `Bearer ${this.token}`,
          ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        signal: AbortSignal.any(signals),
      })
    } catch (error) {
      // The request may have reached the daemon; a caller must treat the outcome as unknown.
      const timedOut = error?.name === 'TimeoutError'
      throw new DaemonError(timedOut ? 'timeout' : 'network', `${path}: ${error?.message ?? error}`, { sent: true })
    }
    const text = await response.text().catch(() => '')
    let body
    try {
      body = text ? JSON.parse(text) : null
    } catch {
      throw new DaemonError('protocol', `${path}: non-JSON answer (${response.status})`, { status: response.status })
    }
    if (!response.ok) {
      throw new DaemonError(body?.code ?? 'http', body?.message ?? `${path} answered ${response.status}`, {
        status: response.status,
        ...(typeof body?.retryAfterMs === 'number' ? { retryAfterMs: body.retryAfterMs } : {}),
      })
    }
    return body
  }

  /**
   * Long-poll the daemon's event ring.
   *
   * @param {number} after - cursor of the last event already handled.
   * @param {number} timeoutMs - how long the daemon may block.
   * @param {AbortSignal} signal - released when the adapter disconnects.
   * @returns {Promise<{ cursor: number, events: object[], gap: boolean }>}
   */
  async events(after, timeoutMs, signal) {
    return this.request(`/v1/events?after=${after}&timeoutMs=${timeoutMs}`, {
      timeoutMs: timeoutMs + 10_000,
      signal,
    })
  }

  /** @param {object} body - `{chatId, html, text, replyTo, threadId, silent, mediaToken, mediaKind}`. */
  async send(body) {
    return this.request('/v1/send', { method: 'POST', body })
  }

  /** @param {object} body - `{chatId, messageIds}`. */
  async delete(body) {
    return this.request('/v1/delete', { method: 'POST', body })
  }

  /** @param {{chatId: number, limit: number, beforeId?: number, afterId?: number}} query */
  async messages(query) {
    return this.request(`/v1/messages?${new URLSearchParams(stringParams(query))}`)
  }

  /** @param {{chatId: number, messageId: number}} query */
  async message(query) {
    return this.request(`/v1/message?${new URLSearchParams(stringParams(query))}`)
  }

  /** @param {{chatId: number, limit: number, offset: number}} query */
  async members(query) {
    return this.request(`/v1/members?${new URLSearchParams(stringParams(query))}`)
  }

  /** @param {number} chatId */
  async permissions(chatId) {
    return this.request(`/v1/permissions?chatId=${chatId}`)
  }

  /**
   * Stage resource bytes for one later `send`.
   *
   * @param {Uint8Array} data - the bytes.
   * @param {{ name?: string, mime?: string }} meta - display metadata.
   * @returns {Promise<{token: string, name?: string, mime?: string, size: number}>}
   */
  async upload(data, meta = {}) {
    const form = new FormData()
    form.set('file', new Blob([data], meta.mime === undefined ? {} : { type: meta.mime }), meta.name ?? 'file.bin')
    let response
    try {
      response = await fetch(`${this.base}/v1/upload`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.token}` },
        body: form,
        signal: AbortSignal.timeout(this.config.requestTimeoutMs),
      })
    } catch (error) {
      throw new DaemonError('network', `upload: ${error?.message ?? error}`, { sent: true })
    }
    const text = await response.text().catch(() => '')
    const body = text ? JSON.parse(text) : {}
    if (!response.ok) {
      throw new DaemonError(body?.code ?? 'http', body?.message ?? `upload answered ${response.status}`, {
        status: response.status,
      })
    }
    return body
  }

  /**
   * Open a streaming response for one message's media.
   *
   * @param {{ chatId: number, messageId: number }} query
   * @param {AbortSignal} [signal]
   * @returns {Promise<Response>} the daemon's response, still unread.
   */
  async media(query, signal) {
    const url = `${this.base}/v1/media?${new URLSearchParams(stringParams(query))}`
    let response
    try {
      response = await fetch(url, {
        headers: { Authorization: `Bearer ${this.token}` },
        ...(signal === undefined ? {} : { signal }),
      })
    } catch (error) {
      throw new DaemonError('network', `media: ${error?.message ?? error}`, { sent: true })
    }
    if (!response.ok) {
      const body = await response.json().catch(() => null)
      throw new DaemonError(body?.code ?? 'http', body?.message ?? `media answered ${response.status}`, {
        status: response.status,
      })
    }
    return response
  }
}

/** Drop undefined query values so the daemon sees only what was asked for. */
function stringParams(query) {
  const params = {}
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null) params[key] = String(value)
  }
  return params
}

/** @param {number} ms */
function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}
