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

/** One `contacts.search` request the directory sent. */
export interface SearchRequest {
  /** Method name; `contacts.search` for the only call the directory makes. */
  _: string
  /** Query the operator typed, already trimmed. */
  q: string
  /** Largest answer the caller asked for. */
  limit: number
}

/** One answer to `contacts.search`. */
export interface SearchAnswer {
  /** People the search matched. */
  users?: tl.TypeUser[]
  /** Chats the search matched. */
  chats?: tl.TypeChat[]
}

/** The MTProto surface `directory` reads from the client it opens. */
export interface DirectoryClient {
  /** @returns the account's address book. */
  getContacts(): Promise<User[]>
  /** @param options - how many recent dialogs to walk. @returns one dialog at a time. */
  iterDialogs(options: { limit: number }): AsyncIterable<{ peer: Chat | User }>
  /** @param request - the search to run. @returns the peers it matched. */
  call(request: SearchRequest): Promise<SearchAnswer>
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

let installed: DirectoryClient | undefined

/**
 * Install the client the next search runs against.
 *
 * @param client - the stand-in, or undefined to make the factory report a test that forgot to set one.
 */
export function useClient(client: DirectoryClient | undefined): void {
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
  run: (client: DirectoryClient) => Promise<T>,
): Promise<T> {
  authorizedCalls.push({ ctx, config, account, logger })
  if (installed === undefined) {
    throw new Error('测试没有注入假 client：先调用 useClient(...)')
  }
  return await run(installed)
}
