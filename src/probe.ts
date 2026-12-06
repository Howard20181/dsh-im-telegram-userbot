/**
 * Read one account's identity with a one-off MTProto client.
 *
 * The Plugins page card reports whether an account still works, and only Telegram can answer that.
 * The card therefore opens a client over the account's stored grant, reads the identity, and
 * destroys the client; the adapter the row runs is untouched.
 *
 * @module dsh-im-telegram-userbot/probe
 */

import { BaseTelegramClient, TelegramClient } from '@mtcute/core/client.js'
import {
  NodeCrypto,
  TelegramStorage,
  createNodePlatform,
  tcpTransport,
} from '@deepseek-ai/cordis-plugin-im-adapter-telegram'

import { credentialService, resolveApiCredentials, type CredentialConfig, type ServiceContext } from './credentials.ts'
import { STORAGE_LIMITS, authKeyOf, createStore, homeDcOf, readGrant, userAccountId } from './grant.ts'
import type { LeveledLogger } from './log.ts'

/** Bounds of the adapter's persisted tables; a probe never persists any. */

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
  const credentials = credentialService(ctx)
  if (credentials === undefined) {
    throw new Error('当前 profile 没有挂载 DSH 凭据服务，无法检查账号')
  }
  const api = await resolveApiCredentials(ctx, config)
  if (api.apiId === undefined || api.apiHash === undefined) {
    throw new Error('缺少 api_id / api_hash：在插件页本行点「配置」填一次')
  }
  const id = userAccountId(Number(account))
  const grant = await readGrant(credentials, id)
  if (grant === undefined) throw new Error(`凭据里没有账号 ${account} 的授权记录`)
  // A record without a home data center or its key cannot authorize anything; reading it as a
  // refusal here keeps the card from opening a connection that could only fail.
  const dc = homeDcOf(grant)
  if (dc === undefined || authKeyOf(grant, dc.id) === undefined) {
    throw new Error(`账号 ${account} 的授权记录没有可用的主数据中心或密钥`)
  }
  const storage = new TelegramStorage(createStore(credentials), id, STORAGE_LIMITS)
  // Without this the storage reports itself unauthorized and the client would ask for a login.
  await storage.load()
  const client = new TelegramClient({
    client: new BaseTelegramClient({
      apiId: api.apiId,
      apiHash: api.apiHash,
      storage,
      crypto: new NodeCrypto(),
      transport: tcpTransport,
      platform: createNodePlatform(logger),
      testMode: false,
      updates: { catchUp: false },
    }),
    // The probe reads one identity; update delivery would only keep the connection busy.
    disableUpdates: true,
  })
  try {
    // The storage holds a permanent key, so the login completes without a prompt; a refused key
    // throws here and the caller reports it as the reason the account is unusable.
    await client.start({})
    const me = await client.getMe()
    const username = typeof me.username === 'string' ? me.username : ''
    return {
      id: Number(me.id),
      username,
      name: [me.firstName, me.lastName].filter(Boolean).join(' ') || username || String(me.id),
    }
  } finally {
    // Destroying the client saves the storage and closes the connection; a refusal to save must not
    // hide the answer the caller asked for.
    await client.destroy().catch(() => {})
  }
}
