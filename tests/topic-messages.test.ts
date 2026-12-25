import assert from 'node:assert/strict'
import { test } from 'node:test'

const { TelegramReader } = await import('../scripts/mtcute-client.mjs')

/** A minimal mtcute-like message in one forum topic. */
function topicMessage(id: number, threadId: number): Record<string, unknown> {
  return {
    id,
    date: new Date(Date.UTC(2026, 0, 2, 3, 4)),
    chat: { id: -1001234567890, type: 'supergroup', title: 'Group', username: 'grp' },
    sender: { id: 7, type: 'user', displayName: 'Ann', username: 'ann', isBot: false },
    text: `message ${id}`,
    entities: [],
    media: null,
    replyToMessage: { id: threadId, threadId },
  }
}

/** A fake client whose search index mimics Telegram's newest-first topic history. */
function topicClient(maxId: number, topicId: number): {
  client: Record<string, unknown>
  calls: Array<Record<string, unknown>>
} {
  const calls: Array<Record<string, unknown>> = []
  const client = {
    async searchMessages(params: Record<string, unknown>) {
      calls.push(params)
      const offset = typeof params.offset === 'number' ? params.offset : 0
      const limit = typeof params.limit === 'number' ? params.limit : 100
      if (typeof params.fromUser === 'string') {
        return [6, 5].slice(0, limit).map(id => topicMessage(id, topicId))
      }
      const upper = offset > 0 ? offset - 1 : maxId
      const ids: number[] = []
      for (let id = upper; id >= 1 && ids.length < limit; id -= 1) {
        if (id <= maxId) ids.push(id)
      }
      return ids.map(id => topicMessage(id, topicId))
    },
  }
  return { client, calls }
}

test('messages with threadId reads a topic backward through the search index', async () => {
  const { client, calls } = topicClient(130, 1234)
  const reader = new TelegramReader(client as never, { authorized: true } as never, { pageIntervalMs: 0 })
  const result = await reader.messages({ chatId: -1001234567890, threadId: 1234, limit: 130 })
  assert.equal(result.messages.length, 130)
  assert.deepEqual(result.messages.map((message: { id: number }) => message.id), Array.from({ length: 130 }, (_, index) => index + 1))
  assert.ok(result.messages.every((message: { threadId?: number }) => message.threadId === 1234))
  assert.equal(result.hasMore, true)
  assert.equal(calls.length, 2)
  assert.equal(calls[0]?.threadId, 1234)
  assert.equal(calls[0]?.query, '')
  assert.equal(calls[0]?.offset, 0)
  assert.equal(calls[1]?.threadId, 1234)
  assert.equal(calls[1]?.offset, 31)
})

test('messages with threadId and afterId returns the earliest newer messages in ascending order', async () => {
  const { client, calls } = topicClient(130, 1234)
  const reader = new TelegramReader(client as never, { authorized: true } as never)
  const result = await reader.messages({ chatId: -1001234567890, threadId: 1234, afterId: 125, limit: 3 })
  assert.deepEqual(result.messages.map((message: { id: number }) => message.id), [126, 127, 128])
  assert.equal(result.hasMore, true)
  assert.equal(calls[0]?.threadId, 1234)
})

test('topic reads can be limited to the account itself or search a phrase', async () => {
  const { client, calls } = topicClient(20, 1234)
  const reader = new TelegramReader(client as never, { authorized: true } as never)
  const own = await reader.messages({ chatId: -1001234567890, threadId: 1234, fromSelf: true, limit: 2 })
  assert.deepEqual(own.messages.map((message: { id: number }) => message.id), [5, 6])
  assert.equal(calls[0]?.fromUser, 'me')
  assert.equal(calls[0]?.threadId, 1234)
  const found = await reader.search({ chatId: -1001234567890, threadId: 1234, text: 'hello', limit: 2 })
  assert.equal(found.messages.length, 2)
  assert.equal(calls.at(-1)?.threadId, 1234)
  assert.equal(calls.at(-1)?.query, 'hello')
})
