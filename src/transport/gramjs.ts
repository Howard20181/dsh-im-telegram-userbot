/**
 * In-process MTProto transport: gramjs holds the user session inside the DSH host process,
 * so the adapter needs no second runtime and no local HTTP bridge.
 *
 * It produces the JSON the decoder consumes (`{type:'message', message:
 * {id, date, chat, sender, text, entities, media, replyToId, threadId}}`), so `decode.js`,
 * `mode.js` and every adapter hook stay unchanged.
 *
 * The session is a gramjs `StringSession` in `state/session.txt`. It can be produced by
 * `scripts/login.mjs`, or imported from an existing Telethon file by
 * `scripts/import-session.mjs` (gramjs' decoder accepts Telethon's session layout, so no
 * re-login is needed).
 *
 * @module dsh-im-telegram-userbot/transport/gramjs
 */

import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { watch } from 'node:fs'

import { Api, TelegramClient } from 'telegram'
import { CustomFile } from 'telegram/client/uploads.js'
import { NewMessage } from 'telegram/events/index.js'
import { StringSession } from 'telegram/sessions/index.js'

/**
 * Plain number of an id gramjs may hand out as a number, a `BigInt`, or a `big-integer` object.
 *
 * @param {unknown} value - the id or size.
 * @returns {number|undefined} the number, or undefined when the value carries none.
 */
function num(value) {
  if (value === undefined || value === null) return undefined
  if (typeof value === 'number') return value
  if (typeof value === 'bigint') return Number(value)
  if (typeof value?.toJSNumber === 'function') return value.toJSNumber()
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

/**
 * Read one gramjs getter without letting its internals fail the whole message.
 *
 * Some document attributes make `message.file.width` throw inside gramjs (`_fromAttr` calls an
 * `instanceof` on a class that is not exported in that context), and a sticker must still be
 * described as a sticker rather than dropping the message.
 *
 * @param {object} object - the message or file.
 * @param {string} key - the property to read.
 * @returns {unknown} its value, or undefined when reading it throws.
 */
function safe(object, key) {
  try {
    return object?.[key]
  } catch {
    return undefined
  }
}

/**
 * Telegram's marked chat id of a peer: users `+id`, small groups `-id`, channels and
 * supergroups `-100<channelId>`. Computed here (not via gramjs) so the description depends
 * only on the peer's fields.
 *
 * @param {object} peer - gramjs `PeerUser` / `PeerChat` / `PeerChannel`.
 * @returns {number|undefined} the marked id.
 */
function peerId(peer) {
  if (peer === undefined || peer === null) return undefined
  const user = num(peer.userId)
  if (user !== undefined) return user
  const chat = num(peer.chatId)
  if (chat !== undefined) return -chat
  const channel = num(peer.channelId)
  if (channel !== undefined) return Number(-1000000000000n - BigInt(channel))
  return undefined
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
/** gramjs entity classes → the platform entity vocabulary the decoder reads. */
const ENTITY_TYPES = {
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

/** One refused platform call, in the `code` vocabulary the decoder and `classify` read. */
export class TransportError extends Error {
  /**
   * @param {string} code - `flood_wait`, `forbidden`, `not_found`, `bad_request`, `unavailable`, `platform_error`.
   * @param {string} message - platform or transport detail.
   * @param {{ retryAfterMs?: number, sent?: boolean }} [details] - `sent` marks an unknown outcome.
   */
  constructor(code, message, details = {}) {
    super(message)
    this.name = 'TransportError'
    this.code = code
    this.retryAfterMs = details.retryAfterMs
    this.sent = details.sent ?? false
  }
}

/** Bounded event ring with a monotonic cursor and long-poll waiters. */
class EventQueue {
  #events = []
  #cursor = 0
  #waiters = new Set()
  #limit

  constructor(limit) {
    this.#limit = Math.max(limit, 1)
  }

  get cursor() {
    return this.#cursor
  }

  publish(event) {
    this.#cursor += 1
    this.#events.push({ ...event, cursor: this.#cursor })
    if (this.#events.length > this.#limit) this.#events.shift()
    for (const waiter of this.#waiters) waiter()
    this.#waiters.clear()
  }

  since(after) {
    return this.#events.filter(event => event.cursor > after)
  }

  async wait(after, timeoutMs) {
    const deadline = Date.now() + timeoutMs
    while (this.since(after).length === 0) {
      const remaining = deadline - Date.now()
      if (remaining <= 0) break
      await new Promise(resolve => {
        let timer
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

/** gramjs MTProto transport: one client in the host process. */
export class GramjsTransport {
  /**
   * @param {object} config - resolved adapter configuration.
   * @param {object} ctx - plugin context, for the logger.
   */
  constructor(config, ctx) {
    this.config = config
    this.ctx = ctx
    this.queue = new EventQueue(config.eventBuffer ?? 2000)
    this.client = null
    this.me = null
    this.error = ''
    this.entities = new Map()
    this.uploads = new Map()
    this.handler = null
    /** Watcher on the session file: dropping in another session switches the account. */
    this.watcher = null
    this.listeners = new Set()
    this.reconnecting = null
  }

  /**
   * Follow account switches: the handler receives the new session status whenever the
   * session file changes and the transport reconnects with it.
   *
   * @param {(status: object) => void} listener - called after each successful switch.
   * @returns {() => void} stops following.
   */
  onSessionChange(listener) {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** A new account can be signed in from a loopback page this transport owns. */
  supportsNewAccountLogin = true

  /** The account identity, in the shape every transport reports. */
  #me() {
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
   * @returns {Promise<{ me: object|null, error: string, authorized: boolean }>} the session status.
   */
  async start() {
    // Resolved per attempt: credentials saved on the Plugins page reach the next connect without
    // a plugin restart, and a missing pair reports exactly which entry is absent.
    if (typeof this.config.resolveCredentials === 'function') {
      try {
        const resolved = await this.config.resolveCredentials()
        this.credentials = resolved
      } catch (error) {
        this.error = `读取 api_id / api_hash 失败：${error?.message ?? error}`
        this.ctx.logger.warn(`[telegram] ${this.error}`)
        return this.status()
      }
    } else {
      this.credentials = { apiId: this.config.apiId, apiHash: this.config.apiHash, source: 'config' }
    }
    const apiId = this.credentials?.apiId
    const apiHash = this.credentials?.apiHash
    if (!Number.isFinite(apiId) || typeof apiHash !== 'string' || apiHash === '') {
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
      useWSS: false,
      autoReconnect: true,
    })
    try {
      await this.client.connect()
      this.me = await this.client.getMe()
    } catch (error) {
      this.error = `连接 Telegram 失败：${error?.message ?? error}`
      this.ctx.logger.warn(`[telegram] ${this.error}`)
      return this.status()
    }
    this.handler = event => { void this.handleEvent(event) }
    this.client.addEventHandler(this.handler, new NewMessage({ incoming: true }))
    this.error = ''
    this.ctx.logger.info(`[telegram] connected as ${this.#me().id} (@${this.#me().username || '-'})`)
    this.#watchSession()
    return this.status()
  }

  /** Reconnect when the session file is replaced, so switching accounts needs no reload. */
  #watchSession() {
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
   * @returns {Promise<object>} the status after the switch.
   */
  async reconnect() {
    // Editor saves and file copies fire several events; one reconnect per burst is enough.
    this.reconnecting ??= (async () => {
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
          this.ctx.logger.warn(`[telegram] session listener failed: ${error?.message ?? error}`)
        }
      }
      return status
    })().finally(() => { this.reconnecting = null })
    return this.reconnecting
  }

  /** Drop the client and its handler. */
  async stop() {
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

  /** @returns {{ me: object|null, error: string, authorized: boolean }} */
  status() {
    return { me: this.#me(), error: this.error, authorized: this.me !== null }
  }

  /** No browser page in this transport: the session file is the authorization. */
  loginUrl() {
    return null
  }

  /** The card reads this to explain what to do when no session exists. */
  async loginState() {
    return { state: this.me === null ? 'idle' : 'authorized', error: this.error, me: this.#me() }
  }

  /** Nothing to cancel: there is no login conversation in this transport. */
  async cancelLogin() {
    return { state: 'idle' }
  }

  /**
   * Long-poll the inbound ring.
   *
   * @param {number} after - last handled cursor.
   * @param {number} timeoutMs - how long to block.
   * @returns {Promise<{ cursor: number, events: object[], gap: boolean }>}
   */
  async events(after, timeoutMs) {
    return this.queue.wait(after, timeoutMs)
  }

  // -- inbound ---------------------------------------------------------------------------------------------

  /**
   * Handle one gramjs event envelope: `event.message` is the platform message.
   *
   * @param {{ message?: object }} event - the envelope gramjs hands to a listener.
   * @returns {Promise<void>} resolves once the message is on the ring.
   */
  async handleEvent(event) {
    await this.#publish(event?.message)
  }

  /** Describe one inbound message and publish it on the ring. */
  async #publish(message) {
    if (message === undefined || message === null) return
    try {
      this.queue.publish({ type: 'message', message: await this.describe(message) })
    } catch (error) {
      this.ctx.logger.warn(`[telegram] cannot describe an inbound message: ${error?.message ?? error}`)
    }
  }

  /**
   * The platform message JSON the decoder consumes, produced from a gramjs `Api.Message`.
   *
   * @param {object} message - gramjs message.
   * @returns {Promise<object>} `{id, date, chat, sender, text, entities, media, replyToId?, threadId?}`
   */
  async describe(message) {
    const chatId = peerId(message.peerId)
    // A paged read already ships its senders alongside the messages, so the resolved objects are
    // reused instead of asking the platform once per message; that per-message lookup is what
    // turned a 2500-message page into minutes of round trips.
    const chat = message.chat ?? await this.#entity(message.peerId)
    const sender = message.senderId === undefined
      ? null
      : message.sender ?? await this.#entity(message.senderId)
    const described = {
      id: num(message.id),
      date: (num(message.date) ?? 0) * 1000,
      chat: {
        id: chatId,
        kind: chat?.className === 'User' ? 'user' : chat?.className === 'Channel' ? 'channel' : 'group',
        title: chat?.title ?? (chat ? [chat.firstName, chat.lastName].filter(Boolean).join(' ') : String(chatId)),
        // A public channel's username is the identity a `t.me/<username>/<id>` link needs.
        username: chat?.username ?? '',
      },
      sender: {
        id: num(sender?.id) ?? peerId(message.senderId) ?? chatId,
        // An anonymous admin posts as the chat itself, so the chat title is the fallback name.
        name: sender?.title ?? ([sender?.firstName, sender?.lastName].filter(Boolean).join(' ') || chat?.title || String(chatId)),
        username: sender?.username ?? '',
        isBot: Boolean(sender?.bot),
        // Nothing in the update names the poster: Telegram hides it and the rank is not carried.
        ...(message.fromId === undefined || message.fromId === null ? { anonymous: true } : {}),
        // A hidden poster still signs with their rank here, which the admin list can resolve.
        ...(typeof message.postAuthor === 'string' && message.postAuthor !== '' ? { rank: message.postAuthor } : {}),
      },
      // `message` is the raw text; `text` re-renders entities and is empty on some responses.
      text: message.message ?? '',
      entities: (message.entities ?? []).map(entity => {
        const type = ENTITY_TYPES[entity.className]
        const item = { type, offset: entity.offset, length: entity.length }
        if (entity.userId !== undefined) item.userId = num(entity.userId)
        if (entity.url !== undefined) item.url = entity.url
        return item
      }).filter(entity => entity.type !== undefined),
      media: this.#media(message),
    }
    if (message.replyToMsgId !== undefined) described.replyToId = num(message.replyToMsgId)
    const threadId = this.#threadId(message)
    if (threadId !== undefined) described.threadId = threadId
    return described
  }

  /** Topic placement id of a forum message, when it has one. */
  #threadId(message) {
    const header = message.replyTo
    if (header === undefined || header === null) return undefined
    if (header.replyToTopId !== undefined) return num(header.replyToTopId)
    if (header.forumTopic === true && header.replyToMsgId !== undefined) return num(header.replyToMsgId)
    return undefined
  }

  /** Media metadata, or null. */
  #media(message) {
    const file = safe(message, 'file')
    let kind
    if (safe(message, 'photo') !== undefined) kind = 'photo'
    else if (safe(message, 'sticker') !== undefined) kind = 'sticker'
    else if (safe(message, 'gif') !== undefined) kind = 'animation'
    else if (safe(message, 'videoNote') !== undefined) kind = 'video_note'
    else if (safe(message, 'video') !== undefined) kind = 'video'
    else if (safe(message, 'voice') !== undefined) kind = 'voice'
    else if (safe(message, 'audio') !== undefined) kind = 'audio'
    else if (safe(message, 'document') !== undefined) kind = 'document'
    else return null
    const media = { kind }
    for (const [key, value] of [
      ['name', safe(file, 'name')], ['mime', safe(file, 'mimeType')], ['size', num(safe(file, 'size'))],
      ['width', num(safe(file, 'width'))], ['height', num(safe(file, 'height'))], ['duration', num(safe(file, 'duration'))],
    ]) {
      if (value !== undefined && value !== null && value !== 0) media[key] = value
    }
    return media
  }

  /** Cached entity lookup; a failed lookup is `null`, never an exception. */
  async #entity(peer) {
    if (peer === undefined || peer === null) return null
    // Key by the marked id: two different peers stringify to the same `[object Object]`.
    const key = String(peerId(peer) ?? peer)
    if (this.entities.has(key)) return this.entities.get(key)
    try {
      const entity = await this.client.getEntity(peer)
      this.entities.set(key, entity)
      return entity
    } catch {
      return null
    }
  }

  // -- outbound --------------------------------------------------------------------------------------------

  /** @param {number|string} chatId */
  async #input(chatId) {
    try {
      return await this.client.getInputEntity(chatId)
    } catch (error) {
      throw new TransportError('bad_request', `无法解析会话 ${chatId}：${error?.message ?? error}`)
    }
  }

  /**
   * Send text and/or one staged upload.
   *
   * @param {{chatId: number, html?: string, text?: string, replyTo?: number, threadId?: number,
   *   silent?: boolean, mediaToken?: string, mediaKind?: string}} body
   * @returns {Promise<{chatId: number, messageId: number, messageIds: number[], date: number}>}
   */
  async send(body) {
    const entity = await this.#input(body.chatId)
    const replyTo = body.replyTo
    const topMsgId = body.threadId !== undefined && body.threadId !== body.replyTo ? body.threadId : undefined
    const messageIds = []
    const staged = body.mediaToken === undefined ? null : this.#staged(body.mediaToken)
    if (staged !== null) {
      const caption = (body.html || body.text || '').slice(0, CAPTION_LIMIT)
      const sent = await this.#call(() => this.client.sendFile(entity, {
        file: new CustomFile(staged.name ?? 'file.bin', staged.data.length, '', staged.data),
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
        const sent = await this.#call(() => this.client.sendMessage(entity, {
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

  /** Split a body on line boundaries. */
  #split(text) {
    if (text.length <= TEXT_LIMIT) return [text]
    const parts = []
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

  /** Stage resource bytes for one later `send`. */
  async upload(data, meta = {}) {
    const token = randomBytes(12).toString('hex')
    this.uploads.set(token, { data, name: meta.name, mime: meta.mime, at: Date.now() })
    for (const [key, staged] of this.uploads) {
      if (Date.now() - staged.at > UPLOAD_TTL_MS) this.uploads.delete(key)
    }
    return { token, name: meta.name, mime: meta.mime, size: data.length }
  }

  /** The staged upload behind a token. */
  #staged(token) {
    const staged = this.uploads.get(token)
    if (staged === undefined) throw new TransportError('not_found', `unknown upload token ${token}`)
    return staged
  }

  /** Revoke messages for everyone. */
  async delete(body) {
    const entity = await this.#input(body.chatId)
    const result = await this.#call(() => this.client.deleteMessages(entity, body.messageIds, { revoke: true }))
    const deleted = Array.isArray(result)
      ? result.reduce((total, item) => total + Number(item?.ptsCount ?? item?.pts_count ?? 0), 0)
      : 0
    return { deleted: deleted || body.messageIds.length }
  }

  /**
   * Sticker packs installed on the account.
   *
   * @returns {Promise<{sets: object[]}>} one row per pack.
   */
  async stickerSets() {
    const all = await this.#call(() => this.client.invoke(new Api.messages.GetAllStickers({ hash: 0 })))
    return {
      sets: (all.sets ?? []).map(set => ({
        shortName: set.shortName,
        title: set.title,
        count: num(set.count),
      })),
    }
  }

  /**
   * The stickers of one pack, in pack order, so a caller can pick by index.
   *
   * @param {string} shortName - pack short name.
   * @returns {Promise<{title: string, stickers: object[]}>} the pack.
   */
  async stickers(shortName) {
    const set = await this.#call(() => this.client.invoke(new Api.messages.GetStickerSet({
      stickerset: new Api.InputStickerSetShortName({ shortName }),
      hash: 0,
    })))
    return {
      title: set.set?.title ?? shortName,
      stickers: (set.documents ?? []).map((doc, index) => {
        const sticker = (doc.attributes ?? []).find(attribute => attribute.className === 'DocumentAttributeSticker')
        return { index, mime: doc.mimeType, size: num(doc.size), emoji: sticker?.alt ?? '' }
      }),
    }
  }

  /**
   * GIFs the account saved, which Telegram fills with the ones it sent recently.
   *
   * @returns {Promise<{gifs: object[]}>} one row per GIF, newest first.
   */
  async gifs() {
    const saved = await this.#call(() => this.client.invoke(new Api.messages.GetSavedGifs({ hash: 0 })))
    return {
      gifs: (saved.gifs ?? []).map((doc, index) => ({
        index,
        mime: doc.mimeType,
        size: num(doc.size),
        width: num((doc.attributes ?? []).find(attribute => attribute.className === 'DocumentAttributeImageSize')?.w),
        height: num((doc.attributes ?? []).find(attribute => attribute.className === 'DocumentAttributeImageSize')?.h),
      })),
    }
  }

  /**
   * Post one already-uploaded document as its own message: a sticker stays a sticker and a
   * GIF stays a GIF because the original attributes travel with it.
   *
   * @param {{ chatId: number, doc: object, caption?: string, replyTo?: number }} body - what to post.
   * @returns {Promise<{messageId: number}>} the new message.
   */
  async #sendDocument(body) {
    const peer = await this.#input(body.chatId)
    const doc = body.doc
    const media = new Api.InputMediaDocument({
      id: new Api.InputDocument({ id: doc.id, accessHash: doc.accessHash, fileReference: doc.fileReference }),
      attributes: doc.attributes,
    })
    const sent = await this.#call(() => this.client.invoke(new Api.messages.SendMedia({
      peer,
      media,
      message: body.caption ?? '',
      randomId: randomBytes(8).readBigInt64LE(),
    })))
    // Different layers answer with `UpdateShortSentMessage` or a full `Updates` envelope.
    const id = num(sent.id)
      ?? num((sent.updates ?? []).find(update => update.className === 'UpdateMessageID')?.id)
      ?? num((sent.updates ?? []).find(update => update.className === 'UpdateNewMessage')?.message?.id)
    if (id === undefined) throw new TransportError('platform_error', '贴纸已提交，但平台没有返回消息编号')
    return { messageId: id }
  }

  /**
   * Send one sticker of an installed pack.
   *
   * @param {{ chatId: number, shortName: string, index: number, caption?: string }} body - the sticker.
   * @returns {Promise<{messageId: number}>} the sent message.
   */
  async sendSticker(body) {
    const set = await this.#call(() => this.client.invoke(new Api.messages.GetStickerSet({
      stickerset: new Api.InputStickerSetShortName({ shortName: body.shortName }),
      hash: 0,
    })))
    const documents = set.documents ?? []
    const doc = documents[body.index ?? 0]
    if (doc === undefined) {
      throw new TransportError('not_found', `贴纸包 ${body.shortName} 没有第 ${body.index ?? 0} 个贴纸（共 ${documents.length} 个）`)
    }
    return this.#sendDocument({ chatId: body.chatId, doc, caption: body.caption })
  }

  /**
   * Send one saved GIF.
   *
   * @param {{ chatId: number, index: number, caption?: string }} body - the GIF index.
   * @returns {Promise<{messageId: number}>} the sent message.
   */
  async sendGif(body) {
    const saved = await this.#call(() => this.client.invoke(new Api.messages.GetSavedGifs({ hash: 0 })))
    const documents = saved.gifs ?? []
    const doc = documents[body.index ?? 0]
    if (doc === undefined) {
      throw new TransportError('not_found', `没有第 ${body.index ?? 0} 个收藏动图（共 ${documents.length} 个）`)
    }
    return this.#sendDocument({ chatId: body.chatId, doc, caption: body.caption })
  }

  /**
   * Bytes of one pack sticker, so a caller can look at what it is about to send.
   *
   * The `emoji` a pack advertises is a hint, not a description; the picture is the only reliable
   * source for what a sticker shows.
   *
   * @param {{ shortName: string, index: number }} body - which sticker.
   * @returns {Promise<{data: Buffer, mime: string, name: string, emoji: string}>} the image.
   */
  async stickerFile(body) {
    const set = await this.#call(() => this.client.invoke(new Api.messages.GetStickerSet({
      stickerset: new Api.InputStickerSetShortName({ shortName: body.shortName }),
      hash: 0,
    })))
    const doc = (set.documents ?? [])[body.index ?? 0]
    if (doc === undefined) throw new TransportError('not_found', `贴纸包 ${body.shortName} 没有第 ${body.index ?? 0} 个贴纸`)
    const data = await this.#call(() => this.client.downloadMedia(doc, {}))
    if (!Buffer.isBuffer(data) || data.length === 0) {
      throw new TransportError('platform_error', `第 ${body.index ?? 0} 个贴纸没有下载到内容`)
    }
    const sticker = (doc.attributes ?? []).find(attribute => attribute.className === 'DocumentAttributeSticker')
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
   * @param {{ index: number }} body - which GIF.
   * @returns {Promise<{data: Buffer, mime: string, name: string}>} the animation.
   */
  async gifFile(body) {
    const saved = await this.#call(() => this.client.invoke(new Api.messages.GetSavedGifs({ hash: 0 })))
    const doc = (saved.gifs ?? [])[body.index ?? 0]
    if (doc === undefined) throw new TransportError('not_found', `没有第 ${body.index ?? 0} 个收藏动图`)
    const data = await this.#call(() => this.client.downloadMedia(doc, {}))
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
   * @param {number} chatId - the chat.
   * @returns {Promise<{role: string, rank: string, creator: boolean, rights: object}>} the grant.
   */
  async rights(chatId) {
    const entity = await this.#call(() => this.client.getEntity(chatId))
    const participant = await this.#call(() => this.client.invoke(new Api.channels.GetParticipant({
      channel: entity,
      participant: 'me',
    })))
    const self = participant.participant
    const admin = self.adminRights
    return {
      role: self.className,
      rank: self.rank ?? '',
      creator: self.className === 'ChannelParticipantCreator',
      rights: admin === undefined
        ? {}
        : Object.fromEntries(Object.entries(admin).filter(([, value]) => value === true)),
    }
  }

  /**
   * Restrict or release one member.
   *
   * @param {{ chatId: number, userId: number|string, mode?: 'mute'|'kick'|'release', until?: number }} body - the change.
   * @returns {Promise<{userId: number|string, mode: string}>} what was applied.
   */
  async restrict(body) {
    const entity = await this.#call(() => this.client.getEntity(body.chatId))
    const mode = body.mode ?? 'mute'
    const untilDate = body.until === undefined ? 0 : Math.floor(Date.now() / 1000) + body.until
    const target = await this.#memberInput(entity, body.userId)
    const denied = mode === 'release' ? {} : {
      sendMessages: true, sendMedia: true, sendStickers: true, sendGifs: true,
      sendGames: true, sendInline: true, embedLinks: true, sendPolls: true,
      changeInfo: true, inviteUsers: true, pinMessages: true,
      ...(mode === 'kick' ? { viewMessages: true } : {}),
    }
    await this.#call(() => this.client.invoke(new Api.channels.EditBanned({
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
   * @param {object} entity - the chat entity.
   * @param {number|string} userId - numeric id or `@username`.
   * @returns {Promise<object>} the input peer.
   * @throws {TransportError} when the chat has no such member.
   */
  async #memberInput(entity, userId) {
    try {
      return await this.client.getInputEntity(userId)
    } catch {
      // Fall back to the chat's member list, which carries the access hash.
    }
    const wanted = String(userId).replace(/^@/, '').toLowerCase()
    const users = await this.#call(() => this.client.getParticipants(entity, { limit: 200 }))
    const found = users.find(user => String(user.id) === wanted || String(user.username ?? '').toLowerCase() === wanted)
    if (found === undefined) {
      throw new TransportError('not_found', `群成员里没有 ${userId}（只在该群成员中查找）`)
    }
    return this.client.getInputEntity(found)
  }

  /**
   * Pin or unpin one message.
   *
   * @param {{ chatId: number, messageId: number, unpin?: boolean, silent?: boolean }} body - the change.
   * @returns {Promise<{messageId: number}>} the affected message.
   */
  async pin(body) {
    const entity = await this.#call(() => this.client.getEntity(body.chatId))
    await this.#call(() => this.client.invoke(new Api.messages.UpdatePinnedMessage({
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
   * @param {{ chatId: number, limit?: number }} query - how much history to scan.
   * @returns {Promise<{scanned: number, withReactions: number, reactors: object[]}>} the report.
   */
  async reactionReport(query) {
    const entity = await this.#input(query.chatId)
    const total = Math.min(query.limit ?? 500, MAX_HISTORY)
    const posts = []
    let cursor = 0
    while (posts.length < total) {
      const page = await this.#call(() => this.client.invoke(new Api.messages.GetHistory({
        peer: entity, offsetId: cursor, offsetDate: 0, addOffset: 0,
        limit: Math.min(PAGE_LIMIT, total - posts.length), maxId: 0, minId: 0, hash: 0,
      })))
      const messages = (page.messages ?? []).filter(message => message.className === 'Message')
      if (messages.length === 0) break
      posts.push(...messages)
      cursor = messages[messages.length - 1].id
    }

    const byUser = new Map()
    let withReactions = 0
    for (const post of posts) {
      if ((post.reactions?.results ?? []).length === 0) continue
      withReactions += 1
      let listed
      try {
        listed = await this.#call(() => this.client.invoke(new Api.messages.GetMessageReactionsList({
          peer: entity, id: post.id, limit: 100,
        })))
      } catch {
        continue
      }
      for (const item of listed.reactions ?? []) {
        const userId = num(item.peerId?.userId)
        if (userId === undefined) continue
        const entry = byUser.get(userId) ?? { userId, count: 0, lags: [] }
        entry.count += 1
        const lag = num(item.date) === undefined ? undefined : num(item.date) - num(post.date)
        if (lag !== undefined && lag >= 0) entry.lags.push(lag)
        byUser.set(userId, entry)
      }
    }

    const reactors = []
    for (const entry of byUser.values()) {
      const sorted = [...entry.lags].sort((left, right) => left - right)
      const medianLag = sorted.length === 0 ? undefined : sorted[Math.floor(sorted.length / 2)]
      let name = ''
      let username = ''
      try {
        const user = await this.#call(() => this.client.getEntity(entry.userId))
        name = user?.title ?? [user?.firstName, user?.lastName].filter(Boolean).join(' ')
        username = user?.username ?? ''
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
   * @param {{ chatId: number, messageId: number }} query - which message.
   * @returns {Promise<{counts: object[], reactors: object[]}>} the reactions.
   */
  async reactions(query) {
    const entity = await this.#input(query.chatId)
    const found = await this.#call(() => this.client.getMessages(entity, { ids: [query.messageId] }))
    const message = (found ?? [])[0]
    if (message === undefined || message === null) {
      throw new TransportError('not_found', `消息 ${query.messageId} 不存在`)
    }
    const counts = (message.reactions?.results ?? []).map(result => ({
      emoji: result.reaction?.emoticon ?? '',
      documentId: num(result.reaction?.documentId),
      count: num(result.count) ?? 0,
    }))
    let reactors = []
    try {
      const listed = await this.#call(() => this.client.invoke(new Api.messages.GetMessageReactionsList({
        peer: entity, id: query.messageId, limit: 100,
      })))
      reactors = (listed.reactions ?? []).map(item => ({
        userId: num(item.peerId?.userId),
        emoji: item.reaction?.emoticon ?? '',
        lagSeconds: num(item.date) === undefined ? undefined : num(item.date) - num(message.date),
      }))
    } catch {
      // A message can accept reactions while answering no peer list; the counts still stand.
    }
    return { counts, reactors }
  }

  /**
   * Rewrite one of this account's messages.
   *
   * @param {{ chatId: number, messageId: number, html?: string, text?: string }} body - new content.
   * @returns {Promise<{messageId: number}>} the edited message.
   */
  async edit(body) {
    const entity = await this.#input(body.chatId)
    const result = await this.#call(() => this.client.editMessage(entity, {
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
   * @param {{ fromChatId: number, toChatId: number, messageIds: number[] }} body - what to move.
   * @returns {Promise<{messageIds: number[]}>} the ids the copies got in the target chat.
   */
  async forward(body) {
    const from = await this.#input(body.fromChatId)
    const to = await this.#input(body.toChatId)
    const sent = await this.#call(() => this.client.forwardMessages({
      fromPeer: from,
      toPeer: to,
      messages: body.messageIds,
    }))
    return { messageIds: (sent ?? []).map(item => num(item?.id)).filter(id => id !== undefined) }
  }

  /**
   * History in one direction, oldest first: `afterId` reads forward from a message,
   * `beforeId` reads backward from one. A large `limit` is paged because the platform caps
   * one request at 100 messages.
   *
   * @param {{ chatId: number, limit?: number, beforeId?: number, afterId?: number, fromSelf?: boolean }} query - window.
   * @returns {Promise<{messages: object[], hasMore: boolean}>} described messages.
   */
  async messages(query) {
    const entity = await this.#input(query.chatId)
    const total = Math.min(query.limit ?? 50, MAX_HISTORY)
    const collected = []
    let before = query.beforeId
    let after = query.afterId
    while (collected.length < total) {
      const limit = Math.min(PAGE_LIMIT, total - collected.length)
      const params = { limit }
      // `fromUser: 'me'` is how a reply imitates the account's own voice in this chat.
      if (query.fromSelf === true) params.fromUser = 'me'
      if (query.afterId !== undefined) {
        params.minId = after
        params.reverse = true
      } else if (before !== undefined) {
        params.maxId = before
      }
      const page = await this.#call(() => this.client.getMessages(entity, params))
      const found = page.filter(Boolean)
      if (found.length === 0) break
      collected.push(...found)
      if (query.afterId !== undefined) after = found[found.length - 1].id
      else before = found[found.length - 1].id
      if (found.length < limit) break
    }
    const described = await Promise.all(collected.map(message => this.describe(message)))
    const seen = new Set()
    const unique = described.filter(message => (seen.has(message.id) ? false : (seen.add(message.id), true)))
    unique.sort((left, right) => left.id - right.id)
    return { messages: unique, hasMore: unique.length >= total }
  }

  /** One message, described like an event. */
  async message(query) {
    const entity = await this.#input(query.chatId)
    const page = await this.#call(() => this.client.getMessages(entity, { ids: [query.messageId] }))
    const found = page.find(Boolean)
    if (found === undefined) throw new TransportError('not_found', `找不到消息 ${query.messageId}`)
    return { message: await this.describe(found) }
  }

  /** One page of chat members. */
  async members(query) {
    const entity = await this.#input(query.chatId)
    const users = await this.#call(() => this.client.getParticipants(entity, {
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
   * @param {{ chatId: number }} query - the chat.
   * @returns {Promise<{admins: object[]}>} one row per admin.
   */
  async admins(query) {
    const entity = await this.#call(() => this.client.getEntity(query.chatId))
    const result = await this.#call(() => this.client.invoke(new Api.channels.GetParticipants({
      channel: entity,
      filter: new Api.ChannelParticipantsAdmins(),
      offset: 0,
      limit: 200,
      hash: 0,
    })))
    const users = new Map((result.users ?? []).map(user => [String(user.id), user]))
    const admins = (result.participants ?? []).map((participant) => {
      const user = users.get(String(participant.userId ?? ''))
      return {
        id: num(participant.userId),
        name: [user?.firstName, user?.lastName].filter(Boolean).join(' ') || String(participant.userId ?? '-'),
        username: user?.username ?? '',
        rank: typeof participant.rank === 'string' ? participant.rank : '',
        anonymous: participant.anonymous === true,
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
   * @param {{ chatId: number, limit?: number, beforeId?: number }} query - window.
   * @returns {Promise<{messages: object[]}>} described mentions, oldest first.
   */
  async mentions(query) {
    const entity = await this.#call(() => this.client.getEntity(query.chatId))
    const result = await this.#call(() => this.client.invoke(new Api.messages.GetUnreadMentions({
      peer: entity,
      offsetId: query.beforeId ?? 0,
      addOffset: 0,
      limit: Math.min(query.limit ?? 50, PAGE_LIMIT),
      maxId: 0,
      minId: 0,
    })))
    const messages = (result.messages ?? []).filter(Boolean)
    const described = await Promise.all(messages.map(message => this.describe(message)))
    described.sort((left, right) => left.id - right.id)
    return { messages: described }
  }

  /**
   * The account's chats with their unread counters, the starting point of an unread summary.
   *
   * @param {{ limit?: number, unreadOnly?: boolean }} [query] - page size and the unread filter.
   * @returns {Promise<{chats: object[]}>} one row per chat.
   */
  async dialogs(query = {}) {
    const dialogs = await this.#call(() => this.client.getDialogs({ limit: query.limit ?? 50 }))
    const chats = []
    for (const dialog of dialogs) {
      const entity = dialog.entity
      if (entity === undefined || entity === null) continue
      const unread = num(dialog.unreadCount) ?? 0
      if (query.unreadOnly === true && unread === 0) continue
      chats.push({
        id: num(dialog.id),
        title: dialog.title ?? entity.title ?? [entity.firstName, entity.lastName].filter(Boolean).join(' '),
        kind: entity.className === 'User' ? 'user' : entity.className === 'Channel' ? 'channel' : 'group',
        username: entity.username ?? '',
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
   * @param {{ chatId: number, messageId: number }} query - the message holding the media.
   * @returns {Promise<{data: Buffer, name: string, mime: string, size: number}>} the file.
   */
  async download(query) {
    const entity = await this.#input(query.chatId)
    const page = await this.client.getMessages(entity, { ids: [query.messageId] })
    const message = page.find(Boolean)
    if (message === undefined || message.media === undefined) {
      throw new TransportError('not_found', `消息 ${query.messageId} 没有媒体`)
    }
    const data = await this.#call(() => this.client.downloadMedia(message, {}))
    if (!Buffer.isBuffer(data) || data.length === 0) {
      throw new TransportError('platform_error', `消息 ${query.messageId} 的媒体为空`)
    }
    const file = message.file ?? {}
    return {
      data,
      name: safe(file, 'name') ?? `message-${query.messageId}`,
      mime: safe(file, 'mimeType') ?? 'application/octet-stream',
      size: data.length,
    }
  }

  /** Stream one message's bytes as a web `Response`. */
  async media(query, signal) {
    const entity = await this.#input(query.chatId)
    const page = await this.client.getMessages(entity, { ids: [query.messageId] })
    const message = page.find(Boolean)
    if (message === undefined || message.media === undefined) {
      throw new TransportError('not_found', `消息 ${query.messageId} 没有媒体`)
    }
    const file = message.file ?? {}
    const chunks = this.client.iterDownload({ file: message.media, requestSize: 512 * 1024 })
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
      'content-type': file.mimeType ?? 'application/octet-stream',
      'cache-control': 'no-store',
      ...(file.size === undefined ? {} : { 'content-length': String(file.size) }),
    }
    return new Response(body, { status: 200, headers })
  }

  // -- error mapping ---------------------------------------------------------------------------------------

  /** Run one platform call, mapping Telegram's errors onto the transport vocabulary. */
  async #call(operation) {
    try {
      return await operation()
    } catch (error) {
      const seconds = Number(error?.seconds ?? error?.errorMessage?.match?.(/FLOOD_WAIT_(\d+)/)?.[1] ?? 0)
      if (seconds > 0 || error?.className === 'FloodWaitError' || String(error?.errorMessage ?? '').includes('FLOOD')) {
        throw new TransportError('flood_wait', `Telegram 要求等待 ${seconds || 1}s`, { retryAfterMs: Math.max(seconds, 1) * 1000 })
      }
      const code = String(error?.errorMessage ?? error?.message ?? '')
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
export { ENTITY_TYPES as GRAMJS_ENTITY_TYPES }
