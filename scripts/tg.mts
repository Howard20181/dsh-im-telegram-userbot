/**
 * Read a Telegram account over MTProto, for an agent that summarises chats.
 *
 * The adapter itself only delivers messages the admission rules accept. Reading a whole
 * supergroup, walking back to where the unread window starts, resolving a quoted message, or
 * fetching a sticker so it can be looked at, all happen here.
 *
 * Usage:
 *   node scripts/tg.mjs chats [--unread] [--limit N] [--json]
 *   node scripts/tg.mjs read --chat <id|@username|链接> [--topic ID|链接] [--limit N] [--unread] [--chunk N --out DIR [--media]] [--before ID] [--after ID] [--json]
 *   node scripts/tg.mjs message --chat <id|@username> --id ID [--json]
 *   node scripts/tg.mjs admins --chat <id|@username> [--json]
 *   node scripts/tg.mjs admin-log --chat <id|@username> [--limit N] [--before EVENT_ID] [--after EVENT_ID] [--query "<关键词>"] [--user <id|@username>] [--json]
 *   node scripts/tg.mjs mentions --chat <id|@username> [--limit N] [--json]
 *   node scripts/tg.mjs search --chat <id|@username|链接> [--topic ID|链接] [--query "<关键词>"] [--user <id|@username>] [--limit N] [--before ID] [--json]
 *   node scripts/tg.mjs stats --chat <id|@username|链接> [--topic ID|链接] [--limit N] [--json]
 *   node scripts/tg.mjs media --chat <id|@username> (--id ID | --ids ID,ID) [--out PATH] [--json]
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
 *   node scripts/tg.mjs ban --chat <id|@username> --user <id|@username> [--mode mute|kick] [--until 秒] [--purge] [--report] [--send]
 *   node scripts/tg.mjs unban --chat <id|@username> --user <id|@username> [--send]
   *   node scripts/tg.mjs pin --chat <id|@username> --id ID [--unpin] [--silent] [--send]
   *   node scripts/tg.mjs mark-read --chat <id|@username> --id ID [--send]
   *   node scripts/tg.mjs reactors --chat <id|@username> [--limit N] [--json]
 *   node scripts/tg.mjs reactions --chat <id|@username> --id ID [--json]
 *   node scripts/tg.mjs style [--chat <id|@username>] [--all] [--limit N] [--out PATH]
 *
 * Credentials come from `DSH_TG_API_ID` / `DSH_TG_API_HASH` when set, otherwise from
 * `TG_API_ID` / `TG_API_HASH` in `~/.dsh/.credentials.yaml`. The account is the grant record
 * `im-telegram-store/user-<id>` of that same document — the one the official adapter authorizes
 * with — and `TG_ACTIVE_ACCOUNT` picks it when several are stored; nothing is read from `state/`.
 *
 * Writes (reply ledger, media, style profiles) go to `$DSH_HOME/telegram-userbot` — or
 * `DSH_TG_STATE_DIR` — never into the package directory. `--out` resolves against the current
 * working directory.
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { connectTelegram } from './mtcute-client.mjs'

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
  'chats', 'read', 'stats', 'mentions', 'search', 'message', 'admins', 'admin-log', 'media', 'style', 'rights',
  'ban', 'unban', 'pin', 'mark-read', 'reactors', 'reactions', 'stickers', 'gifs', 'sticker-file', 'gif-file',
  'send', 'reply', 'edit', 'delete', 'forward', 'send-sticker', 'send-gif',
] as const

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
 * @param {number} markedId - the marked chat id, as the platform reports it.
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
  if (message.media) marks.push(`[${mediaNote(message.media)}]`)
  if (message.agentReply) marks.push('{agent}')
  return `${stamp} #${message.id} ${who}: ${body}${marks.length === 0 ? '' : ` ${marks.join(' ')}`}`
}

/** Media as one short bracket: kind, the name the sender gave it, and its size. */
function mediaNote(media) {
  if (media === null || media === undefined) return ''
  const size = typeof media.size === 'number' ? `${Math.round(media.size / 1024)}KB` : ''
  const name = typeof media.fileName === 'string' && media.fileName !== '' ? `name:${media.fileName}` : ''
  return [media.kind, name, size].filter(Boolean).join(' ')
}

/** File extension the platform's mime type implies. */
function extensionOf(mime) {
  if (mime.includes('webp')) return 'webp'
  if (mime.includes('png')) return 'png'
  if (mime.includes('gif')) return 'gif'
  if (mime.includes('webm')) return 'webm'
  if (mime.includes('mp4')) return 'mp4'
  if (mime.includes('jpeg') || mime.includes('jpg')) return 'jpg'
  return 'bin'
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

/** Open the account for one command. */
async function connect() {
  try {
    return await connectTelegram()
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error))
  }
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

/** Resolve `--user` into the id or `@username` the reader takes. */
function userFlagOf(value) {
  if (value === undefined || value === true) fail('需要 --user <用户 id 或 @username>')
  const text = String(value).trim()
  if (text === '') fail('需要 --user <用户 id 或 @username>')
  if (/^-?\d+$/.test(text)) return text
  return text.startsWith('@') ? text : `@${text}`
}

/**
 * Run one platform request, waiting out the flood control the platform reports.
 *
 * A long read crosses the rate limit by design, and the platform answers with the exact number of
 * seconds to wait: waiting is the correction, not a failure the caller should see.
 *
 * @param operation - the request to run.
 * @param attempts - how many times a flood wait may be absorbed.
 * @returns whatever the request returns.
 */
async function guarded<T>(operation: () => Promise<T>, attempts = 6): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await operation()
    } catch (error) {
      if (error?.code !== 420 || attempt >= attempts) throw error
      const seconds = Number(error.seconds) + 1
      process.stderr.write(`[flood] 平台限流，等待 ${seconds} 秒后重试（第 ${attempt} 次）\n`)
      await new Promise(resolve => setTimeout(resolve, seconds * 1000))
    }
  }
}

/** Resolve `--chat` into the peer the reader takes. */
function chatIdOf(value) {
  if (value === undefined || value === true) fail('需要 --chat <id|@username>')
  const text = String(value)
  if (/^@?[A-Za-z0-9_]{4,}$/.test(text) && !/^-?\d+$/.test(text)) return text
  const parsed = Number(text)
  if (!Number.isFinite(parsed)) fail(`无法解析会话 ${text}`)
  return parsed
}

/** Parse a public or private t.me message, topic or topic-message link. */
function telegramLinkOf(value) {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  if (!/^(?:https?:\/\/)?(?:www\.)?(?:t\.me|telegram\.me)\//i.test(text)) return undefined
  let url
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`)
  } catch {
    return undefined
  }
  if (!/^(?:www\.)?(?:t\.me|telegram\.me)$/i.test(url.hostname)) return undefined
  let parts
  try {
    parts = url.pathname.split('/').filter(part => part !== '').map(decodeURIComponent)
  } catch {
    return undefined
  }
  let chatId
  let rest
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
  let threadId
  if (threadParam !== null && /^\d+$/.test(threadParam)) threadId = Number(threadParam)
  else if (second !== undefined && /^\d+$/.test(second)) threadId = messageId
  if (threadId !== undefined && (!Number.isSafeInteger(threadId) || threadId <= 0)) threadId = undefined
  return threadId === undefined ? { chatId, messageId } : { chatId, messageId, threadId }
}

/** Resolve `--chat` and `--topic`; a t.me topic link also supplies the chat. */
function topicTargetOf(chatValue, topicValue) {
  let topicChat
  let threadId
  if (topicValue !== undefined) {
    if (topicValue === true) fail('--topic 需要话题根消息 id 或 t.me 话题链接')
    const raw = String(topicValue).trim()
    if (/^\d+$/.test(raw)) {
      const parsed = Number(raw)
      if (!Number.isSafeInteger(parsed) || parsed <= 0) fail(`--topic 需要正整数，收到 ${raw}`)
      threadId = parsed
    } else {
      const link = telegramLinkOf(raw)
      if (link === undefined) fail(`--topic 需要话题根消息 id 或 t.me 话题链接，收到 ${raw}`)
      topicChat = link.chatId
      threadId = link.threadId ?? link.messageId
    }
  }
  let chatId
  const chat = chatValue === true ? undefined : chatValue
  if (chat !== undefined) {
    const chatLink = telegramLinkOf(chat)
    if (chatLink === undefined) {
      chatId = chatIdOf(chat)
    } else {
      chatId = chatLink.chatId
      if (threadId === undefined) threadId = chatLink.threadId ?? chatLink.messageId
      else if (chatLink.threadId !== undefined && chatLink.threadId !== threadId) fail('--chat 链接与 --topic 的话题不一致')
    }
  }
  if (chatId === undefined) {
    if (topicChat === undefined) fail('需要 --chat <id|@username|链接> 或带链接的 --topic')
    chatId = topicChat
  }
  if (topicChat !== undefined && String(topicChat) !== String(chatId)) fail('--topic 链接与会话不一致')
  return threadId === undefined ? { chatId } : { chatId, threadId }
}

/**
 * Whether the value is a restriction mode the platform accepts.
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

const reader = await connect()
try {
  if (command === 'chats') {
    const { chats } = await reader.dialogs({ limit, unreadOnly: flag('unread', false) === true })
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
    const { chatId, threadId } = topicTargetOf(chatArg, flag('topic', undefined))
    const chunkSize = Number(flag('chunk', 0))
    const outFlag = flag('out', undefined)
    if (outFlag === true) fail('--out 需要一个目录路径')
    const dir = resolve(String(outFlag))
    await mkdir(dir, { recursive: true })
    const fromSelf = flag('from-me', false) === true
    const limitFlag = flag('limit', undefined)
    let total = limit
    if (flag('unread', false) === true) {
      const { chats } = await reader.dialogs({ limit: 200 })
      const row = chats.find(chat => String(chat.id) === String(chatId))
      const wanted = row === undefined ? limit : Math.max(row.unread, 1)
      total = limitFlag === undefined || limitFlag === true ? Math.min(wanted, 30000) : Math.min(limit, wanted)
    }
    const beforeFlag = flag('before', undefined)
    let cursor = beforeFlag === undefined || beforeFlag === true ? undefined : Number(beforeFlag)
    const withMedia = flag('media', false) === true
    const mediaDir = join(dir, 'media')
    const mediaPaths = new Map()
    const parts = []
    let buffer = []
    let read = 0
    const flush = async () => {
      if (buffer.length === 0) return
      // One page is chronological, and sorting keeps that true whatever order the reader hands it.
      buffer.sort((left, right) => left.id - right.id)
      const name = `part-${String(parts.length + 1).padStart(3, '0')}.md`
      const header = `# 第 ${parts.length + 1} 段 (#${buffer[0].id} .. #${buffer.at(-1).id})\n\n`
      // A picture sits on the line after its message, so a reader walks text and media in the order
      // the chat had them instead of fetching a burst of images in one request.
      const lines = buffer.map(message => {
        const line = compactLine(message)
        const path = mediaPaths.get(message.id)
        return path === undefined ? line : `${line}\n![](${path})`
      })
      await writeFile(join(dir, name), header + lines.join('\n') + '\n', 'utf8')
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
    /** Land the media of one page next to its part and remember where each picture went. */
    const fetchMedia = async (messages) => {
      if (!withMedia) return
      for (const message of messages) {
        const media = message.media
        if (media === null || media === undefined) continue
        if (media.kind === 'sticker') continue
        try {
          const file = await guarded(() => reader.download({ chatId, messageId: message.id }))
          // Keep the name the sender gave the file; a document called bootlog.tar.gz says more than
          // 123456.bin does. Anything a markdown link cannot carry becomes an underscore.
          const given = typeof media.fileName === 'string' && media.fileName !== ''
            ? media.fileName.replace(/[^\w.-]+/g, '_')
            : ''
          const name = given === '' ? `${message.id}.${extensionOf(file.mime)}` : `${message.id}-${given}`
          await mkdir(mediaDir, { recursive: true })
          await writeFile(join(mediaDir, name), file.data)
          mediaPaths.set(message.id, `media/${name}`)
        } catch (error) {
          process.stderr.write(`[skip] #${message.id} 的媒体取不到：${error instanceof Error ? error.message : String(error)}\n`)
        }
      }
    }
    let title = String(chatId)
    // `total` is what was asked for; `reachedStart` is the only thing that says whether older
    // messages exist beyond this window, which `read >= total` never could.
    let reachedStart = false
    // Pages go backwards in time while one page is chronological, so a part is one page: splitting
    // a page across two files would put far-apart messages in the same chunk.
    const writeIndex = async () => {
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
        if (page.messages[0].chat?.title) title = page.messages[0].chat.title
        await fetchMedia(page.messages)
        buffer = [...page.messages]
        read += page.messages.length
        cursor = Math.min(...page.messages.map(message => message.id))
        await flush()
        process.stderr.write(`[read] ${read}/${total} parts=${parts.length}\n`)
      }
    } finally {
      // A run that dies mid-window still leaves every part it wrote and an index that describes them.
      await flush()
      await writeIndex()
    }
    const times = parts.flatMap(part => [part.fromTime, part.toTime]).sort()
    console.log(`${dir} total=${read} parts=${parts.length}`)
    console.log(`最早 ${times[0] ?? '-'} 最新 ${times.at(-1) ?? '-'}`)
  } else if (command === 'read') {
    const { chatId, threadId } = topicTargetOf(chatArg, flag('topic', undefined))
    const limitFlag = flag('limit', undefined)
    let count = limit
    if (flag('unread', false) === true) {
      const { chats } = await reader.dialogs({ limit: 200 })
      const row = chats.find(chat => String(chat.id) === String(chatId))
      // Without an explicit --limit, "unread" means all of it, not the default page size.
      const wanted = row === undefined ? limit : Math.max(row.unread, 1)
      count = limitFlag === undefined || limitFlag === true ? Math.min(wanted, 30000) : Math.min(limit, wanted)
    }
    const before = flag('before', undefined)
    const after = flag('after', undefined)
    const page = await guarded(() => reader.messages({
      chatId,
      limit: count,
      fromSelf: flag('from-me', false) === true,
      ...(threadId === undefined ? {} : { threadId }),
      ...(before === undefined || before === true ? {} : { beforeId: Number(before) }),
      ...(after === undefined || after === true ? {} : { afterId: Number(after) }),
    }))
    const quotes = new Map()
    for (const message of page.messages) quotes.set(message.id, message.text)
    const missing = page.messages
      .filter(message => message.replyToId !== undefined && !quotes.has(message.replyToId))
      .map(message => message.replyToId)
    for (const id of new Set(missing)) {
      try {
        const quoted = await reader.message({ chatId, messageId: id })
        quotes.set(id, quoted.message.text)
      } catch {
        // A deleted target leaves the quote empty; the reference itself is still reported.
        quotes.set(id, '')
      }
    }
    // Attribution needs the admin list: a hidden poster is only named through their rank.
    const admins = await reader.admins({ chatId }).then(result => result.admins).catch(() => [])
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
    const { messages } = await reader.mentions({ chatId, limit })
    const admins = await reader.admins({ chatId }).then(result => result.admins).catch(() => [])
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
  } else if (command === 'search') {
    // The platform's own index: a sender's history or one phrase across the whole chat, without
    // walking every message to find it.
    const { chatId, threadId } = topicTargetOf(chatArg, flag('topic', undefined))
    const textFlag = flag('query', undefined)
    const userFlag = flag('user', undefined)
    const beforeFlag = flag('before', undefined)
    const text = textFlag === undefined || textFlag === true ? '' : String(textFlag)
    const fromUser = userFlag === undefined || userFlag === true
      ? undefined
      : (/^-?\d+$/.test(String(userFlag))
          ? String(userFlag)
          : String(userFlag).startsWith('@') ? String(userFlag) : `@${String(userFlag)}`)
    const before = beforeFlag === undefined || beforeFlag === true ? undefined : Number(beforeFlag)
    if (text === '' && fromUser === undefined) fail('需要 --query "<关键词>" 或 --user <id|@username>')
    const { messages, hasMore } = await reader.search({ chatId, text, fromUser, ...(threadId === undefined ? {} : { threadId }), beforeId: before, limit })
    const admins = await reader.admins({ chatId }).then(result => result.admins).catch(() => [])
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
        hasMore,
        messages: messages.map(message => ({
          ...message,
          author: authorOf(message, byRank, rankOfUser),
          agentReply: byAgent(message),
          link: messageLink(message.chat, message.id),
        })),
      }, null, 2))
    } else if (messages.length === 0) {
      console.log('(没有匹配的消息)')
    } else {
      console.log(`matched=${messages.length}${hasMore ? ' hasMore=true' : ''}`)
      for (const message of messages) {
        console.log(lineOf(message, undefined, authorOf(message, byRank, rankOfUser), byAgent(message)))
      }
    }
  } else if (command === 'stats') {
    const { chatId, threadId } = topicTargetOf(chatArg, flag('topic', undefined))
    const page = await guarded(() => reader.messages({ chatId, limit, ...(threadId === undefined ? {} : { threadId }) }))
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
    const { admins } = await reader.admins({ chatId })
    if (json) {
      console.log(JSON.stringify({ admins }, null, 2))
    } else {
      for (const admin of admins) {
        const tags = [admin.creator ? '创建者' : '', admin.anonymous ? '匿名' : ''].filter(Boolean).join(' ')
        console.log(`${admin.id} ${admin.name}${admin.username ? ` (@${admin.username})` : ''} rank=${JSON.stringify(admin.rank)}${tags === '' ? '' : ` ${tags}`}`)
      }
    }
  } else if (command === 'admin-log') {
    const chatId = chatIdOf(chatArg)
    const queryFlag = flag('query', undefined)
    const userFlag = flag('user', undefined)
    const beforeFlag = flag('before', undefined)
    const afterFlag = flag('after', undefined)
    const text = queryFlag === undefined || queryFlag === true ? undefined : String(queryFlag)
    const fromUser = userFlag === undefined || userFlag === true
      ? undefined
      : (/^-?\d+$/.test(String(userFlag))
          ? String(userFlag)
          : String(userFlag).startsWith('@') ? String(userFlag) : `@${String(userFlag)}`)
    const before = beforeFlag === undefined || beforeFlag === true ? undefined : String(beforeFlag)
    const after = afterFlag === undefined || afterFlag === true ? undefined : String(afterFlag)
    const result = await reader.adminLog({
      chatId,
      limit,
      ...(text === undefined ? {} : { text }),
      ...(fromUser === undefined ? {} : { fromUser }),
      ...(before === undefined ? {} : { beforeId: before }),
      ...(after === undefined ? {} : { afterId: after }),
    })
    if (json) {
      console.log(JSON.stringify(result, null, 2))
    } else {
      if (result.events.length === 0) console.log('(没有管理员历史记录)')
      for (const event of result.events) {
        const time = new Date(event.date).toISOString().slice(5, 16).replace('T', ' ')
        const actor = `${event.actor.name}${event.actor.username ? ` (@${event.actor.username})` : ''}`
        const chat = typeof chatId === 'string' && chatId.startsWith('@')
          ? { id: 0, username: chatId.slice(1) }
          : { id: typeof chatId === 'number' ? chatId : 0 }
        const link = event.messageId === undefined ? '' : messageLink(chat, event.messageId)
        console.log(`#${event.id} [${time}] ${actor}: ${event.summary}${link === '' ? '' : ` ${link}`}`)
      }
      if (result.hasMore && result.nextBefore !== undefined) {
        console.log(`(还有更早记录；用 --before ${result.nextBefore} 继续)`)
      }
    }
  } else if (command === 'message') {
    const chatId = chatIdOf(chatArg)
    if (idArg === undefined || idArg === true) fail('需要 --id <消息编号>')
    const { message } = await reader.message({ chatId, messageId: Number(idArg) })
    const admins = await reader.admins({ chatId }).then(result => result.admins).catch(() => [])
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
        const uploaded = await reader.upload(data, { name: basename(target), mime: guessMime(target) })
        mediaToken = uploaded.token
      }
      const result = await reader.send({
        chatId,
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
      const { sets } = await reader.stickerSets()
      if (json) {
        console.log(JSON.stringify({ sets }, null, 2))
      } else if (sets.length === 0) {
        console.log('(账户没有安装贴纸包)')
      } else {
        for (const set of sets) console.log(`${set.shortName}\t${set.count}\t${set.title}`)
      }
    } else {
      const pack = await reader.stickers(String(setName))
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
    const { gifs } = await reader.gifs()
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
      const result = await reader.sendSticker({ chatId, shortName: String(setName), index })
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
      const result = await reader.sendGif({ chatId, index })
      const channel = channelIdOf(chatId)
      console.log(`已发送动图 messageId=${result.messageId}${channel === null ? '' : ` https://t.me/c/${channel}/${result.messageId}`}`)
    }
  } else if (command === 'sticker-file' || command === 'gif-file') {
    const isSticker = command === 'sticker-file'
    const setName = flag('set', undefined)
    if (isSticker && (setName === undefined || setName === true)) fail('需要 --set <贴纸包 shortName>')
    const index = Number(flag('index', 0))
    const file = isSticker
      ? await reader.stickerFile({ shortName: String(setName), index })
      : await reader.gifFile({ index })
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
    const rights = await reader.rights(chatId)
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
    const userFlag = userFlagOf(flag('user', undefined))
    const mode = command === 'unban' ? 'release' : String(flag('mode', 'mute'))
    if (!isRestrictMode(mode)) fail('--mode 只能是 mute、kick 或 release')
    // The two options of the app's "ban" dialog that the platform applies separately: delete every
    // message the account sent here, and report the account to Telegram.
    const purge = flag('purge', false) === true
    const report = flag('report', false) === true
    const until = flag('until', undefined)
    const untilSeconds = until === undefined || until === true ? 0 : Number(until)
    if (flag('send', false) !== true) {
      const extras = [purge ? '删除其全部历史消息' : '', report ? '举报给 Telegram' : ''].filter(Boolean)
      console.log(`[dry-run] 将对 ${userFlag} 在 ${chatId} 执行 ${mode}${untilSeconds > 0 ? `，${untilSeconds} 秒后自动解除` : '，永久'}${extras.length === 0 ? '' : `；并${extras.join('、')}`}`)
      console.log('加 --send 才真正执行')
    } else {
      await reader.restrict({
        chatId,
        userId: String(userFlag),
        mode,
        ...(untilSeconds > 0 ? { until: untilSeconds } : {}),
      })
      console.log(`已执行 ${mode}：${userFlag}`)
      if (purge) {
        await reader.purge({ chatId, userId: String(userFlag) })
        console.log(`已删除其在本群的全部历史消息：${userFlag}`)
      }
      if (report) {
        await reader.report({ chatId, userId: String(userFlag) })
        console.log(`已举报给 Telegram：${userFlag}`)
      }
    }
  } else if (command === 'pin') {
    const chatId = chatIdOf(chatArg)
    if (idArg === undefined || idArg === true) fail('需要 --id <消息编号>')
    const unpin = flag('unpin', false) === true
    if (flag('send', false) !== true) {
      console.log(`[dry-run] 将${unpin ? '取消置顶' : '置顶'} ${chatId} 的 #${idArg}`)
      console.log('加 --send 才真正执行')
    } else {
      await reader.pin({ chatId, messageId: Number(idArg), unpin, silent: flag('silent', false) === true })
      console.log(`已${unpin ? '取消置顶' : '置顶'} #${idArg}`)
    }
  } else if (command === 'mark-read') {
    // The id is the whole point: there is no "mark everything read" form of this command.
    const chatId = chatIdOf(chatArg)
    if (idArg === undefined || idArg === true) fail('需要 --id <消息编号>：标已读只到这一条为止')
    const upTo = Number(idArg)
    if (!Number.isInteger(upTo) || upTo <= 0) fail(`--id 需要正整数消息编号，收到 ${String(idArg)}`)
    if (flag('send', false) !== true) {
      console.log(`[dry-run] 将把 ${chatId} 的已读位置推进到 #${upTo}（更新的消息仍未读）`)
      console.log('加 --send 才真正执行')
    } else {
      const result = await reader.markRead({ chatId, maxId: upTo })
      console.log(`已把 ${chatId} 的已读位置推进到 #${result.upTo}`)
    }
  } else if (command === 'style') {
    // Own messages only: the point is how this account writes, not how the chat talks.
    const useAll = flag('all', false) === true
    const targets = []
    if (useAll) {
      const { chats } = await reader.dialogs({ limit: 12 })
      for (const chat of chats) targets.push({ id: chat.id, title: chat.title })
    } else {
      const chatId = chatIdOf(chatArg)
      const { dialogs } = await reader.dialogs({ limit: 200 }).then(result => ({ dialogs: result.chats }))
      const row = dialogs.find(chat => String(chat.id) === String(chatId))
      targets.push({ id: chatId, title: row?.title ?? String(chatId) })
    }
    const samples = []
    for (const target of targets) {
      try {
        const page = await reader.messages({ chatId: target.id, limit: Math.min(limit, 300), fromSelf: true })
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
    const report = await reader.reactionReport({ chatId, limit })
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
    const result = await reader.reactions({ chatId, messageId: Number(idArg) })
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
      const result = await reader.edit({ chatId, messageId: Number(idArg), text: String(body) })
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
      const result = await reader.delete({ chatId, messageIds: targets })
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
      const result = await reader.forward({ fromChatId, toChatId, messageIds: [Number(idArg)] })
      const channel = channelIdOf(toChatId)
      const link = channel === null || result.messageIds.length === 0 ? '' : ` https://t.me/c/${channel}/${result.messageIds[0]}`
      console.log(`已转发 messageId=${result.messageIds.join(',')}${link}`)
    }
  } else if (command === 'media') {
    const chatId = chatIdOf(chatArg)
    const outFlag = flag('out', undefined)
    const idsFlag = flag('ids', undefined)
    const save = async (messageId) => {
      const file = await reader.download({ chatId, messageId: Number(messageId) })
      const extension = file.mime.includes('webp') ? 'webp'
        : file.mime.includes('png') ? 'png'
          : file.mime.includes('gif') ? 'gif'
            : file.mime.includes('webm') ? 'webm'
              : file.mime.includes('mp4') ? 'mp4'
                : file.mime.includes('jpeg') ? 'jpg' : 'bin'
      const out = outFlag === undefined || outFlag === true
        ? join(STATE_DIR, 'media', `${messageId}.${extension}`)
        : join(String(outFlag), `${messageId}.${extension}`)
      await mkdir(dirname(resolve(out)), { recursive: true })
      await writeFile(resolve(out), file.data)
      return { path: resolve(out), mime: file.mime, size: file.size }
    }
    if (idsFlag !== undefined && idsFlag !== true) {
      // A summary run needs every picture of a window, and one connection per message would make
      // that minutes of handshakes: one call takes the whole list and skips what the platform no
      // longer serves.
      const wanted = String(idsFlag).split(',').map(part => part.trim()).filter(part => part !== '')
      if (wanted.length === 0) fail('--ids 需要逗号分隔的消息编号')
      let saved = 0
      for (const messageId of wanted) {
        try {
          const result = await save(messageId)
          saved += 1
          if (json) {
            console.log(JSON.stringify({ id: Number(messageId), ...result }))
          } else {
            console.log(`${result.path} ${result.mime} ${result.size} bytes`)
          }
        } catch (error) {
          process.stderr.write(`[skip] #${messageId}：${error instanceof Error ? error.message : String(error)}\n`)
        }
      }
      process.stderr.write(`[media] ${saved}/${wanted.length} 个文件已落地\n`)
    } else if (idArg === undefined || idArg === true) {
      fail('需要 --id <消息编号> 或 --ids <编号,编号>')
    } else {
      const result = await save(idArg)
      if (json) {
        console.log(JSON.stringify(result, null, 2))
      } else {
        console.log(`${result.path} ${result.mime} ${result.size} bytes`)
      }
    }
  } else {
      fail(`用法：${COMMANDS.join(' | ')}（参数见文件头）`)
  }
} catch (error) {
  // The platform's own message names what went wrong; a stack trace only buries that line.
  process.exitCode = 1
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
} finally {
  await reader.stop()
}
