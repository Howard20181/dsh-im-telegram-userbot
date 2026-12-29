import assert from 'node:assert/strict'
import { test } from 'node:test'

import { Context, Service } from '@deepseek-ai/cordis'

const { loadOfficialAdapter, loadOfficialStore } = await import('../lib/runtime-official.js')

/** The official credential service subset used by the mounted store. */
class FakeCredentials extends Service {
  records = new Map<string, unknown>()

  constructor(ctx: Context) {
    super(ctx, 'credentials')
  }

  async readRecord(key: string) {
    return this.records.get(key)
  }

  async modifyRecord(key: string, mutate: (current: unknown) => Promise<unknown>) {
    const next = await mutate(this.records.get(key))
    if (next !== undefined) this.records.set(key, next)
    return next
  }

  async deleteRecord(key: string) {
    this.records.delete(key)
  }
}

/** The official storage-domain service subset used by the mounted store. */
class FakeStorageDomain extends Service {
  opened: unknown[] = []

  constructor(ctx: Context) {
    super(ctx, 'storageDomain')
  }

  async open(spec: unknown) {
    this.opened.push(spec)
    const tables = new Map<string, Map<string, unknown>>()
    return {
      table(name: string) {
        let table = tables.get(name)
        if (table === undefined) {
          table = new Map()
          tables.set(name, table)
        }
        return {
          get(key: string) {
            return table.get(key)
          },
          async put(key: string, value: unknown) {
            table.set(key, value)
          },
        }
      },
      async close() {},
    }
  }
}

test('the official store module is loaded and mounted as the telegram-store service', async () => {
  const official = await loadOfficialStore()
  assert.equal(official.name, 'im-telegram-store')
  assert.equal(typeof official.apply, 'function')

  const ctx = new Context()
  await ctx.plugin(FakeCredentials)
  await ctx.plugin(FakeStorageDomain)
  const parent = {
    name: 'test-parent',
    inject: ['credentials', 'storageDomain'],
    async apply(scope: Context) {
      scope.plugin({
        name: official.name,
        inject: official.inject,
        Config: official.Config,
        apply: official.apply,
      }, {})
    },
  }
  await ctx.plugin(parent)
  let injected: unknown
  ctx.inject(['telegram-store'], (scope: Context) => {
    injected = scope.get('telegram-store')
  })
  for (let attempt = 0; attempt < 100 && injected === undefined; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  const store = ctx.get('telegram-store') as {
    readGrant(account: string): Promise<unknown>
    writeGrant(account: string, grant: unknown): Promise<void>
  } | undefined
  assert.ok(store !== undefined)
  assert.equal(injected, store)
  const grant = { v: 1, keys: {}, kv: {} }
  await store.writeGrant('telegram:user:1', grant)
  assert.deepEqual(await store.readGrant('telegram:user:1'), grant)
  await ctx.fiber.dispose()
})

test('the official adapter module is loaded with its client helpers', async () => {
  const adapter = await loadOfficialAdapter()
  assert.equal(typeof adapter.default, 'function')
  assert.equal(typeof adapter.MemoryTelegramStore, 'function')
  assert.equal(typeof adapter.TelegramStorage, 'function')
})
