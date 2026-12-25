import assert from 'node:assert/strict'
import { test } from 'node:test'

const { TelegramReader } = await import('../scripts/mtcute-client.mjs')

/** A minimal mtcute-like message. */
function rawMessage(id: number): Record<string, unknown> {
  return {
    id,
    date: new Date(Date.UTC(2026, 0, 2, 3, 4)),
    chat: { id: -1001234567890, type: 'supergroup', title: 'Group', username: 'grp' },
    sender: { id: 7, type: 'user', displayName: 'Ann', username: 'ann', isBot: false },
    text: `message ${id}`,
    entities: [],
    media: null,
  }
}

/** An object shaped like an mtcute RpcError for a flood wait. */
function floodWait(seconds: number): Error & { code: number, seconds: number } {
  return Object.assign(new Error(`Telegram API error 420: FLOOD_WAIT_${seconds}`), { code: 420, seconds })
}

/** A fake client whose history pages count down from `maxId`. */
function historyClient(maxId: number, failOnCall?: (params: Record<string, any>, call: number) => boolean): {
  client: Record<string, unknown>
  calls: Array<Record<string, any>>
} {
  const calls: Array<Record<string, any>> = []
  const client = {
    async getHistory(_chatId: number | string, params: Record<string, any>) {
      calls.push(params)
      if (failOnCall?.(params, calls.length) === true) throw floodWait(7)
      const limit = typeof params.limit === 'number' ? params.limit : 100
      const upper = params.offset?.id !== undefined ? params.offset.id - 1 : maxId
      const ids: number[] = []
      for (let id = upper; id >= 1 && ids.length < limit; id -= 1) ids.push(id)
      return ids.map(rawMessage)
    },
  }
  return { client, calls }
}

test('a flooded history page is retried on its own after the wait, keeping earlier pages', async () => {
  let failed = false
  const { client, calls } = historyClient(300, params => {
    if (!failed && params.offset?.id === 201) {
      failed = true
      return true
    }
    return false
  })
  const waits: number[] = []
  const reader = new TelegramReader(client as never, { authorized: true } as never, {
    pageIntervalMs: 0,
    wait: async (milliseconds: number) => { waits.push(milliseconds) },
  })
  const result = await reader.messages({ chatId: -1001234567890, limit: 250 })
  assert.equal(result.messages.length, 250)
  assert.equal(result.messages[0].id, 51)
  assert.equal(result.messages.at(-1).id, 300)
  assert.deepEqual(calls.map(params => params.offset?.id ?? null), [null, 201, 201, 101])
  assert.deepEqual(waits, [8000])
})

test('consecutive history pages wait for the configured page interval', async () => {
  const { client, calls } = historyClient(250)
  const waits: number[] = []
  const reader = new TelegramReader(client as never, { authorized: true } as never, {
    pageIntervalMs: 5000,
    wait: async (milliseconds: number) => { waits.push(milliseconds) },
  })
  const result = await reader.messages({ chatId: -1001234567890, limit: 250 })
  assert.equal(result.messages.length, 250)
  assert.equal(calls.length, 3)
  assert.equal(waits.length, 2)
  assert.ok(waits.every(milliseconds => milliseconds > 0 && milliseconds <= 5000))
})

test('a flooded search page is retried on its own', async () => {
  let failed = false
  const calls: Array<Record<string, any>> = []
  const client = {
    async searchMessages(params: Record<string, any>) {
      calls.push(params)
      if (!failed && calls.length === 2) {
        failed = true
        throw floodWait(7)
      }
      const limit = typeof params.limit === 'number' ? params.limit : 100
      const offset = typeof params.offset === 'number' ? params.offset : 0
      const upper = offset > 0 ? offset - 1 : 250
      const ids: number[] = []
      for (let id = upper; id >= 1 && ids.length < limit; id -= 1) ids.push(id)
      return ids.map(rawMessage)
    },
  }
  const waits: number[] = []
  const reader = new TelegramReader(client as never, { authorized: true } as never, {
    pageIntervalMs: 0,
    wait: async (milliseconds: number) => { waits.push(milliseconds) },
  })
  const result = await reader.search({ chatId: -1001234567890, limit: 150 })
  assert.equal(result.messages.length, 150)
  assert.equal(calls.length, 3)
  assert.deepEqual(waits, [8000])
})

test('a non-flood error is not retried', async () => {
  const calls: Array<Record<string, any>> = []
  const client = {
    async getHistory(_chatId: number | string, params: Record<string, any>) {
      calls.push(params)
      throw new Error('chat not found')
    },
  }
  const waits: number[] = []
  const reader = new TelegramReader(client as never, { authorized: true } as never, {
    pageIntervalMs: 0,
    wait: async (milliseconds: number) => { waits.push(milliseconds) },
  })
  await assert.rejects(() => reader.messages({ chatId: -1001234567890, limit: 100 }), /chat not found/)
  assert.equal(calls.length, 1)
  assert.deepEqual(waits, [])
})
