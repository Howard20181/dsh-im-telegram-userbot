/**
 * The account catalog behind the Plugins page card.
 *
 * Every account is a grant record the official store writes (`im-telegram-store/user-<id>`), so the
 * catalog is a read of the DSH credential store: nothing is kept beside it. "Switching" records the
 * chosen user id in `TG_ACTIVE_ACCOUNT` and nothing else — the running adapter keeps the account it
 * mounted with until the profile restarts.
 *
 * @module dsh-im-telegram-userbot/accounts
 */

import type { ServiceContext } from './credentials.ts'
import type { LeveledLogger } from './log.ts'
import {
  ACTIVE_ACCOUNT_REF,
  listAccountIds,
  normalizeUserId,
  selectAccount,
  writeActiveAccount,
  type AccountPin,
} from './selection.ts'
import { GRANT_SCOPE } from './grant.ts'

/** One account as `list()` reports it. */
export interface CatalogAccount {
  /** Telegram's numeric user id, as a decimal string. */
  id: string
  /** Whether this is the account the row runs. */
  active: boolean
}

/** The context parts the catalog uses: service lookup plus credential events. */
export interface CatalogContext extends ServiceContext {
  /**
   * @param name - the credential event this catalog follows.
   * @param listener - receives the reference or record key that changed.
   * @returns whatever disposer the event seam provides; the catalog calls it when it is a function.
   */
  on(name: 'credentials/reference-updated' | 'credentials/record-updated', listener: (target: string) => void): unknown
}

/** The accounts a profile holds, read from the credential store. */
export class AccountCatalog {
  /** Plugin context, for the credential service and its events. */
  readonly ctx: CatalogContext

  /** Row configuration, which may pin the account itself. */
  readonly config: AccountPin

  /** Logger with `info` / `warn`. */
  readonly logger: LeveledLogger

  /**
   * @param ctx - plugin context providing `credentials`.
   * @param config - row configuration.
   * @param logger - logger with `info` / `warn`.
   */
  constructor(ctx: CatalogContext, config: AccountPin, logger: LeveledLogger) {
    this.ctx = ctx
    this.config = config
    this.logger = logger
  }

  /**
   * Every stored account, with the one in effect marked.
   *
   * @returns the accounts in ascending id order.
   */
  async list(): Promise<CatalogAccount[]> {
    const active = await this.active()
    return (await listAccountIds(this.ctx)).map(id => ({ id, active: id === active }))
  }

  /**
   * The account this row runs.
   *
   * @returns its user id, or null when nothing names one account.
   */
  async active(): Promise<string | null> {
    return selectAccount(this.ctx, this.config)
  }

  /**
   * Record one stored account as the chosen one.
   *
   * A row that pins an account runs that one whatever is recorded here, so switching is refused
   * rather than silently having no effect.
   *
   * @param id - Telegram user id.
   * @returns the recorded account.
   * @throws Error when the row pins an account, the id has no stored grant, or the reference
   * cannot be written.
   */
  async switchTo(id: string): Promise<{ id: string }> {
    const pinned = normalizeUserId(this.config.account)
    if (pinned !== null) {
      throw new Error(`本行固定使用账号 ${pinned}：改这一行的 account 配置才能换账号`)
    }
    if (!(await listAccountIds(this.ctx)).includes(id)) throw new Error(`凭据里没有账号 ${id}`)
    await writeActiveAccount(this.ctx, id)
    this.logger.info(`[telegram] 已记录当前账号 ${id}；重启 profile 后生效`)
    return { id }
  }

  /**
   * Watch the catalog so the card can react when another surface adds an account or switches.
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
    const offRecord = this.ctx.on('credentials/record-updated', key => {
      if (key.startsWith(`${GRANT_SCOPE}/`)) schedule()
    })
    const offReference = this.ctx.on('credentials/reference-updated', reference => {
      if (reference === ACTIVE_ACCOUNT_REF) schedule()
    })
    return () => {
      clearTimeout(timer)
      if (typeof offRecord === 'function') offRecord()
      if (typeof offReference === 'function') offReference()
    }
  }
}
