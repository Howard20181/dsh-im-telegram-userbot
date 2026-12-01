/**
 * In-process MTProto transport: teleproto holds the user session inside the DSH host process,
 * so the adapter needs no second runtime and no local HTTP bridge.
 *
 * It produces the JSON the decoder consumes (`{type:'message', message:
 * {id, date, chat, sender, text, entities, media, replyToId, threadId}}`), so `decode.js`,
 * `mode.js` and every adapter hook stay unchanged.
 *
 * The session is a teleproto `StringSession` in `state/session.txt`. It can be produced by
 * `scripts/login.mjs`, or imported from an existing Telethon file by
 * `scripts/import-session.mjs` (teleproto' decoder accepts Telethon's session layout, so no
 * re-login is needed).
 *
 * @module dsh-im-telegram-userbot/transport/teleproto
 */

import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { watch, type FSWatcher } from 'node:fs'

import { Api, TelegramClient } from 'teleproto'
import { CustomFile } from 'teleproto/client/uploads'
import { NewMessage, type NewMessageEvent } from 'teleproto/events'
import { StringSession } from 'teleproto/sessions'

import type { ResolvedApiCredentials } from '../credentials.ts'
import type { DescribedEntity, DescribedMedia, DescribedMessage } from '../decode.ts'
import type { LeveledLogger } from '../log.ts'

/** An entity as teleproto reports it: a user, a group, or a channel. */
type TeleprotoEntity = Api.TypeUser | Api.TypeChat

/** An id teleproto hands out as a `big-integer` object. */
interface BigNumberLike {
  /** @returns the id as a JavaScript number. */
  toJSNumber(): number
}

/** The fields teleproto puts on a refused platform call. */
interface TelegramCallError {
  /** The platform's error code, such as `CHAT_WRITE_FORBIDDEN`. */
  errorMessage?: string
  /** The teleproto error class name, such as `FloodWaitError`. */
  className?: string
  /** Seconds the platform asked the caller to wait. */
  seconds?: number
  /** JavaScript error text. */
  message?: string
}

/**
 * Whether a value is a `big-integer` object, whose `toJSNumber` is the id it carries.
 *
 * @param value - candidate.
 * @returns true when the value carries `toJSNumber`.
 */
function isBigNumber(value: unknown): value is BigNumberLike {
  return typeof value === 'object' && value !== null && 'toJSNumber' in value && typeof value.toJSNumber === 'function'
}

/**
 * Plain number of an id teleproto may hand out as a number, a `BigInt`, or a `big-integer` object.
 *
 * @param value - the id or size, already a number.
 * @returns the number.
 */
function num(value: number): number
/**
 * Plain number of an id teleproto may hand out as a number, a `BigInt`, or a `big-integer` object.
 *
 * @param value - the id or size.
 * @returns the number, or undefined when the value carries none.
 */
function num(value: unknown): number | undefined
function num(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value === 'number') return value
  if (typeof value === 'bigint') return Number(value)
  if (isBigNumber(value)) return value.toJSNumber()
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

/**
 * Read one teleproto getter without letting its internals fail the whole message.
 *
 * Some document attributes make `message.file.width` throw inside teleproto (`_fromAttr` calls an
 * `instanceof` on a class that is not exported in that context), and a sticker must still be
 * described as a sticker rather than dropping the message.
 *
 * @param object - the message or file.
 * @param key - the property to read.
 * @returns its value, or undefined when reading it throws.
 */
function safe<T extends object, K extends keyof T>(object: T | undefined | null, key: K): T[K] | undefined {
  try {
    return object?.[key]
  } catch {
    return undefined
  }
}

/**
 * Telegram's marked chat id of a peer: users `+id`, small groups `-id`, channels and
 * supergroups `-100<channelId>`. Computed here (not via teleproto) so the description depends
 * only on the peer's fields.
 *
 * @param peer - teleproto `PeerUser` / `PeerChat` / `PeerChannel`, which always carries one id.
 * @returns the marked id.
 */
function peerId(peer: Api.TypePeer): number
/**
 * Telegram's marked chat id of a peer (see above), for the ids that carry no peer fields.
 *
 * @param peer - a peer, or a bare id such as `message.senderId`.
 * @returns the marked id, or undefined when the value carries no peer id.
 */
function peerId(peer: unknown): number | undefined
function peerId(peer: unknown): number | undefined {
  if (peer === undefined || peer === null) return undefined
  if (typeof peer !== 'object') return undefined
  const user = num('userId' in peer ? peer.userId : undefined)
  if (user !== undefined) return user
  const chat = num('chatId' in peer ? peer.chatId : undefined)
  if (chat !== undefined) return -chat
  const channel = num('channelId' in peer ? peer.channelId : undefined)
  if (channel !== undefined) return Number(-1000000000000n - BigInt(channel))
  return undefined
}

/**
 * The text one log line shows for a failed call.
 *
 * @param error - whatever the call raised.
 * @returns its message, or the value itself when it carries none.
 */
function messageOf(error: unknown): string {
  const message = typeof error === 'object' && error !== null && 'message' in error ? error.message : undefined
  return typeof message === 'string' ? message : String(error)
}

/**
 * A `long` field teleproto serializes from a plain number.
 *
 * teleproto writes `long` through `Helpers.toSignedLittleBuffer`, which accepts a number and
 * produces the bytes a `big-integer` object would; only its declarations name `big-integer`, and
 * this package does not depend on that module. The value is passed through unchanged.
 *
 * The return type is `any` because no type reaches teleproto's `long` from a number without turning
 * it into a `big-integer` object, which would change the value the request carries.
 *
 * @param value - the number or `BigInt` the field carries.
 * @returns the value, ready for a `long` field.
 */
function long(value: number | bigint): any {
  return value
}

/**
 * Read one document row of a sticker or GIF list as the document it carries.
 *
 * Those lists type their rows as `DocumentEmpty | Document`, while `DocumentEmpty` only stands for
 * a file Telegram no longer has; every field read here lives on `Document`.
 *
 * @param document - the list row.
 * @returns the row as a document.
 */
function asDocument(document: Api.TypeDocument): Api.Document {
  return document as Api.Document
}

/** The entity classes that carry a `title`. */
type TitledEntity = Extract<TeleprotoEntity, { className: 'Chat' | 'Channel' | 'ChatForbidden' | 'ChannelForbidden' }>

/**
 * Whether this entity class carries a `title`.
 *
 * @param entity - the entity, or null.
 * @returns true when the entity carries a `title` field.
 */
function isTitled(entity: TeleprotoEntity | null | undefined): entity is TitledEntity {
  return entity !== null && entity !== undefined && 'title' in entity
}

/**
 * The `title` a group or channel carries.
 *
 * @param entity - the entity, or null.
 * @returns the title, or undefined for a class without one.
 */
function titleOf(entity: TeleprotoEntity | null | undefined): string | undefined {
  return isTitled(entity) && typeof entity.title === 'string' ? entity.title : undefined
}

/**
 * The `first last` display a user carries.
 *
 * @param entity - the entity, or null.
 * @returns the two names, empty for a class without them.
 */
function namesOf(entity: TeleprotoEntity | null | undefined): string {
  if (entity === null || entity === undefined) return ''
  const first = 'firstName' in entity && typeof entity.firstName === 'string' ? entity.firstName : ''
  const last = 'lastName' in entity && typeof entity.lastName === 'string' ? entity.lastName : ''
  return [first, last].filter(Boolean).join(' ')
}

/**
 * The public username a user or channel carries.
 *
 * @param entity - the entity, or null.
 * @returns the username, empty for a class without one.
 */
function usernameOf(entity: TeleprotoEntity | null | undefined): string {
  if (entity === null || entity === undefined) return ''
  return 'username' in entity && typeof entity.username === 'string' ? entity.username : ''
}

/**
 * Whether the poster is a bot account.
 *
 * @param entity - the sender, or null.
 * @returns true for a user flagged as a bot.
 */
function isBotOf(entity: TeleprotoEntity | null | undefined): boolean {
  return entity !== null && entity !== undefined && 'bot' in entity ? Boolean(entity.bot) : false
}

/** One Telegram text message carries 4096 characters; `send` splits above this. */
const TEXT_LIMIT = 4000
/** Caption limit of one media message. */
const CAPTION_LIMIT = 1000
/** Messages one history request may ask the platform for. */
const PAGE_LIMIT = 100
/** Messages one `messages` call returns at most, across pages. */
const MAX_HISTORY = 30000
/** How long an uploaded buffer stays available for a retried send. */
const UPLOAD_TTL_MS = 60 * 60 * 1000
/** teleproto entity classes → the platform entity vocabulary the decoder reads. */
const ENTITY_TYPES: Record<string, string> = {
  MessageEntityBold: 'bold',
  MessageEntityItalic: 'italic',
  MessageEntityUnderline: 'underline',
  MessageEntityStrike: 'strike',
  MessageEntityCode: 'code',
  MessageEntityPre: 'pre',
  MessageEntitySpoiler: 'spoiler',
  MessageEntityBlockquote: 'blockquote',
  MessageEntityMention: 'mention',
  MessageEntityMentionName: 'text_mention',
  MessageEntityHashtag: 'hashtag',
  MessageEntityBotCommand: 'bot_command',
  MessageEntityUrl: 'url',
  MessageEntityTextUrl: 'text_link',
  MessageEntityEmail: 'email',
  MessageEntityPhone: 'phone',
  MessageEntityCashtag: 'cashtag',
  MessageEntityCustomEmoji: 'custom_emoji',
}

/** One event on the inbound ring, stamped with the cursor that identifies it. */
export interface TransportEvent {
  /** Event kind; the adapter decodes only `message`. */
  type: string
  /** The described message, as {@link TeleprotoTransport.describe} reports it. */
  message?: DescribedMessage
  /** Ring cursor, which advances on every publish. */
  cursor: number
}

/** The account identity, in the shape every transport reports. */
export interface TransportMe {
  /** Numeric account id; absent while the platform reported none. */
  id?: number
  /** Public username, empty when the account has none. */
  username: string
  /** Given name, empty when the account has none. */
  firstName: string
  /** Family name, empty when the account has none. */
  lastName: string
  /** Display name, built from the two names or the username. */
  name: string
}

/** The session status the adapter adopts. */
export interface TransportStatus {
  /** The authorized account, or null while unauthorized. */
  me: TransportMe | null
  /** Last connection failure, empty when the last attempt succeeded. */
  error: string
  /** Whether a session is signed in. */
  authorized: boolean
}

/** The sign-in state the Plugins card reads. */
export interface TransportLoginState {
  /** `idle` while no session is authorized, `authorized` otherwise. */
  state: string
  /** Last failure, empty when there is none. */
  error: string
  /** The authorized account, or null. */
  me: TransportMe | null
}

/** The credentials this transport connects with: the application pair plus a session. */
export interface TransportCredentials extends ResolvedApiCredentials {
  /** StringSession a resolver found; the configured file is the source when absent. */
  session?: string
}

/** Row configuration fields this transport reads. */
export interface TransportConfig {
  /** File holding the StringSession. */
  sessionStringFile: string
  /** Telegram `api_id` pinned in the row. */
  apiId?: number
  /** Telegram `api_hash` pinned in the row. */
  apiHash?: string
  /** Session text the row carries itself, which wins over the file. */
  sessionValue?: string
  /** Event ring size. */
  eventBuffer?: number
  /** Resolver the plugin supplies so a saved credential pair reaches the next connect. */
  resolveCredentials?: () => Promise<TransportCredentials>
}

/** The plugin context fields this transport reads. */
export interface TransportContext {
  /** Profile logger; a protocol failure has no other trace in the profile. */
  logger: LeveledLogger
}

/** A buffer staged by {@link TeleprotoTransport.upload}, waiting for the `send` that names it. */
export interface StagedUpload {
  /** The bytes. */
  data: Uint8Array
  /** File name the platform shows. */
  name?: string
  /** MIME type the caller named. */
  mime?: string
  /** Staging time, so an hour-old buffer can be dropped. */
  at: number
}

/** One published ring event, before the ring stamps its cursor. */
export type RingEvent = Omit<TransportEvent, 'cursor'>

/** The events after a cursor, the new cursor, and whether the ring dropped any. */
export interface EventPage {
  /** Cursor of the last returned event, or the ring head when nothing was returned. */
  cursor: number
  /** Events newer than the requested cursor, oldest first. */
  events: TransportEvent[]
  /** Whether the requested cursor fell out of the ring, so events were lost. */
  gap: boolean
}

/** Marker fields of one refusal. */
export interface TransportErrorDetails {
  /** How long to wait before retrying. */
  retryAfterMs?: number
  /** Whether the platform already accepted the call. */
  sent?: boolean
}

/** The refusal vocabulary the decoder and `classify` read. */
export type TransportErrorCode =
  | 'flood_wait'
  | 'forbidden'
  | 'not_found'
  | 'bad_request'
  | 'too_large'
  | 'unavailable'
  | 'network'
  | 'timeout'
  | 'platform_error'

/** One refused platform call, in the `code` vocabulary the decoder and `classify` read. */
export class TransportError extends Error {
  /** The refusal category. */
  readonly code: TransportErrorCode

  /** How long the platform asked the caller to wait, when it said. */
  readonly retryAfterMs?: number

  /** Whether the call may have reached the platform before it failed. */
  readonly sent: boolean

  /**
   * @param code - `flood_wait`, `forbidden`, `not_found`, `bad_request`, `unavailable`, `platform_error`.
   * @param message - platform or transport detail.
   * @param details - `sent` marks an unknown outcome.
   */
  constructor(code: TransportErrorCode, message: string, details: TransportErrorDetails = {}) {
    super(message)
    this.name = 'TransportError'
    this.code = code
    this.retryAfterMs = details.retryAfterMs
    this.sent = details.sent ?? false
  }
}

/** Bounded event ring with a monotonic cursor and long-poll waiters. */
export class EventQueue {
  #events: TransportEvent[] = []
  #cursor = 0
  #waiters = new Set<() => void>()
  #limit: number

  /**
   * @param limit - ring size; a value below one means one.
   */
  constructor(limit: number) {
    this.#limit = Math.max(limit, 1)
  }

  /** The cursor of the newest published event, which a consumer stores between polls. */
  get cursor(): number {
    return this.#cursor
  }

  /**
   * @param event - the event; the ring stamps its own cursor.
   */
  publish(event: RingEvent): void {
    this.#cursor += 1
    this.#events.push({ ...event, cursor: this.#cursor })
    if (this.#events.length > this.#limit) this.#events.shift()
    for (const waiter of this.#waiters) waiter()
    this.#waiters.clear()
  }

  /**
   * @param after - last handled cursor.
   * @returns the events published after it, oldest first.
   */
  since(after: number): TransportEvent[] {
    return this.#events.filter(event => event.cursor > after)
  }

  /**
   * @param after - last handled cursor.
   * @param timeoutMs - how long to block before answering empty.
   * @returns the page.
   */
  async wait(after: number, timeoutMs: number): Promise<EventPage> {
    const deadline = Date.now() + timeoutMs
    while (this.since(after).length === 0) {
      const remaining = deadline - Date.now()
      if (remaining <= 0) break
      await new Promise<void>(resolve => {
        let timer: ReturnType<typeof setTimeout>
        const done = () => { clearTimeout(timer); this.#waiters.delete(done); resolve() }
        timer = setTimeout(done, remaining)
        this.#waiters.add(done)
      })
    }
    const events = this.since(after)
    const cursor = events.length > 0 ? events[events.length - 1].cursor : Math.max(after, this.#cursor)
    const oldest = this.#events.length > 0 ? this.#events[0].cursor : this.#cursor
    return { cursor, events, gap: after !== 0 && after < oldest - 1 }
  }
}

/** teleproto MTProto transport: one client in the host process. */
export class TeleprotoTransport {
  /** Resolved adapter configuration. */
  config: TransportConfig

  /** Plugin context, for the logger. */
  ctx: TransportContext

  /** Inbound event ring. */
  queue: EventQueue

  /** The client, while one is connected. */
  client: TelegramClient | null

  /** The authorized account, once connected. */
  me: Api.User | null

  /** Last connection failure, in the text the Plugins card shows. */
  error: string

  /** Entity cache, keyed by marked peer id. */
  entities: Map<string, TeleprotoEntity>

  /** Staged uploads, keyed by token. */
  uploads: Map<string, StagedUpload>

  /** The listener registered on the client, so `stop` can remove it. */
  handler: ((event: NewMessageEvent) => void) | null

  /** Watcher on the session file: dropping in another session switches the account. */
  watcher: FSWatcher | null

  /** Account-switch listeners. */
  listeners: Set<(status: TransportStatus) => void>

  /** In-flight reconnect, so a burst of session-file events reconnects once. */
  reconnecting: Promise<TransportStatus> | null

  /** Credentials resolved for this connection attempt. */
  credentials?: TransportCredentials

  /**
   * @param config - resolved adapter configuration.
   * @param ctx - plugin context, for the logger.
   */
  constructor(config: TransportConfig, ctx: TransportContext) {
    this.config = config
    this.ctx = ctx
    this.queue = new EventQueue(config.eventBuffer ?? 2000)
    this.client = null
    this.me = null
    this.error = ''
    this.entities = new Map()
    this.uploads = new Map()
    this.handler = null
    this.watcher = null
    this.listeners = new Set()
    this.reconnecting = null
  }

  /**
   * Follow account switches: the handler receives the new session status whenever the
   * session file changes and the transport reconnects with it.
   *
   * @param listener - called after each successful switch.
   * @returns stops following.
   */
  onSessionChange(listener: (status: TransportStatus) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** A new account can be signed in from a loopback page this transport owns. */
  supportsNewAccountLogin = true

  /**
   * The account identity, in the shape every transport reports.
   *
   * @returns the identity, or null while unauthorized.
   */
  #me(): TransportMe | null {
    if (this.me === null) return null
    const name = [this.me.firstName, this.me.lastName].filter(Boolean).join(' ') || this.me.username || String(this.me.id)
    return {
      id: num(this.me.id),
      username: this.me.username ?? '',
      firstName: this.me.firstName ?? '',
      lastName: this.me.lastName ?? '',
      name,
    }
  }

  /**
   * Connect the stored session.
   *
   * @returns the session status.
   */
  async start(): Promise<TransportStatus> {
    // Resolved per attempt: credentials saved on the Plugins page reach the next connect without
    // a plugin restart, and a missing pair reports exactly which entry is absent.
    if (typeof this.config.resolveCredentials === 'function') {
      try {
        const resolved = await this.config.resolveCredentials()
        this.credentials = resolved
      } catch (error) {
        this.error = `读取 api_id / api_hash 失败：${messageOf(error)}`
        this.ctx.logger.warn(`[telegram] ${this.error}`)
        return this.status()
      }
    } else {
      this.credentials = { apiId: this.config.apiId, apiHash: this.config.apiHash, source: 'config' }
    }
    const apiId = this.credentials?.apiId
    const apiHash = this.credentials?.apiHash
    if (typeof apiId !== 'number' || !Number.isFinite(apiId) || typeof apiHash !== 'string' || apiHash === '') {
      this.error = '缺少 api_id / api_hash：在插件页 Telegram 卡片点「设置 API 凭据」填入'
      this.ctx.logger.warn(`[telegram] ${this.error}`)
      return this.status()
    }
    // A resolver may carry the session itself (the plugin reads it from the credential store);
    // without one, the configured file is still the source, which is how the scripts use this
    // transport directly.
    let stored = typeof this.credentials?.session === 'string'
      ? this.credentials.session.trim()
      : (typeof this.config.sessionValue === 'string' ? this.config.sessionValue.trim() : '')
    const path = this.config.sessionStringFile
    if (stored === '') {
      try {
        stored = (await readFile(path, 'utf8')).trim()
      } catch {
        this.error = `凭据里没有会话，也没有找到 ${path}：在插件页登录一个账号，或运行 scripts/login.mjs`
        this.ctx.logger.warn(`[telegram] ${this.error}`)
        return this.status()
      }
    }
    if (stored === '') {
      this.error = '会话为空'
      return this.status()
    }
    this.client = new TelegramClient(new StringSession(stored), apiId, apiHash, {
      connectionRetries: 5,
      autoReconnect: true,
    })
    try {
      await this.client.connect()
      this.me = await this.client.getMe()
    } catch (error) {
      this.error = `连接 Telegram 失败：${messageOf(error)}`
      this.ctx.logger.warn(`[telegram] ${this.error}`)
      return this.status()
    }
    this.handler = event => { void this.handleEvent(event) }
    this.client.addEventHandler(this.handler, new NewMessage({ incoming: true }))
    this.error = ''
    const me = this.#me()
    this.ctx.logger.info(`[telegram] connected as ${me?.id} (@${me?.username || '-'})`)
    this.#watchSession()
    return this.status()
  }

  /** Reconnect when the session file is replaced, so switching accounts needs no reload. */
  #watchSession(): void {
    if (this.watcher !== null) return
    try {
      this.watcher = watch(this.config.sessionStringFile, () => { void this.reconnect() })
      this.watcher.on('error', () => { /* a missing file is reported by the next start */ })
    } catch {
      // The file cannot be watched here; switching then needs a reload, which the docs say.
      this.watcher = null
    }
  }

  /**
   * Re-read the session file and adopt whatever account it holds.
   *
   * @returns the status after the switch.
   */
  async reconnect(): Promise<TransportStatus> {
    // Editor saves and file copies fire several events; one reconnect per burst is enough.
    this.reconnecting ??= (async (): Promise<TransportStatus> => {
      await new Promise(resolve => setTimeout(resolve, 500))
      const previous = this.me === null ? '' : String(num(this.me.id))
      this.ctx.logger.info('[telegram] the session file changed; reconnecting')
      await this.stop()
      const status = await this.start()
      const current = status.me === null ? '' : String(status.me.id)
      if (status.me !== null && current !== previous) {
        this.ctx.logger.info(`[telegram] switched to ${current} (@${status.me.username || '-'})`)
      }
      for (const listener of this.listeners) {
        try {
          listener(status)
        } catch (error) {
          this.ctx.logger.warn(`[telegram] session listener failed: ${messageOf(error)}`)
        }
      }
      return status
    })().finally(() => { this.reconnecting = null })
    return this.reconnecting
  }

  /** Drop the client and its handler. */
  async stop(): Promise<void> {
    if (this.watcher !== null) {
      this.watcher.close()
      this.watcher = null
    }
    const client = this.client
    this.client = null
    this.me = null
    if (client !== null) {
      if (this.handler !== null) client.removeEventHandler(this.handler, new NewMessage({}))
      // `destroy` also ends the internal ping loop; `disconnect` alone leaves it running and
      // it reports a TIMEOUT to the console long after the plugin is gone.
      await (client.destroy?.() ?? client.disconnect()).catch(() => {})
    }
  }

  /** @returns the session status. */
  status(): TransportStatus {
    return { me: this.#me(), error: this.error, authorized: this.me !== null }
  }

  /** No browser page in this transport: the session file is the authorization. */
  loginUrl(): null {
    return null
  }

  /**
   * The card reads this to explain what to do when no session exists.
   *
   * @returns the sign-in state.
   */
  async loginState(): Promise<TransportLoginState> {
    return { state: this.me === null ? 'idle' : 'authorized', error: this.error, me: this.#me() }
  }

  /**
   * Nothing to cancel: there is no login conversation in this transport.
   *
   * @returns the sign-in state after the no-op.
   */
  async cancelLogin(): Promise<{ state: string }> {
    return { state: 'idle' }
  }

  /**
   * Long-poll the inbound ring.
   *
   * @param after - last handled cursor.
   * @param timeoutMs - how long to block.
   * @returns the events after that cursor, the new cursor, and whether the ring dropped any.
   */
  async events(after: number, timeoutMs: number): Promise<EventPage> {
    return this.queue.wait(after, timeoutMs)
  }

  // -- inbound ---------------------------------------------------------------------------------------------

  /**
   * Handle one teleproto event envelope: `event.message` is the platform message.
   *
   * @param event - the envelope teleproto hands to a listener.
   * @returns resolves once the message is on the ring.
   */
  async handleEvent(event: { message?: Api.Message }): Promise<void> {
    await this.#publish(event?.message)
  }

  /**
   * Describe one inbound message and publish it on the ring.
   *
   * @param message - the platform message, when the envelope carried one.
   */
  async #publish(message: Api.Message | undefined): Promise<void> {
    if (message === undefined || message === null) return
    try {
      this.queue.publish({ type: 'message', message: await this.describe(message) })
    } catch (error) {
      this.ctx.logger.warn(`[telegram] cannot describe an inbound message: ${messageOf(error)}`)
    }
  }

  /**
   * The platform message JSON the decoder consumes, produced from a teleproto `Api.Message`.
   *
   * @param message - teleproto message.
   * @returns `{id, date, chat, sender, text, entities, media, replyToId?, threadId?}`
   */
  async describe(message: Api.Message): Promise<DescribedMessage> {
    const chatId = peerId(message.peerId)
    // A paged read already ships its senders alongside the messages, so the resolved objects are
    // reused instead of asking the platform once per message; that per-message lookup is what
    // turned a 2500-message page into minutes of round trips.
    const chat = message.chat ?? await this.#entity(message.peerId)
    const sender = message.senderId === undefined
      ? null
      : message.sender ?? await this.#entity(message.senderId)
    const described: DescribedMessage = {
      id: num(message.id),
      date: (num(message.date) ?? 0) * 1000,
      chat: {
        id: chatId,
        kind: chat?.className === 'User' ? 'user' : chat?.className === 'Channel' ? 'channel' : 'group',
        title: chat === null || chat === undefined
          ? String(chatId)
          : titleOf(chat) ?? namesOf(chat),
        // A public channel's username is the identity a `t.me/<username>/<id>` link needs.
        username: usernameOf(chat),
      },
      sender: {
        id: num(sender?.id) ?? peerId(message.senderId) ?? chatId,
        // An anonymous admin posts as the chat itself, so the chat title is the fallback name.
        name: titleOf(sender) ?? (namesOf(sender) || titleOf(chat) || String(chatId)),
        username: usernameOf(sender),
        isBot: isBotOf(sender),
        // Nothing in the update names the poster: Telegram hides it and the rank is not carried.
        ...(message.fromId === undefined || message.fromId === null ? { anonymous: true } : {}),
        // A hidden poster still signs with their rank here, which the admin list can resolve.
        ...(typeof message.postAuthor === 'string' && message.postAuthor !== '' ? { rank: message.postAuthor } : {}),
      },
      // `message` is the raw text; `text` re-renders entities and is empty on some responses.
      text: message.message ?? '',
      entities: (message.entities ?? []).map(entity => {
        const type: string | undefined = ENTITY_TYPES[entity.className]
        const item: Partial<DescribedEntity> = { type, offset: entity.offset, length: entity.length }
        if (entity.className === 'MessageEntityMentionName' || entity.className === 'InputMessageEntityMentionName') {
          item.userId = num(entity.userId)
        }
        if (entity.className === 'MessageEntityTextUrl') item.url = entity.url
        return item
      }).filter((entity): entity is DescribedEntity => entity.type !== undefined),
      media: this.#media(message),
    }
    if (message.replyToMsgId !== undefined) described.replyToId = num(message.replyToMsgId)
    const threadId = this.#threadId(message)
    if (threadId !== undefined) described.threadId = threadId
    return described
  }

  /**
   * Topic placement id of a forum message, when it has one.
   *
   * @param message - teleproto message.
   * @returns the topic id, or undefined when the message is not placed in one.
   */
  #threadId(message: Api.Message): number | undefined {
    const header = message.replyTo
    if (header === undefined || header === null) return undefined
    if (header.replyToTopId !== undefined) return num(header.replyToTopId)
    if (header.forumTopic === true && header.replyToMsgId !== undefined) return num(header.replyToMsgId)
    return undefined
  }

  /**
   * Media metadata, or null.
   *
   * @param message - teleproto message.
   * @returns the media block, or null when the message carries none.
   */
  #media(message: Api.Message): DescribedMedia | null {
    const file = safe(message, 'file')
    let kind: string
    if (safe(message, 'photo') !== undefined) kind = 'photo'
    else if (safe(message, 'sticker') !== undefined) kind = 'sticker'
    else if (safe(message, 'gif') !== undefined) kind = 'animation'
    else if (safe(message, 'videoNote') !== undefined) kind = 'video_note'
    else if (safe(message, 'video') !== undefined) kind = 'video'
    else if (safe(message, 'voice') !== undefined) kind = 'voice'
    else if (safe(message, 'audio') !== undefined) kind = 'audio'
    else if (safe(message, 'document') !== undefined) kind = 'document'
    else return null
    const media: { kind: string } & Record<string, unknown> = { kind }
    const fields: Array<[string, unknown]> = [
      ['name', safe(file, 'name')], ['mime', safe(file, 'mimeType')], ['size', num(safe(file, 'size'))],
      ['width', num(safe(file, 'width'))], ['height', num(safe(file, 'height'))], ['duration', num(safe(file, 'duration'))],
    ]
    for (const [key, value] of fields) {
      if (value !== undefined && value !== null && value !== 0) media[key] = value
    }
    return media
  }

  /**
   * Cached entity lookup; a failed lookup is `null`, never an exception.
   *
   * @param peer - the peer whose entity is wanted; teleproto also accepts a bare sender id.
   * @returns the cached or fetched entity, or null.
   */
  async #entity(peer: Api.TypeEntityLike | undefined | null): Promise<TeleprotoEntity | null> {
    if (peer === undefined || peer === null) return null
    // Key by the marked id: two different peers stringify to the same `[object Object]`.
    const key = String(peerId(peer) ?? peer)
    if (this.entities.has(key)) return this.entities.get(key) ?? null
    try {
      const entity = await this.client!.getEntity(peer)
      this.entities.set(key, entity)
      return entity
    } catch {
      return null
    }
  }

  // -- outbound --------------------------------------------------------------------------------------------

  /**
   * Resolve a chat to the input peer a platform call needs.
   *
   * @param chatId - numeric id or `@username`.
   * @returns the input peer.
   * @throws when the chat cannot be resolved.
   */
  async #input(chatId: number | string): Promise<Api.TypeInputPeer> {
    try {
      return await this.client!.getInputEntity(chatId)
    } catch (error) {
      throw new TransportError('bad_request', `无法解析会话 ${chatId}：${messageOf(error)}`)
    }
  }

  /**
   * Send text and/or one staged upload.
   *
   * @param body - `{chatId, html?, text?, replyTo?, threadId?, silent?, mediaToken?, mediaKind?}`.
   * @returns `{chatId, messageId, messageIds, date}`.
   */
  async send(body: {
    chatId: number
    html?: string
    text?: string
    replyTo?: number
    threadId?: number
    silent?: boolean
    mediaToken?: string
    mediaKind?: string
    linkPreview?: boolean
  }): Promise<{ chatId: number; messageId: number; messageIds: number[]; date: number }> {
    const entity = await this.#input(body.chatId)
    const replyTo = body.replyTo
    const topMsgId = body.threadId !== undefined && body.threadId !== body.replyTo ? body.threadId : undefined
    const messageIds: number[] = []
    const staged = body.mediaToken === undefined ? null : this.#staged(body.mediaToken)
    if (staged !== null) {
      const caption = (body.html || body.text || '').slice(0, CAPTION_LIMIT)
      const sent = await this.#call(() => this.client!.sendFile(entity, {
        // teleproto reads the staged bytes through `Uint8Array` only (`length` and `slice`), so a
        // plain byte view is what its `Buffer` parameter receives here.
        file: new CustomFile(staged.name ?? 'file.bin', staged.data.length, '', staged.data as Buffer),
        caption: caption || undefined,
        parseMode: body.html ? 'html' : undefined,
        replyTo,
        topMsgId,
        silent: Boolean(body.silent),
        forceDocument: !['photo', 'video', 'animation'].includes(body.mediaKind ?? 'document'),
      }))
      messageIds.push(num(sent.id))
    } else {
      const parts = this.#split(body.html || body.text || '')
      for (const [index, part] of parts.entries()) {
        const sent = await this.#call(() => this.client!.sendMessage(entity, {
          message: part,
          parseMode: body.html ? 'html' : undefined,
          replyTo: index === 0 ? replyTo : undefined,
          topMsgId,
          silent: Boolean(body.silent),
          linkPreview: body.linkPreview !== false,
        }))
        messageIds.push(num(sent.id))
      }
    }
    if (messageIds.length === 0) throw new TransportError('platform_error', '没有发送任何消息')
    return { chatId: body.chatId, messageId: messageIds[messageIds.length - 1], messageIds, date: Date.now() }
  }

  /**
   * Split a body on line boundaries.
   *
   * @param text - the body.
   * @returns the parts, each within one message's text limit.
   */
  #split(text: string): string[] {
    if (text.length <= TEXT_LIMIT) return [text]
    const parts: string[] = []
    let rest = text
    while (rest.length > TEXT_LIMIT) {
      let cut = rest.lastIndexOf('\n', TEXT_LIMIT)
      if (cut <= 0) cut = TEXT_LIMIT
      parts.push(rest.slice(0, cut))
      rest = rest.slice(cut).replace(/^\n+/, '')
    }
    if (rest !== '') parts.push(rest)
    return parts.length === 0 ? [''] : parts
  }

  /**
   * Stage resource bytes for one later `send`.
   *
   * @param data - the bytes.
   * @param meta - the file name and MIME type the platform shows.
   * @returns the token `send` names, plus what was staged.
   */
  async upload(data: Uint8Array, meta: { name?: string; mime?: string } = {}): Promise<{
    token: string
    name?: string
    mime?: string
    size: number
  }> {
    const token = randomBytes(12).toString('hex')
    this.uploads.set(token, { data, name: meta.name, mime: meta.mime, at: Date.now() })
    for (const [key, staged] of this.uploads) {
      if (Date.now() - staged.at > UPLOAD_TTL_MS) this.uploads.delete(key)
    }
    return { token, name: meta.name, mime: meta.mime, size: data.length }
  }

  /**
   * The staged upload behind a token.
   *
   * @param token - the token `upload` returned.
   * @returns the staged bytes.
   * @throws when no staged upload carries that token.
   */
  #staged(token: string): StagedUpload {
    const staged = this.uploads.get(token)
    if (staged === undefined) throw new TransportError('not_found', `unknown upload token ${token}`)
    return staged
  }

  /**
   * Revoke messages for everyone.
   *
   * @param body - `{chatId, messageIds}`.
   * @returns how many messages were revoked.
   */
  async delete(body: { chatId: number; messageIds: number[] }): Promise<{ deleted: number }> {
    const entity = await this.#input(body.chatId)
    const result = await this.#call(() => this.client!.deleteMessages(entity, body.messageIds, { revoke: true }))
    const deleted = Array.isArray(result)
      ? result.reduce(
        (total, item) => total + Number(item?.ptsCount ?? ('pts_count' in item ? item.pts_count : undefined) ?? 0),
        0,
      )
      : 0
    return { deleted: deleted || body.messageIds.length }
  }

  /**
   * Sticker packs installed on the account.
   *
   * @returns one row per pack.
   */
  async stickerSets(): Promise<{ sets: Array<{ shortName: string; title: string; count: number }> }> {
    const all = await this.#call(() => this.client!.invoke(new Api.messages.GetAllStickers({ hash: long(0) })))
    return {
      sets: ('sets' in all ? all.sets : []).map(set => ({
        shortName: set.shortName,
        title: set.title,
        count: num(set.count),
      })),
    }
  }

  /**
   * The stickers of one pack, in pack order, so a caller can pick by index.
   *
   * @param shortName - pack short name.
   * @returns the pack.
   */
  async stickers(shortName: string): Promise<{
    title: string
    stickers: Array<{ index: number; mime?: string; size?: number; emoji: string }>
  }> {
    const set = await this.#call(() => this.client!.invoke(new Api.messages.GetStickerSet({
      stickerset: new Api.InputStickerSetShortName({ shortName }),
      hash: 0,
    })))
    return {
      title: ('set' in set ? set.set?.title : undefined) ?? shortName,
      stickers: ('documents' in set ? set.documents ?? [] : []).map((row, index) => {
        const doc = asDocument(row)
        const sticker = (doc.attributes ?? []).find(
          (attribute): attribute is Api.DocumentAttributeSticker => attribute.className === 'DocumentAttributeSticker',
        )
        return { index, mime: doc.mimeType, size: num(doc.size), emoji: sticker?.alt ?? '' }
      }),
    }
  }

  /**
   * GIFs the account saved, which Telegram fills with the ones it sent recently.
   *
   * @returns one row per GIF, newest first.
   */
  async gifs(): Promise<{
    gifs: Array<{ index: number; mime?: string; size?: number; width?: number; height?: number }>
  }> {
    const saved = await this.#call(() => this.client!.invoke(new Api.messages.GetSavedGifs({ hash: long(0) })))
    return {
      gifs: ('gifs' in saved ? saved.gifs ?? [] : []).map((row, index) => {
        const doc = asDocument(row)
        const size = (doc.attributes ?? []).find(
          (attribute): attribute is Api.DocumentAttributeImageSize => attribute.className === 'DocumentAttributeImageSize',
        )
        return { index, mime: doc.mimeType, size: num(doc.size), width: num(size?.w), height: num(size?.h) }
      }),
    }
  }

  /**
   * Post one already-uploaded document as its own message: a sticker stays a sticker and a
   * GIF stays a GIF because the original attributes travel with it.
   *
   * @param body - what to post.
   * @returns the new message.
   */
  async #sendDocument(body: { chatId: number; doc: Api.Document; caption?: string; replyTo?: number }): Promise<{ messageId: number }> {
    const peer = await this.#input(body.chatId)
    const doc = body.doc
    // The call has always passed the document's own attributes along. teleproto declares no such
    // field on `InputMediaDocument` and serializes only `id`, so the extra property changes
    // nothing on the wire; it is built apart so the literal stays assignable.
    const document = {
      id: new Api.InputDocument({ id: doc.id, accessHash: doc.accessHash, fileReference: doc.fileReference }),
      attributes: doc.attributes,
    }
    const media = new Api.InputMediaDocument(document)
    const sent = await this.#call(() => this.client!.invoke(new Api.messages.SendMedia({
      peer,
      media,
      message: body.caption ?? '',
      randomId: long(randomBytes(8).readBigInt64LE()),
    })))
    // Different layers answer with `UpdateShortSentMessage` or a full `Updates` envelope.
    const updates = 'updates' in sent ? sent.updates : []
    const sentId = updates.find((update): update is Api.UpdateMessageID => update.className === 'UpdateMessageID')
    const posted = updates.find((update): update is Api.UpdateNewMessage => update.className === 'UpdateNewMessage')
    const id = num('id' in sent ? sent.id : undefined)
      ?? num(sentId?.id)
      ?? num(posted?.message?.id)
    if (id === undefined) throw new TransportError('platform_error', '贴纸已提交，但平台没有返回消息编号')
    return { messageId: id }
  }

  /**
   * Send one sticker of an installed pack.
   *
   * @param body - the sticker.
   * @returns the sent message.
   */
  async sendSticker(body: { chatId: number; shortName: string; index: number; caption?: string }): Promise<{ messageId: number }> {
    const set = await this.#call(() => this.client!.invoke(new Api.messages.GetStickerSet({
      stickerset: new Api.InputStickerSetShortName({ shortName: body.shortName }),
      hash: 0,
    })))
    const documents = 'documents' in set ? set.documents ?? [] : []
    const doc = documents[body.index ?? 0]
    if (doc === undefined) {
      throw new TransportError('not_found', `贴纸包 ${body.shortName} 没有第 ${body.index ?? 0} 个贴纸（共 ${documents.length} 个）`)
    }
    return this.#sendDocument({ chatId: body.chatId, doc: asDocument(doc), caption: body.caption })
  }

  /**
   * Send one saved GIF.
   *
   * @param body - the GIF index.
   * @returns the sent message.
   */
  async sendGif(body: { chatId: number; index: number; caption?: string }): Promise<{ messageId: number }> {
    const saved = await this.#call(() => this.client!.invoke(new Api.messages.GetSavedGifs({ hash: long(0) })))
    const documents = 'gifs' in saved ? saved.gifs ?? [] : []
    const doc = documents[body.index ?? 0]
    if (doc === undefined) {
      throw new TransportError('not_found', `没有第 ${body.index ?? 0} 个收藏动图（共 ${documents.length} 个）`)
    }
    return this.#sendDocument({ chatId: body.chatId, doc: asDocument(doc), caption: body.caption })
  }

  /**
   * Bytes of one pack sticker, so a caller can look at what it is about to send.
   *
   * The `emoji` a pack advertises is a hint, not a description; the picture is the only reliable
   * source for what a sticker shows.
   *
   * @param body - which sticker.
   * @returns the image.
   */
  async stickerFile(body: { shortName: string; index: number }): Promise<{
    data: Buffer
    mime: string
    name: string
    emoji: string
  }> {
    const set = await this.#call(() => this.client!.invoke(new Api.messages.GetStickerSet({
      stickerset: new Api.InputStickerSetShortName({ shortName: body.shortName }),
      hash: 0,
    })))
    const row = ('documents' in set ? set.documents ?? [] : [])[body.index ?? 0]
    if (row === undefined) throw new TransportError('not_found', `贴纸包 ${body.shortName} 没有第 ${body.index ?? 0} 个贴纸`)
    const doc = asDocument(row)
    // teleproto dispatches a bare document as well, but types only the media wrapper its dispatcher
    // unwraps again, so the file travels inside one.
    const data = await this.#call(() => this.client!.downloadMedia(new Api.MessageMediaDocument({ document: doc }), {}))
    if (!Buffer.isBuffer(data) || data.length === 0) {
      throw new TransportError('platform_error', `第 ${body.index ?? 0} 个贴纸没有下载到内容`)
    }
    const sticker = (doc.attributes ?? []).find(
      (attribute): attribute is Api.DocumentAttributeSticker => attribute.className === 'DocumentAttributeSticker',
    )
    return {
      data,
      mime: doc.mimeType ?? 'image/webp',
      name: `sticker-${body.shortName}-${body.index ?? 0}`,
      emoji: sticker?.alt ?? '',
    }
  }

  /**
   * Bytes of one saved GIF, for the same reason as {@link stickerFile}.
   *
   * @param body - which GIF.
   * @returns the animation.
   */
  async gifFile(body: { index: number }): Promise<{ data: Buffer; mime: string; name: string }> {
    const saved = await this.#call(() => this.client!.invoke(new Api.messages.GetSavedGifs({ hash: long(0) })))
    const row = ('gifs' in saved ? saved.gifs ?? [] : [])[body.index ?? 0]
    if (row === undefined) throw new TransportError('not_found', `没有第 ${body.index ?? 0} 个收藏动图`)
    const doc = asDocument(row)
    // See {@link stickerFile}: the file travels inside the media wrapper teleproto types.
    const data = await this.#call(() => this.client!.downloadMedia(new Api.MessageMediaDocument({ document: doc }), {}))
    if (!Buffer.isBuffer(data) || data.length === 0) {
      throw new TransportError('platform_error', `第 ${body.index ?? 0} 个动图没有下载到内容`)
    }
    return { data, mime: doc.mimeType ?? 'video/mp4', name: `gif-${body.index ?? 0}` }
  }

  /**
   * What this account may do in a chat, and under which role.
   *
   * Administration is granted per right, not per "is admin": a moderator may hold only
   * `deleteMessages`, and every admin call is refused without the matching right.
   *
   * @param chatId - the chat.
   * @returns the grant.
   */
  async rights(chatId: number): Promise<{
    role: string
    rank: string
    creator: boolean
    rights: Record<string, boolean>
  }> {
    const entity = await this.#call(() => this.client!.getEntity(chatId))
    const participant = await this.#call(() => this.client!.invoke(new Api.channels.GetParticipant({
      channel: entity,
      participant: 'me',
    })))
    const self = participant.participant
    // `adminRights` and `rank` ride on the two administrator classes; a plain member and a banned
    // one carry neither, and holding no right is what their empty grant says.
    const admin = self.className === 'ChannelParticipantCreator' || self.className === 'ChannelParticipantAdmin'
      ? self
      : null
    const adminRights = admin === null ? undefined : admin.adminRights
    return {
      role: self.className,
      rank: admin?.rank ?? '',
      creator: self.className === 'ChannelParticipantCreator',
      rights: adminRights === undefined
        ? {}
        : Object.fromEntries(Object.entries(adminRights).filter(([, value]) => value === true)),
    }
  }

  /**
   * Restrict or release one member.
   *
   * @param body - the change.
   * @returns what was applied.
   */
  async restrict(body: {
    chatId: number
    userId: number | string
    mode?: 'mute' | 'kick' | 'release'
    until?: number
  }): Promise<{ userId: number | string; mode: string }> {
    const entity = await this.#call(() => this.client!.getEntity(body.chatId))
    const mode = body.mode ?? 'mute'
    const untilDate = body.until === undefined ? 0 : Math.floor(Date.now() / 1000) + body.until
    const target = await this.#memberInput(entity, body.userId)
    const denied = mode === 'release' ? {} : {
      sendMessages: true, sendMedia: true, sendStickers: true, sendGifs: true,
      sendGames: true, sendInline: true, embedLinks: true, sendPolls: true,
      changeInfo: true, inviteUsers: true, pinMessages: true,
      ...(mode === 'kick' ? { viewMessages: true } : {}),
    }
    await this.#call(() => this.client!.invoke(new Api.channels.EditBanned({
      channel: entity,
      participant: target,
      bannedRights: new Api.ChatBannedRights({ ...denied, untilDate }),
    })))
    return { userId: body.userId, mode }
  }

  /**
   * Resolve a member to an input peer.
   *
   * A bare user id needs the account's `accessHash`, which only the chat's own member list
   * carries, so the member list is the fallback when the id was never seen before.
   *
   * @param entity - the chat entity.
   * @param userId - numeric id or `@username`.
   * @returns the input peer.
   * @throws when the chat has no such member.
   */
  async #memberInput(entity: Api.TypeEntityLike, userId: number | string): Promise<Api.TypeInputPeer> {
    try {
      return await this.client!.getInputEntity(userId)
    } catch {
      // Fall back to the chat's member list, which carries the access hash.
    }
    const wanted = String(userId).replace(/^@/, '').toLowerCase()
    const users = await this.#call(() => this.client!.getParticipants(entity, { limit: 200 }))
    const found = users.find(user => String(user.id) === wanted || String(user.username ?? '').toLowerCase() === wanted)
    if (found === undefined) {
      throw new TransportError('not_found', `群成员里没有 ${userId}（只在该群成员中查找）`)
    }
    return this.client!.getInputEntity(found)
  }

  /**
   * Pin or unpin one message.
   *
   * @param body - the change.
   * @returns the affected message.
   */
  async pin(body: { chatId: number; messageId: number; unpin?: boolean; silent?: boolean }): Promise<{ messageId: number }> {
    const entity = await this.#call(() => this.client!.getEntity(body.chatId))
    await this.#call(() => this.client!.invoke(new Api.messages.UpdatePinnedMessage({
      peer: entity,
      id: body.messageId,
      silent: body.silent === true,
      unpin: body.unpin === true,
    })))
    return { messageId: body.messageId }
  }

  /**
   * Who reacts to the most messages, and how fast after they are posted.
   *
   * One account reacting to a large share of a chat's messages within seconds of each post is
   * the signature of an auto-reaction client; `date` on each reaction is what makes the lag
   * measurable.
   *
   * @param query - how much history to scan.
   * @returns the report.
   */
  async reactionReport(query: { chatId: number; limit?: number }): Promise<{
    scanned: number
    withReactions: number
    reactors: Array<{
      userId: number
      name: string
      username: string
      count: number
      share: number
      medianLagSeconds?: number
      suspectedBot: boolean
    }>
  }> {
    const entity = await this.#input(query.chatId)
    const total = Math.min(query.limit ?? 500, MAX_HISTORY)
    const posts: Api.Message[] = []
    let cursor = 0
    while (posts.length < total) {
      const page = await this.#call(() => this.client!.invoke(new Api.messages.GetHistory({
        peer: entity, offsetId: cursor, offsetDate: 0, addOffset: 0,
        limit: Math.min(PAGE_LIMIT, total - posts.length), maxId: 0, minId: 0, hash: long(0),
      })))
      const messages = ('messages' in page ? page.messages : [])
        .filter((message): message is Api.Message => message.className === 'Message')
      if (messages.length === 0) break
      posts.push(...messages)
      cursor = messages[messages.length - 1].id
    }

    const byUser = new Map<number, { userId: number; count: number; lags: number[] }>()
    let withReactions = 0
    for (const post of posts) {
      if ((post.reactions?.results ?? []).length === 0) continue
      withReactions += 1
      let listed: Api.messages.MessageReactionsList
      try {
        listed = await this.#call(() => this.client!.invoke(new Api.messages.GetMessageReactionsList({
          peer: entity, id: post.id, limit: 100,
        })))
      } catch {
        continue
      }
      for (const item of listed.reactions ?? []) {
        const userId = item.peerId?.className === 'PeerUser' ? num(item.peerId.userId) : undefined
        if (userId === undefined) continue
        const entry = byUser.get(userId) ?? { userId, count: 0, lags: [] }
        entry.count += 1
        // A reaction without a date yields `NaN` here, which the range check drops as well.
        const lag = num(item.date) - num(post.date)
        if (lag >= 0) entry.lags.push(lag)
        byUser.set(userId, entry)
      }
    }

    const reactors: Array<{
      userId: number
      name: string
      username: string
      count: number
      share: number
      medianLagSeconds?: number
      suspectedBot: boolean
    }> = []
    for (const entry of byUser.values()) {
      const sorted = [...entry.lags].sort((left, right) => left - right)
      const medianLag = sorted.length === 0 ? undefined : sorted[Math.floor(sorted.length / 2)]
      let name = ''
      let username = ''
      try {
        const user = await this.#call(() => this.client!.getEntity(entry.userId))
        name = titleOf(user) ?? namesOf(user)
        username = usernameOf(user)
      } catch {
        name = String(entry.userId)
      }
      const share = withReactions === 0 ? 0 : entry.count / withReactions
      reactors.push({
        userId: entry.userId,
        name,
        username,
        count: entry.count,
        share: Number(share.toFixed(3)),
        medianLagSeconds: medianLag,
        // Coarse on purpose: a bot reacts to most posts almost instantly, a reader does not.
        suspectedBot: share >= 0.6 && medianLag !== undefined && medianLag <= 60,
      })
    }
    reactors.sort((left, right) => right.count - left.count)
    return { scanned: posts.length, withReactions, reactors }
  }

  /**
   * The reactions on one message.
   *
   * @param query - which message.
   * @returns the reactions.
   */
  async reactions(query: { chatId: number; messageId: number }): Promise<{
    counts: Array<{ emoji: string; documentId?: number; count: number }>
    reactors: Array<{ userId?: number; emoji: string; lagSeconds: number | undefined }>
  }> {
    const entity = await this.#input(query.chatId)
    const found = await this.#call(() => this.client!.getMessages(entity, { ids: [query.messageId] }))
    const message = (found ?? [])[0]
    if (message === undefined || message === null) {
      throw new TransportError('not_found', `消息 ${query.messageId} 不存在`)
    }
    const counts = (message.reactions?.results ?? []).map(result => ({
      emoji: result.reaction?.className === 'ReactionEmoji' ? result.reaction.emoticon : '',
      documentId: result.reaction?.className === 'ReactionCustomEmoji' ? num(result.reaction.documentId) : undefined,
      count: num(result.count) ?? 0,
    }))
    let reactors: Array<{ userId?: number; emoji: string; lagSeconds: number | undefined }> = []
    try {
      const listed = await this.#call(() => this.client!.invoke(new Api.messages.GetMessageReactionsList({
        peer: entity, id: query.messageId, limit: 100,
      })))
      reactors = (listed.reactions ?? []).map(item => ({
        userId: item.peerId?.className === 'PeerUser' ? num(item.peerId.userId) : undefined,
        emoji: item.reaction?.className === 'ReactionEmoji' ? item.reaction.emoticon : '',
        lagSeconds: num(item.date) - num(message.date),
      }))
    } catch {
      // A message can accept reactions while answering no peer list; the counts still stand.
    }
    return { counts, reactors }
  }

  /**
   * Rewrite one of this account's messages.
   *
   * @param body - the new content.
   * @returns the edited message.
   */
  async edit(body: { chatId: number; messageId: number; html?: string; text?: string }): Promise<{ messageId: number }> {
    const entity = await this.#input(body.chatId)
    const result = await this.#call(() => this.client!.editMessage(entity, {
      message: body.messageId,
      text: body.html || body.text || '',
      parseMode: body.html ? 'html' : undefined,
    }))
    const id = num(result?.id) ?? body.messageId
    return { messageId: id }
  }

  /**
   * Forward messages from one chat into another, which is how any existing sticker, GIF or
   * album reaches a chat without downloading and re-uploading it.
   *
   * @param body - what to move.
   * @returns the ids the copies got in the target chat.
   */
  async forward(body: { fromChatId: number; toChatId: number; messageIds: number[] }): Promise<{ messageIds: number[] }> {
    const from = await this.#input(body.fromChatId)
    const to = await this.#input(body.toChatId)
    // teleproto takes the target chat as its own argument; passing the peers as one object made the
    // call throw inside this library, which is why the two arguments are spelled out here.
    const sent = await this.#call(() => this.client!.forwardMessages(to, {
      fromPeer: from,
      messages: body.messageIds,
    }))
    return { messageIds: (sent ?? []).map(item => num(item?.id)).filter(id => id !== undefined) }
  }

  /**
   * History in one direction, oldest first: `afterId` reads forward from a message,
   * `beforeId` reads backward from one. A large `limit` is paged because the platform caps
   * one request at 100 messages.
   *
   * @param query - window.
   * @returns described messages.
   */
  async messages(query: {
    chatId: number
    limit?: number
    beforeId?: number
    afterId?: number
    fromSelf?: boolean
  }): Promise<{ messages: DescribedMessage[]; hasMore: boolean }> {
    const entity = await this.#input(query.chatId)
    const total = Math.min(query.limit ?? 50, MAX_HISTORY)
    const collected: Api.Message[] = []
    let before = query.beforeId
    let after = query.afterId
    while (collected.length < total) {
      const limit = Math.min(PAGE_LIMIT, total - collected.length)
      const params: {
        limit: number
        fromUser?: Api.TypeEntityLike
        minId?: number
        reverse?: boolean
        maxId?: number
      } = { limit }
      // `fromUser: 'me'` is how a reply imitates the account's own voice in this chat.
      if (query.fromSelf === true) params.fromUser = 'me'
      if (query.afterId !== undefined) {
        params.minId = after
        params.reverse = true
      } else if (before !== undefined) {
        params.maxId = before
      }
      const page = await this.#call(() => this.client!.getMessages(entity, params))
      const found = page.filter(Boolean)
      if (found.length === 0) break
      collected.push(...found)
      if (query.afterId !== undefined) after = found[found.length - 1].id
      else before = found[found.length - 1].id
      if (found.length < limit) break
    }
    const described = await Promise.all(collected.map(message => this.describe(message)))
    const seen = new Set<number>()
    const unique = described.filter(message => (seen.has(message.id) ? false : (seen.add(message.id), true)))
    unique.sort((left, right) => left.id - right.id)
    return { messages: unique, hasMore: unique.length >= total }
  }

  /**
   * One message, described like an event.
   *
   * @param query - which message.
   * @returns the described message.
   */
  async message(query: { chatId: number; messageId: number }): Promise<{ message: DescribedMessage }> {
    const entity = await this.#input(query.chatId)
    const page = await this.#call(() => this.client!.getMessages(entity, { ids: [query.messageId] }))
    const found = page.find(Boolean)
    if (found === undefined) throw new TransportError('not_found', `找不到消息 ${query.messageId}`)
    return { message: await this.describe(found) }
  }

  /**
   * One page of chat members.
   *
   * @param query - page size and offset.
   * @returns the members, the chat total, and the offset of the next page.
   */
  async members(query: { chatId: number; limit?: number; offset?: number }): Promise<{
    members: Array<{ id?: number; name: string; username: string; isBot: boolean }>
    total: number
    next: number | null
  }> {
    const entity = await this.#input(query.chatId)
    const users = await this.#call(() => this.client!.getParticipants(entity, {
      limit: query.limit ?? 200,
      offset: query.offset ?? 0,
    }))
    const members = users.map(user => ({
      id: num(user.id),
      name: [user.firstName, user.lastName].filter(Boolean).join(' ') || String(user.id),
      username: user.username ?? '',
      isBot: Boolean(user.bot),
    }))
    const total = num(users.total) ?? members.length
    const nextOffset = (query.offset ?? 0) + members.length
    return { members, total, next: nextOffset < total ? nextOffset : null }
  }

  /**
   * Admins of a supergroup with the rank each one set.
   *
   * A group that hides admins shows the rank instead of a name, so this is the only way to
   * attribute those messages.
   *
   * @param query - the chat.
   * @returns one row per admin.
   */
  async admins(query: { chatId: number }): Promise<{
    admins: Array<{ id?: number; name: string; username: string; rank: string; anonymous: boolean; creator: boolean }>
  }> {
    const entity = await this.#call(() => this.client!.getEntity(query.chatId))
    const result = await this.#call(() => this.client!.invoke(new Api.channels.GetParticipants({
      channel: entity,
      filter: new Api.ChannelParticipantsAdmins(),
      offset: 0,
      limit: 200,
      hash: long(0),
    })))
    const users = new Map<string, Api.TypeUser>(
      ('users' in result ? result.users : []).map((user): [string, Api.TypeUser] => [String(user.id), user]),
    )
    const admins = ('participants' in result ? result.participants : []).map((participant) => {
      // A left participant carries a bare `peer`, so the id is read only where the class has one.
      const userId = 'userId' in participant ? participant.userId : undefined
      const user = users.get(String(userId ?? ''))
      return {
        id: num(userId),
        name: namesOf(user) || String(userId ?? '-'),
        username: usernameOf(user),
        rank: 'rank' in participant && typeof participant.rank === 'string' ? participant.rank : '',
        anonymous: 'anonymous' in participant ? participant.anonymous === true : false,
        creator: participant.className === 'ChannelParticipantCreator',
      }
    })
    return { admins }
  }

  /**
   * Messages that mention this account, from the platform's own mention index.
   *
   * The index holds only unread mentions: reading the chat clears them.
   *
   * @param query - window.
   * @returns described mentions, oldest first.
   */
  async mentions(query: { chatId: number; limit?: number; beforeId?: number }): Promise<{ messages: DescribedMessage[] }> {
    const entity = await this.#call(() => this.client!.getEntity(query.chatId))
    const result = await this.#call(() => this.client!.invoke(new Api.messages.GetUnreadMentions({
      peer: entity,
      offsetId: query.beforeId ?? 0,
      addOffset: 0,
      limit: Math.min(query.limit ?? 50, PAGE_LIMIT),
      maxId: 0,
      minId: 0,
    })))
    const messages = ('messages' in result ? result.messages : []).filter(Boolean)
    // The index answers `MessageEmpty` for a row it no longer has, which the description reads
    // like any other message that carries no text and no media.
    const described = await Promise.all(messages.map(message => this.describe(message as Api.Message)))
    described.sort((left, right) => left.id - right.id)
    return { messages: described }
  }

  /**
   * The account's chats with their unread counters, the starting point of an unread summary.
   *
   * @param query - page size and the unread filter.
   * @returns one row per chat.
   */
  async dialogs(query: { limit?: number; unreadOnly?: boolean } = {}): Promise<{
    chats: Array<{
      id?: number
      title?: string
      kind: string
      username: string
      unread: number
      unreadMentions: number
      lastMessageId?: number
    }>
  }> {
    const dialogs = await this.#call(() => this.client!.getDialogs({ limit: query.limit ?? 50 }))
    const chats: Array<{
      id?: number
      title?: string
      kind: string
      username: string
      unread: number
      unreadMentions: number
      lastMessageId?: number
    }> = []
    for (const dialog of dialogs) {
      const entity = dialog.entity
      if (entity === undefined || entity === null) continue
      const unread = num(dialog.unreadCount) ?? 0
      if (query.unreadOnly === true && unread === 0) continue
      chats.push({
        id: num(dialog.id),
        title: dialog.title ?? titleOf(entity) ?? namesOf(entity),
        kind: entity.className === 'User' ? 'user' : entity.className === 'Channel' ? 'channel' : 'group',
        username: usernameOf(entity),
        unread,
        unreadMentions: num(dialog.unreadMentionsCount) ?? 0,
        lastMessageId: num(dialog.message?.id),
      })
    }
    return { chats }
  }

  /**
   * Bytes of one message's media, for a caller that stores or inspects the file.
   *
   * @param query - the message holding the media.
   * @returns the file.
   */
  async download(query: { chatId: number; messageId: number }): Promise<{ data: Buffer; name: string; mime: string; size: number }> {
    const entity = await this.#input(query.chatId)
    const page = await this.client!.getMessages(entity, { ids: [query.messageId] })
    const message = page.find(Boolean)
    if (message === undefined || message.media === undefined) {
      throw new TransportError('not_found', `消息 ${query.messageId} 没有媒体`)
    }
    const data = await this.#call(() => this.client!.downloadMedia(message, {}))
    if (!Buffer.isBuffer(data) || data.length === 0) {
      throw new TransportError('platform_error', `消息 ${query.messageId} 的媒体为空`)
    }
    const file = message.file
    return {
      data,
      name: safe(file, 'name') ?? `message-${query.messageId}`,
      mime: safe(file, 'mimeType') ?? 'application/octet-stream',
      size: data.length,
    }
  }

  /**
   * Stream one message's bytes as a web `Response`.
   *
   * @param query - the message holding the media.
   * @param signal - the request's abort signal, which the host uses to cancel the stream.
   * @returns the response the internal media route forwards.
   */
  async media(query: { chatId: number; messageId: number }, signal: AbortSignal): Promise<Response> {
    const entity = await this.#input(query.chatId)
    const page = await this.client!.getMessages(entity, { ids: [query.messageId] })
    const message = page.find(Boolean)
    if (message === undefined || message.media === undefined) {
      throw new TransportError('not_found', `消息 ${query.messageId} 没有媒体`)
    }
    const file = message.file
    // teleproto takes the file positionally and reads the media off the message.
    const chunks = this.client!.iterDownload(message, { requestSize: 512 * 1024 })
    const iterator = chunks[Symbol.asyncIterator]()
    const body = new ReadableStream({
      async pull(controller) {
        const next = await iterator.next()
        if (next.done) { controller.close(); return }
        controller.enqueue(new Uint8Array(next.value))
      },
      cancel() { void iterator.return?.() },
    })
    const headers = {
      'content-type': file?.mimeType ?? 'application/octet-stream',
      'cache-control': 'no-store',
      ...(file?.size === undefined ? {} : { 'content-length': String(file.size) }),
    }
    return new Response(body, { status: 200, headers })
  }

  // -- error mapping ---------------------------------------------------------------------------------------

  /**
   * Run one platform call, mapping Telegram's errors onto the transport vocabulary.
   *
   * @param operation - the call.
   * @returns its answer.
   * @throws a {@link TransportError} in the `code` vocabulary.
   */
  async #call<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation()
    } catch (error) {
      // teleproto raises `RPCError` instances that carry the platform's code, class name and wait
      // time; a thrown value of any other kind is read through the same optional fields.
      const failure = error as TelegramCallError
      const seconds = Number(failure?.seconds ?? failure?.errorMessage?.match?.(/FLOOD_WAIT_(\d+)/)?.[1] ?? 0)
      if (seconds > 0 || failure?.className === 'FloodWaitError' || String(failure?.errorMessage ?? '').includes('FLOOD')) {
        throw new TransportError('flood_wait', `Telegram 要求等待 ${seconds || 1}s`, { retryAfterMs: Math.max(seconds, 1) * 1000 })
      }
      const code = String(failure?.errorMessage ?? failure?.message ?? '')
      if (/CHAT_WRITE_FORBIDDEN|CHAT_ADMIN_REQUIRED|CHANNEL_PRIVATE|USER_BANNED/.test(code)) {
        throw new TransportError('forbidden', code)
      }
      if (/MESSAGE_ID_INVALID|MESSAGE_DELETE_FORBIDDEN|MSG_ID_INVALID/.test(code)) {
        throw new TransportError('forbidden', code)
      }
      if (/PEER_ID_INVALID|USERNAME_NOT_OCCUPIED|USERNAME_INVALID/.test(code)) {
        throw new TransportError('not_found', code)
      }
      throw new TransportError('platform_error', code || 'Telegram 调用失败')
    }
  }
}

/** Exported for tests: the entity vocabulary the decoder consumes. */
export { ENTITY_TYPES as TELEPROTO_ENTITY_TYPES }
