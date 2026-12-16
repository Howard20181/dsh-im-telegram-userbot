/**
 * The substitute for `lib/authorized-client.js` in the directory tests.
 *
 * `directory` opens its own MTProto client through `withAuthorizedClient`, which reads a stored
 * grant and connects. A test cannot exercise the mapping without either a grant and a socket or a
 * stand-in for that module, so `directory-harness` points the module at this file and the tests
 * install the client they want. Nothing here reaches Telegram.
 *
 * @module dsh-im-telegram-userbot/tests/fake-authorized-client
 */

import type { Chat, tl, User } from '@mtcute/core'

/** One `contacts.addContact` request the contact module sent. */
export interface AddContactRequest {
  /** Who to add or rename, as the module resolved it. */
  userId: unknown
  /** First name to store. */
  firstName: string
  /** Last name to store, when the caller passed one. */
  lastName?: string
  /** Whether the account shares its own number; a write that omits this is a defect. */
  sharePhone?: boolean
}

/** One `contacts.block` or `contacts.unblock` request. */
export interface BlockRequest {
  /** Method name. */
  _: string
  /** Who the write is about. */
  id: unknown
}

/**
 * One raw call a module sent.
 *
 * `q` and `limit` are the members the directory's search sets; every call carries a method name, so
 * a test can tell which one it is looking at.
 */
export interface SearchRequest {
  /** Method name. */
  _: string
  /** Query the directory searched for, when the call was a search. */
  q?: string
  /** Largest answer the caller asked for. */
  limit?: number
}

/** One answer to `contacts.search`. */
export interface SearchAnswer {
  /** People the search matched. */
  users?: tl.TypeUser[]
  /** Chats the search matched. */
  chats?: tl.TypeChat[]
}

/**
 * The raw `client.call` surface both modules use.
 *
 * One member rather than one per module: the two modules call different methods, and a test that
 * declares its own narrower signature cannot satisfy an intersection of the two.
 */
export type RawCall = (request: { _: string } & Record<string, unknown>) => Promise<{
  users?: unknown[]
  chats?: unknown[]
}>

/** The MTProto surface `directory` reads from the client it opens. */
export interface DirectoryClient {
  /** @returns the account's address book. */
  getContacts(): Promise<User[]>
  /** @param options - how many recent dialogs to walk. @returns one dialog at a time. */
  iterDialogs(options: { limit: number }): AsyncIterable<{ peer: Chat | User }>
  /** @param request - the search to run. @returns the peers it matched. */
  call: RawCall
}

/**
 * The MTProto surface `contacts` reads from the client it opens.
 *
 * Separate from {@link DirectoryClient} so each test file installs only what its module calls; the
 * shared substitute hands whatever it was given to the module under test.
 */
export interface ContactsClient {
  /** @returns the account's address book. */
  getContacts(): Promise<User[]>
  /** @param request - the contact to add or rename. @returns the person as stored. */
  addContact(request: AddContactRequest): Promise<User>
  /** @param userIds - who to remove. @returns the people Telegram confirmed. */
  deleteContacts(userIds: unknown[]): Promise<User[]>
  /** @param id - who to block. */
  blockUser(id: unknown): Promise<void>
  /** @param id - who to unblock. */
  unblockUser(id: unknown): Promise<void>
  /** @param id - who to read. @returns the person. */
  getUser(id: unknown): Promise<User>
  /** @param request - a raw call, used for the block list. @returns its answer. */
  call: RawCall
}

/** One call the directory made through the client factory. */
export interface AuthorizedCall {
  /** What the directory passed as its plugin context. */
  ctx: unknown
  /** The row configuration, read for the application credentials. */
  config: unknown
  /** The account the search ran as. */
  account: string
  /** The logger the client would have reported through. */
  logger: unknown
}

/** Every call the directory made through the client factory, oldest first. */
export const authorizedCalls: AuthorizedCall[] = []

/** The client a test installed; each test file supplies only the members its module calls. */
type InstalledClient = Partial<DirectoryClient & ContactsClient>

let installed: InstalledClient | undefined

/**
 * Install the client the next search runs against.
 *
 * @param client - the stand-in, or undefined to make the factory report a test that forgot to set one.
 */
export function useClient(client: InstalledClient | undefined): void {
  installed = client
}

/**
 * The stand-in for the module `directory` imports: it hands the callback the installed client.
 *
 * @param ctx - what the directory passed as its plugin context.
 * @param config - the row configuration.
 * @param account - the account the search runs as.
 * @param logger - the logger the client would have reported through.
 * @param run - the work to do with the client.
 * @returns whatever `run` returns.
 * @throws Error when no client is installed, which names the missing test setup.
 */
export async function withAuthorizedClient<T>(
  ctx: unknown,
  config: unknown,
  account: string,
  logger: unknown,
  run: (client: DirectoryClient & ContactsClient) => Promise<T>,
): Promise<T> {
  authorizedCalls.push({ ctx, config, account, logger })
  if (installed === undefined) {
    throw new Error('测试没有注入假 client：先调用 useClient(...)')
  }
  // The installed client is exactly what the module under test calls; a test that leaves one out is
  // the test's own gap, and the failure names the missing member.
  return await run(installed as DirectoryClient & ContactsClient)
}
