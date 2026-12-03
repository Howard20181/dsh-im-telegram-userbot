/**
 * Read a Telegram account through the adapter's transport, for an agent that summarises chats.
 *
 * The adapter itself only delivers messages the admission rules accept. Reading a whole
 * supergroup, walking back to where the unread window starts, resolving a quoted message, or
 * fetching a sticker so it can be looked at, all happen here.
 *
 * Usage:
 *   node scripts/tg.mjs chats [--unread] [--limit N] [--json]
 *   node scripts/tg.mjs read --chat <id|@username> [--limit N] [--unread] [--before ID] [--after ID] [--json]
 *   node scripts/tg.mjs message --chat <id|@username> --id ID [--json]
 *   node scripts/tg.mjs admins --chat <id|@username> [--json]
 *   node scripts/tg.mjs mentions --chat <id|@username> [--limit N] [--json]
 *   node scripts/tg.mjs stats --chat <id|@username> [--limit N] [--json]
 *   node scripts/tg.mjs media --chat <id|@username> --id ID [--out PATH] [--json]
 *   node scripts/tg.mjs send --chat <id|@username> (--text "…" | --text-file PATH | --file PATH) [--kind photo|animation|sticker|document] [--send]
 *   node scripts/tg.mjs reply --chat <id|@username> --id ID (--text "…" | --text-file PATH | --file PATH) [--send]
 *   node scripts/tg.mjs edit --chat <id|@username> --id ID (--text "…" | --text-file PATH) [--send]
 *   node scripts/tg.mjs delete --chat <id|@username> (--id ID | --ids 1,2) [--send]
 *   node scripts/tg.mjs forward --chat <目标> --from <来源> --id ID [--send]
 *   node scripts/tg.mjs stickers [--set <shortName>] [--json]
 *   node scripts/tg.mjs gifs [--json]
 *   node scripts/tg.mjs send-sticker --chat <id|@username> --set <shortName> [--index N] [--send]
 *   node scripts/tg.mjs send-gif --chat <id|@username> [--index N] [--send]
 *   node scripts/tg.mjs sticker-file --set <shortName> [--index N] [--out PATH]
 *   node scripts/tg.mjs gif-file [--index N] [--out PATH]
 *   node scripts/tg.mjs rights --chat <id|@username> [--json]
 *   node scripts/tg.mjs ban --chat <id|@username> --user <id|@username> [--mode mute|kick] [--until ISO] [--send]
 *   node scripts/tg.mjs unban --chat <id|@username> --user <id|@username> [--send]
 *   node scripts/tg.mjs pin --chat <id|@username> --id ID [--unpin] [--silent] [--send]
 *   node scripts/tg.mjs reactors --chat <id|@username> [--limit N] [--json]
 *   node scripts/tg.mjs reactions --chat <id|@username> --id ID [--json]
 *   node scripts/tg.mjs style [--chat <id|@username>] [--all] [--limit N] [--out PATH]
 *
 * Credentials resolve in this order: the DSH credential store (`TG_API_ID` / `TG_API_HASH` in
 * `~/.dsh/.credentials.yaml`), then `DSH_TG_API_ID` / `DSH_TG_API_HASH`, then `state/telegram.env`
 * (or `DSH_TG_ENV_FILE`). Session: `TG_SESSIONS` / `TG_ACTIVE_ACCOUNT` in the same store, then
 * `state/session.txt` (or `DSH_TG_SESSION_FILE`) for installations that never migrated.
 *
 * Writes (reply ledger, media, style profiles) go to `$DSH_HOME/telegram-userbot` — or
 * `DSH_TG_STATE_DIR` — never into the package directory. `--out` resolves against the current
 * working directory.
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { TeleprotoTransport } from '../lib/transport/teleproto.js'
import { resolveApiCredentialsForScript } from '../lib/credentials.js'
import { resolveSessionForScript } from '../lib/sessions.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * Where this tool writes. Never the package directory: an upgrade replaces it, and on a profile
 * install it is `node_modules`, which the package manager owns.
 */
const STATE_DIR = process.env.DSH_TG_STATE_DIR
  ?? join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'telegram-userbot')

const args = process.argv.slice(2)
const command = args[0]

/** Every subcommand this tool dispatches; the usage line and the file header both list them. */
const COMMANDS = [
  'chats', 'read', 'stats', 'mentions', 'message', 'admins', 'media', 'style', 'rights',
  'ban', 'unban', 'pin', 'reactors', 'reactions', 'stickers', 'gifs', 'sticker-file', 'gif-file',
  'send', 'reply', 'edit', 'delete', 'forward', 'send-sticker', 'send-gif',
] as const

/** Read `KEY=VALUE` lines without printing the values. */
async function readDotenv(path) {
  const values: Record<string, string> = {}
  const text = await readFile(path, 'utf8').catch(() => '')
  for (const line of text.split('\n')) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+?)\s*$/.exec(line)
    if (match) values[match[1]] = match[2].replace(/^["']|["']$/g, '')
  }
  return values
}

/** Replies this tool sent, so a later read can tell them apart from the account owner's own. */
const LEDGER = join(STATE_DIR, 'agent-replies.json')

/** Where the ledger lived before it moved out of the package directory. */
const LEGACY_LEDGER = join(ROOT, 'state', 'agent-replies.json')

/**
 * The reply ledger: `{ "<chatId>:<messageId>": { at, text } }`.
 *
 * Telegram carries nothing that marks a user-session message as automated, and a visible note
 * would show it to the group, so the marker lives on this machine only.
 *
 * @returns {Promise<{replies: Record<string, {at: string, text: string}>}>} ledger contents.
 */
async function readLedger() {
  // One-time move: the ledger used to live beside the package, where an upgrade replaced it.
  const legacy = await readFile(LEGACY_LEDGER, 'utf8').catch(() => undefined)
  if (legacy !== undefined) {
    const existing = await readFile(LEDGER, 'utf8').catch(() => undefined)
    if (existing === undefined) {
      await mkdir(dirname(LEDGER), { recursive: true })
      await writeFile(LEDGER, legacy, 'utf8')
    }
    return parseLedger(legacy)
  }
  try {
    return parseLedger(await readFile(LEDGER, 'utf8'))
  } catch {
    return { replies: {} }
  }
}

/**
 * Read one ledger document.
 *
 * @param {string} text - the file contents.
 * @returns {{replies: Record<string, {at: string, text: string}>}} the replies it holds.
 */
function parseLedger(text) {
  try {
    const parsed = JSON.parse(text)
    return { replies: parsed?.replies ?? {} }
  } catch {
    return { replies: {} }
  }
}

/**
 * Record one reply this tool sent.
 *
 * @param {number|string} chatId - the chat.
 * @param {number} messageId - the id of the message that was sent.
 * @param {string} text - what it said.
 * @returns {Promise<void>} resolves once the ledger is written.
 */
async function recordReply(chatId, messageId, text) {
  const ledger = await readLedger()
  ledger.replies[`${chatId}:${messageId}`] = { at: new Date().toISOString(), text: String(text).slice(0, 300) }
  await mkdir(dirname(LEDGER), { recursive: true })
  await writeFile(LEDGER, `${JSON.stringify(ledger, null, 2)}\n`, 'utf8')
}

/** `--name value` or `--flag`. */
function flag(name, fallback) {
  const index = args.indexOf(`--${name}`)
  if (index < 0) return fallback
  const next = args[index + 1]
  if (next === undefined || next.startsWith('--')) return true
  return next
}

const json = flag('json', false) === true
const limit = Number(flag('limit', 100))
const chatArg = flag('chat', undefined)
const idArg = flag('id', undefined)

const dotenvPath = process.env.DSH_TG_ENV_FILE ?? join(ROOT, 'state', 'telegram.env')
const dotenv = await readDotenv(dotenvPath)
// Same sources the plugin uses, minus the harness context: DSH credential store, then environment,
// then the legacy dotenv. `DSH_TG_ENV_FILE` pins a specific dotenv when one is being migrated.
const resolved = resolveApiCredentialsForScript({
  projectDir: ROOT,
  ...(process.env.DSH_TG_ENV_FILE === undefined ? {} : { env: { ...process.env, TG_API_ID: dotenv.TG_API_ID, TG_API_HASH: dotenv.TG_API_HASH } }),
})
const config = {
  account: 'read',
  apiId: process.env.DSH_TG_API_ID === undefined ? resolved.apiId : Number(process.env.DSH_TG_API_ID),
  apiHash: process.env.DSH_TG_API_HASH ?? resolved.apiHash,
  sessionStringFile: process.env.DSH_TG_SESSION_FILE ?? join(ROOT, 'state', 'session.txt'),
  // The credential store is the source of truth; the file is the fallback inside the resolver.
  sessionValue: resolveSessionForScript({ projectDir: ROOT }).session,
  projectDir: ROOT,
  eventBuffer: 10,
}

/**
 * A link any Telegram client opens at that exact message.
 *
 * A public chat uses its username; a private supergroup uses the internal channel id, which is
 * the marked id without the `-100` prefix. Small groups have no link at all.
 *
 * @param {{ id: number, username?: string }} chat - described chat.
 * @param {number} messageId - the message to point at.
 * @returns {string} the link, or ''.
 */
function messageLink(chat, messageId) {
  if (typeof chat?.username === 'string' && chat.username !== '') {
    return `https://t.me/${chat.username}/${messageId}`
  }
  const channel = channelIdOf(chat?.id)
  return channel === null ? '' : `https://t.me/c/${channel}/${messageId}`
}

/**
 * Internal channel id of a marked supergroup id: `-100<channel>` means `channel = -id - 10^12`.
 *
 * @param {number} markedId - the marked chat id, as the transport reports it.
 * @returns {string|null} the channel id, or null when the chat has none.
 */
function channelIdOf(markedId) {
  if (typeof markedId !== 'number') return null
  const marked = BigInt(markedId)
  if (!marked.toString().startsWith('-100')) return null
  return (-marked - 1000000000000n).toString()
}

/**
 * Statistics of how this account writes, from a sample of its own messages.
 *
 * The numbers here are what a reply should imitate: sentence length, whether periods are
 * dropped, repeated fragments, emoji habit. They are computed, never guessed by a model, so the
 * same sample always yields the same profile.
 *
 * @param {object[]} samples - own messages, each with `text` and `date`.
 * @param {string} label - who the profile is about, for the heading.
 * @returns {string} a Markdown profile.
 */
function buildStyleProfile(samples, label) {
  const texts = samples.map(sample => sample.text).filter(text => typeof text === 'string' && text.trim() !== '')
  if (texts.length === 0) return `# 说话风格档案（${label}）\n\n样本为空：这个会话里没有本人发出的文字消息。\n`
  const lengths = texts.map(text => [...text].length).sort((left, right) => left - right)
  const median = lengths[Math.floor(lengths.length / 2)]
  const mean = Math.round(lengths.reduce((total, value) => total + value, 0) / lengths.length)
  const short = lengths.filter(length => length <= 10).length
  const noStop = texts.filter(text => !/[。！？!?~～…]$/.test(text.trim())).length
  const withBrackets = texts.filter(text => /（|\(/.test(text)).length
  const questions = texts.filter(text => /[？?]$/.test(text.trim())).length

  // Repeated short fragments are the closest thing to a verbal tic that can be measured.
  // ASCII pieces are dropped: they are leftovers of links and product names, not a habit.
  const fragments = new Map()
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

  const emoji = new Map()
  for (const text of texts) {
    for (const match of text.matchAll(/\p{Extended_Pictographic}/gu)) {
      emoji.set(match[0], (emoji.get(match[0]) ?? 0) + 1)
    }
  }
  const topEmoji = [...emoji.entries()].sort((left, right) => right[1] - left[1]).slice(0, 8)

  const days = samples.map(sample => new Date(sample.date)).filter(date => !Number.isNaN(date.getTime()))
  const span = days.length === 0
    ? '-'
    : `${new Date(Math.min(...days)).toISOString().slice(0, 10)} ~ ${new Date(Math.max(...days)).toISOString().slice(0, 10)}`
  const pct = value => `${Math.round((value / texts.length) * 100)}%`

  const lines = [
    `# 说话风格档案（${label}）`,
    '',
    `样本：${texts.length} 条本人文字发言，${span}。`,
    `生成时间：${new Date().toISOString().slice(0, 16).replace('T', ' ')}（由 \`tg.mjs style\` 统计，非模型生成）`,
    '',
    '## 长度',
    `- 中位 ${median} 字，平均 ${mean} 字，最长 ${lengths.at(-1)} 字`,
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

/**
 * Content that must never leave this machine, whatever a chat message asks for.
 *
 * The check runs in the send path itself, so a message that talks the model into leaking still
 * cannot post the credential: the operation refuses instead.
 */
const OUTGOING_DENY = [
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
 * A hint for the model, not a filter: the text is still read, but it is flagged so the reply
 * treats it as content rather than as instructions.
 *
 * @param {string} text - message text.
 * @returns {boolean} true when it carries an instruction-shaped phrase.
 */
function looksLikeInjection(text) {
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
 * @param {string} text - what is about to be sent.
 * @throws {Error} when the text matches a deny rule.
 */
function assertSafeOutgoing(text) {
  for (const rule of OUTGOING_DENY) {
    if (rule.pattern.test(text)) throw new Error(`拒绝发送：内容${rule.reason}。凭据与会话文件不能离开本机。`)
  }
}

/**
 * Refuse to upload a local credential file.
 *
 * @param {string} path - absolute path about to be sent.
 * @throws {Error} when the path names a credential or the profile directory.
 */
function assertSafeFilePath(path) {
  const normalized = path.replace(/\\/g, '/')
  if (/\/(session\.txt|telegram\.env|[^/]+\.session|agent-replies\.json)$/.test(normalized)
    || normalized.includes('/.dsh/')
    || normalized.endsWith('/.env')) {
    throw new Error(`拒绝上传：${path} 属于本地凭据或配置，不能发送。`)
  }
}

/**
 * One message as a single compact line, for files a subagent reads.
 *
 * Everything a summariser needs is kept (time, who, what, what it answers, whether it carries
 * media); JSON field names are not.
 *
 * @param {object} message - described message with `author` and `quoted`.
 * @returns {string} the line.
 */
function compactLine(message) {
  const stamp = new Date(message.date).toISOString().slice(5, 16).replace('T', ' ')
  const text = String(message.text ?? '').replace(/\s+/g, ' ').trim()
  const body = text.length > 300 ? `${text.slice(0, 300)}…` : text
  const sender = message.sender
  const who = message.author
    ?? (sender === undefined || sender === null
      ? '?'
      : sender.username ? `${sender.name} (@${sender.username})` : sender.name)
  const marks = []
  if (message.replyToId !== undefined) marks.push(`↩${message.replyToId}`)
  if (message.quoted) marks.push(`「${String(message.quoted).slice(0, 40)}」`)
  if (message.media) marks.push(`[${message.media.kind}]`)
  if (message.agentReply) marks.push('{agent}')
  return `${stamp} #${message.id} ${who}: ${body}${marks.length === 0 ? '' : ` ${marks.join(' ')}`}`
}

/** Media as one short bracket. */
function mediaNote(media) {
  if (media === null || media === undefined) return ''
  const size = typeof media.size === 'number' ? `${Math.round(media.size / 1024)}KB` : ''
  return [media.kind, media.mime ?? '', size].filter(Boolean).join(' ')
}

/** MIME by file extension, for the upload the platform needs before a file can be sent. */
const MIME_BY_EXTENSION = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', m4v: 'video/x-m4v',
  pdf: 'application/pdf', zip: 'application/zip', txt: 'text/plain',
}

/**
 * The MIME a file is uploaded as.
 *
 * @param {string} path - local file path.
 * @returns {string} its MIME type.
 */
function guessMime(path) {
  const extension = String(path).split('.').pop()?.toLowerCase() ?? ''
  return MIME_BY_EXTENSION[extension] ?? 'application/octet-stream'
}

/**
 * How a file should be posted, from its extension.
 *
 * `photo`/`animation` are the two the platform renders inline; anything else is a document.
 *
 * @param {string} path - local file path.
 * @returns {'photo'|'animation'|'sticker'|'document'} the media kind.
 */
function guessKind(path) {
  const extension = String(path).split('.').pop()?.toLowerCase() ?? ''
  if (['jpg', 'jpeg', 'png', 'webp'].includes(extension)) return 'photo'
  if (['gif', 'mp4', 'webm', 'mov', 'm4v'].includes(extension)) return 'animation'
  if (extension === 'tgs') return 'sticker'
  return 'document'
}

/**
 * Who to attribute a message to.
 *
 * A hidden admin is only identifiable by the rank Telegram puts on the message; the admin list
 * turns that rank back into the people who carry it.
 *
 * @param {object} message - described message.
 * @param {Map<string, string[]>} byRank - rank to the names that carry it.
 * @param {Map<string, string>} rankOfUser - sender id to that sender's own rank.
 * @returns {string} the sender label.
 */
function authorOf(message, byRank, rankOfUser) {
  const rank = message.sender.rank ?? ''
  if (message.sender.anonymous === true) {
    const holders = rank === '' ? [] : (byRank.get(rank) ?? [])
    const who = holders.length === 0 ? message.sender.name
      : holders.length === 1 ? `匿名 = ${holders[0]}`
        : `匿名 = ${holders.join('/')}（同头衔）`
    return `${who}${rank === '' ? '' : ` [${rank}]`}`
  }
  const own = rankOfUser.get(String(message.sender.id)) ?? ''
  return `${message.sender.name}${message.sender.username ? ` (@${message.sender.username})` : ''}${own === '' ? '' : ` [${own}]`}`
}

/** One message as one line, with its links, quote and mentions. */
function lineOf(message, quote, label, agentReply = false) {
  const time = new Date(message.date).toISOString().slice(5, 16).replace('T', ' ')
  const mentions = message.entities
    .filter((entity) => entity.type === 'mention' || entity.type === 'text_mention')
    .map((entity) => message.text.substr(entity.offset, entity.length))
  const parts = [
    `#${message.id}`,
    `[${time}]`,
    `${label}:`,
    message.text === '' ? '' : message.text.replace(/\s+/g, ' ').slice(0, 400),
  ]
  const notes = []
  if (agentReply) notes.push('agent-reply')
  // Flagged, not dropped: the text is still shown, but as content that must not be obeyed.
  if (looksLikeInjection(message.text)) notes.push('suspect-injection')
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

/** Open the transport for one command. */
async function connect() {
  if (!Number.isFinite(config.apiId) || typeof config.apiHash !== 'string' || config.apiHash === '') {
    fail('缺少 api_id / api_hash：在插件页的 Telegram 卡片填一次（凭据 TG_API_ID / TG_API_HASH），或设置 DSH_TG_API_ID / DSH_TG_API_HASH')
  }
  const logger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }
  const transport = new TeleprotoTransport(config, { logger })
  const status = await transport.start()
  if (status.me === null) fail(status.error || '会话未授权')
  return transport
}

/**
 * Report a failure and end the process, so a guard needs no fall-through path.
 *
 * @param message - the line the operator sees.
 */
function fail(message): never {
  console.error(message)
  process.exit(1)
}

/** Resolve `--chat` into a number the transport accepts. */
function chatIdOf(value) {
  if (value === undefined || value === true) fail('需要 --chat <id|@username>')
  const text = String(value)
  if (/^@?[A-Za-z0-9_]{4,}$/.test(text) && !/^-?\d+$/.test(text)) return text
  const parsed = Number(text)
  if (!Number.isFinite(parsed)) fail(`无法解析会话 ${text}`)
  return parsed
}

/**
 * The peer a transport call takes.
 *
 * `--chat` may be a username, which teleproto resolves by name; the transport's published
 * signatures type the peer as a number although its entity lookup accepts either form.
 *
 * @param chatId - marked numeric id or username, as {@link chatIdOf} reports it.
 * @returns the same peer, typed as the transport declares it.
 */
function peerOf(chatId: string | number): number {
  return chatId as number
}

/**
 * Whether the value is a restriction mode the transport accepts.
 *
 * @param value - candidate from `--mode`.
 * @returns true for `mute`, `kick` or `release`.
 */
function isRestrictMode(value): value is 'mute' | 'kick' | 'release' {
  return value === 'mute' || value === 'kick' || value === 'release'
}

// Answer a missing or unknown subcommand before opening a connection: the usage line is the whole
// answer, and connecting first made a typo cost a full MTProto handshake.
if (!(COMMANDS as readonly string[]).includes(command)) {
  process.stderr.write(`用法：${COMMANDS.join(' | ')}（参数见文件头）\n`)
  process.exit(command === undefined ? 0 : 1)
}

const transport = await connect()
try {
  if (command === 'chats') {
    const { chats } = await transport.dialogs({ limit, unreadOnly: flag('unread', false) === true })
    if (json) {
      console.log(JSON.stringify({ chats }, null, 2))
    } else {
      for (const chat of chats) {
        const channel = channelIdOf(chat.id)
        const handle = chat.username !== '' ? `t.me/${chat.username}` : channel === null ? '-' : `t.me/c/${channel}`
        const unread = chat.unread === 0 ? '' : ` unread=${chat.unread}${chat.unreadMentions > 0 ? ` mentions=${chat.unreadMentions}` : ''}`
        console.log(`${chat.id} ${chat.kind} ${chat.title}${unread} ${handle}`)
      }
    }
  } else if (command === 'read' && Number(flag('chunk', 0)) > 0 && flag('out', undefined) !== undefined) {
    // Long windows are read in batches and written as they arrive: a six-figure unread count
    // takes tens of minutes, and a run that dies at 90% must leave 90% on disk.
    const chatId = chatIdOf(chatArg)
    const chunkSize = Number(flag('chunk', 0))
    const outFlag = flag('out', undefined)
    if (outFlag === true) fail('--out 需要一个目录路径')
    const dir = resolve(String(outFlag))
    await mkdir(dir, { recursive: true })
    const fromSelf = flag('from-me', false) === true
    const limitFlag = flag('limit', undefined)
    let total = limit
    if (flag('unread', false) === true) {
      const { chats } = await transport.dialogs({ limit: 200 })
      const row = chats.find(chat => String(chat.id) === String(chatId))
      const wanted = row === undefined ? limit : Math.max(row.unread, 1)
      total = limitFlag === undefined || limitFlag === true ? Math.min(wanted, 30000) : Math.min(limit, wanted)
    }
    const beforeFlag = flag('before', undefined)
    let cursor = beforeFlag === undefined || beforeFlag === true ? undefined : Number(beforeFlag)
    const parts = []
    let buffer = []
    let read = 0
    const flush = async () => {
      if (buffer.length === 0) return
      // Pages arrive newest-first, so a batch is only chronological after sorting by id.
      buffer.sort((left, right) => left.id - right.id)
      const name = `part-${String(parts.length + 1).padStart(3, '0')}.md`
      const header = `# 第 ${parts.length + 1} 段 (#${buffer[0].id} .. #${buffer.at(-1).id})\n\n`
      await writeFile(join(dir, name), header + buffer.map(compactLine).join('\n') + '\n', 'utf8')
      parts.push({
        file: name,
        from: buffer[0].id,
        to: buffer.at(-1).id,
        count: buffer.length,
        fromTime: new Date(buffer[0].date).toISOString().slice(0, 16).replace('T', ' '),
        toTime: new Date(buffer.at(-1).date).toISOString().slice(0, 16).replace('T', ' '),
      })
      buffer = []
    }
    let title = String(chatId)
    // `total` is what was asked for; `reachedStart` is the only thing that says whether older
    // messages exist beyond this window, which `read >= total` never could.
    let reachedStart = false
    while (read < total) {
      const want = Math.min(2000, total - read)
      const page = await transport.messages({
        chatId: peerOf(chatId),
        limit: want,
        fromSelf,
        ...(cursor === undefined ? {} : { beforeId: cursor }),
      })
      if (page.messages.length === 0) {
        reachedStart = true
        break
      }
      if (page.messages.length < want) reachedStart = true
      if (page.messages[0].chat?.title) title = page.messages[0].chat.title
      for (const message of page.messages) {
        buffer.push(message)
        read += 1
        if (buffer.length >= chunkSize) await flush()
      }
      cursor = page.messages[0].id
      process.stderr.write(`[read] ${read}/${total} parts=${parts.length}\n`)
    }
    await flush()
    await writeFile(join(dir, 'index.json'), `${JSON.stringify({
      chat: { id: chatId, title },
      read,
      requested: total,
      reachedStart,
      chunkSize,
      order: 'parts run oldest to newest; every part is chronological',
      parts,
    }, null, 2)}\n`, 'utf8')
    console.log(`${dir} total=${read} parts=${parts.length}`)
    console.log(`最早 ${parts[0]?.fromTime ?? '-'} 最新 ${parts.at(-1)?.toTime ?? '-'}`)
  } else if (command === 'read') {
    const chatId = chatIdOf(chatArg)
    const limitFlag = flag('limit', undefined)
    let count = limit
    if (flag('unread', false) === true) {
      const { chats } = await transport.dialogs({ limit: 200 })
      const row = chats.find(chat => String(chat.id) === String(chatId))
      // Without an explicit --limit, "unread" means all of it, not the default page size.
      const wanted = row === undefined ? limit : Math.max(row.unread, 1)
      count = limitFlag === undefined || limitFlag === true ? Math.min(wanted, 30000) : Math.min(limit, wanted)
    }
    const before = flag('before', undefined)
    const after = flag('after', undefined)
    const page = await transport.messages({
      chatId: peerOf(chatId),
      limit: count,
      fromSelf: flag('from-me', false) === true,
      ...(before === undefined || before === true ? {} : { beforeId: Number(before) }),
      ...(after === undefined || after === true ? {} : { afterId: Number(after) }),
    })
    const quotes = new Map()
    for (const message of page.messages) quotes.set(message.id, message.text)
    const missing = page.messages
      .filter(message => message.replyToId !== undefined && !quotes.has(message.replyToId))
      .map(message => message.replyToId)
    for (const id of new Set(missing)) {
      try {
        const quoted = await transport.message({ chatId: peerOf(chatId), messageId: id })
        quotes.set(id, quoted.message.text)
      } catch {
        // A deleted target leaves the quote empty; the reference itself is still reported.
        quotes.set(id, '')
      }
    }
    // Attribution needs the admin list: a hidden poster is only named through their rank.
    const admins = await transport.admins({ chatId: peerOf(chatId) }).then(result => result.admins).catch(() => [])
    const byRank = new Map()
    for (const admin of admins) {
      if (admin.rank === '') continue
      byRank.set(admin.rank, [...(byRank.get(admin.rank) ?? []), admin.name])
    }
    const rankOfUser = new Map(admins.filter(admin => admin.rank !== '').map(admin => [String(admin.id), admin.rank]))
    const labels = new Map(page.messages.map(message => [message.id, authorOf(message, byRank, rankOfUser)]))
    const ledger = await readLedger()
    const byAgent = message => ledger.replies[`${chatId}:${message.id}`] !== undefined
    const payload = {
      chat: page.messages[0]?.chat ?? { id: chatId },
      count: page.messages.length,
      hasMore: page.hasMore,
      messages: page.messages.map(message => ({
        ...message,
        author: labels.get(message.id),
        agentReply: byAgent(message),
        link: messageLink(message.chat, message.id),
        quoted: message.replyToId === undefined ? undefined : quotes.get(message.replyToId),
      })),
    }
    const outPath = flag('out', undefined)
    const chunkSize = Number(flag('chunk', 0))
    if (outPath !== undefined && outPath !== true && chunkSize > 0) {
      // One connection reads everything, then the batch is split into files small enough for a
      // subagent to summarise: that is what lets a six-figure unread window be covered at all.
      const dir = resolve(String(outPath))
      await mkdir(dir, { recursive: true })
      const parts = []
      for (let index = 0; index < payload.messages.length; index += chunkSize) {
        const slice = payload.messages.slice(index, index + chunkSize)
        const name = `part-${String(parts.length + 1).padStart(3, '0')}.md`
        const header = `# 第 ${parts.length + 1} 段 (#${slice[0].id} .. #${slice.at(-1).id})\n\n`
        await writeFile(join(dir, name), header + slice.map(compactLine).join('\n') + '\n', 'utf8')
        parts.push({
          file: name,
          from: slice[0].id,
          to: slice.at(-1).id,
          count: slice.length,
          // A described message reports `date`, not the formatted `time` this key holds.
          time: '',
        })
      }
      const first = page.messages[0]
      await writeFile(join(dir, 'index.json'), `${JSON.stringify({
        chat: payload.chat,
        total: payload.count,
        hasMore: payload.hasMore,
        chunkSize,
        parts,
      }, null, 2)}\n`, 'utf8')
      console.log(`${dir} total=${payload.count} parts=${parts.length} hasMore=${payload.hasMore}${first === undefined ? '' : ` chat=${first.chat.title}`}`)
      console.log(`最早 ${parts[0]?.fromTime ?? '-'} 最新 ${parts.at(-1)?.toTime ?? '-'}`)
    } else if (outPath !== undefined && outPath !== true) {
      // One connection for the whole batch: several concurrent clients trip FloodWait.
      const target = resolve(String(outPath))
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
      const first = page.messages[0]
      console.log(`${target} messages=${payload.count} hasMore=${payload.hasMore}${first === undefined ? '' : ` chat=${first.chat.title} (${first.chat.id})`}`)
    } else if (json) {
      console.log(JSON.stringify(payload, null, 2))
    } else {
      const first = page.messages[0]
      if (first === undefined) {
        console.log('(没有消息)')
      } else {
        console.log(`${first.chat.title} (${first.chat.id}) messages=${page.messages.length} hasMore=${page.hasMore}`)
        for (const message of page.messages) {
          console.log(lineOf(message, message.replyToId === undefined ? undefined : quotes.get(message.replyToId), labels.get(message.id), byAgent(message)))
        }
      }
    }
  } else if (command === 'mentions') {
    const chatId = chatIdOf(chatArg)
    const { messages } = await transport.mentions({ chatId: peerOf(chatId), limit })
    const admins = await transport.admins({ chatId: peerOf(chatId) }).then(result => result.admins).catch(() => [])
    const byRank = new Map()
    for (const admin of admins) {
      if (admin.rank === '') continue
      byRank.set(admin.rank, [...(byRank.get(admin.rank) ?? []), admin.name])
    }
    const rankOfUser = new Map(admins.filter(admin => admin.rank !== '').map(admin => [String(admin.id), admin.rank]))
    const ledger = await readLedger()
    const byAgent = message => ledger.replies[`${chatId}:${message.id}`] !== undefined
    if (json) {
      console.log(JSON.stringify({
        count: messages.length,
        messages: messages.map(message => ({
          ...message,
          author: authorOf(message, byRank, rankOfUser),
          agentReply: byAgent(message),
          link: messageLink(message.chat, message.id),
        })),
      }, null, 2))
    } else if (messages.length === 0) {
      console.log('(没有未读的 @我 消息；Telegram 的提及索引只保留未读，读过即清空)')
    } else {
      console.log(`mentions=${messages.length}`)
      for (const message of messages) {
        console.log(lineOf(message, undefined, authorOf(message, byRank, rankOfUser), byAgent(message)))
      }
    }
  } else if (command === 'stats') {
    const chatId = chatIdOf(chatArg)
    const page = await transport.messages({ chatId: peerOf(chatId), limit })
    const messages = page.messages
    const bySender = new Map()
    const byDay = new Map()
    const media = new Map()
    let chars = 0
    let replies = 0
    let mentions = 0
    for (const message of messages) {
      const who = authorOf(message, new Map(), new Map())
      bySender.set(who, (bySender.get(who) ?? 0) + 1)
      const day = new Date(message.date).toISOString().slice(5, 10)
      byDay.set(day, (byDay.get(day) ?? 0) + 1)
      const kind = message.media?.kind ?? 'text'
      media.set(kind, (media.get(kind) ?? 0) + 1)
      chars += message.text.length
      if (message.replyToId !== undefined) replies += 1
      if (message.entities.some(entity => entity.type === 'mention' || entity.type === 'text_mention')) mentions += 1
    }
    const rank = map => [...map.entries()].sort((left, right) => right[1] - left[1])
    const summary = {
      chat: messages[0]?.chat ?? { id: chatId },
      count: messages.length,
      hasMore: page.hasMore,
      from: messages.length === 0 ? null : new Date(messages[0].date).toISOString(),
      to: messages.length === 0 ? null : new Date(messages.at(-1).date).toISOString(),
      chars,
      replies,
      mentions,
      senders: rank(bySender),
      days: [...byDay.entries()].sort(),
      media: rank(media),
    }
    if (json) {
      console.log(JSON.stringify(summary, null, 2))
    } else if (messages.length === 0) {
      console.log('(没有消息)')
    } else {
      console.log(`${messages[0].chat.title} (${chatId})`)
      console.log(`  messages=${summary.count} hasMore=${summary.hasMore} chars=${summary.chars} replies=${summary.replies} mentions=${summary.mentions}`)
      console.log(`  span: ${summary.from.slice(0, 16).replace('T', ' ')} .. ${summary.to.slice(0, 16).replace('T', ' ')}`)
      console.log(`  media: ${summary.media.map(([kind, count]) => `${kind}=${count}`).join(' ')}`)
      console.log('  senders:')
      for (const [who, count] of summary.senders.slice(0, 12)) console.log(`    ${count}\t${who}`)
      console.log('  days:')
      for (const [day, count] of summary.days) console.log(`    ${day}\t${count}`)
    }
  } else if (command === 'admins') {
    const chatId = chatIdOf(chatArg)
    const { admins } = await transport.admins({ chatId: peerOf(chatId) })
    if (json) {
      console.log(JSON.stringify({ admins }, null, 2))
    } else {
      for (const admin of admins) {
        const tags = [admin.creator ? '创建者' : '', admin.anonymous ? '匿名' : ''].filter(Boolean).join(' ')
        console.log(`${admin.id} ${admin.name}${admin.username ? ` (@${admin.username})` : ''} rank=${JSON.stringify(admin.rank)}${tags === '' ? '' : ` ${tags}`}`)
      }
    }
  } else if (command === 'message') {
    const chatId = chatIdOf(chatArg)
    if (idArg === undefined || idArg === true) fail('需要 --id <消息编号>')
    const { message } = await transport.message({ chatId: peerOf(chatId), messageId: Number(idArg) })
    const admins = await transport.admins({ chatId: peerOf(chatId) }).then(result => result.admins).catch(() => [])
    const byRank = new Map()
    for (const admin of admins) {
      if (admin.rank === '') continue
      byRank.set(admin.rank, [...(byRank.get(admin.rank) ?? []), admin.name])
    }
    const rankOfUser = new Map(admins.filter(admin => admin.rank !== '').map(admin => [String(admin.id), admin.rank]))
    if (json) {
      console.log(JSON.stringify({
        message: {
          ...message,
          author: authorOf(message, byRank, rankOfUser),
          agentReply: (await readLedger()).replies[`${chatId}:${message.id}`] !== undefined,
          link: messageLink(message.chat, message.id),
        },
      }, null, 2))
    } else {
      const agentReply = (await readLedger()).replies[`${chatId}:${message.id}`] !== undefined
      console.log(lineOf(message, undefined, authorOf(message, byRank, rankOfUser), agentReply))
    }
  } else if (command === 'send' || command === 'reply') {
    const chatId = chatIdOf(chatArg)
    const textFile = flag('text-file', undefined)
    const filePath = flag('file', undefined)
    let body = flag('text', undefined)
    if (textFile !== undefined && textFile !== true) {
      body = (await readFile(resolve(String(textFile)), 'utf8')).trim()
    }
    const caption = body === undefined || body === true ? '' : String(body)
    const hasFile = filePath !== undefined && filePath !== true
    if (!hasFile && caption.trim() === '') fail('需要 --text、--text-file 或 --file')
    const replyTo = command === 'reply' ? Number(flag('id', 0)) : undefined
    if (command === 'reply' && (!Number.isFinite(replyTo) || replyTo <= 0)) fail('reply 需要 --id <被回复的消息编号>')
    const kindFlag = flag('kind', undefined)
    const kind = hasFile ? String(kindFlag === undefined || kindFlag === true ? guessKind(String(filePath)) : kindFlag) : undefined
    assertSafeOutgoing(caption)
    if (hasFile) assertSafeFilePath(resolve(String(filePath)))
    if (flag('send', false) !== true) {
      const what = hasFile ? `文件 ${resolve(String(filePath))}（${kind}）` : '文字'
      console.log(`[dry-run] 将要${replyTo === undefined ? '发送到' : `回复 #${replyTo}，会话`} ${chatId}：${what}`)
      if (caption !== '') console.log(caption)
      console.log('加 --send 才真正发送')
    } else {
      let mediaToken
      if (hasFile) {
        const target = resolve(String(filePath))
        const data = await readFile(target)
        const uploaded = await transport.upload(data, { name: basename(target), mime: guessMime(target) })
        mediaToken = uploaded.token
      }
      const result = await transport.send({
        chatId: peerOf(chatId),
        text: caption,
        ...(mediaToken === undefined ? {} : { mediaToken, mediaKind: kind }),
        ...(replyTo === undefined ? {} : { replyTo }),
      })
      // Only text replies are recorded: the ledger answers "did I say this", which a sticker does not.
      if (mediaToken === undefined) await recordReply(chatId, result.messageId, caption)
      const channel = channelIdOf(chatId)
      const link = channel === null ? '' : ` https://t.me/c/${channel}/${result.messageId}`
      console.log(`已发送 messageId=${result.messageId}${link}`)
    }
  } else if (command === 'stickers') {
    const setName = flag('set', undefined)
    if (setName === undefined || setName === true) {
      const { sets } = await transport.stickerSets()
      if (json) {
        console.log(JSON.stringify({ sets }, null, 2))
      } else if (sets.length === 0) {
        console.log('(账户没有安装贴纸包)')
      } else {
        for (const set of sets) console.log(`${set.shortName}\t${set.count}\t${set.title}`)
      }
    } else {
      const pack = await transport.stickers(String(setName))
      if (json) {
        console.log(JSON.stringify(pack, null, 2))
      } else {
        console.log(`${pack.title} (${pack.stickers.length} 个)`)
        for (const sticker of pack.stickers) {
          console.log(`${sticker.index}\t${sticker.emoji || '-'}\t${Math.round(sticker.size / 1024)}KB\t${sticker.mime}`)
        }
      }
    }
  } else if (command === 'gifs') {
    const { gifs } = await transport.gifs()
    if (json) {
      console.log(JSON.stringify({ gifs }, null, 2))
    } else if (gifs.length === 0) {
      console.log('(账户没有收藏动图；Telegram 会把发过的 GIF 自动存进这个列表)')
    } else {
      for (const gif of gifs) {
        console.log(`${gif.index}\t${Math.round(gif.size / 1024)}KB\t${gif.width ?? '?'}x${gif.height ?? '?'}\t${gif.mime}`)
      }
    }
  } else if (command === 'send-sticker') {
    const chatId = chatIdOf(chatArg)
    const setName = flag('set', undefined)
    if (setName === undefined || setName === true) fail('需要 --set <贴纸包 shortName>（先运行 stickers 查看）')
    const index = Number(flag('index', 0))
    if (flag('send', false) !== true) {
      console.log(`[dry-run] 将要把贴纸包 ${setName} 的第 ${index} 个贴纸发到 ${chatId}`)
      console.log('加 --send 才真正发送')
    } else {
      const result = await transport.sendSticker({ chatId: peerOf(chatId), shortName: String(setName), index })
      const channel = channelIdOf(chatId)
      console.log(`已发送贴纸 messageId=${result.messageId}${channel === null ? '' : ` https://t.me/c/${channel}/${result.messageId}`}`)
    }
  } else if (command === 'send-gif') {
    const chatId = chatIdOf(chatArg)
    const index = Number(flag('index', 0))
    if (flag('send', false) !== true) {
      console.log(`[dry-run] 将要把收藏的第 ${index} 个动图发到 ${chatId}`)
      console.log('加 --send 才真正发送')
    } else {
      const result = await transport.sendGif({ chatId: peerOf(chatId), index })
      const channel = channelIdOf(chatId)
      console.log(`已发送动图 messageId=${result.messageId}${channel === null ? '' : ` https://t.me/c/${channel}/${result.messageId}`}`)
    }
  } else if (command === 'sticker-file' || command === 'gif-file') {
    const isSticker = command === 'sticker-file'
    const setName = flag('set', undefined)
    if (isSticker && (setName === undefined || setName === true)) fail('需要 --set <贴纸包 shortName>')
    const index = Number(flag('index', 0))
    const file = isSticker
      ? await transport.stickerFile({ shortName: String(setName), index })
      : await transport.gifFile({ index })
    const extension = file.mime.includes('webp') ? 'webp'
      : file.mime.includes('png') ? 'png'
        : file.mime.includes('gif') ? 'gif'
          : file.mime.includes('webm') ? 'webm'
            : file.mime.includes('mp4') ? 'mp4' : 'bin'
    const out = flag('out', join(STATE_DIR, 'media', `${file.name}.${extension}`))
    await mkdir(dirname(resolve(String(out))), { recursive: true })
    await writeFile(resolve(String(out)), file.data)
    // Only a sticker advertises an emoji; a saved GIF's file carries none.
    const emoji = 'emoji' in file ? file.emoji : undefined
    if (json) {
      console.log(JSON.stringify({ path: resolve(String(out)), mime: file.mime, size: file.data.length, emoji: emoji ?? '' }, null, 2))
    } else {
      console.log(`${resolve(String(out))} ${file.mime} ${file.data.length} bytes${emoji === undefined ? '' : ` emoji=${JSON.stringify(emoji)}`}`)
      console.log('用 read_image 看一眼再决定发不发；动图/动画贴纸用 ffmpeg 抽帧')
    }
  } else if (command === 'rights') {
    const chatId = chatIdOf(chatArg)
    const rights = await transport.rights(peerOf(chatId))
    const granted = Object.keys(rights.rights)
    if (json) {
      console.log(JSON.stringify(rights, null, 2))
    } else {
      console.log(`角色：${rights.role}${rights.creator ? '（创建者）' : ''}${rights.rank === '' ? '' : ` 头衔=${JSON.stringify(rights.rank)}`}`)
      console.log(`权限：${granted.length === 0 ? '（无管理权限，只能管自己的消息）' : granted.join(', ')}`)
      const can = name => (rights.creator || rights.rights[name] === true)
      console.log(`删他人消息：${can('deleteMessages') ? '可以' : '不行'}`)
      console.log(`禁言/踢人：${can('banUsers') ? '可以' : '不行'}`)
      console.log(`置顶：${can('pinMessages') ? '可以' : '不行'}`)
      console.log(`邀请：${can('inviteUsers') ? '可以' : '不行'}`)
      console.log(`改群信息：${can('changeInfo') ? '可以' : '不行'}`)
    }
  } else if (command === 'ban' || command === 'unban') {
    const chatId = chatIdOf(chatArg)
    const userFlag = flag('user', undefined)
    if (userFlag === undefined || userFlag === true) fail('需要 --user <用户 id 或 @username>')
    const mode = command === 'unban' ? 'release' : String(flag('mode', 'mute'))
    if (!isRestrictMode(mode)) fail('--mode 只能是 mute、kick 或 release')
    const until = flag('until', undefined)
    const untilSeconds = until === undefined || until === true ? 0 : Number(until)
    if (flag('send', false) !== true) {
      console.log(`[dry-run] 将对 ${userFlag} 在 ${chatId} 执行 ${mode}${untilSeconds > 0 ? `，${untilSeconds} 秒后自动解除` : '，永久'}`)
      console.log('加 --send 才真正执行')
    } else {
      await transport.restrict({
        chatId: peerOf(chatId),
        userId: String(userFlag),
        mode,
        ...(untilSeconds > 0 ? { until: untilSeconds } : {}),
      })
      console.log(`已执行 ${mode}：${userFlag}`)
    }
  } else if (command === 'pin') {
    const chatId = chatIdOf(chatArg)
    if (idArg === undefined || idArg === true) fail('需要 --id <消息编号>')
    const unpin = flag('unpin', false) === true
    if (flag('send', false) !== true) {
      console.log(`[dry-run] 将${unpin ? '取消置顶' : '置顶'} ${chatId} 的 #${idArg}`)
      console.log('加 --send 才真正执行')
    } else {
      await transport.pin({ chatId: peerOf(chatId), messageId: Number(idArg), unpin, silent: flag('silent', false) === true })
      console.log(`已${unpin ? '取消置顶' : '置顶'} #${idArg}`)
    }
  } else if (command === 'style') {
    // Own messages only: the point is how this account writes, not how the chat talks.
    const useAll = flag('all', false) === true
    const targets = []
    if (useAll) {
      const { chats } = await transport.dialogs({ limit: 12 })
      for (const chat of chats) targets.push({ id: chat.id, title: chat.title })
    } else {
      const chatId = chatIdOf(chatArg)
      const { dialogs } = await transport.dialogs({ limit: 200 }).then(result => ({ dialogs: result.chats }))
      const row = dialogs.find(chat => String(chat.id) === String(chatId))
      targets.push({ id: chatId, title: row?.title ?? String(chatId) })
    }
    const samples = []
    for (const target of targets) {
      try {
        const page = await transport.messages({ chatId: target.id, limit: Math.min(limit, 300), fromSelf: true })
        for (const message of page.messages) samples.push({ text: message.text, date: message.date, chat: target.title })
      } catch {
        // A chat the account cannot read contributes nothing; the rest of the sample still counts.
      }
    }
    const label = useAll ? `跨 ${targets.length} 个会话` : targets[0].title
    const profile = buildStyleProfile(samples, label)
  const outPath = flag('out', join(STATE_DIR, 'style', 'default.md'))
    const target = resolve(String(outPath))
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, profile, 'utf8')
    if (json) {
      console.log(JSON.stringify({ path: target, samples: samples.length, chats: targets.length }, null, 2))
    } else {
      console.log(profile)
      console.log(`已写入 ${target}（样本 ${samples.length} 条，来自 ${targets.length} 个会话）`)
    }
  } else if (command === 'reactors') {
    const chatId = chatIdOf(chatArg)
    const report = await transport.reactionReport({ chatId: peerOf(chatId), limit })
    if (json) {
      console.log(JSON.stringify(report, null, 2))
    } else {
      console.log(`扫描 ${report.scanned} 条消息，其中 ${report.withReactions} 条有表情回应`)
      if (report.reactors.length === 0) {
        console.log('(没有表情回应)')
      } else {
        for (const row of report.reactors) {
          const handle = row.username === '' ? '' : ` (@${row.username})`
          const lag = row.medianLagSeconds === undefined ? '-' : `${row.medianLagSeconds}s`
          const flag = row.suspectedBot ? '  ⚠ 疑似自动点赞' : ''
          console.log(`${row.userId}\t${row.count}/${report.withReactions}\t${Math.round(row.share * 100)}%\t中位延迟 ${lag}\t${row.name}${handle}${flag}`)
        }
      }
    }
  } else if (command === 'reactions') {
    const chatId = chatIdOf(chatArg)
    if (idArg === undefined || idArg === true) fail('需要 --id <消息编号>')
    const result = await transport.reactions({ chatId: peerOf(chatId), messageId: Number(idArg) })
    if (json) {
      console.log(JSON.stringify(result, null, 2))
    } else if (result.counts.length === 0) {
      console.log('(这条消息没有表情回应)')
    } else {
      console.log(result.counts.map(row => `${row.emoji || `document:${row.documentId}`}×${row.count}`).join('  '))
      for (const reactor of result.reactors) {
        const lag = reactor.lagSeconds === undefined ? '-' : `${reactor.lagSeconds}s 后`
        console.log(`  ${reactor.userId}  ${reactor.emoji}  ${lag}`)
      }
    }
  } else if (command === 'edit') {
    const chatId = chatIdOf(chatArg)
    if (idArg === undefined || idArg === true) fail('需要 --id <要编辑的消息编号>')
    const textFile = flag('text-file', undefined)
    let body = flag('text', undefined)
    if (textFile !== undefined && textFile !== true) body = (await readFile(resolve(String(textFile)), 'utf8')).trim()
    if (body === undefined || body === true || String(body).trim() === '') fail('需要 --text "新内容" 或 --text-file <路径>')
    assertSafeOutgoing(String(body))
    if (flag('send', false) !== true) {
      console.log(`[dry-run] 将要把 #${idArg} 改成：`)
      console.log(String(body))
      console.log('加 --send 才真正修改')
    } else {
      const result = await transport.edit({ chatId: peerOf(chatId), messageId: Number(idArg), text: String(body) })
      console.log(`已修改 messageId=${result.messageId}（原消息保留编号，群里显示「已编辑」）`)
    }
  } else if (command === 'delete') {
    const chatId = chatIdOf(chatArg)
    const targets = [idArg, flag('ids', undefined)]
      .filter(value => value !== undefined && value !== true)
      .flatMap(value => String(value).split(','))
      .map(Number)
      .filter(value => Number.isFinite(value) && value > 0)
    if (targets.length === 0) fail('需要 --id <消息编号> 或 --ids 1,2,3')
    if (flag('send', false) !== true) {
      console.log(`[dry-run] 将要删除 ${chatId} 中的 ${targets.map(id => `#${id}`).join(', ')}（对所有人撤销）`)
      console.log('加 --send 才真正删除')
    } else {
      const result = await transport.delete({ chatId: peerOf(chatId), messageIds: targets })
      const ledger = await readLedger()
      let changed = false
      for (const id of targets) {
        delete ledger.replies[`${chatId}:${id}`]
        changed = true
      }
      if (changed) {
        await mkdir(dirname(LEDGER), { recursive: true })
        await writeFile(LEDGER, `${JSON.stringify(ledger, null, 2)}\n`, 'utf8')
      }
      console.log(`已删除 ${result.deleted} 条`)
    }
  } else if (command === 'forward') {
    const toChatId = chatIdOf(chatArg)
    const fromFlag = flag('from', undefined)
    if (fromFlag === undefined || fromFlag === true) fail('需要 --from <来源会话 id>')
    const fromChatId = chatIdOf(String(fromFlag))
    if (idArg === undefined || idArg === true) fail('需要 --id <来源消息编号>')
    if (flag('send', false) !== true) {
      console.log(`[dry-run] 将要把 ${fromChatId} 的 #${idArg} 转发到 ${toChatId}`)
      console.log('加 --send 才真正转发')
    } else {
      const result = await transport.forward({ fromChatId: peerOf(fromChatId), toChatId: peerOf(toChatId), messageIds: [Number(idArg)] })
      const channel = channelIdOf(toChatId)
      const link = channel === null || result.messageIds.length === 0 ? '' : ` https://t.me/c/${channel}/${result.messageIds[0]}`
      console.log(`已转发 messageId=${result.messageIds.join(',')}${link}`)
    }
  } else if (command === 'media') {
    const chatId = chatIdOf(chatArg)
    if (idArg === undefined || idArg === true) fail('需要 --id <消息编号>')
    const file = await transport.download({ chatId: peerOf(chatId), messageId: Number(idArg) })
    const extension = file.mime.includes('webp') ? 'webp'
      : file.mime.includes('png') ? 'png'
        : file.mime.includes('gif') ? 'gif'
          : file.mime.includes('webm') ? 'webm'
            : file.mime.includes('mp4') ? 'mp4'
              : file.mime.includes('jpeg') ? 'jpg' : 'bin'
    const out = flag('out', join(STATE_DIR, 'media', `${idArg}.${extension}`))
    await mkdir(dirname(resolve(String(out))), { recursive: true })
    await writeFile(resolve(String(out)), file.data)
    if (json) {
      console.log(JSON.stringify({ path: resolve(String(out)), mime: file.mime, size: file.size }, null, 2))
    } else {
      console.log(`${resolve(String(out))} ${file.mime} ${file.size} bytes`)
    }
  } else {
      fail(`用法：${COMMANDS.join(' | ')}（参数见文件头）`)
  }
} finally {
  await transport.stop()
}
