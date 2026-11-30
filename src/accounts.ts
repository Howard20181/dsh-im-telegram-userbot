/**
 * The account catalog behind the Plugins page card, backed by the credential store.
 *
 * Sessions live in `TG_SESSIONS` / `TG_ACTIVE_ACCOUNT` (see `./sessions.ts`), so "switching" is a
 * credential write rather than a file copy, and every account is a secret the harness already
 * manages. This class keeps the shape the card was built against — list, switch, watch — so the
 * presentation layer did not have to change with the storage.
 *
 * @module dsh-im-telegram-userbot/accounts
 */

import { resolveApiCredentials, type CredentialConfig, type ResolvedApiCredentials, type ServiceContext } from './credentials.ts'
import type { LeveledLogger } from './log.ts'
import { verifySessions } from './session-check.ts'
import { SessionStore } from './sessions.ts'

/** Sessions are re-verified at most this often: each account costs one connection. */
const VERIFY_INTERVAL_MS = 10 * 60_000

/** One account as `list()` reports it. */
export interface CatalogAccount {
  /** Account label; also the name Telegram knows the account by once verified. */
  name: string
  /** Whether this is the account in effect. */
  active: boolean
}

/** The context parts the catalog uses: service lookup plus credentials events. */
export interface CatalogContext extends ServiceContext {
  /**
   * @param name - the credential reference change this catalog follows.
   * @param listener - receives the credential reference that changed.
   * @returns whatever disposer the event seam provides; the catalog calls it when it is a function.
   */
  on(name: 'credentials/reference-updated', listener: (reference: string) => void): unknown
}

/** One prepared account, as the card lists it. */
export class AccountCatalog {
  /** Session storage, in the harness credential store. */
  readonly store: SessionStore

  /** Plugin context, for the credentials event. */
  readonly ctx: CatalogContext

  /** Logger with `info` / `warn`. */
  readonly logger: LeveledLogger

  /** Label to session, so the card can tell which entry the transport is running as. */
  sessions: Record<string, string>

  /** When the last health check ran; each check costs one connection per account. */
  checkedAt: number

  /** Whether the one-time legacy import has run. */
  imported: boolean

  /**
   * @param ctx - plugin context, which provides the credential service.
   * @param config - resolved adapter configuration.
   * @param logger - logger with `info` / `warn`.
   */
  constructor(ctx: CatalogContext, config: CredentialConfig, logger: LeveledLogger) {
    this.store = new SessionStore(ctx, config, logger)
    this.ctx = ctx
    this.logger = logger
    this.sessions = {}
    this.checkedAt = 0
    this.imported = false
  }

  /**
   * Verify the stored sessions at most once per interval.
   *
   * A session that Telegram refuses is removed, and a label the operator never chose is replaced
   * by the account's own name. Runs behind a cache because each account costs one connection.
   *
   * @returns resolves once the catalog is up to date or the check was skipped.
   */
  async #verifyIfStale(): Promise<void> {
    const now = Date.now()
    if (now - this.checkedAt < VERIFY_INTERVAL_MS) return
    this.checkedAt = now
    const api = await resolveApiCredentials(this.ctx).catch(
      (): ResolvedApiCredentials => ({ apiId: undefined, apiHash: undefined, source: 'none' }),
    )
    if (api.apiId === undefined || !Number.isFinite(api.apiId) || typeof api.apiHash !== 'string') return
    const current = await this.store.raw()
    if (Object.keys(current.sessions).length === 0) return
    const verdict = await verifySessions({
      apiId: api.apiId,
      apiHash: api.apiHash,
      sessions: current.sessions,
      active: current.active,
      logger: this.logger,
    }).catch(error => {
      this.logger.warn(`[telegram] 账号校验失败（保留全部）：${error?.message ?? error}`)
      return null
    })
    if (verdict === null) return
    if (verdict.removed.length === 0 && verdict.renamed.length === 0) return
    await this.store.replace({ sessions: verdict.sessions, active: verdict.active }).catch(error => {
      this.logger.warn(`[telegram] 写回账号列表失败：${error?.message ?? error}`)
    })
  }

  /**
   * Every stored account, with the one currently in effect marked.
   *
   * @returns the accounts.
   */
  async list(): Promise<CatalogAccount[]> {
    // First read migrates whatever the old file layout still holds, so an upgrade needs no
    // separate step; later reads cost nothing extra.
    if (!this.imported) {
      this.imported = true
      await this.store.importLegacy().catch(error => {
        this.logger.warn(`[telegram] 旧会话文件导入失败：${error?.message ?? error}`)
      })
    }
    await this.#verifyIfStale()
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
   * @param name - account label.
   * @returns the account now in effect.
   * @throws when the label is unknown.
   */
  async switchTo(name: string): Promise<{ name: string }> {
    return this.store.switchTo(name)
  }

  /**
   * The session string of the active account.
   *
   * @returns the active account, or null.
   */
  async active(): Promise<{ name: string; session: string } | null> {
    return this.store.active()
  }

  /**
   * Merge legacy session files into the credential store.
   *
   * @returns what the merge did.
   */
  async importLegacy(): Promise<{ imported: string[]; alreadyStored: number }> {
    return this.store.importLegacy()
  }

  /**
   * Watch the catalog so the card can react when another surface adds or switches an account.
   *
   * The credential seam publishes reference updates; the card refreshes on any of ours.
   *
   * @param onChange - called after a burst of updates.
   * @returns stops watching.
   */
  watch(onChange: () => void): () => void {
    let timer: ReturnType<typeof setTimeout> | undefined
    const schedule = (): void => {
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

  /**
   * Whether any stored account exists at all.
   *
   * @returns true when at least one session is stored.
   */
  async any(): Promise<boolean> {
    return (await this.store.list()).length > 0
  }
}
