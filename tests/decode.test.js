import assert from 'node:assert/strict'
import { test } from 'node:test'

import { toText } from '@deepseek-ai/cordis-plugin-im-core'

import { chatRef, contentOf, inboundMessage, messageIdOf, splitMessageId } from '../src/decode.js'

/** The bot surface decode needs: the internal media URL of one message. */
const bot = { mediaUrl: ({ chatId, messageId }) => `satori:telegram/42/media?chat=${chatId}&message=${messageId}` }

const SELF = { selfId: '42', selfUsername: 'demo_user', bot }

/** Flatten an element tree into `type`-tagged nodes for assertions. */
function flatten(node, out = []) {
  out.push(node)
  for (const child of node.children ?? []) {
    if (child && typeof child === 'object') flatten(child, out)
  }
  return out
}

const types = tree => flatten(tree).map(node => node.type)
const textOf = tree => toText(tree)

/** One platform message: a private chat, plain text, no media. */
function described(overrides = {}) {
  return {
    id: 7,
    date: 1_700_000_000_000,
    chat: { id: 900, kind: 'user', title: 'Alice' },
    sender: { id: 900, name: 'Alice', username: 'alice', isBot: false },
    text: 'hello',
    entities: [],
    media: null,
    ...overrides,
  }
}

test('a private chat is direct and its message id is namespaced by chat', () => {
  const message = inboundMessage(described(), SELF)
  assert.equal(message.id, '900:7')
  assert.equal(message.chat.id, '900')
  assert.equal(message.chat.type, 'direct')
  assert.equal(message.chat.name, 'Alice')
  assert.equal(message.sender.id, '900')
  assert.equal(message.sender.isBot, false)
  assert.equal(message.time, 1_700_000_000_000)
  assert.deepEqual(message.referrer, { chatId: 900, messageId: 7, threadId: null })
  assert.equal(textOf(message.content), 'hello')
})

test('a group stays a group even when it has a topic thread', () => {
  const message = inboundMessage(described({
    chat: { id: -100_123, kind: 'channel', title: 'Test group' },
    threadId: 55,
    replyToId: 44,
  }), SELF)
  assert.equal(message.chat.type, 'group')
  assert.deepEqual(message.thread, { id: '55' })
  assert.equal(message.quote.id, '-100123:44')
})

test('a reply inside its own topic is thread placement, not a quote', () => {
  const message = inboundMessage(described({ chat: { id: -100_1, kind: 'channel' }, threadId: 55, replyToId: 55 }), SELF)
  assert.equal(message.quote, undefined)
  assert.deepEqual(message.thread, { id: '55' })
})

test('entity runs become nested inline elements', () => {
  const text = 'bold and @mention'
  const content = contentOf(described({
    text,
    entities: [
      { type: 'bold', offset: 0, length: 4 },
      { type: 'mention', offset: 9, length: 8 },
    ],
  }), { chatId: '900', ...SELF })
  const kinds = types(content)
  assert.ok(kinds.includes('b'), `expected <b> in ${kinds.join(',')}`)
  assert.ok(kinds.includes('at'), `expected <at> in ${kinds.join(',')}`)
  assert.equal(textOf(content), text)
  const at = flatten(content).find(node => node.type === 'at')
  assert.equal(at.attrs.id, 'mention')
})

test('a text mention of the account marks the message as addressed', () => {
  const message = inboundMessage(described({
    text: 'ping @demo_user',
    entities: [{ type: 'text_mention', offset: 5, length: 6, userId: 42 }],
  }), SELF)
  assert.equal(message.mentions.self, true)
  assert.deepEqual(message.mentions.users, [{ id: '42' }])
  assert.equal(message.mentions.all, false)
})

test('a username mention of the account also marks it addressed', () => {
  const message = inboundMessage(described({
    text: '@demo_user hi',
    entities: [{ type: 'mention', offset: 0, length: 6 }],
  }), SELF)
  assert.equal(message.mentions.self, true)
})

test('media points at the bot route that serves it', () => {
  const message = inboundMessage(described({
    text: '',
    media: { kind: 'photo', mime: 'image/jpeg', size: 10 },
  }), SELF)
  const img = flatten(message.content).find(node => node.type === 'img')
  assert.equal(img.attrs.src, 'satori:telegram/42/media?chat=900&message=7')
})

test('an empty message still has content', () => {
  const message = inboundMessage(described({ text: '', entities: [] }), SELF)
  assert.ok(flatten(message.content).length > 1)
})

test('chat refs and ids round-trip', () => {
  assert.deepEqual(chatRef({ chat: { id: -5, kind: 'group', title: 'G' } }), { id: '-5', type: 'group', name: 'G' })
  assert.equal(messageIdOf('-5', 12), '-5:12')
  assert.deepEqual(splitMessageId('-5:12'), { chatId: '-5', messageId: '12' })
  assert.deepEqual(splitMessageId('12'), { chatId: null, messageId: '12' })
})
