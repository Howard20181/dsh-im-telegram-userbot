/**
 * The mtcute session string the official adapter reads out of its configuration.
 *
 * The adapter takes a whole account as `account: { type: 'user', session }`: mtcute keeps the
 * authorization of an account in a session string, and the adapter's constructor reads the user id
 * out of it to name the account (`telegram:user:<id>`). This package stores the same authorization
 * as a grant instead, so the string is derived here, offline: the grant's home data center, its
 * permanent key for that center, and the account id.
 *
 * The string exists only to let the adapter compute the account id at construction time. The
 * authorization the adapter then logs in with is the grant itself, read back through the
 * `telegram-store` service; the session string is never persisted.
 *
 * @module dsh-im-telegram-userbot/session-string
 */

import { writeStringSession } from '@mtcute/core/utils.js'

import { authKeyOf, homeDcOf, type TelegramGrant } from './grant.ts'

/** Version of the session layout mtcute serializes. */
const SESSION_VERSION = 3

/**
 * Render one account's grant as the mtcute session string the official adapter requires.
 *
 * @param grant - the account's stored authorization.
 * @param userId - Telegram's numeric id of that account.
 * @returns the session string, or undefined when the grant has no usable home data center or key.
 */
export function sessionStringFromGrant(grant: TelegramGrant, userId: number): string | undefined {
  if (!Number.isSafeInteger(userId) || userId <= 0) return undefined
  const dc = homeDcOf(grant)
  if (dc === undefined) return undefined
  const authKey = authKeyOf(grant, dc.id)
  if (authKey === undefined) return undefined
  return writeStringSession({
    version: SESSION_VERSION,
    primaryDcs: { main: dc, media: dc },
    authKey: new Uint8Array(authKey),
    self: { userId, isBot: false, isPremium: false, usernames: [] },
  })
}
