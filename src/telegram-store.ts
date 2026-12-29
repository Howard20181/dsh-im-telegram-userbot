/**
 * The `telegram-store` service used by the official Telegram adapter: Telegram grants are
 * credential records under `im-telegram-store/user-<id>`; rebuildable cursors, peer cache and
 * callback records live in the `im_telegram` storage domain.
 *
 * The service is kept inside this package so a DSH upgrade does not disable a separate store row
 * whose exact peer versions track the DSH release. The record shape and domain layout are
 * compatible with the official `@deepseek-ai/dsh-im-telegram-store`.
 *
 * @module dsh-im-telegram-userbot/telegram-store
 */

import type { Context } from '@deepseek-ai/cordis'
import * as zod from 'zod'

import type { CredentialService } from './credentials.ts'

/** Plugin name and credential record scope. */
export const PLUGIN_NAME = 'im-telegram-store'

const grantSchema = zod.object({
  v: zod.literal(1),
  keys: zod.record(zod.string(), zod.string()),
  kv: zod.record(zod.string(), zod.string()),
})

const cursorsSchema = zod.record(zod.string(), zod.number().int())
const peersSchema = zod.record(zod.string(), zod.object({
  id: zod.number(),
  accessHash: zod.string(),
  isMin: zod.boolean(),
  usernames: zod.array(zod.string()),
  updated: zod.number(),
  phone: zod.exactOptional(zod.string()),
  complete: zod.string(),
}))
const callbacksSchema = zod.record(zod.string(), zod.object({
  id: zod.string(),
  data: zod.exactOptional(zod.string()),
  time: zod.number(),
}))

/** One account's grant record (`v: 1`). */
export type TelegramGrant = zod.infer<typeof grantSchema>

/** One cached peer (the adapter's `TelegramPeerRecord`). */
export type TelegramPeerRecord = zod.infer<typeof peersSchema>[string]

/** One long-button callback record. */
export type TelegramCallbackRecord = zod.infer<typeof callbacksSchema>[string]

/** The persisted tables of one account. */
export interface TelegramStateTables {
  cursors: zod.infer<typeof cursorsSchema>
  peers: zod.infer<typeof peersSchema>
  callbacks: zod.infer<typeof callbacksSchema>
}

/** One table name of {@link TelegramStateTables}. */
export type TelegramStateTable = keyof TelegramStateTables

/** The `telegram-store` service the adapter injects. */
export interface TelegramStore {
  /** @param account - the configured bot id. @returns the stored grant, or `undefined` when none is stored. */
  readGrant(account: string): Promise<TelegramGrant | undefined>
  /** @param account - the configured bot id. @param grant - the new grant, `undefined` to delete it. */
  writeGrant(account: string, grant: TelegramGrant | undefined): Promise<void>
  /** @param account - the configured bot id. @param table - the table to read. @returns its stored content. */
  readState<T extends TelegramStateTable>(account: string, table: T): Promise<TelegramStateTables[T] | undefined>
  /** @param account - the configured bot id. @param table - the table to write. @param value - its new content. */
  writeState<T extends TelegramStateTable>(account: string, table: T, value: TelegramStateTables[T]): Promise<void>
}

/** The open domain façade this package reads and writes. */
export interface TelegramDomain {
  /** @param name - table name. @returns the table. */
  table(name: TelegramStateTable): { get(key: string): unknown, put(key: string, entry: unknown): Promise<void> }
  /** Release the domain. */
  close(): void | Promise<void>
}

/** The `im_telegram` storage domain specification. */
export const telegramDomain = {
  name: 'im_telegram',
  version: 1,
  invalidRecords: 'backup-and-skip' as const,
  tables: {
    cursors: { valueSchema: cursorsSchema },
    peers: { valueSchema: peersSchema },
    callbacks: { valueSchema: callbacksSchema },
  },
}

/**
 * The credential key of an account's grant.
 *
 * @param account - the adapter's bot id: `telegram:<id>` or `telegram:user:<id>`.
 * @returns the record key `im-telegram-store/bot-<id>` or `im-telegram-store/user-<id>`.
 * @throws TypeError for a bot id of another form.
 */
export function grantKey(account: string): string {
  const match = /^telegram:(user:)?(\d+)$/.exec(account)
  if (!match) throw new TypeError(`im-telegram-store: "${account}" is not a Telegram bot id`)
  return `${PLUGIN_NAME}/${match[1] ? 'user' : 'bot'}-${match[2]}`
}

/** The credential service on the plugin context. */
function credentialsOf(ctx: Context): CredentialService {
  return (ctx as unknown as { credentials: CredentialService }).credentials
}

/**
 * Build the service over the open domain and the DSH credential service.
 *
 * @param ctx - context carrying `credentials`.
 * @param domain - the open `im_telegram` domain.
 * @returns the `telegram-store` implementation.
 */
export function createStore(ctx: Context, domain: TelegramDomain): TelegramStore {
  const credentials = credentialsOf(ctx)
  return {
    async readGrant(account) {
      const record = await credentials.readRecord(grantKey(account))
      if (!record) return undefined
      // A record of another shape is not a grant this adapter wrote: logging in again replaces it.
      if (record.kind !== 'grant') return undefined
      const parsed = grantSchema.safeParse(record.payload)
      if (!parsed.success) {
        ctx.logger.warn('im-telegram-store: the stored grant of %s is malformed and is ignored', account)
        return undefined
      }
      return parsed.data
    },
    async writeGrant(account, grant) {
      const key = grantKey(account)
      if (!grant) {
        await credentials.deleteRecord(key)
        return
      }
      await credentials.modifyRecord(key, () => Promise.resolve({ kind: 'grant', payload: grant }))
    },
    readState<T extends TelegramStateTable>(account: string, table: T): Promise<TelegramStateTables[T] | undefined> {
      const target = domain.table(table) as { get(key: string): TelegramStateTables[T] | undefined }
      return Promise.resolve(target.get(account))
    },
    async writeState<T extends TelegramStateTable>(account: string, table: T, value: TelegramStateTables[T]): Promise<void> {
      const target = domain.table(table) as { put(key: string, entry: TelegramStateTables[T]): Promise<void> }
      await target.put(account, value)
    },
  }
}
