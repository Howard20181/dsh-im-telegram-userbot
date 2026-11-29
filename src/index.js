/**
 * `dsh-im-telegram-userbot`: the Telegram adapter of `@deepseek-ai/dsh-im`, driven by an
 * MTProto **user** session rather than a bot token.
 *
 * The Cordis plugin is a `Bot`-derived class, exactly like the shipped Lark and QQ adapters:
 * the IM core owns the send pipeline (mode selection, render, prepare, serialize) and this
 * class implements the platform hooks. Inbound events are pulled from the Python daemon,
 * decoded into `Session` envelopes and handed to `bot.receive`, which stores them through
 * `satori/receive` before the next event is read.
 *
 * @module dsh-im-telegram-userbot
 */

import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'

import { Adapter, PlatformError } from '@deepseek-ai/cordis-plugin-im-core'

import { Config } from './config.js'
import { inboundMessage, messageIdOf, splitMessageId } from './decode.js'
import { createTextMode } from './mode.js'
import { registerAccount } from './account.js'
import { TransportError, createTransport } from './transport/index.js'
import { FileLogger } from './log.js'

export { Config } from './config.js'
export { createTextMode } from './mode.js'
export { present, registerAccount } from './account.js'
export { GramjsTransport, DaemonTransport, TransportError, createTransport } from './transport/index.js'
export { chatRef, contentOf, inboundMessage, messageIdOf, splitMessageId } from './decode.js'

/** Package root, which holds `daemon/`; a deployment may override it through the row config. */
const PACKAGE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..')

/** Upload tokens stay valid in the daemon for an hour; the core caches one for this long. */
const UPLOAD_CACHE_MS = 5 * 60_000

/**
 * Resolve the account credentials: the row's own fields first, then `TG_API_ID` / `TG_API_HASH`
 * of the secrets file. Configuration files are not secret stores, so an operator normally keeps
 * them in `state/telegram.env` and leaves the row without them.
 *
 * @param {object} config - validated row configuration.
 * @returns {{ apiId: number | undefined, apiHash: string | undefined }} the resolved credentials.
 */
function resolveCredentials(config) {
  if (config.apiId !== undefined && config.apiHash !== undefined) {
    return { apiId: config.apiId, apiHash: config.apiHash }
  }
  const file = config.secretsFile ?? join(config.projectDir, 'state', 'telegram.env')
  let text = ''
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return { apiId: config.apiId, apiHash: config.apiHash }
  }
  const values = {}
  for (const line of text.split('\n')) {
    const match = /^\s*(TG_API_ID|TG_API_HASH)\s*=\s*(.+?)\s*$/.exec(line)
    if (match) values[match[1]] = match[2].replace(/^["']|["']$/g, '')
  }
  return {
    apiId: config.apiId ?? (values.TG_API_ID === undefined ? undefined : Number(values.TG_API_ID)),
    apiHash: config.apiHash ?? values.TG_API_HASH,
  }
}

/**
 * Telegram over an MTProto user session.
 *
 * `bot.id` is `telegram:<account>` where `account` is the configured label — it is the value
 * `sources[].bot` must match, so treat it as a persisted contract. `selfId` is the numeric id
 * of the authorized account and is set before the first inbound event is decoded.
 */
export class TelegramBot extends Adapter {
  /** Schemastery schema, so the Loader validates the row before the adapter mounts. */
  static Config = Config

  /** Username of the authorized account, used to recognise a `@mention` of itself. */
  selfUsername = ''

  /** The MTProto transport (`gramjs` in-process, or the Python `daemon` over HTTP). */
  transport

  _modes
  _abort = new AbortController()
  _loop = null
  _watch = null

  /**
   * @param {import('@deepseek-ai/cordis-plugin-im-core').Context} ctx - plugin context.
   * @param {object} config - validated row configuration.
   */
  constructor(ctx, config) {
    const projectDir = config.projectDir ?? PACKAGE_DIR
    const resolved = {
      ...config,
      projectDir,
      sessionStringFile: config.sessionStringFile ?? join(projectDir, 'state', 'session.txt'),
      logFile: config.logFile ?? join(projectDir, 'logs', `telegram-${config.account ?? 'default'}.log`),
      ...resolveCredentials({ ...config, projectDir }),
    }
    super(ctx, resolved, { id: `telegram:${resolved.account}`, platform: 'telegram' })
    // One file the operator can tail: a protocol failure has no other trace in a profile.
    this.logger = new FileLogger(resolved.logFile, ctx.logger)
    this.transport = createTransport(resolved, { ...ctx, logger: this.logger })
    // `Adapter.modes` is a table keyed by mode id, not one mode: core resolves an id per publication.
    this._modes = { text: createTextMode() }
    // `satori:telegram/<selfId>/media?chat=…&message=…`: the only source the IM host accepts
    // for inbound media, and the reason `selfId` must be known before the first message.
    this.defineInternalRoute('/media', async request => {
      const chat = Number(request.query.get('chat'))
      const message = Number(request.query.get('message'))
      if (!Number.isFinite(chat) || !Number.isFinite(message)) {
        return new Response('chat and message are required', { status: 400 })
      }
      const upstream = await this.transport.media({ chatId: chat, messageId: message }, request.signal)
      const headers = new Headers()
      for (const key of ['content-type', 'content-length', 'cache-control']) {
        const value = upstream.headers.get(key)
        if (value !== null) headers.set(key, value)
      }
      // Stream, do not buffer: the core bounds the body and cancels it on its own deadline.
      return new Response(upstream.body, { status: 200, headers })
    })
    // The Plugins page account: status, a sign-in button and the daemon's authorization page.
    registerAccount(this)
  }

  /** The single `text` mode, built once. */
  get modes() {
    return this._modes
  }

  /** Only one mode exists, so it is also the preferred one. */
  get modeOrder() {
    return ['text']
  }

  /** The absolute URL of one message's media, served by this bot's internal route. */
  mediaUrl({ chatId, messageId }) {
    return this.getInternalUrl('/media', { chat: chatId, message: messageId })
  }

  // -- lifecycle ------------------------------------------------------------------------------------------

  /**
   * Start the daemon, then adopt the account identity and consume updates.
   *
   * An unauthorized session is not a failure: the bot stays offline and keeps checking, so the
   * account can be authorized from DSH (the Plugins page card) or with `scripts/login.py` while
   * the profile runs.
   */
  async connect() {
    // A transport that can switch accounts in place reports the new identity here, so a
    // replaced session file re-binds the adapter without a reload.
    this.transport.onSessionChange?.(status => {
      if (this._abort.signal.aborted) return
      this._adopt(status)
    })
    const status = await this.transport.start()
    if (!this._adopt(status)) this._watchAuthorization()
  }

  /** Take over the account identity, go online and start the update loop. */
  _adopt(status) {
    const me = status?.me
    if (me === undefined || me === null) {
      this.offline(new Error('telegram: the user session is not authorized yet'))
      this.logger.warn('[telegram] the session is not authorized; waiting for a login')
      return false
    }
    this.selfId = String(me.id)
    this.selfUsername = typeof me.username === 'string' ? me.username : ''
    this.user = {
      id: this.selfId,
      name: me.name || me.username || this.selfId,
      // A userbot speaks as a person; nothing may depend on `isBot` to tell agent output apart.
      isBot: false,
    }
    this.online()
    this.logger.info(`[telegram] connected as ${this.selfId}${this.selfUsername ? ` (@${this.selfUsername})` : ''}`)
    this._loop ??= this._consume().catch(error => {
      this.logger.error('[telegram] update loop stopped', error)
      this.offline(error)
    })
    return true
  }

  /** While unauthorized, poll the transport so a login finished elsewhere goes online by itself. */
  _watchAuthorization() {
    if (this._watch !== null) return
    this._watch = (async () => {
      while (!this._abort.signal.aborted && this.user === undefined) {
        await new Promise(resolve => setTimeout(resolve, 5000))
        if (this._abort.signal.aborted) return
        try {
          if (this._adopt(await this.transport.status())) return
        } catch (error) {
          this.logger.debug?.(`[telegram] still unauthorized: ${error?.message ?? error}`)
        }
      }
    })()
  }

  /** Stop pulling updates and release the transport. */
  async disconnect() {
    this._abort.abort()
    await this._watch?.catch(() => {})
    await this._loop?.catch(() => {})
    this._watch = null
    this._loop = null
    await this.transport.stop()
  }

  /** Long-poll the transport ring and hand every message to the intake gate. */
  async _consume() {
    let cursor = 0
    const signal = this._abort.signal
    while (!signal.aborted) {
      const page = await this.transport.events(cursor, this.config.pollTimeoutMs, signal)
      if (page.gap) {
        this.logger.warn('[telegram] the event ring overflowed; some messages were never delivered')
      }
      cursor = page.cursor
      for (const event of page.events) {
        if (signal.aborted) return
        await this._handle(event)
      }
    }
  }

  /** Decode one transport event into a `Session` and store it. */
  async _handle(event) {
    // Edits and deletions do not map onto the append-only message store: the platform would
    // need a rewrite event, which the host does not have.
    if (event.type !== 'message') return
    try {
      const message = inboundMessage(event.message, {
        selfId: this.selfId,
        selfUsername: this.selfUsername,
        bot: this,
      })
      if (this.config.debug) {
        this.logger.debug(`[telegram] inbound ${message.id} from ${message.sender.id}`)
      }
      await this.receive(this.session({ type: 'message', id: message.id, timestamp: message.time, message }))
    } catch (error) {
      // One refused event must not stop the stream; the daemon cursor already moved past it.
      this.logger.warn(`[telegram] inbound ${event?.message?.id ?? '?'} was refused by intake: ${error?.message ?? error}`)
    }
  }

  // -- adapter hooks --------------------------------------------------------------------------------------

  /**
   * Stage resource bytes in the daemon and return the token a later `send` names.
   *
   * @param {import('@deepseek-ai/cordis-plugin-im-core').ResourceRef} ref - resource reference.
   * @param {string} scope - chat scope (`resourceScope`).
   * @param {import('@deepseek-ai/cordis-plugin-im-core').PrepareContext} ctx - fetch and cache.
   * @returns {Promise<import('@deepseek-ai/cordis-plugin-im-core').ResolvedResource>}
   */
  async upload(ref, scope, ctx) {
    const fetched = await ctx.fetch(ref.src, ctx.signal)
    const uploaded = await this.transport.upload(fetched.data, {
      name: fetched.name ?? ref.meta.name,
      mime: fetched.mime ?? ref.meta.mime,
    })
    return {
      key: uploaded.token,
      expiresAt: Date.now() + UPLOAD_CACHE_MS,
      extra: { kind: ref.kind, name: uploaded.name, mime: uploaded.mime, size: uploaded.size },
    }
  }

  /**
   * Publish one serialized part through the daemon.
   *
   * @param {object} payload - `{ html, text }` or `{ html, text, mediaToken, mediaKind }`.
   * @param {import('@deepseek-ai/cordis-plugin-im-core').Target} target - target chat.
   * @param {import('@deepseek-ai/cordis-plugin-im-core').SendContext} ctx - index, quote, options.
   * @returns {Promise<import('@deepseek-ai/cordis-plugin-im-core').SentPart>}
   */
  async sendPayload(payload, target, ctx) {
    const chatId = Number(target.chat.id)
    if (!Number.isFinite(chatId)) {
      throw new PlatformError('invalid', `telegram: chat id "${target.chat.id}" is not numeric`)
    }
    const replyTo = ctx.quote === undefined ? undefined : Number(splitMessageId(ctx.quote).messageId)
    const threadId = this.threadIdOf(target)
    const answer = await this.transport.send({
      chatId,
      html: payload.html ?? '',
      text: payload.text ?? '',
      ...(Number.isFinite(replyTo) ? { replyTo } : {}),
      ...(threadId === undefined ? {} : { threadId }),
      silent: ctx.options.silent === true,
      ...(payload.mediaToken === undefined
        ? {}
        : { mediaToken: payload.mediaToken, mediaKind: payload.mediaKind ?? 'document' }),
    })
    return {
      id: messageIdOf(String(chatId), answer.messageId),
      kind: payload.mediaToken === undefined ? 'message' : 'media',
      time: answer.date,
      raw: { messageIds: answer.messageIds },
    }
  }

  /**
   * Revoke the platform messages of one part for everyone.
   *
   * @param {import('@deepseek-ai/cordis-plugin-im-core').SentPart} part - the published part.
   * @param {import('@deepseek-ai/cordis-plugin-im-core').MessageHandle} handle - the logical message.
   */
  async deletePart(part, handle) {
    const { chatId, messageId } = splitMessageId(part.id)
    const ids = [Number(messageId)]
    if (Array.isArray(part.raw?.messageIds)) {
      for (const id of part.raw.messageIds) if (!ids.includes(Number(id))) ids.push(Number(id))
    }
    await this.transport.delete({ chatId: Number(chatId ?? handle.target.chat.id), messageIds: ids })
  }

  /**
   * Read one platform message the store does not hold.
   *
   * @param {import('@deepseek-ai/cordis-plugin-im-core').ChatRef} chat - its chat.
   * @param {string} id - namespaced message id.
   * @returns {Promise<import('@deepseek-ai/cordis-plugin-im-core').InboundMessage>}
   */
  async getMessage(chat, id) {
    const { messageId } = splitMessageId(id)
    const described = await this.transport.message({ chatId: Number(chat.id), messageId: Number(messageId) })
    return inboundMessage(described, { selfId: this.selfId, selfUsername: this.selfUsername, bot: this })
  }

  /**
   * One page of chat members, so `im_members` can name the people a mention addresses.
   *
   * @param {import('@deepseek-ai/cordis-plugin-im-core').ChatRef} chat - its chat.
   * @param {string} [cursor] - previous page's `next`.
   * @param {number} [limit] - page size.
   * @returns {Promise<import('@deepseek-ai/cordis-plugin-im-core').MembersPage>}
   */
  async members(chat, cursor, limit) {
    const page = await this.transport.members({
      chatId: Number(chat.id),
      limit: limit ?? 200,
      offset: cursor === undefined ? 0 : Number(cursor),
    })
    return {
      data: (page.members ?? []).map(member => ({
        id: String(member.id),
        ...(member.name ? { name: member.name } : {}),
        isBot: Boolean(member.isBot),
      })),
      ...(page.next === null || page.next === undefined ? {} : { next: String(page.next) }),
    }
  }

  /** Upload tokens belong to the chat they will be sent to. */
  resourceScope(target) {
    return String(target.chat.id)
  }

  /**
   * Map a transport refusal onto the core taxonomy.
   *
   * `published` decides whether `dsh-im` reports `failed` (safe to resend) or `uncertain`:
   * a platform answer means nothing was published; a lost connection means the outcome is unknown.
   *
   * @param {unknown} error - whatever the platform call raised.
   * @returns {PlatformError}
   */
  classify(error) {
    if (PlatformError.is(error)) return error
    // Both transports raise a coded error: `TransportError` in process, `DaemonError` over HTTP.
    if (error instanceof TransportError || error?.name === 'DaemonError') {
      const init = {
        code: error.code,
        published: error.sent ? 'unknown' : 'no',
        ...(error.retryAfterMs === undefined ? {} : { retryAfterMs: error.retryAfterMs }),
      }
      switch (error.code) {
        case 'flood_wait':
          return new PlatformError('rate-limit', error.message, init)
        case 'forbidden':
          return new PlatformError('permission', error.message, init)
        case 'not_found':
          return new PlatformError('not-found', error.message, init)
        case 'bad_request':
        case 'too_large':
          return new PlatformError('invalid', error.message, init)
        case 'unavailable':
        case 'daemon_exit':
          return new PlatformError('retryable', error.message, init)
        case 'network':
        case 'timeout':
          return new PlatformError('retryable', error.message, init)
        default:
          return new PlatformError(error.status >= 500 || error.code === 'platform_error'
            ? 'fatal'
            : 'invalid', error.message, init)
      }
    }
    return new PlatformError('fatal', error instanceof Error ? error.message : String(error), { cause: error })
  }

  /** Topic placement: an explicit thread, else the one the answered message lived in. */
  threadIdOf(target) {
    if (typeof target.thread === 'string' && target.thread !== '') {
      const threadId = Number(target.thread)
      return Number.isFinite(threadId) ? threadId : undefined
    }
    const threadId = target.referrer?.threadId
    return typeof threadId === 'number' ? threadId : undefined
  }
}

export default TelegramBot
