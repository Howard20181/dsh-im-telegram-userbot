/**
 * The account catalog behind the Plugins page card, backed by the credential store.
 *
 * Sessions live in `TG_SESSIONS` / `TG_ACTIVE_ACCOUNT` (see `./sessions.js`), so "switching" is a
 * credential write rather than a file copy, and every account is a secret the harness already
 * manages. This class keeps the shape the card was built against — list, switch, watch — so the
 * presentation layer did not have to change with the storage.
 *
 * @module dsh-im-telegram-userbot/accounts
 */

import { SessionStore } from './sessions.js'

/** One prepared account, as the card lists it. */
export class AccountCatalog {
  /**
   * @param {object} ctx - plugin context, which provides the credential service.
   * @param {object} config - resolved adapter configuration.
   * @param {object} logger - logger with `info` / `warn`.
   */
  constructor(ctx, config, logger) {
    this.store = new SessionStore(ctx, config, logger)
    this.ctx = ctx
    this.logger = logger
    /** Label to session, so the card can tell which entry the transport is running as. */
    this.sessions = {}
  }

  /**
   * Every stored account, with the one currently in effect marked.
   *
   * @returns {Promise<Array<{ name: string, active: boolean }>>} the accounts.
   */
  async list() {
    // First read migrates whatever the old file layout still holds, so an upgrade needs no
    // separate step; later reads cost nothing extra.
    if (!this.imported) {
      this.imported = true
      await this.store.importLegacy().catch(error => {
        this.logger.warn(`[telegram] 旧会话文件导入失败：${error?.message ?? error}`)
      })
    }
    const accounts = await this.store.list()
    const active = await this.store.active()
    if (active !== null) {
      this.sessions = { ...this.sessions, [active.name]: active.session }
    }
    return accounts.map(account => ({ ...account, active: active !== null && account.name === active.name }))
  }

  /**
   * Make one stored account active.
   *
   * @param {string} name - account label.
   * @returns {Promise<{ name: string }>} the account now in effect.
   * @throws {Error} when the label is unknown.
   */
  async switchTo(name) {
    return this.store.switchTo(name)
  }

  /**
   * The session string of the active account.
   *
   * @returns {Promise<{ name: string, session: string } | null>} the active account, or null.
   */
  async active() {
    return this.store.active()
  }

  /**
   * Merge legacy session files into the credential store.
   *
   * @returns {Promise<{ imported: string[], alreadyStored: number }>} what the merge did.
   */
  async importLegacy() {
    return this.store.importLegacy()
  }

  /**
   * Watch the catalog so the card can react when another surface adds or switches an account.
   *
   * The credential seam publishes reference updates; the card refreshes on any of ours.
   *
   * @param {() => void} onChange - called after a burst of updates.
   * @returns {() => void} stops watching.
   */
  watch(onChange) {
    let timer = null
    const schedule = () => {
      clearTimeout(timer)
      timer = setTimeout(() => { onChange() }, 300)
    }
    const off = this.ctx.on('credentials/reference-updated', ref => {
      if (ref === 'TG_SESSIONS' || ref === 'TG_ACTIVE_ACCOUNT') schedule()
    })
    return () => {
      clearTimeout(timer)
      if (typeof off === 'function') off()
    }
  }

  /** Whether any stored account exists at all. */
  async any() {
    return (await this.store.list()).length > 0
  }
}
