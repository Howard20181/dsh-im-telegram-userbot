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
 *
 * Credentials: `DSH_TG_API_ID` / `DSH_TG_API_HASH`, or `state/telegram.env`
 * (or `DSH_TG_ENV_FILE`). Session: `state/session.txt` (or `DSH_TG_SESSION_FILE`).
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { GramjsTransport } from '../src/transport/gramjs.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const command = args[0]

/** Read `KEY=VALUE` lines without printing the values. */
async function readDotenv(path) {
  const values = {}
  const text = await readFile(path, 'utf8').catch(() => '')
  for (const line of text.split('\n')) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+?)\s*$/.exec(line)
    if (match) values[match[1]] = match[2].replace(/^["']|["']$/g, '')
  }
  return values
}

/** Replies this tool sent, so a later read can tell them apart from the account owner's own. */
const LEDGER = join(ROOT, 'state', 'agent-replies.json')

/**
 * The reply ledger: `{ "<chatId>:<messageId>": { at, text } }`.
 *
 * Telegram carries nothing that marks a user-session message as automated, and a visible note
 * would show it to the group, so the marker lives on this machine only.
 *
 * @returns {Promise<{replies: Record<string, {at: string, text: string}>}>} ledger contents.
 */
async function readLedger() {
  try {
    const parsed = JSON.parse(await readFile(LEDGER, 'utf8'))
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
const config = {
  account: 'read',
  apiId: Number(process.env.DSH_TG_API_ID ?? dotenv.TG_API_ID),
  apiHash: process.env.DSH_TG_API_HASH ?? dotenv.TG_API_HASH,
  sessionStringFile: process.env.DSH_TG_SESSION_FILE ?? join(ROOT, 'state', 'session.txt'),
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
    fail('缺少 api_id / api_hash：在 state/telegram.env 写入 TG_API_ID / TG_API_HASH')
  }
  const logger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }
  const transport = new GramjsTransport(config, { logger })
  const status = await transport.start()
  if (status.me === null) fail(status.error || '会话未授权')
  return transport
}

function fail(message) {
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
  } else if (command === 'read') {
    const chatId = chatIdOf(chatArg)
    let count = limit
    if (flag('unread', false) === true) {
      const { chats } = await transport.dialogs({ limit: 200 })
      const row = chats.find(chat => String(chat.id) === String(chatId))
      if (row !== undefined) count = Math.min(limit, Math.max(row.unread, 1))
    }
    const before = flag('before', undefined)
    const after = flag('after', undefined)
    const page = await transport.messages({
      chatId,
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
        const quoted = await transport.message({ chatId, messageId: id })
        quotes.set(id, quoted.message.text)
      } catch {
        // A deleted target leaves the quote empty; the reference itself is still reported.
        quotes.set(id, '')
      }
    }
    // Attribution needs the admin list: a hidden poster is only named through their rank.
    const admins = await transport.admins({ chatId }).then(result => result.admins).catch(() => [])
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
    if (outPath !== undefined && outPath !== true) {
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
    const { messages } = await transport.mentions({ chatId, limit })
    const admins = await transport.admins({ chatId }).then(result => result.admins).catch(() => [])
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
    const page = await transport.messages({ chatId, limit })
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
      console.log(`${summary.chat.title} (${chatId})`)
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
    const { admins } = await transport.admins({ chatId })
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
    const { message } = await transport.message({ chatId, messageId: Number(idArg) })
    const admins = await transport.admins({ chatId }).then(result => result.admins).catch(() => [])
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
      const result = await transport.sendSticker({ chatId, shortName: String(setName), index })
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
      const result = await transport.sendGif({ chatId, index })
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
    const out = flag('out', join(ROOT, 'state', 'media', `${file.name}.${extension}`))
    await mkdir(dirname(resolve(String(out))), { recursive: true })
    await writeFile(resolve(String(out)), file.data)
    if (json) {
      console.log(JSON.stringify({ path: resolve(String(out)), mime: file.mime, size: file.data.length, emoji: file.emoji ?? '' }, null, 2))
    } else {
      console.log(`${resolve(String(out))} ${file.mime} ${file.data.length} bytes${file.emoji === undefined ? '' : ` emoji=${JSON.stringify(file.emoji)}`}`)
      console.log('用 read_image 看一眼再决定发不发；动图/动画贴纸用 ffmpeg 抽帧')
    }
  } else if (command === 'rights') {
    const chatId = chatIdOf(chatArg)
    const rights = await transport.rights(chatId)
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
    if (!['mute', 'kick', 'release'].includes(mode)) fail('--mode 只能是 mute、kick 或 release')
    const until = flag('until', undefined)
    const untilSeconds = until === undefined || until === true ? 0 : Number(until)
    if (flag('send', false) !== true) {
      console.log(`[dry-run] 将对 ${userFlag} 在 ${chatId} 执行 ${mode}${untilSeconds > 0 ? `，${untilSeconds} 秒后自动解除` : '，永久'}`)
      console.log('加 --send 才真正执行')
    } else {
      await transport.restrict({
        chatId,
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
      await transport.pin({ chatId, messageId: Number(idArg), unpin, silent: flag('silent', false) === true })
      console.log(`已${unpin ? '取消置顶' : '置顶'} #${idArg}`)
    }
  } else if (command === 'edit') {
    const chatId = chatIdOf(chatArg)
    if (idArg === undefined || idArg === true) fail('需要 --id <要编辑的消息编号>')
    const textFile = flag('text-file', undefined)
    let body = flag('text', undefined)
    if (textFile !== undefined && textFile !== true) body = (await readFile(resolve(String(textFile)), 'utf8')).trim()
    if (body === undefined || body === true || String(body).trim() === '') fail('需要 --text "新内容" 或 --text-file <路径>')
    if (flag('send', false) !== true) {
      console.log(`[dry-run] 将要把 #${idArg} 改成：`)
      console.log(String(body))
      console.log('加 --send 才真正修改')
    } else {
      const result = await transport.edit({ chatId, messageId: Number(idArg), text: String(body) })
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
      const result = await transport.delete({ chatId, messageIds: targets })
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
      const result = await transport.forward({ fromChatId, toChatId, messageIds: [Number(idArg)] })
      const channel = channelIdOf(toChatId)
      const link = channel === null || result.messageIds.length === 0 ? '' : ` https://t.me/c/${channel}/${result.messageIds[0]}`
      console.log(`已转发 messageId=${result.messageIds.join(',')}${link}`)
    }
  } else if (command === 'media') {
    const chatId = chatIdOf(chatArg)
    if (idArg === undefined || idArg === true) fail('需要 --id <消息编号>')
    const file = await transport.download({ chatId, messageId: Number(idArg) })
    const extension = file.mime.includes('webp') ? 'webp'
      : file.mime.includes('png') ? 'png'
        : file.mime.includes('gif') ? 'gif'
          : file.mime.includes('webm') ? 'webm'
            : file.mime.includes('mp4') ? 'mp4'
              : file.mime.includes('jpeg') ? 'jpg' : 'bin'
    const out = flag('out', join(ROOT, 'state', 'media', `${idArg}.${extension}`))
    await mkdir(dirname(resolve(String(out))), { recursive: true })
    await writeFile(resolve(String(out)), file.data)
    if (json) {
      console.log(JSON.stringify({ path: resolve(String(out)), mime: file.mime, size: file.size }, null, 2))
    } else {
      console.log(`${resolve(String(out))} ${file.mime} ${file.size} bytes`)
    }
  } else {
    fail('用法：chats | read | stats | mentions | message | admins | media | send | reply | edit | delete | forward | stickers | gifs | send-sticker | send-gif（见文件头）')
  }
} finally {
  await transport.stop()
}
