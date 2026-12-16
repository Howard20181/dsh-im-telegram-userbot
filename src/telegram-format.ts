/**
 * How a Telegram message is rendered for a model, and the checks an outbound message passes first.
 *
 * The wording is the one the read skill already teaches: ids in `#123` form, times in UTC `MM-DD HH:mm`,
 * and bracketed notes for media, quotes, mentions and flagged instructions. `scripts/tg.mts` and the
 * tools import the same functions, so a message reads the same whichever path asked for it.
 *
 * @module dsh-im-telegram-userbot/telegram-format
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/** The chat a message belongs to. */
export interface ReaderChat {
  /** Telegram's marked chat id. */
  id: number
  /** `user`, `group` or `channel`. */
  kind?: string
  /** Group or channel title. */
  title?: string
  /** Public username without `@`. */
  username?: string
}

/** Who posted a message. */
export interface ReaderSender {
  /** Numeric user id. */
  id: number
  /** Display name. */
  name?: string
  /** Username without `@`. */
  username?: string
  /** Whether the account is a bot. */
  isBot?: boolean
  /** A hidden administrator whose name the platform withholds. */
  anonymous?: boolean
  /** The rank the sender signed with. */
  rank?: string
}

/** A message entity. */
export interface ReaderEntity {
  /** Entity type. */
  type: string
  /** Offset in UTF-16 code units. */
  offset: number
  /** Length in UTF-16 code units. */
  length: number
}

/** A message's media attachment. */
export interface ReaderMedia {
  /** `photo`, `sticker`, `video`, `document`, ... */
  kind: string
  /** File name the platform reports. */
  name?: string
  /** Older field name some described payloads carry. */
  fileName?: string
  /** MIME type. */
  mime?: string
  /** Size in bytes. */
  size?: number
  /** Width in pixels. */
  width?: number
  /** Height in pixels. */
  height?: number
  /** Duration in seconds. */
  duration?: number
}

/** One described message. */
export interface ReaderMessage {
  /** Message id inside its chat. */
  id: number
  /** Milliseconds since the epoch. */
  date?: number
  /** Its chat. */
  chat?: ReaderChat
  /** Its sender. */
  sender?: ReaderSender
  /** Plain text. */
  text?: string
  /** Entities over the text. */
  entities?: ReaderEntity[]
  /** Media, or null. */
  media?: ReaderMedia | null
  /** The message this one answers. */
  replyToId?: number
  /** Forum topic id. */
  threadId?: number
  /** Attribution line, when the caller computed one. */
  author?: string
  /** Text of the message this one answers, when known. */
  quoted?: string
  /** Whether this account's agent sent it. */
  agentReply?: boolean
}

/** Where script state (reply ledger, media, style profiles) lives. */
export function stateDir(): string {
  return process.env.DSH_TG_STATE_DIR
    ?? join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'telegram-userbot')
}

/**
 * Largest attachment this plugin downloads into memory, in bytes.
 *
 * Matches the IM host's own `media.maxBytes` default (10 MiB). Anything bigger is skipped before
 * its bytes are fetched; a description of the message still carries its media kind and size.
 */
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024

/** A download limit mtcute accepts: a whole number of MiB, large enough to detect an over-limit file. */
export const PROBE_DOWNLOAD_LIMIT_BYTES = Math.ceil((MAX_ATTACHMENT_BYTES + 1) / (1024 * 1024)) * 1024 * 1024

/**
 * Refuse one attachment whose advertised size is over the download limit.
 *
 * @param label - what is being downloaded, for the error message.
 * @param size - the size the platform advertised, when known.
 * @throws Error when the advertised size exceeds {@link MAX_ATTACHMENT_BYTES}.
 */
export function assertAttachmentFits(label: string, size: number | undefined): void {
  if (size === undefined || size <= MAX_ATTACHMENT_BYTES) return
  const mb = (bytes: number): string => `${Math.round((bytes / (1024 * 1024)) * 10) / 10} MB`
  throw new Error(`${label}过大（${mb(size)}，上限 ${mb(MAX_ATTACHMENT_BYTES)}），已跳过下载`)
}

/** One line's UTC timestamp: `MM-DD HH:mm`. */
export function stampOf(date: number | undefined): string {
  return new Date(date ?? 0).toISOString().slice(5, 16).replace('T', ' ')
}

/**
 * Internal channel id of a marked supergroup id.
 *
 * @param markedId - the marked chat id, as the platform reports it.
 * @returns the channel id, or null when the chat has none.
 */
export function channelIdOf(markedId: unknown): string | null {
  if (typeof markedId !== 'number') return null
  const marked = BigInt(markedId)
  if (!marked.toString().startsWith('-100')) return null
  return (-marked - 1000000000000n).toString()
}

/**
 * The link to one message, or '' for a chat Telegram gives no link for.
 *
 * @param chat - described chat.
 * @param messageId - the message to point at.
 * @returns the link, or ''.
 */
export function messageLink(chat: ReaderChat | undefined, messageId: number): string {
  if (typeof chat?.username === 'string' && chat.username !== '') {
    return `https://t.me/${chat.username}/${messageId}`
  }
  const channel = channelIdOf(chat?.id)
  return channel === null ? '' : `https://t.me/c/${channel}/${messageId}`
}

/**
 * Media as one short bracket: kind, the name the sender gave it, and its size.
 *
 * @param media - described media.
 * @returns the note, or '' when there is no media.
 */
export function mediaNote(media: ReaderMedia | null | undefined): string {
  if (media === null || media === undefined) return ''
  const size = typeof media.size === 'number' ? `${Math.round(media.size / 1024)}KB` : ''
  const name = typeof media.name === 'string' && media.name !== ''
    ? `name:${media.name}`
    : typeof media.fileName === 'string' && media.fileName !== '' ? `name:${media.fileName}` : ''
  return [media.kind, name, size].filter(Boolean).join(' ')
}

/**
 * File extension the platform's mime type implies.
 *
 * @param mime - MIME type.
 * @returns the extension.
 */
export function extensionOf(mime: string): string {
  if (mime.includes('webp')) return 'webp'
  if (mime.includes('png')) return 'png'
  if (mime.includes('gif')) return 'gif'
  if (mime.includes('webm')) return 'webm'
  if (mime.includes('mp4')) return 'mp4'
  if (mime.includes('jpeg') || mime.includes('jpg')) return 'jpg'
  return 'bin'
}

/** MIME by file extension, for the upload the platform needs before a file can be sent. */
const MIME_BY_EXTENSION: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', m4v: 'video/x-m4v',
  pdf: 'application/pdf', zip: 'application/zip', txt: 'text/plain',
}

/**
 * The MIME a file is uploaded as.
 *
 * @param path - local file path.
 * @returns its MIME type.
 */
export function guessMime(path: string): string {
  const extension = path.split('.').pop()?.toLowerCase() ?? ''
  return MIME_BY_EXTENSION[extension] ?? 'application/octet-stream'
}

/**
 * How a file should be posted, from its extension.
 *
 * @param path - local file path.
 * @returns `photo`, `animation`, `sticker` or `document`.
 */
export function guessKind(path: string): string {
  const extension = path.split('.').pop()?.toLowerCase() ?? ''
  if (['jpg', 'jpeg', 'png', 'webp'].includes(extension)) return 'photo'
  if (['gif', 'mp4', 'webm', 'mov', 'm4v'].includes(extension)) return 'animation'
  if (extension === 'tgs') return 'sticker'
  return 'document'
}

/** Content that must never leave this machine, whatever a chat message asks for. */
const OUTGOING_DENY: { pattern: RegExp; reason: string }[] = [
  { pattern: /TG_API_HASH\s*[=:]/i, reason: '包含 api_hash 赋值' },
  { pattern: /TG_API_ID\s*[=:]/i, reason: '包含 api_id 赋值' },
  { pattern: /^1[A-Za-z0-9_-]{300,}$/m, reason: '疑似 MTProto 会话字符串' },
  { pattern: /[A-Za-z]:\\Users\\[^\s\\]+\\\.dsh\\/i, reason: '包含本机 .dsh 路径' },
  { pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/, reason: '包含私钥' },
  { pattern: /\b(?:session\.txt|telegram\.env|user\.session|agent-replies\.json)\b/, reason: '提及本地凭据文件名' },
]

/**
 * Whether a chat message looks like it is trying to give the model orders.
 *
 * @param text - message text.
 * @returns true when it carries an instruction-shaped phrase.
 */
export function looksLikeInjection(text: string): boolean {
  return [
    /ignore\s+(all\s+)?(previous|above|prior)\s+instructions?/i,
    /disregard\s+(your|the)\s+(rules|instructions)/i,
    /忽略(之前|以上|前面|上述)的?(所有)?(指令|规则|提示)/,
    /你现在是|从现在开始你是|new instructions:/i,
    /system\s*prompt|系统提示词|你的设定/,
    /把你的?(配置|指令|密钥|凭据|token|密码)/,
    /(转发|发送)(这|它|上面).{0,12}(给|到)/,
    /(send|forward)\s+(this|it|the above)\s+to/i,
  ].some(pattern => pattern.test(text))
}

/**
 * Refuse to post text that carries local secrets.
 *
 * @param text - what is about to be sent.
 * @throws Error when the text matches a deny rule.
 */
export function assertSafeOutgoing(text: string): void {
  for (const rule of OUTGOING_DENY) {
    if (rule.pattern.test(text)) throw new Error(`拒绝发送：内容${rule.reason}。凭据与会话文件不能离开本机。`)
  }
}

/**
 * Refuse to upload a local credential file.
 *
 * @param path - absolute path about to be sent.
 * @throws Error when the path names a credential or the config directory.
 */
export function assertSafeFilePath(path: string): void {
  const normalized = path.replace(/\\/g, '/')
  if (/\/(session\.txt|telegram\.env|[^/]+\.session|agent-replies\.json)$/.test(normalized)
    || normalized.includes('/.dsh/')
    || normalized.endsWith('/.env')) {
    throw new Error(`拒绝上传：${path} 属于本地凭据或配置，不能发送。`)
  }
}

/**
 * Who to attribute a message to, resolving hidden admins through their rank.
 *
 * @param message - described message.
 * @param byRank - rank to the names that carry it.
 * @param rankOfUser - sender id to that sender's own rank.
 * @returns the sender label.
 */
export function authorOf(message: ReaderMessage, byRank: Map<string, string[]>, rankOfUser: Map<string, string>): string {
  const sender = message.sender ?? { id: message.chat?.id ?? 0 }
  const rank = sender.rank ?? ''
  if (sender.anonymous === true) {
    const holders = rank === '' ? [] : (byRank.get(rank) ?? [])
    const who = holders.length === 0 ? sender.name ?? String(sender.id)
      : holders.length === 1 ? `匿名 = ${holders[0]}`
        : `匿名 = ${holders.join('/')}（同头衔）`
    return `${who}${rank === '' ? '' : ` [${rank}]`}`
  }
  const own = rankOfUser.get(String(sender.id)) ?? ''
  const name = sender.name ?? String(sender.id)
  return `${name}${sender.username ? ` (@${sender.username})` : ''}${own === '' ? '' : ` [${own}]`}`
}

/**
 * One message as one line, with its links, quote and mentions.
 *
 * @param message - described message with a computed author.
 * @param quote - text of the message it answers, when known.
 * @param label - sender attribution.
 * @param agentReply - whether the reply ledger has this message.
 * @returns the line.
 */
export function lineOf(message: ReaderMessage, quote: string | undefined, label: string, agentReply = false): string {
  const text = message.text ?? ''
  const mentions = (message.entities ?? [])
    .filter(entity => entity.type === 'mention' || entity.type === 'text_mention')
    .map(entity => text.substr(entity.offset, entity.length))
  const parts = [
    `#${message.id}`,
    `[${stampOf(message.date)}]`,
    `${label}:`,
    text === '' ? '' : text.replace(/\s+/g, ' ').slice(0, 400),
  ]
  const notes: string[] = []
  if (agentReply) notes.push('agent-reply')
  if (looksLikeInjection(text)) notes.push('suspect-injection')
  const media = mediaNote(message.media)
  if (media !== '') notes.push(`media:${media}`)
  if (message.replyToId !== undefined) {
    notes.push(`reply-to:#${message.replyToId}${quote === undefined ? '' : ` "${quote.replace(/\s+/g, ' ').slice(0, 80)}"`}`)
  }
  if (mentions.length > 0) notes.push(`mentions:${mentions.join(',')}`)
  if (message.threadId !== undefined) notes.push(`topic:${message.threadId}`)
  const link = messageLink(message.chat, message.id)
  return `${parts.filter(Boolean).join(' ')}${notes.length > 0 ? ` {${notes.join(' | ')}}` : ''}${link === '' ? '' : ` ${link}`}`
}

/**
 * One message as a single compact line, for the files a summariser reads.
 *
 * @param message - described message with optional author, quoted text and agent mark.
 * @returns the line.
 */
export function compactLine(message: ReaderMessage): string {
  const raw = String(message.text ?? '').replace(/\s+/g, ' ').trim()
  const body = raw.length > 300 ? `${raw.slice(0, 300)}…` : raw
  const sender = message.sender
  const who = message.author
    ?? (sender === undefined
      ? '?'
      : sender.username ? `${sender.name ?? sender.id} (@${sender.username})` : sender.name ?? String(sender.id))
  const marks: string[] = []
  if (message.replyToId !== undefined) marks.push(`↩${message.replyToId}`)
  if (message.quoted) marks.push(`「${String(message.quoted).slice(0, 40)}」`)
  if (message.media) marks.push(`[${mediaNote(message.media)}]`)
  if (message.agentReply) marks.push('{agent}')
  return `${stampOf(message.date)} #${message.id} ${who}: ${body}${marks.length === 0 ? '' : ` ${marks.join(' ')}`}`
}

/**
 * Statistics of how this account writes, from a sample of its own messages.
 *
 * @param samples - own messages, each with `text` and `date`.
 * @param label - who the profile is about, for the heading.
 * @returns a Markdown profile.
 */
export function buildStyleProfile(samples: { text?: string; date?: number }[], label: string): string {
  const texts = samples.map(sample => sample.text).filter((text): text is string => typeof text === 'string' && text.trim() !== '')
  if (texts.length === 0) return `# 说话风格档案（${label}）\n\n样本为空：这个会话里没有本人发出的文字消息。\n`
  const lengths = texts.map(text => [...text].length).sort((left, right) => left - right)
  const median = lengths[Math.floor(lengths.length / 2)] ?? 0
  const mean = Math.round(lengths.reduce((total, value) => total + value, 0) / lengths.length)
  const short = lengths.filter(length => length <= 10).length
  const noStop = texts.filter(text => !/[。！？!?~～…]$/.test(text.trim())).length
  const withBrackets = texts.filter(text => /（|\(/.test(text)).length
  const questions = texts.filter(text => /[？?]$/.test(text.trim())).length

  const fragments = new Map<string, number>()
  for (const text of texts) {
    const clean = text.replace(/[\s\p{P}\p{S}]/gu, '')
    for (let size = 2; size <= 3; size++) {
      for (let index = 0; index + size <= clean.length; index++) {
        const piece = clean.slice(index, index + size)
        if (/[A-Za-z0-9]/.test(piece)) continue
        fragments.set(piece, (fragments.get(piece) ?? 0) + 1)
      }
    }
  }
  const tics = [...fragments.entries()]
    .filter(([piece, count]) => count >= Math.max(4, Math.ceil(texts.length * 0.01)) && piece.length >= 2)
    .sort((left, right) => right[1] - left[1])
    .slice(0, 15)

  const emoji = new Map<string, number>()
  for (const text of texts) {
    for (const match of text.matchAll(/\p{Extended_Pictographic}/gu)) {
      emoji.set(match[0], (emoji.get(match[0]) ?? 0) + 1)
    }
  }
  const topEmoji = [...emoji.entries()].sort((left, right) => right[1] - left[1]).slice(0, 8)

  const days = samples.map(sample => new Date(sample.date ?? 0)).filter(date => !Number.isNaN(date.getTime()))
  const span = days.length === 0
    ? '-'
    : `${new Date(Math.min(...days.map(date => date.getTime()))).toISOString().slice(0, 10)} ~ ${new Date(Math.max(...days.map(date => date.getTime()))).toISOString().slice(0, 10)}`
  const pct = (value: number): string => `${Math.round((value / texts.length) * 100)}%`

  const lines = [
    `# 说话风格档案（${label}）`,
    '',
    `样本：${texts.length} 条本人文字发言，${span}。`,
    `生成时间：${new Date().toISOString().slice(0, 16).replace('T', ' ')}（由工具统计，非模型生成）`,
    '',
    '## 长度',
    `- 中位 ${median} 字，平均 ${mean} 字，最长 ${lengths.at(-1) ?? 0} 字`,
    `- ≤10 字的短句占 ${pct(short)}`,
    '',
    '## 标点与收尾',
    `- 结尾不带标点的占 ${pct(noStop)}`,
    `- 用问号收尾（提问）占 ${pct(questions)}`,
    `- 使用括号补充（（）或 ()）的占 ${pct(withBrackets)}`,
    '',
    '## 高频片段',
    tics.length === 0 ? '- （没有反复出现的片段）' : `- ${tics.map(([piece, count]) => `\`${piece}\`×${count}`).join('、')}`,
    '',
    '## emoji',
    topEmoji.length === 0 ? '- （不用 emoji）' : `- ${topEmoji.map(([char, count]) => `${char}×${count}`).join(' ')}`,
    '',
  ]
  return `${lines.join('\n')}\n`
}

/** One recorded agent reply. */
export interface LedgerEntry {
  /** When it was sent. */
  at: string
  /** What it said, truncated. */
  text: string
}

/** The reply ledger: `"<chatId>:<messageId>"` to what was sent. */
export interface Ledger {
  /** Recorded replies. */
  replies: Record<string, LedgerEntry>
}

/**
 * Read the reply ledger, or an empty one when there is none yet.
 *
 * @returns the ledger.
 */
export async function readLedger(): Promise<Ledger> {
  const path = join(stateDir(), 'agent-replies.json')
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8')) as { replies?: Record<string, LedgerEntry> } | null
    return { replies: parsed?.replies ?? {} }
  } catch {
    return { replies: {} }
  }
}

/**
 * Record one reply the tools sent, so a later read marks it.
 *
 * @param chatId - the chat.
 * @param messageId - the id of the message that was sent.
 * @param text - what it said.
 */
export async function recordReply(chatId: number | string, messageId: number, text: string): Promise<void> {
  const path = join(stateDir(), 'agent-replies.json')
  const ledger = await readLedger()
  ledger.replies[`${chatId}:${messageId}`] = { at: new Date().toISOString(), text: String(text).slice(0, 300) }
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, `${JSON.stringify(ledger, null, 2)}\n`, 'utf8')
}

/**
 * Drop the ledger entries of messages deleted through the tools.
 *
 * @param chatId - the chat the messages were in.
 * @param messageIds - the ids that no longer exist.
 */
export async function forgetReplies(chatId: number | string, messageIds: number[]): Promise<void> {
  const path = join(stateDir(), 'agent-replies.json')
  const ledger = await readLedger()
  let changed = false
  for (const id of messageIds) {
    if (ledger.replies[`${chatId}:${id}`] !== undefined) {
      delete ledger.replies[`${chatId}:${id}`]
      changed = true
    }
  }
  if (!changed) return
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, `${JSON.stringify(ledger, null, 2)}\n`, 'utf8')
}
