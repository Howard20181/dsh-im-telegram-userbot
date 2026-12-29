import assert from 'node:assert/strict'
import { test } from 'node:test'

const { createStore, grantKey, telegramDomain } = await import('../lib/telegram-store.js')
const { loadOfficialAdapter } = await import('../lib/adapter-runtime.js')

/** A fake context carrying the two services the embedded store uses. */
function storeFixture() {
  const records = new Map<string, { kind: string, payload: unknown }>()
  const tables = new Map<string, Map<string, unknown>>([
    ['cursors', new Map()],
    ['peers', new Map()],
    ['callbacks', new Map()],
  ])
  const warnings: unknown[][] = []
  const ctx = {
    credentials: {
      async readRecord(key: string) {
        return records.get(key)
      },
      async modifyRecord(key: string, mutate: (current: unknown) => Promise<unknown>) {
        const next = await mutate(records.get(key))
        if (next !== undefined) records.set(key, next as { kind: string, payload: unknown })
        return next
      },
      async deleteRecord(key: string) {
        records.delete(key)
      },
    },
    logger: {
      warn(...args: unknown[]) {
        warnings.push(args)
      },
    },
  }
  const domain = {
    table(name: string) {
      const table = tables.get(name)
      if (table === undefined) throw new Error(`unknown table ${name}`)
      return {
        get(key: string) {
          return table.get(key)
        },
        async put(key: string, entry: unknown) {
          table.set(key, entry)
        },
      }
    },
  }
  return { ctx, domain, records, tables, warnings }
}

test('the embedded telegram-store keeps the official grant key and domain layout', async () => {
  assert.equal(grantKey('telegram:user:12345'), 'im-telegram-store/user-12345')
  assert.equal(grantKey('telegram:67890'), 'im-telegram-store/bot-67890')
  assert.throws(() => grantKey('not-a-telegram-id'), /not a Telegram bot id/)
  assert.equal(telegramDomain.name, 'im_telegram')
  assert.equal(telegramDomain.version, 1)
  assert.equal(telegramDomain.invalidRecords, 'backup-and-skip')
  assert.deepEqual(Object.keys(telegramDomain.tables), ['cursors', 'peers', 'callbacks'])
})

test('the embedded telegram-store reads, writes and validates grants and state', async () => {
  const { ctx, domain, records, warnings } = storeFixture()
  const store = createStore(ctx as never, domain as never)
  const account = 'telegram:user:12345'
  const key = 'im-telegram-store/user-12345'
  const grant = { v: 1 as const, keys: { 2: 'AAAA' }, kv: { dc_main: 'BBBB' } }

  assert.equal(await store.readGrant(account), undefined)
  await store.writeGrant(account, grant)
  assert.deepEqual(records.get(key), { kind: 'grant', payload: grant })
  assert.deepEqual(await store.readGrant(account), grant)

  records.set(key, { kind: 'grant', payload: { v: 2 } })
  assert.equal(await store.readGrant(account), undefined)
  assert.equal(warnings.length, 1)

  await store.writeGrant(account, undefined)
  assert.equal(records.has(key), false)

  await store.writeState(account, 'cursors', { '-100123': 42 })
  assert.deepEqual(await store.readState(account, 'cursors'), { '-100123': 42 })
  assert.equal(await store.readState(account, 'callbacks'), undefined)
})

test('the runtime adapter loader returns the official adapter module', async () => {
  const adapter = await loadOfficialAdapter()
  assert.equal(typeof adapter.default, 'function')
  assert.equal(typeof adapter.MemoryTelegramStore, 'function')
  assert.equal(typeof adapter.TelegramStorage, 'function')
})
