/**
 * The account's address book and block list, as operations the model can ask for.
 *
 * Telegram identifies a person by id, username or phone number. This module accepts the first two:
 * a phone number is somebody else's data, and nothing here needs one.
 *
 * @module dsh-im-telegram-userbot/contacts
 */

import type { TelegramClient } from '@mtcute/core/client.js'

import { withAuthorizedClient } from './authorized-client.ts'
import type { CredentialConfig, ServiceContext } from './credentials.ts'
import type { LeveledLogger } from './log.ts'

/** One person in the address book. */
export interface ContactEntry {
  /** Telegram's numeric user id. */
  id: string
  /** Display name as Telegram holds it. */
  title: string
  /** Username without `@`, empty when the person has none. */
  username: string
  /** Whether the account blocked this person. */
  blocked: boolean
}

/** How one contact is addressed: an id or a username, never a phone number. */
export interface ContactTarget {
  /** Numeric user id, or a username with or without `@`. */
  user: string
}

/** The names one contact carries. */
export interface ContactNames {
  /** First name; required, because Telegram stores contacts by name. */
  firstName: string
  /** Last name, when the person has one. */
  lastName?: string
}

/** A person a write resolved, so the caller can report who it acted on. */
export interface AffectedPerson {
  /** Telegram's numeric user id. */
  id: string
  /** Display name as Telegram holds it. */
  title: string
  /** Username without `@`, empty when the person has none. */
  username: string
}

/**
 * List the account's contacts.
 *
 * @param ctx - plugin context providing `credentials`.
 * @param config - row configuration, for the application credentials.
 * @param account - Telegram user id as a decimal string.
 * @param logger - logger the MTProto client reports through.
 * @returns the address book, by display name.
 * @throws Error when the account is not authorized; the message names the missing step.
 */
export async function listContacts(
  ctx: ServiceContext | undefined,
  config: CredentialConfig,
  account: string,
  logger: LeveledLogger,
): Promise<ContactEntry[]> {
  return withAuthorizedClient(ctx, config, account, logger, async client => {
    const [contacts, blocked] = await Promise.all([
      client.getContacts(),
      blockedIds(client).catch(() => new Set<string>()),
    ])
    return contacts
      .map(user => ({
        id: String(user.id),
        title: user.displayName,
        username: user.username ?? '',
        blocked: blocked.has(String(user.id)),
      }))
      .sort((left, right) => left.title.localeCompare(right.title))
  })
}

/**
 * Add a person to the address book, or rename one already there.
 *
 * Telegram has no separate rename call: adding an existing contact again replaces its names, so
 * this is both operations.
 *
 * The account's own phone number is never shared with the person added. `contacts.addContact`
 * carries a privacy exception flag, and this module passes it as false in one place rather than
 * accepting it as an argument, so no caller can turn it on.
 *
 * @param ctx - plugin context providing `credentials`.
 * @param config - row configuration, for the application credentials.
 * @param account - Telegram user id as a decimal string.
 * @param target - who to add or rename.
 * @param names - the names to store.
 * @param logger - logger the MTProto client reports through.
 * @returns the person as Telegram stored them.
 * @throws Error when the account is not authorized or Telegram refuses the write.
 */
export async function saveContact(
  ctx: ServiceContext | undefined,
  config: CredentialConfig,
  account: string,
  target: ContactTarget,
  names: ContactNames,
  logger: LeveledLogger,
): Promise<AffectedPerson> {
  const firstName = names.firstName.trim()
  if (firstName === '') throw new Error('firstName 不能为空')
  return withAuthorizedClient(ctx, config, account, logger, async client => {
    const user = await client.addContact({
      userId: peerOf(target),
      firstName,
      ...names.lastName === undefined ? {} : { lastName: names.lastName.trim() },
      // Never share this account's number with the contact it is writing about.
      sharePhone: false,
    })
    return describe(user)
  })
}

/**
 * Remove people from the address book.
 *
 * @param ctx - plugin context providing `credentials`.
 * @param config - row configuration, for the application credentials.
 * @param account - Telegram user id as a decimal string.
 * @param targets - who to remove.
 * @param logger - logger the MTProto client reports through.
 * @returns the people Telegram confirmed as removed; someone who was not a contact is absent.
 * @throws Error when the account is not authorized or Telegram refuses the write.
 */
export async function removeContacts(
  ctx: ServiceContext | undefined,
  config: CredentialConfig,
  account: string,
  targets: readonly ContactTarget[],
  logger: LeveledLogger,
): Promise<AffectedPerson[]> {
  if (targets.length === 0) throw new Error('至少需要一个要删除的联系人')
  return withAuthorizedClient(ctx, config, account, logger, async client => {
    const removed = await client.deleteContacts(targets.map(peerOf))
    return removed.map(describe)
  })
}

/**
 * Block or unblock one person.
 *
 * @param ctx - plugin context providing `credentials`.
 * @param config - row configuration, for the application credentials.
 * @param account - Telegram user id as a decimal string.
 * @param target - who to block or unblock.
 * @param blocked - true to block, false to unblock.
 * @param logger - logger the MTProto client reports through.
 * @returns the person as Telegram reports them.
 * @throws Error when the account is not authorized or Telegram refuses the write.
 */
export async function setBlocked(
  ctx: ServiceContext | undefined,
  config: CredentialConfig,
  account: string,
  target: ContactTarget,
  blocked: boolean,
  logger: LeveledLogger,
): Promise<AffectedPerson> {
  return withAuthorizedClient(ctx, config, account, logger, async client => {
    const peer = peerOf(target)
    if (blocked) await client.blockUser(peer)
    else await client.unblockUser(peer)
    // Blocking is a person-level operation, so the answer is read as a user rather than a chat.
    return describe(await client.getUser(peer))
  })
}

/** The ids this account blocked, from its full block list. */
async function blockedIds(client: TelegramClient): Promise<Set<string>> {
  // The block list is not one of the client's high-level reads, so it is asked for directly. One
  // page marks what a contact list can show; asking per contact would cost far more.
  const page = await client.call({ _: 'contacts.getBlocked', offset: 0, limit: 100 } as never) as unknown as {
    users?: { id: number }[]
  }
  return new Set((page.users ?? []).map(user => String(user.id)))
}

/** What the client accepts as a peer: an id or a username, with or without `@`. */
function peerOf(target: ContactTarget): string {
  const value = target.user.trim()
  if (value === '') throw new Error('user 不能为空：给一个 user id 或 username')
  return value
}

/** Describe one person the way every answer in this module does. */
function describe(user: { id: number, displayName: string, username: string | null }): AffectedPerson {
  return {
    id: String(user.id),
    title: user.displayName,
    username: user.username ?? '',
  }
}
