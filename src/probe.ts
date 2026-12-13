/**
 * Read one account's identity with a one-off MTProto client.
 *
 * The Plugins page card reports whether an account still works, and only Telegram can answer that.
 * The card therefore opens a client over the account's stored grant, reads the identity, and
 * destroys the client; the adapter the row runs is untouched.
 *
 * @module dsh-im-telegram-userbot/probe
 */

import { withAuthorizedClient } from './authorized-client.ts'
import type { CredentialConfig, ServiceContext } from './credentials.ts'
import type { LeveledLogger } from './log.ts'

/** The account an authorized session speaks as. */
export interface ProbeIdentity {
  /** Telegram's numeric user id. */
  id: number
  /** Username without `@`, empty when the account has none. */
  username: string
  /** Display name; the username or the id when the account has no name. */
  name: string
}

/**
 * Authorize one stored grant and read the account it belongs to.
 *
 * @param ctx - plugin context providing `credentials`.
 * @param config - row configuration, for the application credentials.
 * @param account - Telegram user id, as a decimal string.
 * @param logger - logger the MTProto client reports through.
 * @returns the identity.
 * @throws Error when the credential service, the application pair or the account's grant is
 * missing, or when Telegram refuses the grant.
 */
export async function probeAccount(
  ctx: ServiceContext | undefined,
  config: CredentialConfig,
  account: string,
  logger: LeveledLogger,
): Promise<ProbeIdentity> {
  return withAuthorizedClient(ctx, config, account, logger, async client => {
    const me = await client.getMe()
    const username = typeof me.username === 'string' ? me.username : ''
    return {
      id: Number(me.id),
      username,
      name: [me.firstName, me.lastName].filter(Boolean).join(' ') || username || String(me.id),
    }
  })
}
