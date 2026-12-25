/**
 * Resolve the chats and senders an admission rule names, by asking Telegram instead of the operator.
 *
 * An admission rule stores platform ids, which an operator cannot type from memory. This module
 * answers what the settings page shows in its pickers: the account's address book, its recent
 * chats, and whatever a query matches, each carrying the id the rule stores.
 *
 * @module dsh-im-telegram-userbot/directory
 */

import { Chat, PeersIndex, User, type Peer } from '@mtcute/core'
import type { TelegramClient } from '@mtcute/core/client.js'

import { withAuthorizedClient } from './authorized-client.ts'
import type { CredentialConfig, ServiceContext } from './credentials.ts'
import type { LeveledLogger } from './log.ts'

/** One selectable chat or sender. */
export interface DirectoryEntry {
  /** Whether the id belongs to a sender or to a chat. */
  kind: 'user' | 'chat'
  /** The platform id an admission rule stores: `123` a user, `-123` a group, `-100123` a channel. */
  id: string
  /** Name the picker shows. */
  title: string
  /** Username without `@`, empty when the peer has none. */
  username: string
  /** Whether the entry is a group, supergroup or channel rather than one person. */
  group: boolean
}

/** How many entries one answer carries by default. */
const DEFAULT_LIMIT = 25

/**
 * What the settings page may pick from.
 *
 * An empty query answers the address book and the most recent chats, which is what an operator
 * usually wants; any other query asks Telegram to search, so a peer the account never wrote to is
 * still reachable by name.
 *
 * @param ctx - plugin context providing `credentials`.
 * @param config - row configuration, for the application credentials.
 * @param account - Telegram user id as a decimal string.
 * @param query - what the operator typed; empty lists contacts and recent chats.
 * @param logger - logger the MTProto client reports through.
 * @param limit - maximum entries to answer with.
 * @returns the matching entries, most relevant first.
 * @throws Error when the account is not authorized; the message names the missing step.
 */
export async function searchDirectory(
  ctx: ServiceContext | undefined,
  config: CredentialConfig,
  account: string,
  query: string,
  logger: LeveledLogger,
  limit = DEFAULT_LIMIT,
): Promise<DirectoryEntry[]> {
  const text = query.trim()
  return withAuthorizedClient(ctx, config, account, logger, async client =>
    text === '' ? await browse(client, limit) : await search(client, text, limit),
  )
}

/** Address book plus recent chats, for an empty query. */
async function browse(client: TelegramClient, limit: number): Promise<DirectoryEntry[]> {
  const [contacts, dialogs] = await Promise.all([
    client.getContacts().catch(() => []),
    collectDialogs(client, limit).catch(() => []),
  ])
  const people = contacts.map(userEntry).filter((entry): entry is DirectoryEntry => entry !== undefined)
  const chats = dialogs.map(peerEntry).filter((entry): entry is DirectoryEntry => entry !== undefined)
  // Alternate people and chats so a long address book does not fill the page and hide every recent
  // conversation (or the reverse); unique() then removes repeats and the caller applies the limit.
  const mixed: DirectoryEntry[] = []
  for (let index = 0; index < Math.max(people.length, chats.length); index++) {
    if (index < people.length) mixed.push(people[index]!)
    if (index < chats.length) mixed.push(chats[index]!)
  }
  return unique(mixed).slice(0, limit)
}

/**
 * Read the account's most recent conversations, newest first.
 *
 * Both kinds are kept: a group is something a rule admits messages from, and a person the account
 * talks to but never added to its address book is exactly the sender a white list is for.
 */
async function collectDialogs(client: TelegramClient, limit: number): Promise<Peer[]> {
  const peers: Peer[] = []
  for await (const dialog of client.iterDialogs({ limit })) {
    peers.push(dialog.peer)
    if (peers.length >= limit) break
  }
  return peers
}

/** One recent conversation, or undefined for a peer this module cannot address. */
function peerEntry(peer: Peer): DirectoryEntry | undefined {
  if (peer instanceof Chat) return chatEntry(peer)
  if (peer instanceof User) return userEntry(peer)
  // An anonymous sender carries no id a rule could store.
  return undefined
}

/** Ask Telegram to search peers by name. */
async function search(client: TelegramClient, query: string, limit: number): Promise<DirectoryEntry[]> {
  // `contacts.search` answers people and chats the account can see. `_` is the method name, which
  // the client resolves against its schema, so no generated constructor is needed here.
  const answer = await client.call({ _: 'contacts.search', q: query, limit } as never) as unknown as {
    users?: never[]
    chats?: never[]
  }
  const peers = PeersIndex.from(answer)
  const entries: (DirectoryEntry | undefined)[] = []
  for (const raw of peers.users.values()) entries.push(userEntry(new User(raw)))
  for (const raw of peers.chats.values()) entries.push(chatEntry(new Chat(raw)))
  return unique(entries).slice(0, limit)
}

/** Drop absent and repeated entries, keeping the first occurrence of each id. */
function unique(entries: (DirectoryEntry | undefined)[]): DirectoryEntry[] {
  const seen = new Set<string>()
  const kept: DirectoryEntry[] = []
  for (const entry of entries) {
    if (entry === undefined || seen.has(entry.id)) continue
    seen.add(entry.id)
    kept.push(entry)
  }
  return kept
}

/** One sender, or undefined for a deleted account. */
function userEntry(user: User): DirectoryEntry | undefined {
  if (user.isDeleted) return undefined
  const username = user.username ?? ''
  return {
    kind: 'user',
    id: String(user.id),
    title: user.displayName || (username === '' ? String(user.id) : `@${username}`),
    username,
    group: false,
  }
}

/**
 * One chat, or undefined for a chat this account cannot post to.
 *
 * A banned or forbidden chat still answers with an id, but admitting it would store a rule that can
 * never deliver: the same reason a deleted user is dropped.
 */
function chatEntry(chat: Chat): DirectoryEntry | undefined {
  if (chat.isBanned) return undefined
  return {
    kind: 'chat',
    id: String(chat.id),
    title: chat.displayName,
    username: chat.username ?? '',
    group: true,
  }
}
