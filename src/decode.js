/**
 * Translate the transport's platform-faithful JSON into the Satori `InboundMessage` the IM core
 * and `@deepseek-ai/dsh-im` consume.
 *
 * Two decisions shape this module:
 *
 * - **Message ids are namespaced** (`<chatId>:<messageId>`). Telegram message ids are unique
 *   only within one chat, while `ImMessageKey` is `bot.id|message.id` and therefore global.
 *   The same spelling is used for `SentPart.id`, so an `im_reply` quote resolves back to the
 *   platform message it answers.
 * - **A reply is the `quote` field, never a `<quote>` element.** The core lifts an outbound
 *   `<quote>` into `TransformResult.quote`, but an inbound one would be flattened away by
 *   `toText` and the model would never see that the message answers another.
 *
 * @module dsh-im-telegram-userbot/decode
 */

import { h, normalize } from '@deepseek-ai/cordis-plugin-im-core'

/**
 * Telegram entity type → element tag, outermost first: the order fixes the nesting of a run
 * covered by several overlapping entities.
 */
const INLINE_STYLES = [
  ['spoiler', 'spoiler'],
  ['underline', 'u'],
  ['strike', 's'],
  ['italic', 'i'],
  ['bold', 'b'],
]

/** @param {number} value @param {number} max */
const clamp = (value, max) => Math.max(0, Math.min(value, max))

/** The platform chat id as the string the core stores and hands back as `Target.chat.id`. */
export function chatIdOf(described) {
  return String(described.chat.id)
}

/** The namespaced platform message id (see the module documentation). */
export function messageIdOf(chatId, messageId) {
  return `${chatId}:${messageId}`
}

/** Split a namespaced message id back into its chat and platform parts. */
export function splitMessageId(id) {
  const at = String(id).lastIndexOf(':')
  if (at <= 0) return { chatId: null, messageId: String(id) }
  return { chatId: String(id).slice(0, at), messageId: String(id).slice(at + 1) }
}

/**
 * Build the element tree of one message body: text runs wrapped by their entities, then one
 * block per media element.
 *
 * @param {object} described - described platform message.
 * @param {object} env - `{ chatId, selfId, bot }`.
 * @returns {import('@deepseek-ai/cordis-plugin-im-core').Element<'message'>}
 */
export function contentOf(described, env) {
  const text = described.text ?? ''
  const entities = Array.isArray(described.entities) ? described.entities : []
  const children = []
  if (text !== '') children.push(h('p', ...inlineNodes(text, entities)))
  const media = mediaElement(described, env)
  if (media !== null) children.push(h('p', media))
  if (children.length === 0) {
    // A message with neither text nor media still needs content: the core refuses an empty tree.
    children.push(h('p', h('raw', { platform: 'telegram', type: 'unsupported' }, ' ')))
  }
  return normalize(h('message', ...children))
}

/** Text runs at every entity boundary, each decorated with the entities covering it whole. */
function inlineNodes(text, entities) {
  const spans = entities
    .filter(entity => typeof entity.offset === 'number' && typeof entity.length === 'number')
    .map(entity => ({
      ...entity,
      start: clamp(entity.offset, text.length),
      end: clamp(entity.offset + entity.length, text.length),
    }))
    .filter(entity => entity.end > entity.start)
  const bounds = new Set([0, text.length])
  for (const span of spans) {
    bounds.add(span.start)
    bounds.add(span.end)
  }
  const points = [...bounds].sort((left, right) => left - right)
  const nodes = []
  for (let index = 0; index < points.length - 1; index++) {
    const start = points[index]
    const end = points[index + 1]
    const segment = text.slice(start, end)
    if (segment === '') continue
    const active = spans.filter(span => span.start <= start && span.end >= end)
    nodes.push(decorate(segment, active))
  }
  return nodes
}

/** One text run: the first structural entity builds the element, the inline ones wrap it. */
function decorate(segment, active) {
  const byType = type => active.find(entity => entity.type === type)
  const link = byType('text_link')
  const mention = byType('text_mention')
  const username = byType('mention')
  const url = byType('url')
  const email = byType('email')
  const code = byType('code')
  const pre = byType('pre')

  if (pre !== undefined) return h('pre', segment)
  if (code !== undefined) return h('code', segment)
  if (link !== undefined) return h('a', { href: link.url }, segment)
  if (url !== undefined) return h('a', { href: segment }, segment)
  if (email !== undefined) return h('a', { href: `mailto:${segment}` }, segment)
  if (mention !== undefined) {
    return h('at', { type: 'user', id: String(mention.userId), name: segment.replace(/^@/, '') })
  }
  if (username !== undefined) {
    const handle = segment.replace(/^@/, '')
    return h('at', { type: 'user', id: handle, name: handle })
  }

  let node = h('text', { content: segment })
  for (const [entity, tag] of INLINE_STYLES) {
    if (byType(entity) !== undefined) node = h(tag, node)
  }
  return node
}

/** The media element of one message, or null. `src` is a `satori:` URL served by this bot. */
function mediaElement(described, env) {
  const media = described.media
  if (media === undefined || media === null) return null
  const src = env.bot.mediaUrl({ chatId: env.chatId, messageId: described.id })
  const name = media.name
  switch (media.kind) {
    case 'photo':
    case 'sticker':
      return h('img', { src, ...(name === undefined ? {} : { alt: name }) })
    case 'video':
    case 'video_note':
    case 'animation':
      return h('video', { src, ...(name === undefined ? {} : { name }) })
    case 'voice':
    case 'audio':
      return h('audio', { src, ...(name === undefined ? {} : { name }) })
    default:
      return h('file', { src, ...(name === undefined ? {} : { name }) })
  }
}

/**
 * Everything the core stores about one inbound message.
 *
 * @param {object} described - described platform message.
 * @param {{ selfId: string, selfUsername: string, bot: object }} env
 * @returns {import('@deepseek-ai/cordis-plugin-im-core').InboundMessage}
 */
export function inboundMessage(described, env) {
  const chatId = chatIdOf(described)
  const threadId = typeof described.threadId === 'number' ? described.threadId : null
  const replyToId = typeof described.replyToId === 'number' ? described.replyToId : null
  const quoteId = replyToId !== null && replyToId !== threadId ? messageIdOf(chatId, replyToId) : null
  const sender = described.sender ?? { id: 0, name: '' }
  return {
    id: messageIdOf(chatId, described.id),
    chat: chatRef(described),
    ...(threadId === null ? {} : { thread: { id: String(threadId) } }),
    sender: {
      id: String(sender.id),
      ...(sender.name ? { name: String(sender.name) } : {}),
      isBot: Boolean(sender.isBot),
    },
    content: contentOf(described, { chatId, ...env }),
    ...(quoteId === null ? {} : { quote: { id: quoteId } }),
    mentions: mentionsOf(described, env),
    time: typeof described.date === 'number' ? described.date : Date.now(),
    referrer: { chatId: described.chat.id, messageId: described.id, threadId },
  }
}

/** The `ChatRef` of a message: a private chat is `direct`, everything else is a `group`. */
export function chatRef(described) {
  const chat = described.chat ?? { id: 0, kind: 'group', title: '' }
  return {
    id: String(chat.id),
    // A forum topic stays a `group` chat and is placed by `thread`: `topic` does not count as addressed.
    type: chat.kind === 'user' ? 'direct' : 'group',
    ...(chat.title ? { name: String(chat.title) } : {}),
  }
}

/** Who a message mentions. Telegram has no `@all`; `self` drives the `addressed` rule. */
function mentionsOf(described, env) {
  let self = false
  const users = []
  const seen = new Set()
  for (const entity of described.entities ?? []) {
    let id
    let name
    if (entity.type === 'text_mention' && entity.userId !== undefined) {
      id = String(entity.userId)
      if (id === env.selfId) self = true
    } else if (entity.type === 'mention') {
      const handle = String(described.text ?? '').slice(entity.offset, entity.offset + entity.length).replace(/^@/, '')
      if (handle === '') continue
      id = handle
      name = `@${handle}`
      if (env.selfUsername && handle.toLowerCase() === env.selfUsername.toLowerCase()) self = true
    } else {
      continue
    }
    if (seen.has(id)) continue
    seen.add(id)
    users.push({ id, ...(name === undefined ? {} : { name }) })
  }
  return { self, all: false, users }
}
