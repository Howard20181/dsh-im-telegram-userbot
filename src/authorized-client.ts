/**
 * One authorized MTProto client over an account's stored grant.
 *
 * The row's adapter already runs a client; the Plugins page needs its own short-lived one for
 * answers the adapter does not expose (identity checks, directory search). Both build it the same
 * way so a refusal reads the same wherever it surfaces.
 *
 * @module dsh-im-telegram-userbot/client
 */

import { BaseTelegramClient, TelegramClient } from '@mtcute/core/client.js'
import {
  MemoryTelegramStore,
  NodeCrypto,
  TelegramStorage,
  createNodePlatform,
  tcpTransport,
} from '@deepseek-ai/cordis-plugin-im-adapter-telegram'

import { resolveApiCredentials, type CredentialConfig, type ServiceContext } from './credentials.ts'
import { STORAGE_LIMITS, authKeyOf, homeDcOf, telegramStore, userAccountId } from './grant.ts'
import type { LeveledLogger } from './log.ts'

/** How the one-off client talks to Telegram. */
export interface AuthorizedClientOptions {
  /**
   * Skip update delivery. A caller that reads one answer keeps the connection idle instead of
   * receiving the account's whole update stream. Defaults to true.
   */
  disableUpdates?: boolean
}

/**
 * Open a client authorized by one stored grant and hand it to a callback.
 *
 * The client is destroyed when the callback settles, including when it throws: the storage saves
 * the grant it read and the connection closes, so a caller never leaves a socket behind.
 *
 * @param ctx - plugin context providing the official `telegram-store` service.
 * @param config - row configuration, for the application credentials.
 * @param account - Telegram user id as a decimal string.
 * @param logger - logger the MTProto client reports through.
 * @param run - the work to do with the authorized client.
 * @param options - transport behavior.
 * @returns whatever `run` returns.
 * @throws Error when the credential service, the application pair or the account's grant is
 * missing, or when Telegram refuses the grant.
 */
export async function withAuthorizedClient<T>(
  ctx: ServiceContext | undefined,
  config: CredentialConfig,
  account: string,
  logger: LeveledLogger,
  run: (client: TelegramClient) => Promise<T>,
  options: AuthorizedClientOptions = {},
): Promise<T> {
  const store = telegramStore(ctx)
  if (store === undefined) {
    throw new Error('当前 profile 没有提供官方 telegram-store 服务（需要 DSH 凭据服务与 storageDomain），无法检查账号')
  }
  const api = await resolveApiCredentials(ctx, config)
  if (api.apiId === undefined || api.apiHash === undefined) {
    throw new Error('缺少 api_id / api_hash：在插件页本行点「配置」填一次')
  }
  const id = userAccountId(Number(account))
  const grant = await store.readGrant(id)
  if (grant === undefined) throw new Error(`凭据里没有账号 ${account} 的授权记录`)
  // A record without a home data center or its key cannot authorize anything; reading it as a
  // refusal here keeps the caller from opening a connection that could only fail.
  const dc = homeDcOf(grant)
  if (dc === undefined || authKeyOf(grant, dc.id) === undefined) {
    throw new Error(`账号 ${account} 的授权记录没有可用的主数据中心或密钥`)
  }
  // The one-off client must not write its scratch tables over the adapter's durable cursors and
  // peer cache, so its storage is the adapter's memory store seeded with the official grant.
  const memory = new MemoryTelegramStore()
  await memory.writeGrant(id, grant)
  const storage = new TelegramStorage(memory, id, STORAGE_LIMITS)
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
    disableUpdates: options.disableUpdates ?? true,
  })
  try {
    // The storage holds a permanent key, so the login completes without a prompt; a refused key
    // throws here and the caller reports it as the reason the account is unusable.
    await client.start({})
    return await run(client)
  } finally {
    // Destroying the client saves the storage and closes the connection; a refusal to save must not
    // hide the answer the caller asked for.
    await client.destroy().catch(() => {})
  }
}
