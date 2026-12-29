/**
 * Shape and local parsing of the Telegram grant persisted by the official store.
 *
 * `@deepseek-ai/dsh-im-telegram-store` owns the credential records: it writes them through DSH
 * credentials, validates them on read, and provides the `telegram-store` service the official
 * adapter injects. This module keeps only the type re-exports and the mtcute-specific parsing
 * needed to derive a session string; it does not read or write credential records itself.
 *
 * @module dsh-im-telegram-userbot/grant
 */

import type { TelegramGrant, TelegramStore } from '@deepseek-ai/dsh-im-telegram-store'
import { parseBasicDcOption } from '@mtcute/core/utils.js'

import type { ServiceContext } from './credentials.ts'

export type { TelegramGrant, TelegramStore } from '@deepseek-ai/dsh-im-telegram-store'

/** Credential record scope the official store writes; also its plugin name. */
export const GRANT_SCOPE = 'im-telegram-store'

/** Prefix of every account's grant record address. */
export const GRANT_PREFIX = `${GRANT_SCOPE}/user-`

/**
 * Account key a QR login uses before the account id is known.
 *
 * Only the login's process-local {@link MemoryTelegramStore} holds a grant under this key; the
 * official store writes the grant under the account's own key once `getMe` answers.
 */
export const PENDING_ACCOUNT = 'telegram:pending'

/** Bounds of the store's peer cache and callback table, which every client of the domain shares. */
export const STORAGE_LIMITS = { peers: 5000, callbacks: 5000 }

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
 * The mounted official Telegram store service.
 *
 * @param ctx - plugin context, which may provide `telegram-store`.
 * @returns the service, or undefined while the profile has not provided it.
 */
export function telegramStore(ctx: ServiceContext | undefined): TelegramStore | undefined {
  if (typeof ctx?.get !== 'function') return undefined
  return ctx.get('telegram-store') as TelegramStore | undefined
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
