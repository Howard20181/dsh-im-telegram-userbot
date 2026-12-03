import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { Api, TelegramClient } from 'teleproto'

import { TeleprotoTransport, TransportError, type TransportConfig } from '../lib/transport/teleproto.js'

const logger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }

/** The teleproto client members a test scripts; the transport calls only what its method needs. */
type ClientStub = Record<string, unknown>

/** The parameters one scripted teleproto call receives, with the fields the assertions read. */
interface StubParams {
  /** `sendMessage` / `editMessage` body. */
  parseMode?: string
  replyTo?: number
  topMsgId?: number
  text?: string
  message?: number
  /** `getMessages` paging. */
  limit?: number
  maxId?: number
}

/** A request body one scripted `invoke` receives, with the fields the assertions read. */
interface StubRequest {
  className?: string
  id?: number
  unpin?: boolean
  bannedRights?: {
    sendMessages?: boolean
    viewMessages?: boolean
    untilDate?: number
  }
}

/**
 * The options the stub transport is built with: nothing connects, so no session is resolved and
 * the event ring is small enough to poll.
 *
 * @param config - the options one test overrides.
 * @returns the configuration.
 */
function testConfig(config: Partial<TransportConfig> = {}): TransportConfig {
  return { eventBuffer: 50, ...config }
}

/**
 * Bridge a scripted client onto the teleproto client the transport holds: `TelegramClient` carries
 * the protocol's connection and request plumbing, while a test drives a few methods of it.
 *
 * @param client - the scripted members.
 * @returns the client the transport calls.
 */
function asClient(client: object): TelegramClient {
  return client as TelegramClient
}

/**
 * Bridge a message fixture onto `Api.Message`: teleproto' class carries the whole construction
 * surface, while `describe` reads a handful of fields off the message it receives.
 *
 * @param value - the fixture.
 * @returns the message the transport receives.
 */
function asMessage(value: object): Api.Message {
  return value as Api.Message
}

/** A transport whose teleproto client is replaced by a scripted stub. */
function transportWith(client: ClientStub, config: Partial<TransportConfig> = {}) {
  const transport = new TeleprotoTransport(testConfig(config), { logger })
  // Every outbound call resolves the peer first; a stub only scripts what its test exercises.
  transport.client = asClient({ getInputEntity: async () => group, ...client })
  return transport
}

/** A user entity the stub resolves. */
const user = { className: 'User', id: 42, firstName: 'Ann', lastName: 'Lee', username: 'ann', bot: false }

/** A group entity the stub resolves. */
const group = { className: 'Channel', id: 1001, title: 'Test group' }

/** One teleproto-like message with entities and a reply. */
function message(overrides: object = {}): Api.Message {
  return asMessage({
    id: 7,
    date: 1_700_000_000,
    peerId: { className: 'PeerChannel', channelId: 1001 },
    fromId: { className: 'PeerUser', userId: 42 },
    senderId: { className: 'PeerUser', userId: 42 },
    message: 'bold hi',
    text: 'bold hi',
    entities: [{ className: 'MessageEntityBold', offset: 0, length: 4 }],
    replyToMsgId: 6,
    replyTo: { replyToMsgId: 6, replyToTopId: 5 },
    ...overrides,
  })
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
  const sent: StubParams[] = []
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
  const sent: StubParams[] = []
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
  transport.queue.publish({ type: 'message', message: { id: 1, chat: { id: -1000000001001, kind: 'channel' } } })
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

test('the teleproto event envelope is unwrapped into one inbound event', async () => {
  const transport = transportWith(client)
  await transport.handleEvent({ message: message() })
  await transport.handleEvent({})
  const page = await transport.events(0, 10)
  assert.equal(page.events.length, 1)
  assert.equal(page.events[0].type, 'message')
  assert.equal(page.events[0].message.id, 7)
  assert.equal(page.events[0].message.chat.id, -1000000001001)
})

test('a public chat carries the username a t.me link needs', async () => {
  const transport = transportWith({
    getEntity: async () => ({ className: 'Channel', id: 1001, title: 'Public', username: 'public_chat' }),
  })
  const described = await transport.describe(message())
  assert.equal(described.chat.username, 'public_chat')
})

test('a big integer media size is reported as a number', async () => {
  const transport = transportWith(client)
  const described = await transport.describe(message({
    text: '',
    entities: [],
    document: {},
    file: { name: 'sticker.webp', mimeType: 'image/webp', size: { toJSNumber: () => 27336 } },
  }))
  assert.equal(described.media.size, 27336)
})

test('history longer than one platform page is collected in order', async () => {
  const requests: StubParams[] = []
  const transport = transportWith({
    getEntity: async () => group,
    getMessages: async (entity, params) => {
      requests.push(params)
      // The platform answers at most `limit` rows, all strictly below `maxId`.
      const start = params.maxId === undefined ? 250 : params.maxId - 1
      return Array.from({ length: Math.min(params.limit, start) }, (_, index) => message({ id: start - index, entities: [] }))
    },
  })
  const page = await transport.messages({ chatId: -1000000001001, limit: 250 })
  assert.equal(page.messages.length, 250)
  assert.deepEqual(requests.map(request => request.limit), [100, 100, 50])
  assert.equal(page.messages[0].id, 1)
  assert.equal(page.messages.at(-1).id, 250)
})

test('a backward page starts below the cursor it was given', async () => {
  const requests = []
  const transport = transportWith({
    getEntity: async () => group,
    getMessages: async (entity, params) => {
      requests.push(params)
      return [message({ id: params.maxId - 1, entities: [] })]
    },
  })
  await transport.messages({ chatId: -1000000001001, limit: 1, beforeId: 500 })
  assert.equal(requests[0].maxId, 500)
})

test('dialogs report unread counters and can be filtered to unread', async () => {
  const transport = transportWith({
    getDialogs: async () => [
      { id: -1000000001001, title: 'Busy', entity: { className: 'Channel', username: 'busy' }, unreadCount: 42, unreadMentionsCount: 3, message: { id: 900 } },
      { id: -1000000001002, title: 'Quiet', entity: { className: 'Channel' }, unreadCount: 0 },
    ],
  })
  const all = await transport.dialogs({ limit: 10 })
  assert.equal(all.chats.length, 2)
  assert.deepEqual(all.chats[0], {
    id: -1000000001001,
    title: 'Busy',
    kind: 'channel',
    username: 'busy',
    unread: 42,
    unreadMentions: 3,
    lastMessageId: 900,
  })
  const unread = await transport.dialogs({ unreadOnly: true })
  assert.deepEqual(unread.chats.map(chat => chat.title), ['Busy'])
})

test('download returns media bytes with a name and mime', async () => {
  const bytes = Buffer.from('sticker-bytes')
  const transport = transportWith({
    getEntity: async () => group,
    getMessages: async () => [message({ media: {}, file: { name: 'sticker.webp', mimeType: 'image/webp' } })],
    downloadMedia: async () => bytes,
  })
  const file = await transport.download({ chatId: -1000000001001, messageId: 7 })
  assert.equal(file.mime, 'image/webp')
  assert.equal(file.name, 'sticker.webp')
  assert.equal(file.size, bytes.length)
})

test('download refuses a message without media', async () => {
  const transport = transportWith({
    getEntity: async () => group,
    getMessages: async () => [message({ file: undefined, media: undefined })],
  })
  await assert.rejects(
    () => transport.download({ chatId: -1000000001001, messageId: 7 }),
    error => error instanceof TransportError && error.code === 'not_found',
  )
})

test('a hidden poster is marked anonymous and keeps the rank it signed with', async () => {
  const transport = transportWith(client)
  const described = await transport.describe(message({ fromId: null, senderId: undefined, postAuthor: '示例头衔' }))
  assert.equal(described.sender.anonymous, true)
  assert.equal(described.sender.rank, '示例头衔')
})

test('an ordinary poster is not anonymous', async () => {
  const transport = transportWith(client)
  const described = await transport.describe(message())
  assert.equal(described.sender.anonymous, undefined)
  assert.equal(described.sender.rank, undefined)
})

test('the raw text wins over a rendered text that some responses leave empty', async () => {
  const transport = transportWith(client)
  const described = await transport.describe(message({ message: '@me hello', text: '' }))
  assert.equal(described.text, '@me hello')
})

test('admins carry the rank that identifies a hidden poster', async () => {
  const transport = transportWith({
    getEntity: async () => group,
    invoke: async () => ({
      participants: [
        { className: 'ChannelParticipantCreator', userId: 42, rank: '示例头衔' },
        { className: 'ChannelParticipantAdmin', userId: 43, rank: '' },
      ],
      users: [
        { id: 42, firstName: 'Alex', lastName: 'Wang', username: 'bob' },
        { id: 43, firstName: 'Bob' },
      ],
    }),
  })
  const { admins } = await transport.admins({ chatId: -1000000001001 })
  assert.deepEqual(admins[0], {
    id: 42,
    name: 'Alex Wang',
    username: 'bob',
    rank: '示例头衔',
    anonymous: false,
    creator: true,
  })
  assert.equal(admins[1].rank, '')
  assert.equal(admins[1].creator, false)
})

test('edit rewrites the message in place', async () => {
  const calls: StubParams[] = []
  const transport = transportWith({
    getEntity: async () => group,
    editMessage: async (entity, params) => { calls.push(params); return { id: params.message } },
  })
  const result = await transport.edit({ chatId: -1000000001001, messageId: 7, text: 'fixed' })
  assert.equal(result.messageId, 7)
  assert.equal(calls[0].text, 'fixed')
})

test('forward reports the ids the copies got', async () => {
  const transport = transportWith({
    getEntity: async () => group,
    forwardMessages: async () => [{ id: 101 }, { id: 102 }],
  })
  const result = await transport.forward({ fromChatId: -1000000001001, toChatId: -1000000001002, messageIds: [7, 8] })
  assert.deepEqual(result.messageIds, [101, 102])
})

test('delete revokes for everyone and reports the count', async () => {
  const calls: Array<{ ids: number[], options: { revoke?: boolean } }> = []
  const transport = transportWith({
    getEntity: async () => group,
    deleteMessages: async (entity, ids, options) => { calls.push({ ids, options }); return [] },
  })
  const result = await transport.delete({ chatId: -1000000001001, messageIds: [7, 8] })
  assert.equal(result.deleted, 2)
  assert.deepEqual(calls[0].ids, [7, 8])
  assert.equal(calls[0].options.revoke, true)
})

test('a sticker pack lists its stickers with the emoji it advertises', async () => {
  const transport = transportWith({
    invoke: async () => ({
      set: { title: 'Pack' },
      documents: [
        { id: 1, mimeType: 'image/webp', size: 100, attributes: [{ className: 'DocumentAttributeSticker', alt: '💤' }] },
        { id: 2, mimeType: 'image/webp', size: 200, attributes: [{ className: 'DocumentAttributeSticker', alt: '🐟' }] },
      ],
    }),
  })
  const pack = await transport.stickers('Ann')
  assert.equal(pack.title, 'Pack')
  assert.deepEqual(pack.stickers, [
    { index: 0, mime: 'image/webp', size: 100, emoji: '💤' },
    { index: 1, mime: 'image/webp', size: 200, emoji: '🐟' },
  ])
})

test('sending a sticker posts the document it selected', async () => {
  const sent: StubRequest[] = []
  const transport = transportWith({
    getEntity: async () => group,
    invoke: async request => {
      if (request.className === 'messages.GetStickerSet') {
        return { documents: [{ id: 11, accessHash: 22, fileReference: Buffer.alloc(0), attributes: [] }] }
      }
      sent.push(request)
      return { id: 909 }
    },
  })
  const result = await transport.sendSticker({ chatId: -1000000001001, shortName: 'Ann', index: 0 })
  assert.equal(result.messageId, 909)
  assert.equal(sent[0].className, 'messages.SendMedia')
})

test('sending a sticker index that the pack lacks fails loudly', async () => {
  const transport = transportWith({
    getEntity: async () => group,
    invoke: async () => ({ documents: [] }),
  })
  await assert.rejects(
    () => transport.sendSticker({ chatId: -1000000001001, shortName: 'Ann', index: 5 }),
    error => error instanceof TransportError && error.code === 'not_found',
  )
})

test('sticker bytes can be fetched before sending, with the emoji as a hint', async () => {
  const bytes = Buffer.from('webp-bytes')
  const transport = transportWith({
    invoke: async () => ({ documents: [{ id: 1, mimeType: 'image/webp', attributes: [{ className: 'DocumentAttributeSticker', alt: '💤' }] }] }),
    downloadMedia: async () => bytes,
  })
  const file = await transport.stickerFile({ shortName: 'Ann', index: 0 })
  assert.equal(file.mime, 'image/webp')
  assert.equal(file.emoji, '💤')
  assert.equal(file.data.length, bytes.length)
})

test('rights report the granted bits, not a single admin flag', async () => {
  const transport = transportWith({
    getEntity: async () => group,
    invoke: async () => ({
      participant: {
        className: 'ChannelParticipantAdmin',
        rank: '看门狗',
        adminRights: { deleteMessages: true, banUsers: false, pinMessages: false },
      },
    }),
  })
  const rights = await transport.rights(-1000000001001)
  assert.equal(rights.role, 'ChannelParticipantAdmin')
  assert.equal(rights.rank, '看门狗')
  assert.equal(rights.creator, false)
  assert.deepEqual(rights.rights, { deleteMessages: true })
})

test('a creator holds every right by role', async () => {
  const transport = transportWith({
    getEntity: async () => group,
    invoke: async () => ({ participant: { className: 'ChannelParticipantCreator', rank: '示例头衔' } }),
  })
  const rights = await transport.rights(-1000000001001)
  assert.equal(rights.creator, true)
  assert.deepEqual(rights.rights, {})
})

test('restrict resolves a bare member id through the member list', async () => {
  const applied: StubRequest[] = []
  const transport = transportWith({
    getEntity: async () => group,
    getInputEntity: async value => {
      if (typeof value === 'number') throw new Error('unknown peer')
      return { className: 'InputPeerUser', userId: 42 }
    },
    getParticipants: async () => [{ id: 42, username: 'ann' }],
    invoke: async request => { applied.push(request); return {} },
  })
  await transport.restrict({ chatId: -1000000001001, userId: 42, mode: 'mute', until: 60 })
  assert.equal(applied[0].className, 'channels.EditBanned')
  assert.equal(applied[0].bannedRights.sendMessages, true)
  assert.equal(applied[0].bannedRights.viewMessages, undefined)
  assert.ok(applied[0].bannedRights.untilDate > 0)
})

test('a kick also denies seeing the chat, and release clears everything', async () => {
  const applied: StubRequest[] = []
  const transport = transportWith({
    getEntity: async () => group,
    getInputEntity: async () => ({ className: 'InputPeerUser', userId: 42 }),
    invoke: async request => { applied.push(request); return {} },
  })
  await transport.restrict({ chatId: -1000000001001, userId: 42, mode: 'kick' })
  assert.equal(applied[0].bannedRights.viewMessages, true)
  await transport.restrict({ chatId: -1000000001001, userId: 42, mode: 'release' })
  assert.equal(applied[1].bannedRights.sendMessages, undefined)
})

test('restrict refuses a user the chat does not contain', async () => {
  const transport = transportWith({
    getEntity: async () => group,
    getInputEntity: async () => { throw new Error('unknown peer') },
    getParticipants: async () => [{ id: 7, username: 'other' }],
  })
  await assert.rejects(
    () => transport.restrict({ chatId: -1000000001001, userId: 42 }),
    error => error instanceof TransportError && error.code === 'not_found',
  )
})

test('pin and unpin go through UpdatePinnedMessage', async () => {
  const applied: StubRequest[] = []
  const transport = transportWith({
    getEntity: async () => group,
    invoke: async request => { applied.push(request); return {} },
  })
  await transport.pin({ chatId: -1000000001001, messageId: 9 })
  assert.equal(applied[0].className, 'messages.UpdatePinnedMessage')
  assert.equal(applied[0].id, 9)
  await transport.pin({ chatId: -1000000001001, messageId: 9, unpin: true })
  assert.equal(applied[1].unpin, true)
})

test('marking read stops at the given message and needs one', async () => {
  const reads: Array<{ entity: unknown; message: unknown; params: { maxId?: number } }> = []
  const transport = transportWith({
    markAsRead: async (entity, message, params) => {
      reads.push({ entity, message, params })
      return true
    },
  })
  const result = await transport.markRead({ chatId: -1000000001001, maxId: 42 })
  assert.equal(result.upTo, 42)
  assert.equal(reads.length, 1)
  // `markAsRead` treats an absent maxId as "everything"; the transport never sends that.
  assert.equal(reads[0].params.maxId, 42)
  assert.equal(reads[0].message, undefined)

  for (const maxId of [0, -1, Number.NaN]) {
    await assert.rejects(() => transport.markRead({ chatId: -1000000001001, maxId }), /正整数消息 ID/)
  }
  assert.equal(reads.length, 1)
})
