/**
 * A Telegram account read through mtcute, authorized by the grant the official adapter uses.
 *
 * The account comes from the DSH credential document and nowhere else: the grant record
 * (`im-telegram-store/user-<id>`, the record `@deepseek-ai/dsh-im-telegram-store` writes) holds
 * the authorization keys, and `TG_ACTIVE_ACCOUNT` names which account to read. Nothing is written
 * back, so a read-only run cannot change the credential document or the account.
 *
 * Every method returns the JSON `tg.mjs` and `skills/telegram-read/SKILL.md` describe: marked chat
 * ids, message ids unique inside their chat, dates in milliseconds, and the media and entity
 * vocabularies the CLI reads.
 *
 * @module dsh-im-telegram-userbot/scripts/mtcute-client
 */

import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { Document, Long, Message, PeersIndex } from '@mtcute/core'
import type { tl, UploadedFile } from '@mtcute/core'
import { BaseTelegramClient, TelegramClient } from '@mtcute/core/client.js'
import type { MemoryTelegramStore, TelegramStorage } from '@deepseek-ai/cordis-plugin-im-adapter-telegram'

import type { DescribedEntity, DescribedMedia, DescribedMessage, DescribedSender } from '../lib/described.js'
import { parseCredentialRefs, resolveApiCredentialsForScript } from '../lib/credentials.js'
import { GRANT_PREFIX, STORAGE_LIMITS, userAccountId } from '../lib/grant.js'
import { ACTIVE_ACCOUNT_REF } from '../lib/selection.js'
import { assertAttachmentFits, MAX_ATTACHMENT_BYTES, PROBE_DOWNLOAD_LIMIT_BYTES } from '../lib/telegram-format.js'
import { loadOfficialAdapter } from '../lib/runtime-official.js'

/** Messages one history request may ask the platform for. */
const PAGE_LIMIT = 100

/** Messages one `messages` call returns at most, across pages. */
const MAX_HISTORY = 30000

/** Minimum gap between consecutive history or search page requests. */
const PAGE_INTERVAL_MS = 1000

/** Flood waits one page request absorbs before the error reaches the caller. */
const PAGE_FLOOD_ATTEMPTS = 8

/** Admin log events one request may ask the platform for. */
const ADMIN_LOG_PAGE_LIMIT = 100

/**
 * The seconds an mtcute RPC error asks the caller to wait.
 *
 * mtcute waits out short flood controls itself; longer ones surface as code 420 with the
 * platform's `seconds`. Any other failure is not a flood wait.
 *
 * @param error - the thrown value.
 * @returns seconds to wait, or undefined when the error is not a flood wait.
 */
function floodWaitSeconds(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined
  const candidate = error as { code?: unknown, seconds?: unknown }
  if (candidate.code !== 420) return undefined
  return typeof candidate.seconds === 'number' && Number.isFinite(candidate.seconds) && candidate.seconds >= 0
    ? candidate.seconds
    : 0
}

/** One message carries 4096 characters; `send` splits above this. */
const TEXT_LIMIT = 4000

/** Caption limit of one media message. */
const CAPTION_LIMIT = 1000

/** How long an uploaded file stays available for a retried send. */
const UPLOAD_TTL_MS = 60 * 60 * 1000

/** Credential key of one account's grant record. */
const GRANT_RECORD = new RegExp(`^${GRANT_PREFIX}(\\d+)$`)

/**
 * mtcute entity kind → the platform entity vocabulary the CLI reads.
 *
 * Three names differ (`strikethrough`/`strike`, `phone_number`/`phone`, `emoji`/`custom_emoji`),
 * so the mapping is explicit rather than a copy of the kind.
 */
const ENTITY_TYPES: Record<string, string> = {
  bold: 'bold',
  italic: 'italic',
  underline: 'underline',
  strikethrough: 'strike',
  code: 'code',
  pre: 'pre',
  spoiler: 'spoiler',
  blockquote: 'blockquote',
  mention: 'mention',
  text_mention: 'text_mention',
  hashtag: 'hashtag',
  bot_command: 'bot_command',
  url: 'url',
  text_link: 'text_link',
  email: 'email',
  phone_number: 'phone',
  cashtag: 'cashtag',
  emoji: 'custom_emoji',
}

/**
 * Chat kind of one mtcute chat type, in the vocabulary this tool prints.
 *
 * Telegram's `channel` constructor covers both broadcast channels and supergroups, and this tool
 * has always called both `channel`; mtcute separates them, so `supergroup` and `gigagroup` read
 * back as `channel`.
 */
const KIND_BY_CHAT_TYPE: Record<string, string> = {
  group: 'group',
  supergroup: 'channel',
  channel: 'channel',
  gigagroup: 'channel',
  monoforum: 'group',
  community: 'group',
}

/** The participant class names the `rights` report prints, per mtcute member status. */
const ROLE_BY_STATUS: Record<string, string> = {
  creator: 'ChannelParticipantCreator',
  admin: 'ChannelParticipantAdmin',
  member: 'ChannelParticipant',
  restricted: 'ChannelParticipantBanned',
  banned: 'ChannelParticipantBanned',
  left: 'ChannelParticipantLeft',
}

/**
 * Read one property without letting it fail the whole message.
 *
 * mtcute parses the raw object inside its getters; an attribute it does not model throws, and one
 * unusual message must not drop a page of history.
 *
 * @param object - the message or media object.
 * @param key - the property to read.
 * @returns its value, or undefined when reading it threw.
 */
function safe(object: any, key: string): any {
  try {
    return object?.[key]
  } catch {
    return undefined
  }
}

/** The chat title a peer carries, empty for a user. */
function titleOf(peer: any): string {
  return peer !== undefined && peer !== null && peer.type === 'chat' && typeof peer.title === 'string' ? peer.title : ''
}

/** The display name a peer carries, empty when the platform withholds it. */
function nameOf(peer: any): string {
  const name = peer === undefined || peer === null ? undefined : safe(peer, 'displayName')
  return typeof name === 'string' ? name : ''
}

/** The public username a peer carries, empty when it has none. */
function usernameOf(peer: any): string {
  const username = peer === undefined || peer === null ? undefined : safe(peer, 'username')
  return typeof username === 'string' ? username : ''
}

/** The chat kind this tool prints for one peer. */
function kindOf(peer: any): string {
  if (peer === undefined || peer === null) return 'group'
  if (peer.type === 'user') return 'user'
  return KIND_BY_CHAT_TYPE[safe(peer, 'chatType')] ?? 'group'
}

/**
 * The dimension attribute of one document, if it has one.
 *
 * @param document - a raw or wrapped document.
 * @returns its width and height, or undefined.
 */
function imageSizeOf(document: any): { w: number, h: number } | undefined {
  for (const attribute of document?.attributes ?? []) {
    if (attribute._ === 'documentAttributeImageSize') return attribute
  }
  return undefined
}

/**
 * Media metadata of one message, or null.
 *
 * @param message - mtcute message.
 * @returns `{kind, name?, mime?, size?, width?, height?, duration?}`, or null when the message
 * carries no media this tool reports.
 */
function mediaOf(message: any): DescribedMedia | null {
  const media = safe(message, 'media')
  if (media === undefined || media === null) return null
  const type = safe(media, 'type')
  let kind: string
  if (type === 'photo') kind = 'photo'
  else if (type === 'sticker') kind = 'sticker'
  else if (type === 'video') {
    kind = safe(media, 'isAnimation') === true ? 'animation'
      : safe(media, 'isRound') === true ? 'video_note' : 'video'
  } else if (type === 'voice') kind = 'voice'
  else if (type === 'audio') kind = 'audio'
  else if (type === 'document') kind = 'document'
  else return null
  const described: DescribedMedia = { kind }
  // Telegram stores every photo as JPEG; mtcute's photo carries no MIME of its own.
  const fields: Array<[keyof DescribedMedia, unknown]> = [
    ['name', safe(media, 'fileName')],
    ['mime', type === 'photo' ? 'image/jpeg' : safe(media, 'mimeType')],
    ['size', safe(media, 'fileSize')],
    ['width', safe(media, 'width')],
    ['height', safe(media, 'height')],
    ['duration', safe(media, 'duration')],
  ]
  for (const [key, value] of fields) {
    // A zero or an empty string is the platform saying "not set", not a value worth printing.
    if (typeof value === 'string' && value !== '') Object.assign(described, { [key]: value })
    else if (typeof value === 'number' && Number.isFinite(value) && value !== 0) Object.assign(described, { [key]: value })
  }
  return described
}

/**
 * One mtcute message in the JSON the CLI consumes.
 *
 * @param message - mtcute message.
 * @returns `{id, date, chat, sender, text, entities, media, replyToId?, threadId?}`.
 */
function describe(message: Message): DescribedMessage {
  const chat = safe(message, 'chat')
  const chatId: number = chat === undefined ? 0 : chat.id
  const sender = safe(message, 'sender')
  const entities: DescribedEntity[] = []
  for (const entity of safe(message, 'entities') ?? []) {
    const type = ENTITY_TYPES[safe(entity, 'kind')]
    // An unknown entity is dropped rather than reported without a type; every consumer reads `type`.
    if (type === undefined) continue
    entities.push({
      type,
      offset: entity.offset,
      length: entity.length,
      ...(type === 'text_mention' ? { userId: entity.params?.userId } : {}),
      ...(type === 'text_link' ? { url: entity.params?.url } : {}),
    })
  }
  const describedSender: DescribedSender = {
    id: sender === undefined ? chatId : sender.id,
    // An anonymous admin posts as the chat itself, so the chat title is the fallback name.
    name: sender === undefined
      ? titleOf(chat) || String(chatId)
      : titleOf(sender) || nameOf(sender) || titleOf(chat) || String(chatId),
    username: usernameOf(sender),
    isBot: sender !== undefined && sender.type === 'user' && sender.isBot === true,
    // Nothing in the update names the poster: Telegram hides it and only the rank travels.
    ...(sender !== undefined && safe(message.raw, 'fromId') === undefined ? { anonymous: true } : {}),
    // A hidden poster still signs with their rank here, which the admin list can resolve.
    ...(typeof safe(message, 'signature') === 'string' && message.signature !== '' ? { rank: message.signature } : {}),
  }
  const described: DescribedMessage = {
    id: message.id,
    // mtcute reports a Date; the CLI and every line of output count milliseconds.
    date: (safe(message, 'date') ?? new Date(0)).getTime(),
    chat: {
      id: chatId,
      kind: kindOf(chat),
      title: titleOf(chat) || String(chatId),
      username: usernameOf(chat),
    },
    sender: describedSender,
    // A service message carries no text; an empty body keeps every consumer's shape intact.
    text: safe(message, 'text') ?? '',
    entities,
    media: mediaOf(message),
  }
  const replyTo = safe(message, 'replyToMessage')
  const replyToId = safe(replyTo, 'id')
  if (typeof replyToId === 'number') described.replyToId = replyToId
  const threadId = safe(replyTo, 'threadId')
  if (typeof threadId === 'number') described.threadId = threadId
  return described
}

/**
 * Split a body on line boundaries.
 *
 * @param text - the body.
 * @returns the parts, each within one message's text limit.
 */
function splitText(text: string): string[] {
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

/** DSH home: the environment names it, otherwise the platform's home directory. */
function dshHome(): string {
  return process.env.DSH_HOME ?? join(process.env.USERPROFILE ?? process.env.HOME ?? '.', '.dsh')
}

/** Strip the quotes a YAML writer puts around a scalar. */
function unquote(value: string): string {
  return String(value).trim().replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1')
}

/** Split one `name: value` line; the value is empty for a block opener. */
function splitField(line: string): [string, string] {
  const at = line.indexOf(':')
  if (at < 0) return [unquote(line), '']
  return [unquote(line.slice(0, at)), unquote(line.slice(at + 1))]
}

/**
 * Extract the grant records of a credential document.
 *
 * The document is YAML owned by another package, and this reads only the shape that package
 * writes: `records:`, one two-space-indented record key, `kind`, and a `payload` mapping holding
 * `v`, `keys` and `kv`. Everything else in the document is skipped, and a record without that
 * shape is treated as absent rather than guessed at.
 *
 * @param text - the credentials document.
 * @returns user id → grant.
 */
function parseGrantRecords(text: string): Record<string, any> {
  const grants: Record<string, any> = {}
  let inRecords = false
  let record: { id: string, kind: string } | null = null
  let payload: { v: number, keys: Record<string, string>, kv: Record<string, string> } | null = null
  let map = ''
  const finish = (): void => {
    if (record !== null && payload !== null && record.kind === 'grant' && Object.keys(payload.keys).length > 0) {
      grants[record.id] = { v: payload.v, keys: payload.keys, kv: payload.kv }
    }
    record = null
    payload = null
    map = ''
  }
  for (const line of String(text).split('\n')) {
    if (line.trim() === '') continue
    const indent = line.length - line.trimStart().length
    if (indent === 0) {
      finish()
      inRecords = /^records:\s*$/.test(line)
      continue
    }
    if (!inRecords) continue
    if (indent === 2) {
      finish()
      const match = GRANT_RECORD.exec(unquote(line.trim().replace(/:\s*$/, '')))
      if (match !== null) record = { id: match[1], kind: '' }
      continue
    }
    if (record === null) continue
    const [name, value] = splitField(line.trim())
    if (indent === 4) {
      if (name === 'kind') record.kind = value
      else if (name === 'payload') payload = { v: 1, keys: {}, kv: {} }
      continue
    }
    if (payload === null) continue
    if (indent === 6) {
      if (name === 'v') payload.v = Number(value)
      else if (name === 'keys' || name === 'kv') map = name
      continue
    }
    if (indent === 8 && (map === 'keys' || map === 'kv')) payload[map][name] = value
  }
  finish()
  return grants
}

/**
 * The account this tool reads: the grant of the active account, or of the only one stored.
 *
 * @returns the adapter account id, the Telegram user id and the grant.
 * @throws when the document holds no grant, or several and none is named active.
 */
export function resolveAccount(): { id: string, userId: number, grant: any } {
  let text = ''
  try {
    text = readFileSync(join(dshHome(), '.credentials.yaml'), 'utf8')
  } catch {
    text = ''
  }
  const active = unquote(parseCredentialRefs(text)[ACTIVE_ACCOUNT_REF] ?? '')
  const grants = parseGrantRecords(text)
  const ids = Object.keys(grants).sort()
  if (ids.length === 0) {
    throw new Error('凭据里没有 Telegram 授权记录：先在插件页的 Telegram 卡片上扫码登录')
  }
  const named = grants[active] !== undefined ? active : ''
  if (named !== '') return { id: userAccountId(Number(named)), userId: Number(named), grant: grants[named] }
  if (ids.length === 1) return { id: userAccountId(Number(ids[0])), userId: Number(ids[0]), grant: grants[ids[0]] }
  throw new Error(`凭据里有多个 Telegram 账号（${ids.join(', ')}），把 ${ACTIVE_ACCOUNT_REF} 设成其中一个的 id`)
}

/**
 * A process-local official store seeded with the grant read from the document.
 *
 * The script never writes DSH credentials: grant or table writes made by mtcute stay in this
 * process-local {@link MemoryTelegramStore}.
 *
 * @param account - the adapter account id and its grant.
 * @returns the store the adapter's storage reads.
 */
export async function createScriptStore(account: { id: string, grant: any }): Promise<MemoryTelegramStore> {
  const adapter = await loadOfficialAdapter()
  const store = new adapter.MemoryTelegramStore()
  await store.writeGrant(account.id, account.grant)
  return store
}

/** Where mtcute's log lines go: a refused call must not print a stack trace of someone else's. */
const logSink = {
  error: (format: string, ...rest: unknown[]) => console.error(`[mtcute] ${format}`, ...rest),
  warn: (format: string, ...rest: unknown[]) => console.warn(`[mtcute] ${format}`, ...rest),
  info: () => {},
  debug: () => {},
}

/** One staged upload, which a later `send` names by token. */
interface StagedUpload {
  /** The uploaded file, ready to be posted. */
  uploaded: UploadedFile
  /** File name the platform shows. */
  name?: string
  /** MIME type the send names. */
  mime?: string
  /** Staging time, so an hour-old buffer can be dropped. */
  at: number
}

/** One actor or target in an admin log entry. */
function adminActorOf(user: any): { id: number, name: string, username?: string } {
  const id = Number(safe(user, 'id') ?? 0)
  const named = typeof safe(user, 'name') === 'string' ? safe(user, 'name') : ''
  const name = nameOf(user) || named || titleOf(user) || String(id)
  const username = usernameOf(user)
  return { id, name, ...(username === '' ? {} : { username }) }
}

/** A human-readable actor or target label. */
function adminActorLabel(actor: { name: string, username?: string }): string {
  return `${actor.name}${actor.username === undefined || actor.username === '' ? '' : ` (@${actor.username})`}`
}

/** Collapse whitespace and shorten a value for one text line. */
function adminPreview(value: any, max = 80): string {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  return text.length > max ? `${text.slice(0, max)}…` : text
}

/** The Chinese label for a boolean setting. */
function adminOnOff(value: any): string {
  return value === true ? '开启' : '关闭'
}

/** True permission flags of a raw TL rights or restrictions object. */
function adminTrueFlags(raw: any): Record<string, boolean> | undefined {
  if (raw === null || typeof raw !== 'object') return undefined
  const flags: Record<string, boolean> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (key !== '_' && value === true) flags[key] = true
  }
  return Object.keys(flags).length === 0 ? undefined : flags
}

/** The id, text and sender of a message carried inside an admin log action. */
function adminMessageInfo(message: any): { id: number, text: string, sender?: any } {
  const rawId = Number(safe(message, 'id') ?? 0)
  const rawText = safe(message, 'text')
  const sender = safe(message, 'sender')
  return {
    id: Number.isFinite(rawId) ? rawId : 0,
    text: typeof rawText === 'string' ? rawText : '',
    ...(sender === undefined || sender === null ? {} : { sender }),
  }
}

/** A stable snake_case type for a raw action mtcute did not translate. */
function adminRawActionType(rawAction: any): string {
  const rawType = typeof rawAction?._ === 'string' ? rawAction._ : ''
  if (rawType === '') return 'unknown'
  return rawType
    .replace(/^channelAdminLogEventAction/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
}

/**
 * One mtcute admin log event as plain JSON plus a one-line Chinese summary.
 *
 * @param event - ChatEvent returned by getChatEventLog.
 * @returns the normalized row.
 */
function describeAdminLogEvent(event: any): {
  id: string
  date: number
  type: string
  actor: { id: number, name: string, username?: string }
  summary: string
  target?: { id: number, name: string, username?: string }
  messageId?: number
  text?: string
  oldText?: string
  newText?: string
  details?: Record<string, any>
} {
  const raw = safe(event, 'raw') ?? {}
  const action = safe(event, 'action')
  const rawAction = safe(raw, 'action') ?? {}
  const type = typeof action?.type === 'string' && action.type !== '' ? action.type : adminRawActionType(rawAction)
  const actor = adminActorOf(safe(event, 'actor'))
  const idValue = safe(event, 'id')
  const dateValue = safe(event, 'date')
  const row: {
    id: string
    date: number
    type: string
    actor: { id: number, name: string, username?: string }
    summary: string
    target?: { id: number, name: string, username?: string }
    messageId?: number
    text?: string
    oldText?: string
    newText?: string
    details?: Record<string, any>
  } = {
    id: idValue === undefined || idValue === null ? '0' : String(idValue),
    date: dateValue instanceof Date ? dateValue.getTime() : 0,
    type,
    actor,
    summary: type,
  }
  const setDetails = (values: Record<string, any>): void => {
    const kept: Record<string, any> = {}
    for (const [key, value] of Object.entries(values)) {
      if (value !== undefined) kept[key] = value
    }
    if (Object.keys(kept).length > 0) row.details = kept
  }
  const targetOfMember = (member: any): { id: number, name: string, username?: string } | undefined => {
    const user = safe(member, 'user')
    return user === undefined || user === null ? undefined : adminActorOf(user)
  }
  const targetOfMessage = (message: any): { id: number, name: string, username?: string } | undefined => {
    const sender = safe(message, 'sender')
    return sender === undefined || sender === null ? undefined : adminActorOf(sender)
  }
  const linkText = (link: any): string => {
    const value = safe(link, 'link')
    return typeof value === 'string' ? value : ''
  }
  switch (type) {
    case 'user_joined':
      row.summary = '加入群组'
      break
    case 'user_left':
      row.summary = '离开群组'
      break
    case 'user_joined_invite':
      row.summary = '通过邀请链接加入'
      break
    case 'user_joined_approved': {
      const approvedBy = safe(action, 'approvedBy')
      row.summary = approvedBy === undefined || approvedBy === null
        ? '通过邀请链接加入'
        : `通过邀请链接加入（批准人 ${adminActorLabel(adminActorOf(approvedBy))}）`
      break
    }
    case 'user_invited': {
      const target = targetOfMember(safe(action, 'member'))
      if (target !== undefined) {
        row.target = target
        row.summary = `邀请 ${adminActorLabel(target)} 加入`
      } else {
        row.summary = '邀请成员加入'
      }
      break
    }
    case 'title_changed': {
      const oldValue = safe(action, 'old') ?? ''
      const newValue = safe(action, 'new') ?? ''
      row.summary = `修改群标题：${adminPreview(oldValue, 60)} → ${adminPreview(newValue, 60)}`
      setDetails({ old: oldValue, new: newValue })
      break
    }
    case 'description_changed': {
      const oldValue = safe(action, 'old') ?? ''
      const newValue = safe(action, 'new') ?? ''
      row.summary = `修改群简介：${adminPreview(oldValue, 60)} → ${adminPreview(newValue, 60)}`
      setDetails({ old: oldValue, new: newValue })
      break
    }
    case 'username_changed': {
      const oldValue = safe(action, 'old') ?? ''
      const newValue = safe(action, 'new') ?? ''
      row.summary = `修改用户名：${oldValue || '(无)'} → ${newValue || '(无)'}`
      setDetails({ old: oldValue, new: newValue })
      break
    }
    case 'usernames_changed': {
      const oldValue = Array.isArray(safe(action, 'old')) ? action.old : []
      const newValue = Array.isArray(safe(action, 'new')) ? action.new : []
      row.summary = `修改用户名列表：${oldValue.join(', ') || '(无)'} → ${newValue.join(', ') || '(无)'}`
      setDetails({ old: oldValue, new: newValue })
      break
    }
    case 'photo_changed':
      row.summary = '更换群头像'
      break
    case 'invites_toggled':
      row.summary = `邀请开关：${adminOnOff(safe(action, 'old'))} → ${adminOnOff(safe(action, 'new'))}`
      setDetails({ old: safe(action, 'old'), new: safe(action, 'new') })
      break
    case 'signatures_toggled':
      row.summary = `签名开关：${adminOnOff(safe(action, 'old'))} → ${adminOnOff(safe(action, 'new'))}`
      setDetails({ old: safe(action, 'old'), new: safe(action, 'new') })
      break
    case 'msg_pinned': {
      const info = adminMessageInfo(safe(action, 'message'))
      row.messageId = info.id
      row.text = info.text
      const sender = targetOfMessage(safe(action, 'message'))
      if (sender !== undefined) row.target = sender
      row.summary = `更新置顶消息 #${info.id}${info.text === '' ? '' : `：${adminPreview(info.text, 80)}`}`
      break
    }
    case 'msg_edited': {
      const oldInfo = adminMessageInfo(safe(action, 'old'))
      const newInfo = adminMessageInfo(safe(action, 'new'))
      row.messageId = newInfo.id || oldInfo.id
      row.oldText = oldInfo.text
      row.newText = newInfo.text
      const sender = targetOfMessage(safe(action, 'new')) ?? targetOfMessage(safe(action, 'old'))
      if (sender !== undefined) row.target = sender
      row.summary = `编辑消息 #${row.messageId}：${adminPreview(oldInfo.text, 60)} → ${adminPreview(newInfo.text, 60)}`
      break
    }
    case 'msg_deleted': {
      const info = adminMessageInfo(safe(action, 'message'))
      row.messageId = info.id
      row.text = info.text
      const sender = targetOfMessage(safe(action, 'message'))
      if (sender !== undefined) row.target = sender
      const who = sender === undefined ? '' : `${adminActorLabel(sender)}${info.text === '' ? '' : '：'}`
      row.summary = `删除消息 #${info.id}${who === '' && info.text === '' ? '' : `（${who}${adminPreview(info.text, 80)}）`}`
      break
    }
    case 'poll_stopped': {
      const info = adminMessageInfo(safe(action, 'message'))
      row.messageId = info.id
      row.summary = `结束投票 #${info.id}`
      break
    }
    case 'msg_sent': {
      const info = adminMessageInfo(safe(action, 'message'))
      row.messageId = info.id
      row.text = info.text
      row.summary = `发送消息 #${info.id}${info.text === '' ? '' : `：${adminPreview(info.text, 80)}`}`
      break
    }
    case 'user_perms_changed': {
      const oldMember = safe(action, 'old')
      const newMember = safe(action, 'new')
      const target = targetOfMember(newMember) ?? targetOfMember(oldMember)
      if (target !== undefined) row.target = target
      const oldStatus = String(safe(oldMember, 'status') ?? '')
      const newStatus = String(safe(newMember, 'status') ?? '')
      const restrictions = adminTrueFlags(safe(newMember, 'restrictions'))
      setDetails({ oldStatus, newStatus, ...(restrictions === undefined ? {} : { restrictions }) })
      const who = target === undefined ? '成员' : adminActorLabel(target)
      if (oldStatus !== 'banned' && newStatus === 'banned') row.summary = `封禁 ${who}`
      else if (oldStatus === 'banned' && newStatus !== 'banned') row.summary = `解除封禁 ${who}`
      else if (oldStatus !== 'restricted' && newStatus === 'restricted') row.summary = `限制 ${who}`
      else if (oldStatus === 'restricted' && newStatus !== 'restricted') row.summary = `解除限制 ${who}`
      else row.summary = `修改 ${who} 的成员权限（${oldStatus || '?'} → ${newStatus || '?'}）`
      break
    }
    case 'user_admin_perms_changed': {
      const oldMember = safe(action, 'old')
      const newMember = safe(action, 'new')
      const target = targetOfMember(newMember) ?? targetOfMember(oldMember)
      if (target !== undefined) row.target = target
      const oldStatus = String(safe(oldMember, 'status') ?? '')
      const newStatus = String(safe(newMember, 'status') ?? '')
      const rights = adminTrueFlags(safe(newMember, 'permissions'))
      setDetails({ oldStatus, newStatus, ...(rights === undefined ? {} : { rights }) })
      const who = target === undefined ? '成员' : adminActorLabel(target)
      if (oldStatus !== 'admin' && newStatus === 'admin') row.summary = `任命 ${who} 为管理员`
      else if (oldStatus === 'admin' && newStatus !== 'admin') row.summary = `撤销 ${who} 的管理员身份`
      else row.summary = `修改 ${who} 的管理员权限`
      break
    }
    case 'participant_rank_edited': {
      const user = safe(action, 'user')
      const target = user === undefined || user === null ? undefined : adminActorOf(user)
      if (target !== undefined) row.target = target
      const prevRank = String(safe(action, 'prevRank') ?? '')
      const newRank = String(safe(action, 'newRank') ?? '')
      setDetails({ prevRank, newRank })
      row.summary = `修改 ${target === undefined ? '成员' : adminActorLabel(target)} 的头衔：${prevRank || '(无)'} → ${newRank || '(无)'}`
      break
    }
    case 'stickerset_changed':
      row.summary = '更换群贴纸包'
      break
    case 'history_toggled':
      row.summary = `新成员历史可见性：${adminOnOff(safe(action, 'old'))} → ${adminOnOff(safe(action, 'new'))}`
      setDetails({ old: safe(action, 'old'), new: safe(action, 'new') })
      break
    case 'def_perms_changed':
      row.summary = '修改群默认权限'
      break
    case 'linked_chat_changed':
      row.summary = `修改关联群：${safe(action, 'old') || '(无)'} → ${safe(action, 'new') || '(无)'}`
      setDetails({ old: safe(action, 'old'), new: safe(action, 'new') })
      break
    case 'location_changed':
      row.summary = '修改群位置'
      break
    case 'slow_mode_changed': {
      const oldValue = safe(action, 'old')
      const newValue = safe(action, 'new')
      row.summary = `慢速模式：${oldValue} 秒 → ${newValue} 秒`
      setDetails({ old: oldValue, new: newValue })
      break
    }
    case 'call_started':
      row.summary = '发起语音聊天'
      break
    case 'call_ended':
      row.summary = '结束语音聊天'
      break
    case 'call_setting_changed':
      row.summary = `语音聊天加入时静音：${adminOnOff(safe(action, 'joinMuted'))}`
      break
    case 'invite_deleted':
    case 'invite_edited':
    case 'invite_revoked': {
      const label = type === 'invite_deleted' ? '删除邀请链接' : type === 'invite_edited' ? '编辑邀请链接' : '撤销邀请链接'
      const newLink = linkText(safe(action, 'new'))
      const oldLink = linkText(safe(action, 'old'))
      const link = linkText(safe(action, 'link'))
      const shown = link || newLink || oldLink
      row.summary = `${label}${shown === '' ? '' : ` ${shown}`}`
      if (shown !== '') setDetails({ link: shown })
      break
    }
    case 'ttl_changed': {
      const oldValue = safe(action, 'old')
      const newValue = safe(action, 'new')
      row.summary = `消息自动删除时间：${oldValue} 秒 → ${newValue} 秒`
      setDetails({ old: oldValue, new: newValue })
      break
    }
    case 'no_forwards_toggled':
      row.summary = `禁止转发：${adminOnOff(safe(action, 'enabled'))}`
      setDetails({ enabled: safe(action, 'enabled') })
      break
    case 'forum_toggled':
      row.summary = `论坛模式：${adminOnOff(safe(action, 'enabled'))}`
      setDetails({ enabled: safe(action, 'enabled') })
      break
    case 'topic_created':
    case 'topic_deleted': {
      const topic = safe(action, 'topic')
      const title = adminPreview(safe(topic, 'title') ?? '', 60)
      row.summary = `${type === 'topic_created' ? '创建话题' : '删除话题'}${title === '' ? '' : `「${title}」`}`
      break
    }
    case 'topic_edited': {
      const oldTitle = adminPreview(safe(safe(action, 'old'), 'title') ?? '', 60)
      const newTitle = adminPreview(safe(safe(action, 'new'), 'title') ?? '', 60)
      row.summary = `编辑话题：${oldTitle || '(无)'} → ${newTitle || '(无)'}`
      setDetails({ oldTitle, newTitle })
      break
    }
    case 'signature_profiles_toggled':
      row.summary = `签名资料：${adminOnOff(safe(action, 'new'))}`
      break
    case 'sub_extend':
      row.summary = '延长订阅'
      break
    case 'available_reactions_changed':
      row.summary = '修改可用表情回应'
      break
    case 'emoji_status_changed':
      row.summary = '修改表情状态'
      break
    case 'emoji_stickerset_changed':
      row.summary = '修改表情贴纸包'
      break
    case 'peer_color_changed':
    case 'profile_peer_color_changed':
      row.summary = '修改颜色设置'
      break
    case 'wallpaper_changed':
      row.summary = '修改壁纸'
      break
    case 'toggle_anti_spam':
      row.summary = `防垃圾模式：${adminOnOff(safe(action, 'enabled'))}`
      setDetails({ enabled: safe(action, 'enabled') })
      break
    case 'toggle_autotranslation':
      row.summary = `自动翻译：${adminOnOff(safe(action, 'enabled'))}`
      setDetails({ enabled: safe(action, 'enabled') })
      break
    case 'participant_mute':
      row.summary = '静音语音聊天成员'
      break
    case 'participant_unmute':
      row.summary = '取消静音语音聊天成员'
      break
    case 'participant_volume':
      row.summary = '调整语音聊天成员音量'
      break
    default:
      row.summary = type
      break
  }
  return row
}

/** One authorized account, read through mtcute. */
export class TelegramReader {
  /** The high-level client, built over the account's storage. */
  client: TelegramClient

  /** The storage that loaded the grant; `authorized` says whether one was stored. */
  storage: TelegramStorage

  /** Staged uploads by token. */
  uploads: Map<string, StagedUpload>

  /** The authorized account, once {@link TelegramReader.start} reached the platform. */
  me: { id: number, username: string, firstName: string, lastName: string, name: string } | null

  /** Last connection failure, empty when the last attempt succeeded. */
  error: string

  /** Minimum gap between paginated read requests; 0 disables pacing. */
  readonly pageIntervalMs: number

  /** Waits between page requests; replaceable in tests. */
  readonly wait: (milliseconds: number) => Promise<void>

  /** When the last paginated request started, or 0 before the first. */
  lastPageAt: number

  /**
   * @param client - the high-level client, built over the account's storage.
   * @param storage - the storage that loaded the grant.
   * @param pacing - page interval and wait implementation; defaults to at most one page request per second.
   */
  constructor(client: TelegramClient, storage: TelegramStorage, pacing: { pageIntervalMs?: number, wait?: (milliseconds: number) => Promise<void> } = {}) {
    this.client = client
    this.storage = storage
    this.uploads = new Map()
    this.me = null
    this.error = ''
    this.pageIntervalMs = pacing.pageIntervalMs ?? PAGE_INTERVAL_MS
    this.wait = pacing.wait ?? ((milliseconds: number) => new Promise(resolve => setTimeout(resolve, milliseconds)))
    this.lastPageAt = 0
  }

  /** Wait until the next page request is due, then mark it as started. */
  async #pacePage(): Promise<void> {
    if (this.pageIntervalMs > 0 && this.lastPageAt > 0) {
      const remaining = this.pageIntervalMs - (Date.now() - this.lastPageAt)
      if (remaining > 0) await this.wait(remaining)
    }
    this.lastPageAt = Date.now()
  }

  /**
   * Run one page request, waiting out a platform rate limit on that page.
   *
   * Pagination loops call this per request so a wait never discards pages already read.
   *
   * @param operation - the request for one page.
   * @returns that page's result.
   */
  async #readPage<T>(operation: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt += 1) {
      await this.#pacePage()
      try {
        return await operation()
      } catch (error) {
        const seconds = floodWaitSeconds(error)
        if (seconds === undefined || attempt >= PAGE_FLOOD_ATTEMPTS) throw error
        process.stderr.write(`[flood] 当前页限流，等待 ${seconds + 1} 秒后重试（第 ${attempt} 次）\n`)
        await this.wait((seconds + 1) * 1000)
      }
    }
  }

  /**
   * Identify the account, without ever falling back to a login prompt.
   *
   * @returns `{me, error, authorized}`; `me` is null when the grant is missing or refused.
   */
  async start(): Promise<{ me: TelegramReader['me'], error: string, authorized: boolean }> {
    if (this.storage.authorized !== true) {
      this.error = '会话未授权：先在插件页的 Telegram 卡片上扫码登录'
      return { me: null, error: this.error, authorized: false }
    }
    try {
      const me = await this.client.getMe()
      this.me = {
        id: Number(me.id),
        username: me.username ?? '',
        firstName: me.firstName ?? '',
        lastName: me.lastName ?? '',
        name: me.displayName ?? '',
      }
      this.error = ''
      return { me: this.me, error: '', authorized: true }
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error)
      return { me: null, error: this.error, authorized: false }
    }
  }

  /** @returns the account this reader authorized with. */
  status(): { me: TelegramReader['me'], error: string, authorized: boolean } {
    return { me: this.me, error: this.error, authorized: this.me !== null }
  }

  /** Release the connection. */
  async stop(): Promise<void> {
    await this.client.destroy().catch(() => {})
  }

  /**
   * The account's chats with their unread counters.
   *
   * @param query - page size and the unread filter.
   * @returns one row per chat, newest activity first.
   */
  async dialogs(query: { limit?: number, unreadOnly?: boolean } = {}): Promise<{ chats: any[] }> {
    const chats: any[] = []
    for await (const dialog of this.client.iterDialogs({ limit: query.limit ?? 50 })) {
      const peer = dialog.peer
      const unread = dialog.unreadCount
      if (query.unreadOnly === true && unread === 0) continue
      chats.push({
        id: peer.id,
        title: titleOf(peer) || nameOf(peer) || String(peer.id),
        kind: kindOf(peer),
        username: usernameOf(peer),
        unread,
        unreadMentions: dialog.unreadMentionsCount,
        lastMessageId: dialog.lastMessage?.id,
      })
    }
    return { chats }
  }

  /**
   * History in one direction, oldest first.
   *
   * `afterId` reads forward from a message, `beforeId` reads backward from one, and a large `limit`
   * is paged because one request carries at most {@link PAGE_LIMIT} messages.
   *
   * @param query - `{chatId, limit?, beforeId?, afterId?, fromSelf?, threadId?}`.
   * @returns the described messages, oldest first, plus whether the request filled its window.
   */
  async messages(query: {
    chatId: number | string
    limit?: number
    beforeId?: number
    afterId?: number
    fromSelf?: boolean
    threadId?: number
  }): Promise<{ messages: DescribedMessage[], hasMore: boolean }> {
    const total = Math.min(query.limit ?? 50, MAX_HISTORY)
    const afterId = query.afterId
    const threadId = query.threadId
    if (threadId !== undefined && afterId !== undefined) {
      return await this.#topicAfter({ chatId: query.chatId, afterId, fromSelf: query.fromSelf, threadId }, total)
    }
    const collected: Message[] = []
    let before = query.beforeId
    while (collected.length < total) {
      const limit = Math.min(PAGE_LIMIT, total - collected.length)
      const page = await this.#page(query, limit, before)
      if (page.length === 0) break
      collected.push(...page)
      if (page.length < limit) break
      before = page[page.length - 1].id
    }
    const described = collected.map(message => describe(message))
    const seen = new Set<number>()
    const unique = described.filter(message => (seen.has(message.id) ? false : (seen.add(message.id), true)))
    unique.sort((left, right) => left.id - right.id)
    return { messages: unique, hasMore: unique.length >= total }
  }

  /**
   * Newer messages of one forum topic, oldest first.
   *
   * Telegram's search index returns topic messages newest first; reading forward from a cursor
   * therefore walks back to the cursor and returns the earliest window above it.
   *
   * @param query - `{chatId, afterId, fromSelf?, threadId}`.
   * @param total - maximum messages to return.
   * @returns the described messages plus whether newer messages remain beyond the window.
   */
  async #topicAfter(query: {
    chatId: number | string
    afterId: number
    fromSelf?: boolean
    threadId: number
  }, total: number): Promise<{ messages: DescribedMessage[], hasMore: boolean }> {
    const newer: Message[] = []
    const seen = new Set<number>()
    let offset = 0
    while (true) {
      const page = await this.#readPage(() => this.client.searchMessages({
        chatId: query.chatId,
        query: '',
        threadId: query.threadId,
        ...(query.fromSelf === true ? { fromUser: 'me' } : {}),
        offset,
        limit: PAGE_LIMIT,
      }))
      if (page.length === 0) break
      let reachedCursor = false
      for (const message of page) {
        if (message.id <= query.afterId) {
          reachedCursor = true
          break
        }
        if (!seen.has(message.id)) {
          seen.add(message.id)
          newer.push(message)
        }
      }
      if (reachedCursor) break
      const last = page[page.length - 1]
      if (last === undefined || last.id === offset) break
      offset = last.id
      if (page.length < PAGE_LIMIT) break
    }
    newer.sort((left, right) => left.id - right.id)
    const described = newer.slice(0, total).map(message => describe(message))
    return { messages: described, hasMore: newer.length > total }
  }

  /**
   * One page of history.
   *
   * @param query - the window.
   * @param limit - messages to ask for.
   * @param before - exclusive upper bound, or undefined.
   * @returns the page, ascending only when reading forward.
   */
  async #page(
    query: { chatId: number | string, afterId?: number, fromSelf?: boolean, threadId?: number },
    limit: number,
    before: number | undefined,
  ): Promise<Message[]> {
    const after = query.afterId
    if (query.threadId !== undefined) {
      return this.#readPage(() => this.client.searchMessages({
        chatId: query.chatId,
        query: '',
        threadId: query.threadId,
        ...(query.fromSelf === true ? { fromUser: 'me' } : {}),
        offset: before ?? 0,
        limit,
      }))
    }
    // The account's own messages are a search by sender: history has no "from me" filter here.
    if (query.fromSelf === true) {
      return this.#readPage(() => this.client.searchMessages({
        chatId: query.chatId,
        fromUser: 'me',
        limit,
        offset: before ?? 0,
        ...(after === undefined ? {} : { minId: after }),
      }))
    }
    if (after !== undefined) {
      // `reverse` reads forward from the cursor, one extra slot because the wrapper spends one on
      // the exclusive start; `minId` keeps the window above the cursor.
      return this.#readPage(() => this.client.getHistory(query.chatId, {
        reverse: true,
        minId: after,
        offset: { id: before === undefined ? after : before + 1, date: 0 },
        limit: limit + 1,
      }))
    }
    // The platform answers nothing for `offset_id = 0` combined with `max_id`, so the cursor is
    // the offset here; without one the read starts at the newest message.
    return this.#readPage(() => this.client.getHistory(query.chatId, {
      limit,
      ...(before === undefined ? {} : { offset: { id: before, date: 0 } }),
    }))
  }

  /**
   * One page of a chat's search index: text the platform indexed, optionally from one sender.
   *
   * A search answers newest first and pages by the id of its last row, so a caller walks a
   * sender's history without reading the whole chat.
   *
   * @param query - `{chatId, text?, fromUser?, beforeId?, limit?, threadId?}`.
   * @returns the matching messages, newest first, and whether the platform has more.
   */
  async search(query: {
    chatId: number | string
    text?: string
    fromUser?: string
    beforeId?: number
    limit?: number
    threadId?: number
  }): Promise<{ messages: DescribedMessage[], hasMore: boolean }> {
    const total = Math.min(query.limit ?? 50, MAX_HISTORY)
    const collected: Message[] = []
    let offset = query.beforeId ?? 0
    while (collected.length < total) {
      const limit = Math.min(PAGE_LIMIT, total - collected.length)
      const page = await this.#readPage(() => this.client.searchMessages({
        chatId: query.chatId,
        query: query.text ?? '',
        ...(query.fromUser === undefined ? {} : { fromUser: query.fromUser }),
        ...(query.threadId === undefined ? {} : { threadId: query.threadId }),
        offset,
        limit,
      }))
      if (page.length === 0) break
      collected.push(...page)
      if (page.length < limit) break
      const last = page[page.length - 1]
      if (last === undefined || last.id === offset) break
      offset = last.id
    }
    const described = collected.map(message => describe(message))
    const seen = new Set<number>()
    const unique = described.filter(message => (seen.has(message.id) ? false : (seen.add(message.id), true)))
    unique.sort((left, right) => right.id - left.id)
    return { messages: unique, hasMore: unique.length >= total }
  }

  /**
   * One message, described like an event.
   *
   * @param query - `{chatId, messageId}`.
   * @returns the described message.
   * @throws when the platform does not have it.
   */
  async message(query: { chatId: number | string, messageId: number }): Promise<{ message: DescribedMessage }> {
    const [found] = await this.client.getMessages(query.chatId, query.messageId)
    if (found === undefined || found === null) throw new Error(`找不到消息 ${query.messageId}`)
    return { message: describe(found) }
  }

  /**
   * Admins of a chat with the rank each one set.
   *
   * A group that hides admins shows the rank instead of a name, so this is the only way to
   * attribute those messages.
   *
   * @param query - `{chatId}`.
   * @returns one row per admin.
   */
  async admins(query: { chatId: number | string }): Promise<{ admins: any[] }> {
    const members = await this.client.getChatMembers(query.chatId, { type: 'admins', limit: 200 })
    return {
      admins: members.map((member) => {
        const user = member.user
        return {
          id: user.id,
          name: nameOf(user) || String(user.id),
          username: usernameOf(user),
          rank: member.title ?? '',
          anonymous: member.permissions?.anonymous === true,
          creator: member.status === 'creator',
        }
      }),
    }
  }

  /**
   * The chat's admin log ("Recent actions"): who changed what, newest first.
   *
   * Only supergroups and channels have one, and the account must be an administrator there.
   * Events are read in paced pages of at most {@link ADMIN_LOG_PAGE_LIMIT}; a flood wait on one
   * page is absorbed without discarding earlier pages.
   *
   * @param query - `{chatId, limit?, beforeId?, afterId?, text?, fromUser?}`.
   * @returns normalized events, whether more may exist, and the cursor for the next older page.
   */
  async adminLog(query: {
    chatId: number | string
    limit?: number
    beforeId?: string | number
    afterId?: string | number
    text?: string
    fromUser?: string | number
  }): Promise<{ events: ReturnType<typeof describeAdminLogEvent>[], hasMore: boolean, nextBefore?: string }> {
    const total = Math.min(query.limit ?? 100, MAX_HISTORY)
    const collected: any[] = []
    let before = query.beforeId === undefined ? undefined : String(query.beforeId)
    const text = typeof query.text === 'string' ? query.text.trim() : ''
    const actor = query.fromUser === undefined
      ? undefined
      : /^-?\d+$/.test(String(query.fromUser)) ? Number(query.fromUser) : String(query.fromUser)
    const minId = query.afterId === undefined ? undefined : Long.fromString(String(query.afterId))
    while (collected.length < total) {
      const limit = Math.min(ADMIN_LOG_PAGE_LIMIT, total - collected.length)
      const page = await this.#readPage(() => this.client.getChatEventLog(query.chatId, {
        limit,
        ...(before === undefined ? {} : { maxId: Long.fromString(before) }),
        ...(minId === undefined ? {} : { minId }),
        ...(text === '' ? {} : { query: text }),
        ...(actor === undefined ? {} : { users: [actor] }),
      }))
      if (page.length === 0) break
      collected.push(...page)
      const last = page[page.length - 1]
      before = String(last.id)
      if (page.length < limit) break
    }
    const events = collected.map(describeAdminLogEvent)
    const lastEvent = events[events.length - 1]
    return {
      events,
      hasMore: events.length >= total && total > 0,
      ...(lastEvent === undefined ? {} : { nextBefore: lastEvent.id }),
    }
  }

  /**
   * Messages that mention this account, from the platform's own mention index.
   *
   * The index holds only unread mentions: reading the chat clears them.
   *
   * @param query - `{chatId, limit?, beforeId?}`.
   * @returns described mentions, oldest first.
   */
  async mentions(query: {
    chatId: number | string
    limit?: number
    beforeId?: number
  }): Promise<{ messages: DescribedMessage[] }> {
    const request: tl.messages.RawGetUnreadMentionsRequest = {
      _: 'messages.getUnreadMentions',
      peer: await this.client.resolvePeer(query.chatId),
      offsetId: query.beforeId ?? 0,
      addOffset: 0,
      limit: Math.min(query.limit ?? 50, PAGE_LIMIT),
      maxId: 0,
      minId: 0,
    }
    const result = await this.client.call(request)
    // A hash-only reply carries no rows; an index read never sends one, but the type allows it.
    if (result._ === 'messages.messagesNotModified') return { messages: [] }
    const peers = PeersIndex.from(result)
    const messages: DescribedMessage[] = []
    for (const row of result.messages) {
      // The index answers `messageEmpty` for a row it no longer has.
      if (row._ !== 'message') continue
      messages.push(describe(new Message(row, peers)))
    }
    messages.sort((left, right) => left.id - right.id)
    return { messages }
  }

  /**
   * Stage resource bytes for one later `send`.
   *
   * @param data - the bytes.
   * @param meta - `{name?, mime?}` the platform shows.
   * @returns the token `send` names, plus what was staged.
   */
  async upload(data: Uint8Array, meta: { name?: string, mime?: string } = {}): Promise<{
    token: string
    name?: string
    mime?: string
    size: number
  }> {
    const uploaded = await this.client.uploadFile({
      file: data,
      ...(meta.name === undefined ? {} : { fileName: meta.name }),
      ...(meta.mime === undefined ? {} : { fileMime: meta.mime }),
    })
    const token = randomBytes(12).toString('hex')
    this.uploads.set(token, { uploaded, name: meta.name, mime: meta.mime ?? uploaded.mime, at: Date.now() })
    for (const [key, staged] of this.uploads) {
      if (Date.now() - staged.at > UPLOAD_TTL_MS) this.uploads.delete(key)
    }
    return { token, name: meta.name, mime: meta.mime, size: data.length }
  }

  /**
   * Send text and/or one staged upload.
   *
   * A body over one message's limit is split on line boundaries and sent as consecutive messages;
   * the reply target belongs to the first part only.
   *
   * @param body - `{chatId, text?, replyTo?, mediaToken?, mediaKind?}`.
   * @returns `{chatId, messageId, messageIds, date}`.
   */
  async send(body: {
    chatId: number | string
    text?: string
    replyTo?: number
    mediaToken?: string
    mediaKind?: string
  }): Promise<{ chatId: number | string, messageId: number, messageIds: number[], date: number }> {
    const text = body.text ?? ''
    const messageIds: number[] = []
    const staged = body.mediaToken === undefined ? undefined : this.uploads.get(body.mediaToken)
    if (body.mediaToken !== undefined && staged === undefined) {
      throw new Error(`unknown upload token ${body.mediaToken}`)
    }
    if (staged !== undefined) {
      const sent = await this.client.sendMedia(body.chatId, inputMediaOf(staged.uploaded, body.mediaKind), {
        caption: text.slice(0, CAPTION_LIMIT),
        ...(body.replyTo === undefined ? {} : { replyTo: body.replyTo }),
      })
      messageIds.push(sent.id)
    } else {
      for (const [index, part] of splitText(text).entries()) {
        const sent = await this.client.sendText(body.chatId, part, {
          ...(index === 0 && body.replyTo !== undefined ? { replyTo: body.replyTo } : {}),
        })
        messageIds.push(sent.id)
      }
    }
    if (messageIds.length === 0) throw new Error('没有发送任何消息')
    return { chatId: body.chatId, messageId: messageIds[messageIds.length - 1], messageIds, date: Date.now() }
  }

  /**
   * Rewrite one of this account's messages.
   *
   * @param body - `{chatId, messageId, text}`.
   * @returns the edited message id.
   */
  async edit(body: {
    chatId: number | string
    messageId: number
    text?: string
  }): Promise<{ messageId: number }> {
    const edited = await this.client.editMessage({
      chatId: body.chatId,
      message: body.messageId,
      text: body.text ?? '',
    })
    return { messageId: safe(edited, 'id') ?? body.messageId }
  }

  /**
   * Revoke messages for everyone.
   *
   * @param body - `{chatId, messageIds}`.
   * @returns how many messages were revoked.
   */
  async delete(body: { chatId: number | string, messageIds: number[] }): Promise<{ deleted: number }> {
    await this.client.deleteMessagesById(body.chatId, body.messageIds, { revoke: true })
    return { deleted: body.messageIds.length }
  }

  /**
   * Forward messages from one chat into another, which is how any existing sticker, GIF or album
   * reaches a chat without downloading and re-uploading it.
   *
   * @param body - `{fromChatId, toChatId, messageIds}`.
   * @returns the ids the copies got in the target chat.
   */
  async forward(body: {
    fromChatId: number | string
    toChatId: number | string
    messageIds: number[]
  }): Promise<{ messageIds: number[] }> {
    const sent = await this.client.forwardMessagesById({
      fromChatId: body.fromChatId,
      toChatId: body.toChatId,
      messages: body.messageIds,
    })
    return { messageIds: (sent ?? []).map(message => message.id) }
  }

  /**
   * Pin or unpin one message.
   *
   * @param body - `{chatId, messageId, unpin?, silent?}`.
   * @returns the affected message.
   */
  async pin(body: {
    chatId: number | string
    messageId: number
    unpin?: boolean
    silent?: boolean
  }): Promise<{ messageId: number }> {
    if (body.unpin === true) await this.client.unpinMessage({ chatId: body.chatId, message: body.messageId })
    else await this.client.pinMessage({ chatId: body.chatId, message: body.messageId, notify: body.silent !== true })
    return { messageId: body.messageId }
  }

  /**
   * Move one chat's read position to a message id.
   *
   * The id is required and must be positive: reading history up to `maxId = 0` marks the whole
   * chat read, which this tool never sends. Messages newer than the id stay unread.
   *
   * @param query - `{chatId, maxId}`.
   * @returns the position that was sent.
   * @throws when the id is not a positive integer.
   */
  async markRead(query: { chatId: number | string, maxId: number }): Promise<{ upTo: number }> {
    if (!Number.isInteger(query.maxId) || query.maxId <= 0) {
      throw new Error(`标记已读需要一个正整数消息 ID，收到 ${String(query.maxId)}`)
    }
    await this.client.readHistory(query.chatId, { maxId: query.maxId })
    return { upTo: query.maxId }
  }

  /**
   * The reactions on one message.
   *
   * @param query - `{chatId, messageId}`.
   * @returns the counts and, when the platform lists them, the reactors with their delay.
   */
  async reactions(query: { chatId: number | string, messageId: number }): Promise<{
    counts: Array<{ emoji: string, documentId?: number, count: number }>
    reactors: Array<{ userId?: number, emoji: string, lagSeconds: number | undefined }>
  }> {
    const [message] = await this.client.getMessages(query.chatId, query.messageId)
    if (message === undefined || message === null) throw new Error(`消息 ${query.messageId} 不存在`)
    const counts = (safe(message, 'reactions')?.reactions ?? []).map((row: any) => {
      const emoji = row.emoji
      return {
        emoji: typeof emoji === 'string' ? emoji : '',
        documentId: typeof emoji === 'string' ? undefined : Number(emoji.toString()),
        count: row.count,
      }
    })
    const postDate = Math.floor((safe(message, 'date') ?? new Date(0)).getTime() / 1000)
    const reactors: Array<{ userId?: number, emoji: string, lagSeconds: number | undefined }> = []
    try {
      const listed = await this.client.getReactionUsers({ chatId: query.chatId, message: query.messageId, limit: 100 })
      for (const item of listed) {
        const emoji = item.emoji
        reactors.push({
          userId: item.peerId,
          emoji: typeof emoji === 'string' ? emoji : '',
          lagSeconds: typeof item.raw?.date === 'number' ? item.raw.date - postDate : undefined,
        })
      }
    } catch {
      // A message can accept reactions while answering no peer list; the counts still stand.
    }
    return { counts, reactors }
  }

  /**
   * Who reacts to the most messages, and how fast after they are posted.
   *
   * One account reacting to a large share of a chat's messages within seconds of each post is the
   * signature of an auto-reaction client; the per-reaction date is what makes the lag measurable.
   *
   * @param query - `{chatId, limit?}`: how much history to scan.
   * @returns the report.
   */
  async reactionReport(query: { chatId: number | string, limit?: number }): Promise<{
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
    const total = Math.min(query.limit ?? 500, MAX_HISTORY)
    const posts: Message[] = []
    let cursor: number | undefined
    while (posts.length < total) {
      const limit = Math.min(PAGE_LIMIT, total - posts.length)
      const page = await this.#readPage(() => this.client.getHistory(query.chatId, {
        limit,
        ...(cursor === undefined ? {} : { offset: { id: cursor, date: 0 } }),
      }))
      if (page.length === 0) break
      posts.push(...page)
      cursor = page[page.length - 1].id
      if (page.length < limit) break
    }

    const byUser = new Map<number, { userId: number, count: number, lags: number[], peer: any }>()
    let withReactions = 0
    for (const post of posts) {
      if ((safe(post, 'reactions')?.reactions ?? []).length === 0) continue
      withReactions += 1
      const postDate = Math.floor((safe(post, 'date') ?? new Date(0)).getTime() / 1000)
      let listed
      try {
        listed = await this.client.getReactionUsers({ chatId: query.chatId, message: post.id, limit: 100 })
      } catch {
        continue
      }
      for (const item of listed) {
        // Only a user reacts for themselves; a channel reaction carries a negative marked id.
        const userId = item.peerId
        if (!(userId > 0)) continue
        const entry = byUser.get(userId) ?? { userId, count: 0, lags: [], peer: item.peer }
        entry.count += 1
        const lag = typeof item.raw?.date === 'number' ? item.raw.date - postDate : Number.NaN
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
      const share = withReactions === 0 ? 0 : entry.count / withReactions
      reactors.push({
        userId: entry.userId,
        name: nameOf(entry.peer) || String(entry.userId),
        username: usernameOf(entry.peer),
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
   * What this account may do in a chat, and under which role.
   *
   * Administration is granted per right, not per "is admin": a moderator may hold only
   * `deleteMessages`, and every admin call is refused without the matching right.
   *
   * @param chatId - the chat.
   * @returns the role, the rank, and the rights that are actually granted.
   */
  async rights(chatId: number | string): Promise<{
    role: string
    rank: string
    creator: boolean
    rights: Record<string, boolean>
  }> {
    const member = await this.client.getChatMember({ chatId, userId: 'me' })
    if (member === null) throw new Error(`本账号不在 ${chatId} 中，读不到权限`)
    const rights: Record<string, boolean> = {}
    for (const [key, value] of Object.entries(member.permissions ?? {})) {
      // `_` is the constructor tag of the raw rights object, not a right.
      if (key === '_') continue
      if (value === true) rights[key] = true
    }
    return {
      role: ROLE_BY_STATUS[member.status] ?? member.status,
      rank: member.title ?? '',
      creator: member.status === 'creator',
      rights,
    }
  }

  /**
   * Restrict or release one member.
   *
   * @param body - `{chatId, userId, mode?, until?}`; `until` is seconds from now.
   * @returns what was applied.
   */
  async restrict(body: {
    chatId: number | string
    userId: number | string
    mode?: 'mute' | 'kick' | 'release'
    until?: number
  }): Promise<{ userId: number | string, mode: string }> {
    const mode = body.mode ?? 'mute'
    const restrictions = mode === 'release' ? {} : {
      sendMessages: true, sendMedia: true, sendStickers: true, sendGifs: true,
      sendGames: true, sendInline: true, embedLinks: true, sendPolls: true,
      changeInfo: true, inviteUsers: true, pinMessages: true,
      ...(mode === 'kick' ? { viewMessages: true } : {}),
    }
    await this.client.restrictChatMember({
      chatId: body.chatId,
      userId: await this.#memberInput(body.chatId, body.userId),
      restrictions,
      ...(typeof body.until === 'number' && body.until > 0 ? { until: Date.now() + body.until * 1000 } : {}),
    })
    return { userId: body.userId, mode }
  }

  /**
   * Delete every message one member ever sent in a chat.
   *
   * @param body - `{chatId, userId}`.
   * @returns the member whose history was deleted.
   */
  async purge(body: { chatId: number | string, userId: number | string }): Promise<{ userId: number | string }> {
    await this.client.deleteUserHistory({
      chatId: body.chatId,
      participantId: await this.#memberInput(body.chatId, body.userId),
    })
    return { userId: body.userId }
  }

  /**
   * Report one account to the platform for spam.
   *
   * @param body - `{chatId, userId}`; the chat scopes the lookup, the report itself is about the account.
   * @returns the reported member.
   */
  async report(body: { chatId: number | string, userId: number | string }): Promise<{ userId: number | string }> {
    const peer = await this.#memberInput(body.chatId, body.userId)
    await this.client.call({ _: 'account.reportPeer', peer, reason: { _: 'inputReportReasonSpam' }, message: '' })
    return { userId: body.userId }
  }

  /**
   * Resolve a member to something `restrictChatMember` accepts.
   *
   * A bare user id needs the account's `accessHash`, which only the chat's own member list
   * carries, so the member list is the fallback when the id was never seen before.
   *
   * @param chatId - the chat.
   * @param userId - numeric id or `@username`.
   * @returns the user to restrict.
   * @throws when the chat has no such member.
   */
  async #memberInput(chatId: number | string, userId: number | string): Promise<any> {
    try {
      return await this.client.resolvePeer(userId)
    } catch {
      // Fall back to the chat's member list, which carries the access hash.
    }
    const wanted = String(userId).replace(/^@/, '').toLowerCase()
    let members: any[] = []
    try {
      members = await this.client.getChatMembers(chatId, { query: wanted, limit: 200 })
    } catch {
      // A reader who may not list members still gets the error that names the missing one.
    }
    const found = members.find(member => String(member.user.id) === wanted
      || usernameOf(member.user).toLowerCase() === wanted)
    if (found === undefined) throw new Error(`群成员里没有 ${userId}（只在该群成员中查找）`)
    return found.user.inputPeer
  }

  /**
   * Sticker packs installed on the account.
   *
   * @returns one row per pack.
   */
  async stickerSets(): Promise<{ sets: Array<{ shortName: string, title: string, count: number }> }> {
    const sets = await this.client.getInstalledStickers()
    return {
      sets: sets.map(set => ({ shortName: set.shortName, title: set.title, count: set.count })),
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
    stickers: Array<{ index: number, mime?: string, size?: number, emoji: string }>
  }> {
    const set = await this.client.getStickerSet(shortName)
    return {
      title: set.title || shortName,
      stickers: set.stickers.map((info, index) => ({
        index,
        mime: info.sticker.mimeType,
        size: info.sticker.fileSize,
        // The pack's alt emoji is the primary hint; the searchable list is the fallback.
        emoji: info.alt || info.emoji || '',
      })),
    }
  }

  /**
   * The saved GIFs of the account, which Telegram fills with the ones it sent recently.
   *
   * The platform exposes the list only as a raw call: no high-level method reads it.
   *
   * @returns the raw documents, newest first.
   */
  async #savedGifs(): Promise<tl.RawDocument[]> {
    const request: tl.messages.RawGetSavedGifsRequest = { _: 'messages.getSavedGifs', hash: Long.ZERO }
    const saved = await this.client.call(request)
    const rows = saved._ === 'messages.savedGifs' ? saved.gifs : []
    // `documentEmpty` stands for a file Telegram no longer has; it has nothing to show.
    return rows.filter((row): row is tl.RawDocument => row._ === 'document')
  }

  /**
   * GIFs the account saved.
   *
   * @returns one row per GIF, newest first.
   */
  async gifs(): Promise<{
    gifs: Array<{ index: number, mime?: string, size?: number, width?: number, height?: number }>
  }> {
    const rows = await this.#savedGifs()
    return {
      gifs: rows.map((row, index) => {
        const size = imageSizeOf(row)
        return { index, mime: row.mimeType, size: row.size, width: size?.w, height: size?.h }
      }),
    }
  }

  /**
   * Post one already-saved document as its own message: a sticker stays a sticker and a GIF stays
   * a GIF because the document is referenced rather than re-uploaded.
   *
   * @param chatId - the chat.
   * @param document - the saved document.
   * @returns the new message.
   */
  async #sendDocument(chatId: number | string, document: any): Promise<{ messageId: number }> {
    const sent = await this.client.sendMedia(chatId, document.inputMedia)
    return { messageId: sent.id }
  }

  /**
   * Send one sticker of an installed pack.
   *
   * @param body - `{chatId, shortName, index}`.
   * @returns the sent message.
   */
  async sendSticker(body: { chatId: number | string, shortName: string, index: number }): Promise<{ messageId: number }> {
    const set = await this.client.getStickerSet(body.shortName)
    const info = set.stickers[body.index ?? 0]
    if (info === undefined) {
      throw new Error(`贴纸包 ${body.shortName} 没有第 ${body.index ?? 0} 个贴纸（共 ${set.stickers.length} 个）`)
    }
    return this.#sendDocument(body.chatId, info.sticker)
  }

  /**
   * Send one saved GIF.
   *
   * @param body - `{chatId, index}`.
   * @returns the sent message.
   */
  async sendGif(body: { chatId: number | string, index: number }): Promise<{ messageId: number }> {
    const index = body.index ?? 0
    const rows = await this.#savedGifs()
    const row = rows[index]
    if (row === undefined) throw new Error(`没有第 ${index} 个收藏动图（共 ${rows.length} 个）`)
    return this.#sendDocument(body.chatId, new Document(row))
  }

  /**
   * Bytes of one pack sticker, so a caller can look at what it is about to send.
   *
   * The `emoji` a pack advertises is a hint, not a description; the picture is the only reliable
   * source for what a sticker shows.
   *
   * @param body - `{shortName, index}`.
   * @returns the image.
   */
  async stickerFile(body: { shortName: string, index: number }): Promise<{
    data: Buffer
    mime: string
    name: string
    emoji: string
  }> {
    const set = await this.client.getStickerSet(body.shortName)
    const info = set.stickers[body.index ?? 0]
    if (info === undefined) throw new Error(`贴纸包 ${body.shortName} 没有第 ${body.index ?? 0} 个贴纸`)
    const advertised = safe(info.sticker, 'fileSize')
    assertAttachmentFits('贴纸', typeof advertised === 'number' ? advertised : undefined)
    const data = Buffer.from(await this.client.downloadAsBuffer(
      info.sticker,
      typeof advertised === 'number' ? undefined : { limit: PROBE_DOWNLOAD_LIMIT_BYTES },
    ))
    assertAttachmentFits('贴纸', data.length)
    if (data.length === 0) throw new Error(`第 ${body.index ?? 0} 个贴纸没有下载到内容`)
    return {
      data,
      mime: info.sticker.mimeType || 'image/webp',
      name: `sticker-${body.shortName}-${body.index ?? 0}`,
      emoji: info.alt || info.emoji || '',
    }
  }

  /**
   * Bytes of one saved GIF, for the same reason as {@link TelegramReader.stickerFile}.
   *
   * @param body - `{index}`.
   * @returns the animation.
   */
  async gifFile(body: { index: number }): Promise<{ data: Buffer, mime: string, name: string }> {
    const index = body.index ?? 0
    const rows = await this.#savedGifs()
    const row = rows[index]
    if (row === undefined) throw new Error(`没有第 ${index} 个收藏动图`)
    const document = new Document(row)
    const advertised = safe(document, 'fileSize')
    assertAttachmentFits('动图', typeof advertised === 'number' ? advertised : undefined)
    const data = Buffer.from(await this.client.downloadAsBuffer(
      document,
      typeof advertised === 'number' ? undefined : { limit: PROBE_DOWNLOAD_LIMIT_BYTES },
    ))
    assertAttachmentFits('动图', data.length)
    if (data.length === 0) throw new Error(`第 ${index} 个动图没有下载到内容`)
    return { data, mime: document.mimeType || 'video/mp4', name: `gif-${index}` }
  }

  /**
   * Bytes of one message's media, for a caller that stores or inspects the file.
   *
   * @param query - `{chatId, messageId}`.
   * @returns the file.
   */
  async download(query: { chatId: number | string, messageId: number }): Promise<{
    data: Buffer
    name: string
    mime: string
    size: number
  }> {
    const [message] = await this.client.getMessages(query.chatId, query.messageId)
    const media = message === undefined || message === null ? null : safe(message, 'media')
    if (media === null || media === undefined) throw new Error(`消息 ${query.messageId} 没有媒体`)
    const advertised = safe(media, 'fileSize')
    assertAttachmentFits(`消息 ${query.messageId} 的附件`, typeof advertised === 'number' ? advertised : undefined)
    const data = Buffer.from(await this.client.downloadAsBuffer(
      media,
      typeof advertised === 'number' ? undefined : { limit: PROBE_DOWNLOAD_LIMIT_BYTES },
    ))
    assertAttachmentFits(`消息 ${query.messageId} 的附件`, data.length)
    if (data.length === 0) throw new Error(`消息 ${query.messageId} 的媒体为空`)
    // Telegram stores every photo as JPEG; mtcute's photo carries no MIME of its own.
    const mime = safe(media, 'type') === 'photo'
      ? 'image/jpeg'
      : safe(media, 'mimeType') ?? 'application/octet-stream'
    return {
      data,
      name: safe(media, 'fileName') ?? `message-${query.messageId}`,
      mime,
      size: data.length,
    }
  }
}

/**
 * The `InputMedia` one staged upload is posted as.
 *
 * `kind` selects the two kinds the platform renders inline; everything else travels as a document.
 *
 * @param uploaded - the uploaded file.
 * @param kind - `photo`, `video`, `animation`, or anything else for a document.
 * @returns the input media.
 */
function inputMediaOf(uploaded: UploadedFile, kind?: string): any {
  if (kind === 'photo') return { type: 'photo', file: uploaded }
  if (kind === 'video') return { type: 'video', file: uploaded }
  if (kind === 'animation') return { type: 'video', file: uploaded, isAnimated: true }
  return { type: 'document', file: uploaded }
}

/**
 * Open the account the DSH credential document authorizes.
 *
 * @returns the reader, connected and identified.
 * @throws when the application credentials are missing, no grant is stored, or the platform
 * refuses the stored grant.
 */
export async function connectTelegram(): Promise<TelegramReader> {
  const credentials = resolveApiCredentialsForScript()
  if (!Number.isFinite(credentials.apiId) || typeof credentials.apiHash !== 'string' || credentials.apiHash === '') {
    throw new Error('缺少 api_id / api_hash：在插件页的 Telegram 卡片填一次（凭据 TG_API_ID / TG_API_HASH），或设置 DSH_TG_API_ID / DSH_TG_API_HASH')
  }
  const account = resolveAccount()
  const adapter = await loadOfficialAdapter()
  const storage = new adapter.TelegramStorage(await createScriptStore(account), account.id, STORAGE_LIMITS)
  // Without this the storage reports itself unauthorized and the client would ask for a login.
  await storage.load()
  const client = new TelegramClient({
    client: new BaseTelegramClient({
      apiId: credentials.apiId,
      apiHash: credentials.apiHash,
      storage,
      crypto: new adapter.NodeCrypto(),
      transport: adapter.tcpTransport,
      platform: adapter.createNodePlatform(logSink),
      testMode: false,
      updates: { catchUp: false },
    }),
    updates: { messageGroupingInterval: 500 },
  })
  const reader = new TelegramReader(client, storage)
  const status = await reader.start()
  if (status.me === null) {
    await reader.stop()
    throw new Error(status.error || '会话未授权')
  }
  return reader
}
