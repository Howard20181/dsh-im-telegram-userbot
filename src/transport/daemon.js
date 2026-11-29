/**
 * Daemon transport: the Python Telethon process reached over loopback HTTP.
 *
 * Kept as the second implementation behind the same interface the gramjs transport provides,
 * so `transport: 'daemon'` in the row config switches back without touching the adapter. Its
 * only remaining reason to exist is the in-DSH login page it serves; everything else the
 * in-process transport does without leaving Node.
 *
 * @module dsh-im-telegram-userbot/transport/daemon
 */

import { DaemonClient, DaemonError } from '../daemon.js'

/** The Python daemon, adapted to the transport interface. */
export class DaemonTransport {
  /**
   * @param {object} config - resolved adapter configuration.
   * @param {object} ctx - plugin context, for the logger.
   */
  constructor(config, ctx) {
    this.client = new DaemonClient(config, ctx)
    this.config = config
  }

  /** The daemon page signs in the configured account only, not a new one. */
  supportsNewAccountLogin = false

  /** Spawn or attach to the daemon and read its session status. */
  async start() {
    const status = await this.client.start()
    return { me: status.me ?? null, error: status.error ?? '', authorized: status.me !== null }
  }

  /** Detach; the daemon exits on its own idle timeout. */
  async stop() {
    await this.client.stop()
  }

  /** Current session state. */
  async status() {
    const answer = await this.client.request('/v1/health', { timeoutMs: 10_000 })
    const status = answer.status ?? {}
    return { me: status.me ?? null, error: status.error ?? '', authorized: status.me !== null }
  }

  /** The daemon's local authorization page. */
  loginUrl() {
    return this.client.loginUrl()
  }

  /** Current state of the login conversation. */
  async loginState() {
    return this.client.request('/v1/login', { timeoutMs: 10_000 })
  }

  /** Forget a pending login conversation. */
  async cancelLogin() {
    return this.client.request('/v1/login/cancel', { method: 'POST', body: {}, timeoutMs: 10_000 })
  }

  /** Long-poll the daemon's event ring. */
  async events(after, timeoutMs, signal) {
    return this.client.events(after, timeoutMs, signal)
  }

  /** Send text and/or one staged upload. */
  async send(body) {
    return this.client.send(body)
  }

  /** Revoke messages. */
  async delete(body) {
    return this.client.delete(body)
  }

  /** One page of history. */
  async messages(query) {
    return this.client.messages(query)
  }

  /** One message. */
  async message(query) {
    return this.client.message(query)
  }

  /** One page of members. */
  async members(query) {
    return this.client.members(query)
  }

  /** A streaming media response. */
  async media(query, signal) {
    return this.client.media(query, signal)
  }

  /** Stage bytes for a later send. */
  async upload(data, meta) {
    return this.client.upload(data, meta)
  }
}

export { DaemonError }
