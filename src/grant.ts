/**
 * The Telegram grant: the record the official adapter authorizes with, and what else it carries.
 *
 * `@deepseek-ai/dsh-im-telegram-store` keeps one grant per account in the credential store, keyed
 * `im-telegram-store/user-<id>`, and the adapter's `TelegramStorage` reads it back. A grant holds
 * the permanent authorization key of every data center the account has used (`keys`) plus the
 * session facts that belong to them (`kv`): `dc_main` names the home data center, `current_user`
 * the account.
 *
 * Everything in this module is either that record or a read of it, because the MTProto client
 * behind the login belongs to the adapter package.
 *
 * @module dsh-im-telegram-userbot/grant
 */

import { parseBasicDcOption } from '@mtcute/core/utils.js'

import type { CredentialService } from './credentials.ts'

/** Credential scope of the official store's records; its plugin name. */
export const GRANT_SCOPE = 'im-telegram-store'

/** Key prefix every account's grant record shares; the account id follows it. */
export const GRANT_PREFIX = `${GRANT_SCOPE}/user-`

/**
 * The account key a login uses before the account id is known.
 *
 * The storage is built before the first `getMe`, so its grant is written under this key and moved
 * to the account's own key once the login names it.
 */
export const PENDING_ACCOUNT = 'telegram:pending'

/** Bounds of the store's peer cache and callback table, which every client of the domain shares. */
export const STORAGE_LIMITS = { peers: 5000, callbacks: 5000 }

/** One account's authorization, in the format the official store persists. */
export interface TelegramGrant {
  /** Record version; the store rejects any other. */
  v: 1
  /** Permanent authorization key per data center id, base64. */
  keys: Record<string, string>
  /** Session facts belonging to those keys: `dc_main`, optionally `dc_media`, and `current_user`. */
  kv: Record<string, string>
}

/** One data center a grant points at. */
interface DcOption {
  /** Data center id, 1–5. */
  id: number
  /** Address to connect to. */
  ipAddress: string
  /** Port to connect to. */
  port: number
}

/** The `telegram-store` service the adapter's storage injects, as the login needs it. */
export interface TelegramStore {
  /**
   * @param account - the adapter account id, `telegram:user:<id>`.
   * @returns the stored grant, or undefined when none is stored.
   */
  readGrant(account: string): Promise<TelegramGrant | undefined>
  /**
   * @param account - the adapter account id.
   * @param grant - the grant to store, undefined to delete it.
   * @returns resolves once the write is durable.
   */
  writeGrant(account: string, grant: TelegramGrant | undefined): Promise<void>
  /**
   * @param account - the adapter account id.
   * @param table - the table queried, which the login never persists.
   * @returns undefined: the platform rebuilds every table.
   */
  readState(account: string, table: string): Promise<undefined>
  /** @returns resolves at once; every table is rebuildable state the login does not keep. */
  writeState(account: string, table: string, value: unknown): Promise<void>
}

/**
 * The adapter account id of one user.
 *
 * @param userId - Telegram's numeric user id.
 * @returns `telegram:user:<id>`, the id the adapter and the store key by.
 */
export function userAccountId(userId: number): string {
  return `telegram:user:${userId}`
}

/**
 * The credential record key of one account's grant.
 *
 * @param account - the adapter account id.
 * @returns `<scope>/user-<id>`, or `<scope>/pending` for a login still in progress.
 * @throws TypeError when the id is not a user account id.
 */
export function grantKey(account: string): string {
  if (account === PENDING_ACCOUNT) return `${GRANT_SCOPE}/pending`
  const match = /^telegram:user:(\d+)$/.exec(account)
  if (match === null) throw new TypeError(`telegram: "${account}" is not a user account id`)
  return `${GRANT_PREFIX}${match[1]}`
}

/**
 * Read one account's grant from the credential store.
 *
 * @param credentials - the mounted credential service.
 * @param account - the adapter account id.
 * @returns the grant, or undefined when the record is absent or not a grant.
 */
export async function readGrant(credentials: CredentialService, account: string): Promise<TelegramGrant | undefined> {
  const record = await credentials.readRecord(grantKey(account))
  if (record === undefined || record.kind !== 'grant') return undefined
  return isGrant(record.payload) ? record.payload : undefined
}

/**
 * Write one account's grant to the credential store.
 *
 * @param credentials - the mounted credential service.
 * @param account - the adapter account id.
 * @param grant - the grant to store, undefined to delete it.
 * @returns resolves once the record is durable.
 */
export async function writeGrant(
  credentials: CredentialService,
  account: string,
  grant: TelegramGrant | undefined,
): Promise<void> {
  const key = grantKey(account)
  if (grant === undefined) {
    await credentials.deleteRecord(key)
    return
  }
  await credentials.modifyRecord(key, () => Promise.resolve({ kind: 'grant', payload: grant }))
}

/**
 * Build the `telegram-store` service over the credential store, for a client that only needs the
 * authorization.
 *
 * Update cursors, peer cache and callback records are not persisted: the platform rebuilds them,
 * and a login client uses them only for the length of one handshake.
 *
 * @param credentials - the mounted credential service.
 * @returns the store the adapter's `TelegramStorage` reads.
 */
export function createStore(credentials: CredentialService): TelegramStore {
  return {
    readGrant: account => readGrant(credentials, account),
    writeGrant: (account, grant) => writeGrant(credentials, account, grant),
    readState: () => Promise.resolve(undefined),
    writeState: () => Promise.resolve(),
  }
}

/**
 * Whether a stored payload is a grant this package can hand to the adapter.
 *
 * @param payload - the record payload.
 * @returns true when it is a version 1 grant with both maps.
 */
export function isGrant(payload: unknown): payload is TelegramGrant {
  if (payload === null || typeof payload !== 'object') return false
  const candidate = payload as Partial<TelegramGrant>
  return candidate.v === 1 && isStringMap(candidate.keys) && isStringMap(candidate.kv)
}

/**
 * Parse the `dc_main` entry of a grant.
 *
 * The value is mtcute's serialization of one data center, so it is read with mtcute's own parser:
 * the layout carries padding a hand-rolled reader gets wrong.
 *
 * @param grant - the grant to read.
 * @returns the data center, or undefined when the entry is missing or malformed.
 */
export function homeDcOf(grant: TelegramGrant): DcOption | undefined {
  const encoded = grant.kv.dc_main
  if (encoded === undefined) return undefined
  let parsed: ReturnType<typeof parseBasicDcOption>
  try {
    parsed = parseBasicDcOption(Buffer.from(encoded, 'base64'))
  } catch {
    // A truncated record throws on the missing bytes instead of answering null; a stored value
    // that cannot be read is not a data center, and the caller only asks whether there is one.
    return undefined
  }
  if (parsed === null) return undefined
  // The session format below carries an IPv4 address; an IPv6 data center has no rendering there.
  if (parsed.ipv6) return undefined
  if (parsed.port <= 0 || parsed.port > 0xffff) return undefined
  return { id: parsed.id, ipAddress: parsed.ipAddress, port: parsed.port }
}

/**
 * The permanent authorization key of one data center.
 *
 * @param grant - the grant to read.
 * @param dcId - data center id.
 * @returns the key, or undefined when the grant has none for that center.
 */
export function authKeyOf(grant: TelegramGrant, dcId: number): Buffer | undefined {
  const encoded = grant.keys[String(dcId)]
  if (encoded === undefined) return undefined
  const key = Buffer.from(encoded, 'base64')
  return key.length === 256 ? key : undefined
}

/**
 * Whether a value is a string-to-string map.
 *
 * @param value - candidate.
 * @returns true when every own value is a string.
 */
function isStringMap(value: unknown): value is Record<string, string> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  return Object.values(value).every(entry => typeof entry === 'string')
}
