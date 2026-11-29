import assert from 'node:assert/strict'
import { test } from 'node:test'

import { GramjsTransport, TransportError } from '../src/transport/gramjs.js'

const logger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }

/** A transport whose gramjs client is replaced by a scripted stub. */
function transportWith(client, config = {}) {
  const transport = new GramjsTransport({ account: 'test', eventBuffer: 50, ...config }, { logger })
  transport.client = client
  return transport
}

/** A user entity the stub resolves. */
const user = { className: 'User', id: 42, firstName: 'Ann', lastName: 'Lee', username: 'ann', bot: false }

/** A group entity the stub resolves. */
const group = { className: 'Channel', id: 1001, title: 'Test group' }

/** One gramjs-like message with entities and a reply. */
function message(overrides = {}) {
  return {
    id: 7,
    date: 1_700_000_000,
    peerId: { className: 'PeerChannel', channelId: 1001 },
    senderId: { className: 'PeerUser', userId: 42 },
    text: 'bold hi',
    entities: [{ className: 'MessageEntityBold', offset: 0, length: 4 }],
    replyToMsgId: 6,
    replyTo: { replyToMsgId: 6, replyToTopId: 5 },
    ...overrides,
  }
}

const client = {
  getEntity: async peer => (peer?.channelId === 1001 || peer?.userId === 42 ? (peer.channelId ? group : user) : null),
}

test('describe produces the platform message shape', async () => {
  const described = await transportWith(client).describe(message())
  assert.equal(described.id, 7)
  assert.equal(described.chat.id, -1000000001001)
  assert.equal(described.chat.kind, 'channel')
  assert.equal(described.chat.title, 'Test group')
  assert.equal(described.sender.id, 42)
  assert.equal(described.sender.name, 'Ann Lee')
  assert.equal(described.text, 'bold hi')
  assert.deepEqual(described.entities, [{ type: 'bold', offset: 0, length: 4 }])
  assert.equal(described.replyToId, 6)
  assert.equal(described.threadId, 5)
})

test('a photo message reports media metadata', async () => {
  const described = await transportWith(client).describe(message({
    text: '',
    entities: [],
    photo: { className: 'Photo' },
    file: { name: 'a.jpg', mimeType: 'image/jpeg', size: 100, width: 10, height: 20 },
  }))
  assert.deepEqual(described.media, { kind: 'photo', name: 'a.jpg', mime: 'image/jpeg', size: 100, width: 10, height: 20 })
})

test('an empty document still has media and no thread', async () => {
  const described = await transportWith(client).describe(message({ document: {}, file: {}, replyTo: undefined }))
  assert.deepEqual(described.media, { kind: 'document' })
  assert.equal(described.threadId, undefined)
})

test('upload stages bytes and send reports the platform id', async () => {
  const sent = []
  const transport = transportWith({
    getInputEntity: async () => group,
    sendMessage: async (entity, params) => { sent.push(params); return { id: 11 } },
  })
  const staged = await transport.upload(new Uint8Array([1, 2, 3]), { name: 'a.bin', mime: 'application/octet-stream' })
  assert.equal(staged.size, 3)
  const result = await transport.send({ chatId: -1000000001001, html: '<b>hi</b>', replyTo: 6, threadId: 5 })
  assert.equal(result.messageId, 11)
  assert.deepEqual(result.messageIds, [11])
  assert.equal(sent[0].parseMode, 'html')
  assert.equal(sent[0].replyTo, 6)
  assert.equal(sent[0].topMsgId, 5)
})

test('a long body is split into several platform messages', async () => {
  const sent = []
  const transport = transportWith({
    getInputEntity: async () => group,
    sendMessage: async (entity, params) => { sent.push(params); return { id: 100 + sent.length } },
  })
  const body = `${'x'.repeat(3000)}\n${'y'.repeat(3000)}`
  const result = await transport.send({ chatId: -1000000001001, text: body })
  assert.equal(sent.length, 2)
  assert.equal(result.messageIds.length, 2)
})

test('flood wait and platform refusals map onto transport codes', async () => {
  const transport = transportWith({
    getInputEntity: async () => group,
    sendMessage: async () => { throw Object.assign(new Error('slow'), { errorMessage: 'FLOOD_WAIT_7' }) },
    deleteMessages: async () => { throw Object.assign(new Error('nope'), { errorMessage: 'CHAT_ADMIN_REQUIRED' }) },
  })
  await assert.rejects(
    () => transport.send({ chatId: -1000000001001, text: 'x' }),
    error => error instanceof TransportError && error.code === 'flood_wait' && error.retryAfterMs === 7000,
  )
  await assert.rejects(
    () => transport.delete({ chatId: -1000000001001, messageIds: [1] }),
    error => error instanceof TransportError && error.code === 'forbidden',
  )
})

test('events long-poll returns what the ring holds', async () => {
  const transport = transportWith(client)
  transport.queue.publish({ type: 'message', message: { id: 1 } })
  const page = await transport.events(0, 10)
  assert.equal(page.events.length, 1)
  assert.equal(page.gap, false)
  const empty = await transport.events(page.cursor, 5)
  assert.equal(empty.events.length, 0)
  assert.equal(empty.cursor, page.cursor)
})

test('members page reports an offset cursor', async () => {
  const transport = transportWith({
    getInputEntity: async () => group,
    getParticipants: async (entity, params) => Object.assign([user], { total: 5, offset: params.offset }),
  })
  const page = await transport.members({ chatId: -1000000001001, limit: 1, offset: 0 })
  assert.deepEqual(page.members, [{ id: 42, name: 'Ann Lee', username: 'ann', isBot: false }])
  assert.equal(page.total, 5)
  assert.equal(page.next, 1)
})

test('the gramjs event envelope is unwrapped into one inbound event', async () => {
  const transport = transportWith(client)
  await transport.handleEvent({ message: message() })
  await transport.handleEvent({})
  const page = await transport.events(0, 10)
  assert.equal(page.events.length, 1)
  assert.equal(page.events[0].type, 'message')
  assert.equal(page.events[0].message.id, 7)
  assert.equal(page.events[0].message.chat.id, -1000000001001)
})
