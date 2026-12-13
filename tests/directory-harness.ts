/**
 * Fixtures for the directory tests: raw TL peers, a fake client, and the hook that supplies it.
 *
 * `directory` calls `withAuthorizedClient`, which reads a stored grant and opens an MTProto
 * connection. The tests replace that module with `fake-authorized-client` through a resolve hook,
 * so the mapping under test runs against peers a test wrote and nothing connects.
 *
 * @module dsh-im-telegram-userbot/tests/directory-harness
 */

import { registerHooks } from 'node:module'

import { Chat, Long, User, type tl } from '@mtcute/core'

import type { DirectoryClient, SearchAnswer, SearchRequest } from './fake-authorized-client.ts'

/** File the directory module under test is built to. */
const DIRECTORY_URL = new URL('../lib/directory.js', import.meta.url).href

/** Module the substitute lives in. */
const FAKE_URL = new URL('./fake-authorized-client.ts', import.meta.url).href

/**
 * Point `lib/directory.js`'s client factory at the fake.
 *
 * The hook only rewrites that one import, so a test can still import the real
 * `lib/authorized-client.js` for its own assertions. It must run before the directory module is
 * imported, which is why a test imports `lib/directory.js` dynamically.
 */
export function installFakeAuthorizedClient(): void {
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const resolved = nextResolve(specifier, context)
      if (context.parentURL === DIRECTORY_URL && resolved.url.endsWith('/lib/authorized-client.js')) {
        return { ...resolved, url: FAKE_URL, shortCircuit: true }
      }
      return resolved
    },
  })
}

/** Fields of a `user` the picker reads. */
export interface UserFields {
  /** Given name the title falls back to. */
  firstName?: string
  /** Family name appended to the given name. */
  lastName?: string
  /** Username the entry carries without the `@`. */
  username?: string
  /** Whether Telegram reports the account as deleted. */
  deleted?: boolean
}

/**
 * Build one decoded `user`.
 *
 * @param id - Telegram user id.
 * @param fields - the fields the picker reads.
 * @returns the raw peer.
 */
export function rawUser(id: number, fields: UserFields = {}): tl.RawUser {
  return { _: 'user', id, ...fields }
}

/**
 * Build one decoded basic group.
 *
 * @param id - chat id, without the mark the adapter adds.
 * @param title - name the picker shows.
 * @returns the raw peer.
 */
export function rawChat(id: number, title: string): tl.RawChat {
  return {
    _: 'chat',
    id,
    title,
    photo: { _: 'chatPhotoEmpty' },
    participantsCount: 1,
    date: 1_700_000_000,
    version: 0,
  }
}

/** Fields of a `channel` the picker reads. */
export interface ChannelFields {
  /** Username the entry carries without the `@`. */
  username?: string
  /** Whether the channel is a supergroup. */
  megagroup?: boolean
}

/**
 * Build one decoded channel or supergroup.
 *
 * @param id - channel id, without the mark the adapter adds.
 * @param title - name the picker shows.
 * @param fields - the fields the picker reads.
 * @returns the raw peer.
 */
export function rawChannel(id: number, title: string, fields: ChannelFields = {}): tl.RawChannel {
  return {
    _: 'channel',
    id,
    title,
    photo: { _: 'chatPhotoEmpty' },
    date: 1_700_000_000,
    accessHash: Long.fromNumber(123456789),
    ...fields,
  }
}

/**
 * Build one basic group the account was banned from.
 *
 * @param id - chat id.
 * @param title - name Telegram still reports.
 * @returns the raw peer.
 */
export function rawChatForbidden(id: number, title: string): tl.RawChatForbidden {
  return { _: 'chatForbidden', id, title }
}

/**
 * Build one channel the account cannot read.
 *
 * @param id - channel id.
 * @param title - name Telegram still reports.
 * @returns the raw peer.
 */
export function rawChannelForbidden(id: number, title: string): tl.RawChannelForbidden {
  return { _: 'channelForbidden', id, accessHash: Long.fromNumber(123456789), title }
}

/** What one test wants the fake client to answer with. */
export interface FakeClientData {
  /** Address book the client reports. */
  contacts?: tl.TypeUser[]
  /** Recent chats, each the peer of one dialog, newest first. */
  dialogs?: tl.TypeChat[]
  /** Recent dialogs whose peer is a person rather than a chat. */
  userDialogs?: tl.TypeUser[]
  /** What `contacts.search` answers. */
  searchAnswer?: SearchAnswer
  /** Message `getContacts` rejects with. */
  contactsError?: string
  /** Message `iterDialogs` rejects with. */
  dialogsError?: string
  /** Message `contacts.search` rejects with. */
  searchError?: string
}

/** What the fake client recorded while the directory used it. */
export interface FakeClientCalls {
  /** How many times the address book was read. */
  contacts: number
  /** The limits each dialog walk asked for. */
  dialogLimits: number[]
  /** Every search the directory ran. */
  searches: SearchRequest[]
}

/**
 * Build a client that answers from the data a test supplies.
 *
 * @param data - what the client answers with, and which calls fail.
 * @returns the client and the record of what the directory asked it.
 */
export function fakeClient(data: FakeClientData = {}): { client: DirectoryClient; calls: FakeClientCalls } {
  const calls: FakeClientCalls = { contacts: 0, dialogLimits: [], searches: [] }
  const peers: { peer: Chat | User }[] = [
    ...(data.dialogs ?? []).map(raw => ({ peer: new Chat(raw) })),
    ...(data.userDialogs ?? []).map(raw => ({ peer: new User(raw) })),
  ]
  return {
    calls,
    client: {
      async getContacts(): Promise<User[]> {
        calls.contacts += 1
        if (data.contactsError !== undefined) throw new Error(data.contactsError)
        return (data.contacts ?? []).map(raw => new User(raw))
      },
      async *iterDialogs(options: { limit: number }): AsyncGenerator<{ peer: Chat | User }> {
        calls.dialogLimits.push(options.limit)
        if (data.dialogsError !== undefined) throw new Error(data.dialogsError)
        for (const dialog of peers) yield dialog
      },
      async call(request: SearchRequest): Promise<SearchAnswer> {
        calls.searches.push(request)
        if (data.searchError !== undefined) throw new Error(data.searchError)
        return { _: 'contacts.search', ...data.searchAnswer } as SearchAnswer
      },
    },
  }
}
