/**
 * The Telegram account operations as tools the model calls.
 *
 * Each tool groups the script commands that share a purpose: reading chats and messages
 * (`telegram_chat`), writing messages and changing their state (`telegram_send`), stickers, GIFs
 * and media files (`telegram_media`), and group moderation (`telegram_moderate`). Writes that
 * leave the machine default to a dry-run preview and only execute with `confirm: true`, the same
 * rule `scripts/tg.mjs` enforces with `--send`.
 *
 * The tools use the row's own authorized client and the same `TelegramReader` the script uses, so
 * there is one account selection and one message format wherever the operation is invoked from.
 *
 * @module dsh-im-telegram-userbot/telegram-tools
 */

import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'

import type { TelegramClient } from '@mtcute/core/client.js'

import { withAuthorizedClient } from './authorized-client.ts'
import type { ServiceContext } from './credentials.ts'
import type { LeveledLogger } from './log.ts'
import {
  authorOf,
  buildStyleProfile,
  channelIdOf,
  compactLine,
  extensionOf,
  forgetReplies,
  guessKind,
  guessMime,
  lineOf,
  MAX_ATTACHMENT_BYTES,
  messageLink,
  readLedger,
  recordReply,
  stateDir,
  assertSafeFilePath,
  assertSafeOutgoing,
  type ReaderChat,
  type ReaderMessage,
} from './telegram-format.ts'
import type { ToolDeps } from './tools.ts'

/** The services these tools need. */
export interface TelegramToolDeps extends ToolDeps {
  /**
   * Test seam. Opens a reader for the account and runs one operation on it; production builds the
   * reader over the row's own authorized client.
   */
  withReader?: (account: string, run: (reader: TelegramReader) => Promise<string>) => Promise<string>
}

/** A chat id or `@username`. */
type Peer = number | string

/** One dialog row. */
interface DialogRow {
  id: number
  kind: string
  title: string
  username: string
  unread: number
  unreadMentions: number
  lastMessageId?: number
}

/** One admin row. */
interface AdminRow {
  id: number
  name: string
  username: string
  rank: string
  anonymous: boolean
  creator: boolean
}

/** One actor or target in an admin log entry. */
interface AdminLogActorRow {
  id: number
  name: string
  username?: string
}

/** One normalized admin log entry. */
interface AdminLogEventRow {
  id: string
  date: number
  type: string
  actor: AdminLogActorRow
  summary: string
  target?: AdminLogActorRow
  messageId?: number
  text?: string
  oldText?: string
  newText?: string
  details?: Record<string, unknown>
}

/** One reaction count. */
interface ReactionCount {
  emoji: string
  documentId?: number
  count: number
}

/** One reactor. */
interface ReactorRow {
  userId?: number
  emoji: string
  lagSeconds?: number
}

/** The reaction report. */
interface ReactionReport {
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
}

/** One sticker set. */
interface StickerSetRow {
  shortName: string
  title: string
  count: number
}

/** One sticker row. */
interface StickerRow {
  index: number
  mime?: string
  size?: number
  emoji: string
}

/** One saved GIF row. */
interface GifRow {
  index: number
  mime?: string
  size?: number
  width?: number
  height?: number
}

/** The reader surface these tools call. */
export interface TelegramReader {
  dialogs(query?: { limit?: number; unreadOnly?: boolean }): Promise<{ chats: DialogRow[] }>
  messages(query: {
    chatId: Peer
    limit?: number
    beforeId?: number
    afterId?: number
    fromSelf?: boolean
    threadId?: number
  }): Promise<{ messages: ReaderMessage[]; hasMore: boolean }>
  search(query: {
    chatId: Peer
    text?: string
    fromUser?: string
    beforeId?: number
    limit?: number
    threadId?: number
  }): Promise<{ messages: ReaderMessage[]; hasMore: boolean }>
  message(query: { chatId: Peer; messageId: number }): Promise<{ message: ReaderMessage }>
  admins(query: { chatId: Peer }): Promise<{ admins: AdminRow[] }>
  adminLog(query: {
    chatId: Peer
    limit?: number
    beforeId?: string | number
    afterId?: string | number
    text?: string
    fromUser?: string | number
  }): Promise<{ events: AdminLogEventRow[]; hasMore: boolean; nextBefore?: string }>
  mentions(query: { chatId: Peer; limit?: number; beforeId?: number }): Promise<{ messages: ReaderMessage[] }>
  upload(data: Uint8Array, meta?: { name?: string; mime?: string }): Promise<{ token: string }>
  send(body: {
    chatId: Peer
    text?: string
    replyTo?: number
    mediaToken?: string
    mediaKind?: string
  }): Promise<{ chatId: Peer; messageId: number; messageIds: number[]; date: number }>
  edit(body: { chatId: Peer; messageId: number; text?: string }): Promise<{ messageId: number }>
  delete(body: { chatId: Peer; messageIds: number[] }): Promise<{ deleted: number }>
  forward(body: { fromChatId: Peer; toChatId: Peer; messageIds: number[] }): Promise<{ messageIds: number[] }>
  pin(body: { chatId: Peer; messageId: number; unpin?: boolean; silent?: boolean }): Promise<{ messageId: number }>
  markRead(query: { chatId: Peer; maxId: number }): Promise<{ upTo: number }>
  reactions(query: { chatId: Peer; messageId: number }): Promise<{ counts: ReactionCount[]; reactors: ReactorRow[] }>
  reactionReport(query: { chatId: Peer; limit?: number }): Promise<ReactionReport>
  rights(chatId: Peer): Promise<{ role: string; rank: string; creator: boolean; rights: Record<string, boolean> }>
  restrict(body: { chatId: Peer; userId: string; mode?: 'mute' | 'kick' | 'release'; until?: number }): Promise<unknown>
  purge(body: { chatId: Peer; userId: string }): Promise<unknown>
  report(body: { chatId: Peer; userId: string }): Promise<unknown>
  stickerSets(): Promise<{ sets: StickerSetRow[] }>
  stickers(shortName: string): Promise<{ title: string; stickers: StickerRow[] }>
  gifs(): Promise<{ gifs: GifRow[] }>
  sendSticker(body: { chatId: Peer; shortName: string; index: number }): Promise<{ messageId: number }>
  sendGif(body: { chatId: Peer; index: number }): Promise<{ messageId: number }>
  stickerFile(body: { shortName: string; index: number }): Promise<{ data: Uint8Array; mime: string; name: string; emoji: string }>
  gifFile(body: { index: number }): Promise<{ data: Uint8Array; mime: string; name: string }>
  download(query: { chatId: Peer; messageId: number }): Promise<{ data: Uint8Array; name: string; mime: string; size: number }>
}

/** What the reader module exports at runtime. */
interface ReaderModule {
  TelegramReader: new (client: TelegramClient, storage: { authorized: boolean }) => TelegramReader
}

/** One tool definition the registry accepts. */
interface ToolRegistration {
  readonly name: string
  readonly description: string
  readonly parameters: Record<string, unknown>
  readonly output: {
    readonly schema: Record<string, unknown>
    readonly render: (args: unknown, value: string) => { type: 'text', text: string }[]
  }
  readonly execute: (args: Record<string, unknown>) => Promise<string>
}

/** The tool registry. */
interface ToolRegistry {
  register(tool: ToolRegistration): () => void
}

/** The output every tool here declares. */
const TEXT_OUTPUT = {
  schema: { type: 'string' },
  render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
}

/** Resolve the reader module shipped beside the plugin. */
async function loadReaderModule(): Promise<ReaderModule> {
  return await import(new URL('../scripts/mtcute-client.mjs', import.meta.url).href) as ReaderModule
}

/** Whether an error is the platform asking the caller to wait a number of seconds. */
function floodSeconds(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined
  const candidate = error as { code?: unknown; seconds?: unknown }
  if (candidate.code !== 420) return undefined
  return typeof candidate.seconds === 'number' ? candidate.seconds : 0
}

/**
 * Run one platform request, waiting out the flood control the platform reports.
 *
 * @param operation - the request to run.
 * @param attempts - how many flood waits may be absorbed.
 * @returns whatever the request returns.
 */
async function guarded<T>(operation: () => Promise<T>, attempts = 6): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await operation()
    } catch (error) {
      const seconds = floodSeconds(error)
      if (seconds === undefined || attempt >= attempts) throw error
      await new Promise(resolveWait => setTimeout(resolveWait, (seconds + 1) * 1000))
    }
  }
}

/** Throw when a required string parameter is absent or blank. */
function required(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${name} 必填`)
  return value.trim()
}

/** One positive integer from a numeric parameter. */
function positiveInt(value: unknown, name: string): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isInteger(parsed) || parsed <= 0) throw new Error(`${name} 需要正整数，收到 ${String(value)}`)
  return parsed
}

/** A numeric limit, defaulted when omitted. */
function limitOf(value: unknown, fallback: number): number {
  if (value === undefined) return fallback
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isInteger(parsed) || parsed <= 0) throw new Error(`limit 需要正整数，收到 ${String(value)}`)
  return parsed
}

/**
 * Resolve a chat parameter the way the script resolves `--chat`.
 *
 * @param value - chat id, marked id or `@username`.
 * @returns the peer the reader takes.
 */
function chatOf(value: unknown): Peer {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value !== 'string' || value.trim() === '') throw new Error('chat 必填：给会话 id（超级群是 -100…）或 @username')
  const text = value.trim()
  if (/^@?[A-Za-z0-9_]{4,}$/.test(text) && !/^-?\d+$/.test(text)) return text
  const parsed = Number(text)
  if (!Number.isFinite(parsed)) throw new Error(`无法解析会话 ${text}`)
  return parsed
}

/** One parsed t.me message, topic or topic-message link. */
interface TelegramLink {
  chatId: Peer
  /** Message id in the link; on a topic root link this is also the topic id. */
  messageId: number
  /** Topic id when the link explicitly points inside a topic. */
  threadId?: number
}

/** Parse a public or private t.me link into its chat, message and optional topic ids. */
function telegramLinkOf(value: unknown): TelegramLink | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  if (!/^(?:https?:\/\/)?(?:www\.)?(?:t\.me|telegram\.me)\//i.test(text)) return undefined
  let url: URL
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`)
  } catch {
    return undefined
  }
  if (!/^(?:www\.)?(?:t\.me|telegram\.me)$/i.test(url.hostname)) return undefined
  let parts: string[]
  try {
    parts = url.pathname.split('/').filter(part => part !== '').map(decodeURIComponent)
  } catch {
    return undefined
  }
  let chatId: Peer
  let rest: string[]
  if (parts[0]?.toLowerCase() === 'c') {
    if (parts.length < 3 || !/^\d+$/.test(parts[1] ?? '')) return undefined
    const channel = Number(parts[1])
    if (!Number.isSafeInteger(channel) || channel <= 0) return undefined
    chatId = -(1000000000000 + channel)
    rest = parts.slice(2)
  } else {
    const username = parts[0]
    if (username === undefined || !/^[A-Za-z0-9_]{4,}$/.test(username)) return undefined
    chatId = `@${username}`
    rest = parts.slice(1)
  }
  const first = rest[0]
  if (first === undefined || !/^\d+$/.test(first)) return undefined
  const messageId = Number(first)
  if (!Number.isSafeInteger(messageId) || messageId <= 0) return undefined
  const threadParam = url.searchParams.get('thread')
  const second = rest[1]
  let threadId: number | undefined
  if (threadParam !== null && /^\d+$/.test(threadParam)) threadId = Number(threadParam)
  else if (second !== undefined && /^\d+$/.test(second)) threadId = messageId
  if (threadId !== undefined && (!Number.isSafeInteger(threadId) || threadId <= 0)) threadId = undefined
  return threadId === undefined ? { chatId, messageId } : { chatId, messageId, threadId }
}

/**
 * Resolve the chat and optional forum topic for read/search/stats.
 *
 * `chat` may be an id, @username or a t.me link. `topic` accepts the topic root message id or a
 * t.me topic link; a topic link given without `chat` also names the chat.
 */
function topicTargetOf(args: Record<string, unknown>): { chatId: Peer; threadId?: number } {
  let topicChat: Peer | undefined
  let threadId: number | undefined
  if (args.topic !== undefined) {
    const raw = typeof args.topic === 'string' ? args.topic.trim() : String(args.topic)
    if (/^\d+$/.test(raw)) {
      threadId = positiveInt(raw, 'topic')
    } else {
      const link = telegramLinkOf(args.topic)
      if (link === undefined) throw new Error(`topic 需要话题根消息 id 或 t.me 话题链接，收到 ${String(args.topic)}`)
      topicChat = link.chatId
      threadId = link.threadId ?? link.messageId
    }
  }
  let chatId: Peer | undefined
  if (args.chat !== undefined) {
    const chatLink = telegramLinkOf(args.chat)
    if (chatLink === undefined) {
      chatId = chatOf(args.chat)
    } else {
      chatId = chatLink.chatId
      if (threadId === undefined) threadId = chatLink.threadId ?? chatLink.messageId
      else if (chatLink.threadId !== undefined && chatLink.threadId !== threadId) throw new Error('chat 链接与 topic 的话题不一致')
    }
  }
  if (chatId === undefined) {
    if (topicChat === undefined) throw new Error('chat 必填：给会话 id（超级群是 -100…）、@username 或话题链接')
    chatId = topicChat
  }
  if (topicChat !== undefined && String(topicChat) !== String(chatId)) throw new Error('topic 链接与会话不一致')
  return threadId === undefined ? { chatId } : { chatId, threadId }
}

/** Resolve a `--user` style parameter, refusing phone numbers. */
function userOf(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') throw new Error('user 必填：给用户 id 或 @username')
  const text = value.trim()
  if (/^\+\d/.test(text)) throw new Error('不接受手机号码：用 user id 或 username 指定用户')
  if (/^-?\d+$/.test(text)) return text
  return text.startsWith('@') ? text : `@${text}`
}

/** A list of positive message ids from `id` or `ids`. */
function messageIdsOf(id: unknown, ids: unknown): number[] {
  const list: number[] = []
  if (id !== undefined) list.push(positiveInt(id, 'id'))
  if (Array.isArray(ids)) {
    for (const value of ids) list.push(positiveInt(value, 'ids'))
  } else if (typeof ids === 'string' && ids.trim() !== '') {
    for (const part of ids.split(',')) list.push(positiveInt(part.trim(), 'ids'))
  } else if (ids !== undefined) {
    throw new Error('ids 需要消息编号的数组')
  }
  if (list.length === 0) throw new Error('需要 id 或 ids：给要处理的消息编号')
  return [...new Set(list)]
}

/** Admin lookups for attribution; an unreadable list degrades to plain names. */
async function adminMaps(reader: TelegramReader, chatId: Peer): Promise<{
  byRank: Map<string, string[]>
  rankOfUser: Map<string, string>
}> {
  const admins = await reader.admins({ chatId }).then(result => result.admins).catch(() => [])
  const byRank = new Map<string, string[]>()
  for (const admin of admins) {
    if (admin.rank === '') continue
    byRank.set(admin.rank, [...(byRank.get(admin.rank) ?? []), admin.name])
  }
  const rankOfUser = new Map(admins.filter(admin => admin.rank !== '').map(admin => [String(admin.id), admin.rank]))
  return { byRank, rankOfUser }
}

/** The ledger test: whether an agent sent this message. */
function agentFlag(replies: Record<string, { at: string; text: string }>, chatId: Peer, messageId: number): boolean {
  return replies[`${chatId}:${messageId}`] !== undefined
}

/** One generated Telegram link for a sent message, when the chat allows one. */
function sentLink(chatId: Peer, messageId: number): string {
  const channel = channelIdOf(chatId)
  return channel === null ? '' : ` https://t.me/c/${channel}/${messageId}`
}

/** Label one admin log actor or target for a text line. */
function adminLogActorLabel(actor: AdminLogActorRow): string {
  return `${actor.name}${actor.username === undefined || actor.username === '' ? '' : ` (@${actor.username})`}`
}

/** An admin log event id from a tool argument, kept as a decimal string. */
function eventIdOf(value: unknown, name: string): string {
  const text = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : ''
  if (!/^\d+$/.test(text)) throw new Error(`${name} 需要管理员日志事件 id（正整数）`)
  return text
}

/** A dry-run notice with the following action line. */
function preview(lines: string[], confirmLine: string): string {
  return [...lines, confirmLine].join('\n')
}

/** The output of one action. */
type Action = (args: Record<string, unknown>) => Promise<string>

/** The shared dependencies of every action. */
interface ActionContext {
  /** Run work on the reader for the signed-in account. */
  run: (work: (reader: TelegramReader) => Promise<string>) => Promise<string>
}

/** Build the conversation/read tool. */
function chatTool(actions: Record<string, Action>): ToolRegistration {
  return {
    name: 'telegram_chat',
    description: 'Read Telegram chats and messages with the account\'s own session: list chats with unread counts, read a chat\'s or forum topic\'s history or unread window, get one message, search by keyword or sender, list unread @mentions, summarize message stats, list admins, read the admin log (Recent actions: who deleted, edited, banned, promoted, pinned or changed chat settings), show this account\'s rights, or compute a writing-style profile. Actions: chats, read, message, mentions, search, stats, admins, admin_log, rights, reactors, reactions, style. Text lines include ids, timestamps, reply/mention/media/topic notes and t.me links.',
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: ['chats', 'read', 'message', 'mentions', 'search', 'stats', 'admins', 'admin_log', 'rights', 'reactors', 'reactions', 'style'],
        description: 'What to read.',
      },
      chat: { type: 'string', description: 'Chat id (a supergroup is -100…) or @username. read/search/stats also accept a t.me link (a topic root link reads that topic). Required for read/message/mentions/search/stats/admins/admin_log/rights/reactors/reactions unless a topic link supplies the chat, optional for style. admin_log requires a supergroup or channel where this account is an administrator.' },
      topic: { type: 'string', description: 'For read/search/stats: forum topic id (its root message id) or a t.me topic link, e.g. 1234 or https://t.me/c/1234567890/1234. A topic link also supplies the chat when chat is omitted.' },
      id: { type: 'integer', description: 'Message id, for message and reactions.' },
      query: { type: 'string', description: 'For search: keyword to look for. Give query or user. For admin_log: optional keyword to filter the admin log.' },
      user: { type: 'string', description: 'For search: only messages from this user id or @username. For admin_log: only actions performed by this administrator id or @username.' },
      limit: { type: 'integer', description: 'Maximum rows to return. Defaults: chats 50, read/mentions/search 100, stats 100, reactors 100, admin_log 100. For read with out+chunk it is the total to read.' },
      unread: { type: 'boolean', description: 'For chats: only chats with unread messages. For read: read the unread window (not supported for forum topics).' },
      fromMe: { type: 'boolean', description: 'For read: only this account\'s own messages.' },
      before: { type: 'integer', description: 'For read/search: read older than this message id. For admin_log: read events older than this event id (use nextBefore from the previous result).' },
      after: { type: 'integer', description: 'For read: read newer than this message id. For admin_log: only events newer than this event id.' },
      chunk: { type: 'integer', description: 'For read: write parts of at most this many messages to files under out; useful for very long windows.' },
      out: { type: 'string', description: 'For read: a directory for chunk parts when chunk is set, otherwise a JSON file path; for style: Markdown output path.' },
      media: { type: 'boolean', description: 'For read with chunk: also download media of the messages into out/media. Attachments over 10 MB are skipped.' },
      all: { type: 'boolean', description: 'For style: sample this account\'s last chats instead of one chat.' },
      json: { type: 'boolean', description: 'Return structured JSON where the action supports it (chats, read without chunk, message, mentions, search, stats, admins, admin_log, rights, reactors, reactions).' },
    },
    output: TEXT_OUTPUT,
    async execute(raw) {
      assertAction(raw)
      const handler = actions[String(raw.action)]
      if (handler === undefined) throw new Error(`未知的 action：${String(raw.action)}`)
      return handler(raw)
    },
  }
}

/** Ensure the raw call carries a string action. */
function assertAction(raw: Record<string, unknown>): void {
  if (typeof raw.action !== 'string') throw new Error('action 必填')
}

/** Register the reading, sending, media and moderation tools. */
export function registerTelegramActionTools(deps: TelegramToolDeps): void {
  const { ctx } = deps
  const tools = ctx.get('tools') as ToolRegistry | undefined
  if (tools === undefined || typeof tools.register !== 'function') {
    deps.logger.warn('[telegram] 这个 profile 不提供 tools 服务，Telegram 操作工具不可用')
    return
  }

  /** Resolve the account or refuse with the missing step. */
  const account = async (): Promise<string> => {
    const id = await deps.authorize()
    if (id === null) throw new Error('还没有登录 Telegram 账号：先在插件页本行完成扫码登录')
    return id
  }

  /** Run one operation against the authorized reader, production or injected. */
  const withReader = async (work: (reader: TelegramReader) => Promise<string>): Promise<string> => {
    const id = await account()
    if (deps.withReader !== undefined) return await deps.withReader(id, work)
    return await withAuthorizedClient(
      ctx as unknown as ServiceContext,
      deps.config(),
      id,
      deps.logger,
      async client => {
        const module = await loadReaderModule()
        return await work(new module.TelegramReader(client, { authorized: true }))
      },
    )
  }

  const actionContext: ActionContext = { run: withReader }

  const readActions = buildReadActions(actionContext)
  const disposeRead = tools.register(chatTool(readActions))
  ctx.effect(() => disposeRead, 'dsh-im-telegram-userbot: chat tools')

  const disposeSend = tools.register(sendTool(buildSendActions(actionContext)))
  ctx.effect(() => disposeSend, 'dsh-im-telegram-userbot: send tools')

  const disposeMedia = tools.register(mediaTool(buildMediaActions(actionContext)))
  ctx.effect(() => disposeMedia, 'dsh-im-telegram-userbot: media tools')

  const disposeModerate = tools.register(moderateTool(buildModerateActions(actionContext)))
  ctx.effect(() => disposeModerate, 'dsh-im-telegram-userbot: moderation tools')
}

/* -------------------------------------------------------------------------- */
/*                              read-side actions                              */
/* -------------------------------------------------------------------------- */

/** Build every read-side action. */
function buildReadActions(context: ActionContext): Record<string, Action> {
  return {
    chats: args => context.run(async reader => {
      const { chats } = await reader.dialogs({ limit: limitOf(args.limit, 50), unreadOnly: args.unread === true })
      if (args.json === true) return JSON.stringify({ chats }, null, 2)
      if (chats.length === 0) return '没有会话。'
      return chats.map(chat => {
        const channel = channelIdOf(chat.id)
        const handle = chat.username !== '' ? `t.me/${chat.username}` : channel === null ? '-' : `t.me/c/${channel}`
        const unread = chat.unread === 0 ? '' : ` unread=${chat.unread}${chat.unreadMentions > 0 ? ` mentions=${chat.unreadMentions}` : ''}`
        return `${chat.id} ${chat.kind} ${chat.title}${unread} ${handle}`
      }).join('\n')
    }),

    read: args => context.run(async reader => {
      const { chatId, threadId } = topicTargetOf(args)
      const wantLimit = args.limit === undefined ? undefined : limitOf(args.limit, 100)
      const limit = wantLimit ?? 100
      let count = limit
      if (args.unread === true) {
        if (threadId !== undefined) throw new Error('话题读取不支持 unread，请改用 limit/before')
        const { chats } = await reader.dialogs({ limit: 200 })
        const row = chats.find(chat => String(chat.id) === String(chatId))
        const wanted = row === undefined ? limit : Math.max(row.unread, 1)
        count = wantLimit === undefined ? Math.min(wanted, 30000) : Math.min(limit, wanted)
      }
      const chunk = args.chunk === undefined ? 0 : positiveInt(args.chunk, 'chunk')
      if (chunk > 0 && typeof args.out === 'string' && args.out.trim() !== '') {
        return await readChunked(reader, chatId, count, chunk, args, threadId)
      }
      const before = args.before === undefined ? undefined : positiveInt(args.before, 'before')
      const after = args.after === undefined ? undefined : positiveInt(args.after, 'after')
      const page = await guarded(() => reader.messages({
        chatId,
        limit: count,
        fromSelf: args.fromMe === true,
        ...(threadId === undefined ? {} : { threadId }),
        ...(before === undefined ? {} : { beforeId: before }),
        ...(after === undefined ? {} : { afterId: after }),
      }))
      const quotes = new Map<number, string>()
      for (const message of page.messages) quotes.set(message.id, message.text ?? '')
      const missing = [...new Set(page.messages
        .filter(message => message.replyToId !== undefined && !quotes.has(message.replyToId))
        .map(message => message.replyToId as number))]
      for (const id of missing) {
        try {
          const quoted = await reader.message({ chatId, messageId: id })
          quotes.set(id, quoted.message.text ?? '')
        } catch {
          quotes.set(id, '')
        }
      }
      const { byRank, rankOfUser } = await adminMaps(reader, chatId)
      const ledger = await readLedger()
      const labels = new Map(page.messages.map(message => [message.id, authorOf(message, byRank, rankOfUser)]))
      const payload = {
        chat: page.messages[0]?.chat ?? { id: chatId },
        count: page.messages.length,
        hasMore: page.hasMore,
        messages: page.messages.map(message => ({
          ...message,
          author: labels.get(message.id),
          agentReply: agentFlag(ledger.replies, chatId, message.id),
          link: messageLink(message.chat, message.id),
          quoted: message.replyToId === undefined ? undefined : quotes.get(message.replyToId),
        })),
      }
      const outPath = typeof args.out === 'string' && args.out.trim() !== '' ? args.out : undefined
      if (outPath !== undefined) {
        const target = resolve(outPath)
        await mkdir(dirname(target), { recursive: true })
        await writeFile(target, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
        const first = page.messages[0]
        return `${target} messages=${payload.count} hasMore=${payload.hasMore}${first === undefined ? '' : ` chat=${first.chat?.title ?? first.chat?.id ?? chatId}`}`
      }
      if (args.json === true) return JSON.stringify(payload, null, 2)
      const first = page.messages[0]
      if (first === undefined) return '(没有消息)'
      const lines = [`${first.chat?.title ?? chatId} (${first.chat?.id ?? chatId}) messages=${page.messages.length} hasMore=${page.hasMore}`]
      for (const message of page.messages) {
        const quote = message.replyToId === undefined ? undefined : quotes.get(message.replyToId)
        lines.push(lineOf(message, quote, labels.get(message.id) ?? '', agentFlag(ledger.replies, chatId, message.id)))
      }
      return lines.join('\n')
    }),

    message: args => context.run(async reader => {
      const chatId = chatOf(args.chat)
      const messageId = positiveInt(args.id, 'id')
      const { message } = await reader.message({ chatId, messageId })
      const { byRank, rankOfUser } = await adminMaps(reader, chatId)
      const ledger = await readLedger()
      const agent = agentFlag(ledger.replies, chatId, message.id)
      const author = authorOf(message, byRank, rankOfUser)
      if (args.json === true) {
        return JSON.stringify({
          message: {
            ...message,
            author,
            agentReply: agent,
            link: messageLink(message.chat, message.id),
          },
        }, null, 2)
      }
      return lineOf(message, undefined, author, agent)
    }),

    mentions: args => context.run(async reader => {
      const chatId = chatOf(args.chat)
      const { messages } = await reader.mentions({ chatId, limit: limitOf(args.limit, 100) })
      const { byRank, rankOfUser } = await adminMaps(reader, chatId)
      const ledger = await readLedger()
      const byAgent = (message: ReaderMessage): boolean => agentFlag(ledger.replies, chatId, message.id)
      if (args.json === true) {
        return JSON.stringify({
          count: messages.length,
          messages: messages.map(message => ({
            ...message,
            author: authorOf(message, byRank, rankOfUser),
            agentReply: byAgent(message),
            link: messageLink(message.chat, message.id),
          })),
        }, null, 2)
      }
      if (messages.length === 0) return '(没有未读的 @我 消息；Telegram 的提及索引只保留未读，读过即清空)'
      return [`mentions=${messages.length}`, ...messages.map(message => lineOf(message, undefined, authorOf(message, byRank, rankOfUser), byAgent(message)))].join('\n')
    }),

    search: args => context.run(async reader => {
      const { chatId, threadId } = topicTargetOf(args)
      const text = typeof args.query === 'string' ? args.query : ''
      const userText = typeof args.user === 'string' && args.user.trim() !== '' ? args.user.trim() : undefined
      const fromUser = userText === undefined ? undefined : /^-?\d+$/.test(userText) ? userText : userText.startsWith('@') ? userText : `@${userText}`
      if (text === '' && fromUser === undefined) throw new Error('需要 query 关键词或 user（用户 id 或 @username）')
      const before = args.before === undefined ? undefined : positiveInt(args.before, 'before')
      const { messages, hasMore } = await reader.search({
        chatId,
        text,
        fromUser,
        ...(threadId === undefined ? {} : { threadId }),
        ...(before === undefined ? {} : { beforeId: before }),
        limit: limitOf(args.limit, 100),
      })
      const { byRank, rankOfUser } = await adminMaps(reader, chatId)
      const ledger = await readLedger()
      const byAgent = (message: ReaderMessage): boolean => agentFlag(ledger.replies, chatId, message.id)
      if (args.json === true) {
        return JSON.stringify({
          count: messages.length,
          hasMore,
          messages: messages.map(message => ({
            ...message,
            author: authorOf(message, byRank, rankOfUser),
            agentReply: byAgent(message),
            link: messageLink(message.chat, message.id),
          })),
        }, null, 2)
      }
      if (messages.length === 0) return '(没有匹配的消息)'
      return [`matched=${messages.length}${hasMore ? ' hasMore=true' : ''}`, ...messages.map(message => lineOf(message, undefined, authorOf(message, byRank, rankOfUser), byAgent(message)))].join('\n')
    }),

    stats: args => context.run(async reader => {
      const { chatId, threadId } = topicTargetOf(args)
      const page = await guarded(() => reader.messages({
        chatId,
        limit: limitOf(args.limit, 100),
        ...(threadId === undefined ? {} : { threadId }),
      }))
      const messages = page.messages
      const bySender = new Map<string, number>()
      const byDay = new Map<string, number>()
      const media = new Map<string, number>()
      let chars = 0
      let replies = 0
      let mentions = 0
      for (const message of messages) {
        const who = authorOf(message, new Map(), new Map())
        bySender.set(who, (bySender.get(who) ?? 0) + 1)
        const day = new Date(message.date ?? 0).toISOString().slice(5, 10)
        byDay.set(day, (byDay.get(day) ?? 0) + 1)
        const kind = message.media?.kind ?? 'text'
        media.set(kind, (media.get(kind) ?? 0) + 1)
        const text = message.text ?? ''
        chars += text.length
        if (message.replyToId !== undefined) replies += 1
        if ((message.entities ?? []).some(entity => entity.type === 'mention' || entity.type === 'text_mention')) mentions += 1
      }
      const rank = (map: Map<string, number>): Array<[string, number]> => [...map.entries()].sort((left, right) => right[1] - left[1])
      const first = messages[0]
      const summary = {
        chat: first?.chat ?? { id: chatId },
        count: messages.length,
        hasMore: page.hasMore,
        from: first === undefined ? null : new Date(first.date ?? 0).toISOString(),
        to: messages.length === 0 ? null : new Date(messages.at(-1)?.date ?? 0).toISOString(),
        chars,
        replies,
        mentions,
        senders: rank(bySender),
        days: [...byDay.entries()].sort(),
        media: rank(media),
      }
      if (args.json === true) return JSON.stringify(summary, null, 2)
      if (first === undefined || summary.from === null || summary.to === null) return '(没有消息)'
      return [
        `${first.chat?.title ?? chatId} (${chatId})`,
        `  messages=${summary.count} hasMore=${summary.hasMore} chars=${summary.chars} replies=${summary.replies} mentions=${summary.mentions}`,
        `  span: ${summary.from.slice(0, 16).replace('T', ' ')} .. ${summary.to.slice(0, 16).replace('T', ' ')}`,
        `  media: ${summary.media.map(([kind, count]) => `${kind}=${count}`).join(' ')}`,
        '  senders:',
        ...summary.senders.slice(0, 12).map(([who, count]) => `    ${count}\t${who}`),
        '  days:',
        ...summary.days.map(([day, count]) => `    ${day}\t${count}`),
      ].join('\n')
    }),

    admins: args => context.run(async reader => {
      const chatId = chatOf(args.chat)
      const { admins } = await reader.admins({ chatId })
      if (args.json === true) return JSON.stringify({ admins }, null, 2)
      if (admins.length === 0) return '(没有管理员信息)'
      return admins.map(admin => {
        const tags = [admin.creator ? '创建者' : '', admin.anonymous ? '匿名' : ''].filter(Boolean).join(' ')
        return `${admin.id} ${admin.name}${admin.username ? ` (@${admin.username})` : ''} rank=${JSON.stringify(admin.rank)}${tags === '' ? '' : ` ${tags}`}`
      }).join('\n')
    }),

    admin_log: args => context.run(async reader => {
      const chatId = chatOf(args.chat)
      const before = args.before === undefined ? undefined : eventIdOf(args.before, 'before')
      const after = args.after === undefined ? undefined : eventIdOf(args.after, 'after')
      const text = typeof args.query === 'string' && args.query.trim() !== '' ? args.query.trim() : undefined
      const userText = typeof args.user === 'string' && args.user.trim() !== '' ? args.user.trim() : undefined
      const fromUser = userText === undefined ? undefined : /^-?\d+$/.test(userText) ? userText : userText.startsWith('@') ? userText : `@${userText}`
      const result = await reader.adminLog({
        chatId,
        limit: limitOf(args.limit, 100),
        ...(before === undefined ? {} : { beforeId: before }),
        ...(after === undefined ? {} : { afterId: after }),
        ...(text === undefined ? {} : { text }),
        ...(fromUser === undefined ? {} : { fromUser }),
      })
      if (args.json === true) return JSON.stringify(result, null, 2)
      if (result.events.length === 0) return '(没有管理员历史记录)'
      const channel = channelIdOf(chatId)
      const lines = result.events.map(event => {
        const time = new Date(event.date).toISOString().slice(5, 16).replace('T', ' ')
        const link = event.messageId === undefined || channel === null
          ? ''
          : ` https://t.me/c/${channel}/${event.messageId}`
        return `#${event.id} [${time}] ${adminLogActorLabel(event.actor)}: ${event.summary}${link}`
      })
      if (result.hasMore && result.nextBefore !== undefined) lines.push(`(还有更早记录；用 before=${result.nextBefore} 继续)`)
      return lines.join('\n')
    }),

    rights: args => context.run(async reader => {
      const chatId = chatOf(args.chat)
      const rights = await reader.rights(chatId)
      if (args.json === true) return JSON.stringify(rights, null, 2)
      const granted = Object.keys(rights.rights)
      const can = (name: string): boolean => rights.creator || rights.rights[name] === true
      return [
        `角色：${rights.role}${rights.creator ? '（创建者）' : ''}${rights.rank === '' ? '' : ` 头衔=${JSON.stringify(rights.rank)}`}`,
        `权限：${granted.length === 0 ? '（无管理权限，只能管自己的消息）' : granted.join(', ')}`,
        `删他人消息：${can('deleteMessages') ? '可以' : '不行'}`,
        `禁言/踢人：${can('banUsers') ? '可以' : '不行'}`,
        `置顶：${can('pinMessages') ? '可以' : '不行'}`,
        `邀请：${can('inviteUsers') ? '可以' : '不行'}`,
        `改群信息：${can('changeInfo') ? '可以' : '不行'}`,
      ].join('\n')
    }),

    reactors: args => context.run(async reader => {
      const chatId = chatOf(args.chat)
      const report = await reader.reactionReport({ chatId, limit: limitOf(args.limit, 100) })
      if (args.json === true) return JSON.stringify(report, null, 2)
      const lines = [`扫描 ${report.scanned} 条消息，其中 ${report.withReactions} 条有表情回应`]
      if (report.reactors.length === 0) return [...lines, '(没有表情回应)'].join('\n')
      for (const row of report.reactors) {
        const handle = row.username === '' ? '' : ` (@${row.username})`
        const lag = row.medianLagSeconds === undefined ? '-' : `${row.medianLagSeconds}s`
        const flag = row.suspectedBot ? '  ⚠ 疑似自动点赞' : ''
        lines.push(`${row.userId}\t${row.count}/${report.withReactions}\t${Math.round(row.share * 100)}%\t中位延迟 ${lag}\t${row.name}${handle}${flag}`)
      }
      return lines.join('\n')
    }),

    reactions: args => context.run(async reader => {
      const chatId = chatOf(args.chat)
      const messageId = positiveInt(args.id, 'id')
      const result = await reader.reactions({ chatId, messageId })
      if (args.json === true) return JSON.stringify(result, null, 2)
      if (result.counts.length === 0) return '(这条消息没有表情回应)'
      const lines = [result.counts.map(row => `${row.emoji || `document:${row.documentId}`}×${row.count}`).join('  ')]
      for (const reactor of result.reactors) {
        const lag = reactor.lagSeconds === undefined ? '-' : `${reactor.lagSeconds}s 后`
        lines.push(`  ${reactor.userId}  ${reactor.emoji}  ${lag}`)
      }
      return lines.join('\n')
    }),

    style: args => context.run(async reader => {
      const useAll = args.all === true
      const targets: Array<{ id: number; title: string }> = []
      if (useAll) {
        const { chats } = await reader.dialogs({ limit: 12 })
        for (const chat of chats) targets.push({ id: chat.id, title: chat.title })
      } else {
        const chatId = chatOf(args.chat)
        const { chats } = await reader.dialogs({ limit: 200 })
        const row = chats.find(chat => String(chat.id) === String(chatId))
        targets.push({ id: typeof chatId === 'number' ? chatId : row?.id ?? 0, title: row?.title ?? String(chatId) })
      }
      const samples: Array<{ text?: string; date?: number; chat: string }> = []
      const sampleLimit = Math.min(limitOf(args.limit, 100), 300)
      for (const target of targets) {
        try {
          const page = await reader.messages({ chatId: target.id, limit: sampleLimit, fromSelf: true })
          for (const message of page.messages) samples.push({ text: message.text, date: message.date, chat: target.title })
        } catch {
          // A chat this account cannot read contributes no sample; the others still count.
        }
      }
      const label = useAll ? `跨 ${targets.length} 个会话` : targets[0]?.title ?? ''
      const profile = buildStyleProfile(samples, label)
      const outPath = typeof args.out === 'string' && args.out.trim() !== '' ? args.out : join(stateDir(), 'style', 'default.md')
      const target = resolve(outPath)
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, profile, 'utf8')
      if (args.json === true) return JSON.stringify({ path: target, samples: samples.length, chats: targets.length }, null, 2)
      return `${profile}已写入 ${target}（样本 ${samples.length} 条，来自 ${targets.length} 个会话）`
    }),
  }
}

/** The chunked read: one part per page, newest part first, every part chronological. */
async function readChunked(
  reader: TelegramReader,
  chatId: Peer,
  total: number,
  chunkSize: number,
  args: Record<string, unknown>,
  threadId?: number,
): Promise<string> {
  const dir = resolve(String(args.out))
  await mkdir(dir, { recursive: true })
  const fromSelf = args.fromMe === true
  const before = args.before === undefined ? undefined : positiveInt(args.before, 'before')
  let cursor = before
  const withMedia = args.media === true
  const mediaDir = join(dir, 'media')
  const mediaPaths = new Map<number, string>()
  const parts: Array<{ file: string; from: number; to: number; count: number; fromTime: string; toTime: string }> = []
  let title = String(chatId)
  let read = 0
  let reachedStart = false

  const fetchMedia = async (messages: ReaderMessage[]): Promise<void> => {
    if (!withMedia) return
    for (const message of messages) {
      const media = message.media
      if (media === null || media === undefined || media.kind === 'sticker') continue
      if (typeof media.size === 'number' && media.size > MAX_ATTACHMENT_BYTES) continue
      try {
        const file = await guarded(() => reader.download({ chatId, messageId: message.id }))
        const given = typeof media.name === 'string' && media.name !== '' ? media.name.replace(/[^\w.-]+/g, '_') : ''
        const name = given === '' ? `${message.id}.${extensionOf(file.mime)}` : `${message.id}-${given}`
        await mkdir(mediaDir, { recursive: true })
        await writeFile(join(mediaDir, name), file.data)
        mediaPaths.set(message.id, `media/${name}`)
      } catch {
        // One unavailable attachment does not abort the whole window.
      }
    }
  }

  const writeIndex = async (): Promise<void> => {
    await writeFile(join(dir, 'index.json'), `${JSON.stringify({
      chat: { id: chatId, title },
      ...(threadId === undefined ? {} : { topic: threadId }),
      read,
      requested: total,
      reachedStart,
      chunkSize,
      order: 'parts run newest to oldest; every part is chronological',
      parts,
    }, null, 2)}\n`, 'utf8')
  }

  const flush = async (buffer: ReaderMessage[]): Promise<void> => {
    if (buffer.length === 0) return
    buffer.sort((left, right) => left.id - right.id)
    const name = `part-${String(parts.length + 1).padStart(3, '0')}.md`
    const header = `# 第 ${parts.length + 1} 段 (#${buffer[0]?.id ?? 0} .. #${buffer.at(-1)?.id ?? 0})\n\n`
    const lines = buffer.map(message => {
      const line = compactLine(message)
      const path = mediaPaths.get(message.id)
      return path === undefined ? line : `${line}\n![](${path})`
    })
    await writeFile(join(dir, name), header + lines.join('\n') + '\n', 'utf8')
    const first = buffer[0]
    const last = buffer.at(-1)
    if (first === undefined || last === undefined) return
    parts.push({
      file: name,
      from: first.id,
      to: last.id,
      count: buffer.length,
      fromTime: new Date(first.date ?? 0).toISOString().slice(0, 16).replace('T', ' '),
      toTime: new Date(last.date ?? 0).toISOString().slice(0, 16).replace('T', ' '),
    })
  }

  try {
    while (read < total) {
      const want = Math.min(chunkSize, total - read)
      const page = await guarded(() => reader.messages({
        chatId,
        limit: want,
        fromSelf,
        ...(threadId === undefined ? {} : { threadId }),
        ...(cursor === undefined ? {} : { beforeId: cursor }),
      }))
      if (page.messages.length === 0) {
        reachedStart = true
        break
      }
      if (page.messages.length < want) reachedStart = true
      if (page.messages[0]?.chat?.title !== undefined) title = page.messages[0].chat.title
      await fetchMedia(page.messages)
      read += page.messages.length
      cursor = Math.min(...page.messages.map(message => message.id))
      await flush([...page.messages])
    }
  } finally {
    await writeIndex()
  }
  const times = parts.flatMap(part => [part.fromTime, part.toTime]).sort()
  return `${dir} total=${read} parts=${parts.length}\n最早 ${times[0] ?? '-'} 最新 ${times.at(-1) ?? '-'}`
}

/* -------------------------------------------------------------------------- */
/*                              send-side actions                              */
/* -------------------------------------------------------------------------- */

/** Build the send/edit/forward tool. */
function sendTool(actions: Record<string, Action>): ToolRegistration {
  return {
    name: 'telegram_send',
    description: 'Send, reply, edit, delete, forward, pin or mark-read messages in Telegram as this account. Writes that affect the chat (send, reply, edit, delete, forward, pin, mark-read) only show a dry-run preview unless confirm is true. Content that looks like credentials is refused before sending.',
    parameters: {
      action: { type: 'string', required: true, enum: ['send', 'reply', 'edit', 'delete', 'forward', 'pin', 'mark-read'], description: 'What to do.' },
      chat: { type: 'string', description: 'Target chat id (supergroup -100…) or @username. For forward this is the destination.' },
      id: { type: 'integer', description: 'Message id: the target for reply/edit/pin/mark-read, or the source message for forward.' },
      ids: { type: 'array', items: { type: 'integer' }, description: 'For delete: several message ids. Takes precedence with id combined.' },
      text: { type: 'string', description: 'Message text for send/reply/edit.' },
      textFile: { type: 'string', description: 'Read the text from this local file instead of text (send/reply/edit).' },
      file: { type: 'string', description: 'For send/reply: upload this local file. Kind is guessed from the extension unless kind is set.' },
      kind: { type: 'string', enum: ['photo', 'video', 'animation', 'document', 'sticker'], description: 'How an uploaded file is rendered.' },
      from: { type: 'string', description: 'For forward: source chat id or @username.' },
      unpin: { type: 'boolean', description: 'For pin: true unpins instead of pinning.' },
      silent: { type: 'boolean', description: 'For pin: do not notify chat members.' },
      confirm: { type: 'boolean', description: 'Set true to actually perform the write. Without it, only a preview is returned.' },
    },
    output: TEXT_OUTPUT,
    async execute(raw) {
      assertAction(raw)
      const handler = actions[String(raw.action)]
      if (handler === undefined) throw new Error(`未知的 action：${String(raw.action)}`)
      return handler(raw)
    },
  }
}

/** Read the message body from text or a text file. */
async function bodyOf(args: Record<string, unknown>): Promise<string> {
  if (typeof args.textFile === 'string' && args.textFile.trim() !== '') {
    return (await readFile(resolve(args.textFile.trim()), 'utf8')).trim()
  }
  if (typeof args.text === 'string') return args.text
  return ''
}

/** Build every send-side action. */
function buildSendActions(context: ActionContext): Record<string, Action> {
  const sendOrReply = (reply: boolean): Action => async args => {
    const chatId = chatOf(args.chat)
    const caption = await bodyOf(args)
    const filePath = typeof args.file === 'string' && args.file.trim() !== '' ? args.file.trim() : undefined
    if (filePath === undefined && caption.trim() === '') throw new Error('需要 text、textFile 或 file')
    const replyTo = reply ? positiveInt(args.id, 'id') : undefined
    const kind = filePath === undefined ? undefined : typeof args.kind === 'string' && args.kind !== '' ? args.kind : guessKind(filePath)
    assertSafeOutgoing(caption)
    if (filePath !== undefined) assertSafeFilePath(resolve(filePath))
    if (args.confirm !== true) {
      const what = filePath === undefined ? '文字' : `文件 ${resolve(filePath)}（${kind ?? 'document'}）`
      return preview(
        [`[dry-run] 将要${replyTo === undefined ? '发送到' : `回复 #${replyTo}，会话`} ${chatId}：${what}`, ...(caption === '' ? [] : [caption])],
        'confirm: true 才真正发送',
      )
    }
    return context.run(async reader => {
      let mediaToken: string | undefined
      if (filePath !== undefined) {
        const data = await readFile(resolve(filePath))
        const uploaded = await reader.upload(new Uint8Array(data), { name: basename(filePath), mime: guessMime(filePath) })
        mediaToken = uploaded.token
      }
      const result = await reader.send({
        chatId,
        text: caption,
        ...(mediaToken === undefined ? {} : { mediaToken, ...(kind === undefined ? {} : { mediaKind: kind }) }),
        ...(replyTo === undefined ? {} : { replyTo }),
      })
      if (mediaToken === undefined) await recordReply(chatId, result.messageId, caption)
      return `已发送 messageId=${result.messageId}${sentLink(chatId, result.messageId)}`
    })
  }

  return {
    send: sendOrReply(false),
    reply: sendOrReply(true),

    edit: async args => {
      const chatId = chatOf(args.chat)
      const messageId = positiveInt(args.id, 'id')
      const body = await bodyOf(args)
      if (body.trim() === '') throw new Error('需要 text 或 textFile：新内容不能为空')
      assertSafeOutgoing(body)
      if (args.confirm !== true) return preview([`[dry-run] 将要把 #${messageId} 改成：`, body], 'confirm: true 才真正修改')
      return context.run(async reader => {
        const result = await reader.edit({ chatId, messageId, text: body })
        return `已修改 messageId=${result.messageId}（原消息保留编号，群里显示「已编辑」）`
      })
    },

    delete: async args => {
      const chatId = chatOf(args.chat)
      const targets = messageIdsOf(args.id, args.ids)
      if (args.confirm !== true) {
        return preview([`[dry-run] 将要删除 ${chatId} 中的 ${targets.map(id => `#${id}`).join(', ')}（对所有人撤销）`], 'confirm: true 才真正删除')
      }
      return context.run(async reader => {
        const result = await reader.delete({ chatId, messageIds: targets })
        await forgetReplies(chatId, targets)
        return `已删除 ${result.deleted} 条`
      })
    },

    forward: async args => {
      const toChatId = chatOf(args.chat)
      const fromChatId = chatOf(args.from)
      const messageId = positiveInt(args.id, 'id')
      if (args.confirm !== true) {
        return preview([`[dry-run] 将要把 ${fromChatId} 的 #${messageId} 转发到 ${toChatId}`], 'confirm: true 才真正转发')
      }
      return context.run(async reader => {
        const result = await reader.forward({ fromChatId, toChatId, messageIds: [messageId] })
        const link = result.messageIds.length === 0 ? '' : sentLink(toChatId, result.messageIds[0] ?? 0)
        return `已转发 messageId=${result.messageIds.join(',')}${link}`
      })
    },

    pin: async args => {
      const chatId = chatOf(args.chat)
      const messageId = positiveInt(args.id, 'id')
      const unpin = args.unpin === true
      if (args.confirm !== true) {
        return preview([`[dry-run] 将${unpin ? '取消置顶' : '置顶'} ${chatId} 的 #${messageId}`], 'confirm: true 才真正修改')
      }
      return context.run(async reader => {
        await reader.pin({ chatId, messageId, unpin, silent: args.silent === true })
        return `已${unpin ? '取消置顶' : '置顶'} #${messageId}`
      })
    },

    'mark-read': async args => {
      const chatId = chatOf(args.chat)
      const upTo = positiveInt(args.id, 'id')
      if (args.confirm !== true) {
        return preview([`[dry-run] 将把 ${chatId} 的已读位置推进到 #${upTo}（更新的消息仍未读）`], 'confirm: true 才真正执行')
      }
      return context.run(async reader => {
        const result = await reader.markRead({ chatId, maxId: upTo })
        return `已把 ${chatId} 的已读位置推进到 #${result.upTo}`
      })
    },
  }
}

/* -------------------------------------------------------------------------- */
/*                               media actions                                 */
/* -------------------------------------------------------------------------- */

/** Build the sticker/GIF/media tool. */
function mediaTool(actions: Record<string, Action>): ToolRegistration {
  return {
    name: 'telegram_media',
    description: 'Download or send Telegram media: save the media of one or more messages, list the account\'s sticker packs or saved GIFs, download one sticker or GIF to inspect it, or send a sticker/GIF. Attachments over 10 MB are skipped. send-sticker and send-gif only preview unless confirm is true.',
    parameters: {
      action: { type: 'string', required: true, enum: ['media', 'stickers', 'gifs', 'sticker-file', 'gif-file', 'send-sticker', 'send-gif'], description: 'What to do.' },
      chat: { type: 'string', description: 'For media/send-sticker/send-gif: chat id or @username.' },
      id: { type: 'integer', description: 'For media: one message id whose media to save.' },
      ids: { type: 'array', items: { type: 'integer' }, description: 'For media: several message ids.' },
      out: { type: 'string', description: 'Output directory for media (file names are <messageId>.<ext>) or full output path for sticker-file/gif-file. Defaults to the plugin state media directory.' },
      set: { type: 'string', description: 'Sticker pack short name, for stickers/sticker-file/send-sticker.' },
      index: { type: 'integer', description: 'Zero-based sticker/GIF index; default 0.' },
      confirm: { type: 'boolean', description: 'Set true to actually send; otherwise preview only.' },
      json: { type: 'boolean', description: 'Return structured JSON where supported.' },
    },
    output: TEXT_OUTPUT,
    async execute(raw) {
      assertAction(raw)
      const handler = actions[String(raw.action)]
      if (handler === undefined) throw new Error(`未知的 action：${String(raw.action)}`)
      return handler(raw)
    },
  }
}

/** Write one downloaded file and describe where it went. */
async function saveFile(target: string, data: Uint8Array): Promise<string> {
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, data)
  return target
}

/** Build every media action. */
function buildMediaActions(context: ActionContext): Record<string, Action> {
  return {
    media: args => context.run(async reader => {
      const chatId = chatOf(args.chat)
      const targets = messageIdsOf(args.id, args.ids)
      const dir = typeof args.out === 'string' && args.out.trim() !== '' ? resolve(args.out) : join(stateDir(), 'media')
      const results: Array<{ messageId: number; path: string; mime: string; size: number }> = []
      const lines: string[] = []
      for (const messageId of targets) {
        try {
          const file = await reader.download({ chatId, messageId })
          const path = join(dir, `${messageId}.${extensionOf(file.mime)}`)
          await saveFile(path, file.data)
          const saved = { messageId, path, mime: file.mime, size: file.size }
          results.push(saved)
          lines.push(`${path} ${file.mime} ${file.size} bytes`)
        } catch (error) {
          if (targets.length === 1) throw error
          lines.push(`[skip] #${messageId}: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
      if (args.json === true) return JSON.stringify({ messages: results }, null, 2)
      return lines.length === 0 ? '(没有取到媒体)' : lines.join('\n')
    }),

    stickers: args => context.run(async reader => {
      const setName = typeof args.set === 'string' && args.set.trim() !== '' ? args.set.trim() : undefined
      if (setName === undefined) {
        const { sets } = await reader.stickerSets()
        if (args.json === true) return JSON.stringify({ sets }, null, 2)
        if (sets.length === 0) return '(账户没有安装贴纸包)'
        return sets.map(set => `${set.shortName}\t${set.count}\t${set.title}`).join('\n')
      }
      const pack = await reader.stickers(setName)
      if (args.json === true) return JSON.stringify(pack, null, 2)
      const lines = [`${pack.title} (${pack.stickers.length} 个)`]
      for (const sticker of pack.stickers) {
        lines.push(`${sticker.index}\t${sticker.emoji || '-'}\t${Math.round((sticker.size ?? 0) / 1024)}KB\t${sticker.mime ?? ''}`)
      }
      return lines.join('\n')
    }),

    gifs: args => context.run(async reader => {
      const { gifs } = await reader.gifs()
      if (args.json === true) return JSON.stringify({ gifs }, null, 2)
      if (gifs.length === 0) return '(账户没有收藏动图；Telegram 会把发过的 GIF 自动存进这个列表)'
      return gifs.map(gif => `${gif.index}\t${Math.round((gif.size ?? 0) / 1024)}KB\t${gif.width ?? '?'}x${gif.height ?? '?'}\t${gif.mime ?? ''}`).join('\n')
    }),

    'sticker-file': args => context.run(async reader => {
      const setName = required(args.set, 'set')
      const index = args.index === undefined ? 0 : positiveIntOrZero(args.index, 'index')
      const file = await reader.stickerFile({ shortName: setName, index })
      const defaultName = `${file.name}.${extensionOf(file.mime)}`
      const out = typeof args.out === 'string' && args.out.trim() !== '' ? resolve(args.out) : join(stateDir(), 'media', defaultName)
      await saveFile(out, file.data)
      if (args.json === true) return JSON.stringify({ path: out, mime: file.mime, size: file.data.length, emoji: file.emoji }, null, 2)
      return `${out} ${file.mime} ${file.data.length} bytes${file.emoji === '' ? '' : ` emoji=${JSON.stringify(file.emoji)}`}\n用 read_image 看一眼再决定发不发；动图/动画贴纸用 ffmpeg 抽帧`
    }),

    'gif-file': args => context.run(async reader => {
      const index = args.index === undefined ? 0 : positiveIntOrZero(args.index, 'index')
      const file = await reader.gifFile({ index })
      const defaultName = `${file.name}.${extensionOf(file.mime)}`
      const out = typeof args.out === 'string' && args.out.trim() !== '' ? resolve(args.out) : join(stateDir(), 'media', defaultName)
      await saveFile(out, file.data)
      if (args.json === true) return JSON.stringify({ path: out, mime: file.mime, size: file.data.length }, null, 2)
      return `${out} ${file.mime} ${file.data.length} bytes\n用 read_image 看一眼再决定发不发；动图/动画贴纸用 ffmpeg 抽帧`
    }),

    'send-sticker': async args => {
      const chatId = chatOf(args.chat)
      const setName = required(args.set, 'set')
      const index = args.index === undefined ? 0 : positiveIntOrZero(args.index, 'index')
      if (args.confirm !== true) {
        return preview([`[dry-run] 将要把贴纸包 ${setName} 的第 ${index} 个贴纸发到 ${chatId}`], 'confirm: true 才真正发送')
      }
      return context.run(async reader => {
        const result = await reader.sendSticker({ chatId, shortName: setName, index })
        return `已发送贴纸 messageId=${result.messageId}${sentLink(chatId, result.messageId)}`
      })
    },

    'send-gif': async args => {
      const chatId = chatOf(args.chat)
      const index = args.index === undefined ? 0 : positiveIntOrZero(args.index, 'index')
      if (args.confirm !== true) {
        return preview([`[dry-run] 将要把收藏的第 ${index} 个动图发到 ${chatId}`], 'confirm: true 才真正发送')
      }
      return context.run(async reader => {
        const result = await reader.sendGif({ chatId, index })
        return `已发送动图 messageId=${result.messageId}${sentLink(chatId, result.messageId)}`
      })
    },
  }
}

/** A zero-based index: a non-negative integer. */
function positiveIntOrZero(value: unknown, name: string): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isInteger(parsed) || parsed < 0) throw new Error(`${name} 需要非负整数，收到 ${String(value)}`)
  return parsed
}

/* -------------------------------------------------------------------------- */
/*                            moderation actions                               */
/* -------------------------------------------------------------------------- */

/** Build the moderation tool. */
function moderateTool(actions: Record<string, Action>): ToolRegistration {
  return {
    name: 'telegram_moderate',
    description: 'Moderate a Telegram group with this account\'s admin rights: mute, kick/ban or release a member, optionally delete all their messages in the group or report them to Telegram. Only previews unless confirm is true. Check the account\'s own rights with telegram_chat action rights first.',
    parameters: {
      action: { type: 'string', required: true, enum: ['ban', 'unban'], description: 'ban restricts a member; unban releases them.' },
      chat: { type: 'string', description: 'Group chat id (-100…) or @username.' },
      user: { type: 'string', description: 'Target user id or @username. Never a phone number.' },
      mode: { type: 'string', enum: ['mute', 'kick', 'release'], description: 'For ban: mute (default), kick or release. unban is always release.' },
      until: { type: 'integer', description: 'For ban: seconds until the restriction expires; omit for permanent.' },
      purge: { type: 'boolean', description: 'For ban: also delete every message the user sent in this group.' },
      report: { type: 'boolean', description: 'For ban: also report the user to Telegram for spam.' },
      confirm: { type: 'boolean', description: 'Set true to actually perform; otherwise preview only.' },
    },
    output: TEXT_OUTPUT,
    async execute(raw) {
      assertAction(raw)
      const handler = actions[String(raw.action)]
      if (handler === undefined) throw new Error(`未知的 action：${String(raw.action)}`)
      return handler(raw)
    },
  }
}

/** Build every moderation action. */
function buildModerateActions(context: ActionContext): Record<string, Action> {
  return {
    ban: async args => moderate(args, 'ban', context),
    unban: async args => moderate(args, 'unban', context),
  }
}

/** One restrict operation. */
async function moderate(args: Record<string, unknown>, action: 'ban' | 'unban', context: ActionContext): Promise<string> {
  const chatId = chatOf(args.chat)
  const user = userOf(args.user)
  const mode = action === 'unban' ? 'release' : typeof args.mode === 'string' ? args.mode : 'mute'
  if (mode !== 'mute' && mode !== 'kick' && mode !== 'release') throw new Error('mode 只能是 mute、kick 或 release')
  const until = args.until === undefined ? 0 : positiveInt(args.until, 'until')
  const purge = args.purge === true
  const report = args.report === true
  if (args.confirm !== true) {
    const extras = [purge ? '删除其全部历史消息' : '', report ? '举报给 Telegram' : ''].filter(Boolean)
    const tail = extras.length === 0 ? '' : `，并${extras.join('、')}`
    return preview([`[dry-run] 将对 ${user} 在 ${chatId} 执行 ${mode}${until > 0 ? `，${until} 秒后自动解除` : '，永久'}${tail}`], 'confirm: true 才真正执行')
  }
  return context.run(async reader => {
    await reader.restrict({ chatId, userId: user, mode, ...(until > 0 ? { until } : {}) })
    const done = [`已执行 ${mode}：${user}`]
    if (purge) {
      await reader.purge({ chatId, userId: user })
      done.push(`已删除其在本群的全部历史消息：${user}`)
    }
    if (report) {
      await reader.report({ chatId, userId: user })
      done.push(`已举报给 Telegram：${user}`)
    }
    return done.join('\n')
  })
}
