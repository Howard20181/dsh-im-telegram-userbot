import assert from 'node:assert/strict'
import { test } from 'node:test'

import { Context, Service } from '@deepseek-ai/cordis'

import { registerAccount } from '../src/account.js'

/** Stand-in for the UI bundle's registry; it records the accounts plugins register. */
class FakeAccounts extends Service {
  registrations = []

  constructor(ctx) {
    super(ctx, 'connectorAccounts')
  }

  register(registration) {
    this.registrations.push(registration)
    return () => {
      this.registrations = this.registrations.filter(candidate => candidate !== registration)
    }
  }
}

/** A bot whose transport answers status and login requests from a script. */
function fakeBot(ctx, transport) {
  return {
    ctx,
    transport,
    adopted: [],
    _adopt(status) { this.adopted.push(status) },
  }
}

/** Wait until `check` holds (the source publishes on its own schedule). */
async function until(check, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (check()) return
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error('condition never held')
}

test('the account is registered even when the registry mounts after the adapter', async () => {
  const ctx = new Context()
  const bot = fakeBot(ctx, { status: async () => ({ me: null, error: '', authorized: false }) })
  registerAccount(bot)
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(ctx.get('connectorAccounts'), undefined, 'the registry must not exist yet')

  await ctx.plugin(FakeAccounts)
  const accounts = ctx.get('connectorAccounts')
  await until(() => accounts.registrations.length === 1)

  const registration = accounts.registrations[0]
  assert.equal(registration.key, 'telegram-userbot')
  assert.equal(registration.packageName, 'dsh-im-telegram-userbot')
  assert.deepEqual(registration.operations.map(operation => operation.kind), ['check', 'connect'])
  assert.equal(registration.copy.title.zh, 'Telegram 用户会话')
  assert.deepEqual(registration.source.snapshot().account, { me: null, operation: null, result: null, error: '' })
})

test('a check reads the daemon and publishes the connected account', async () => {
  const ctx = new Context()
  const bot = fakeBot(ctx, { status: async () => ({ me: { id: 42, name: 'DemoUser' }, error: '', authorized: true }) })
  registerAccount(bot)
  await ctx.plugin(FakeAccounts)
  const source = ctx.get('connectorAccounts').registrations[0].source
  source.start('check')
  await until(() => source.snapshot().result?.outcome === 'succeeded')
  assert.equal(source.snapshot().account.me.id, 42)
  assert.equal(bot.adopted.length, 1)
})

test('a connect offers the local authorization page and settles when the daemon says authorized', async () => {
  const ctx = new Context()
  let logins = 0
  const bot = fakeBot(ctx, {
    loginUrl: () => 'http://127.0.0.1:5000/login?token=abc',
    loginState: async () => {
      logins += 1
      return logins === 1
        ? { state: 'code_sent', error: '' }
        : { state: 'authorized', error: '', me: { id: 42, name: 'DemoUser' } }
    },
    status: async () => ({ me: { id: 42, name: 'DemoUser' }, error: '', authorized: true }),
    cancelLogin: async () => ({ state: 'idle' }),
  })
  registerAccount(bot)
  await ctx.plugin(FakeAccounts)
  const source = ctx.get('connectorAccounts').registrations[0].source
  const id = source.start('connect')
  const operation = source.snapshot().operation
  assert.equal(operation.authorizationUrl, 'http://127.0.0.1:5000/login?token=abc')
  assert.equal(operation.cancellable, true)
  assert.equal(id, operation.id)
  await until(() => source.snapshot().result?.outcome === 'succeeded', 8000)
  assert.equal(source.snapshot().account.me.id, 42)
})

test('a cancel settles the operation as cancelled and tells the daemon', async () => {
  const ctx = new Context()
  const calls = []
  const bot = fakeBot(ctx, {
    loginUrl: () => 'http://127.0.0.1:5000/login?token=abc',
    loginState: async () => ({ state: 'code_sent', error: '' }),
    status: async () => ({ me: null, error: '', authorized: false }),
    cancelLogin: async () => { calls.push(['cancel']); return { state: 'idle' } },
  })
  registerAccount(bot)
  await ctx.plugin(FakeAccounts)
  const source = ctx.get('connectorAccounts').registrations[0].source
  const id = source.start('connect')
  await source.cancel(id)
  assert.equal(source.snapshot().result?.outcome, 'cancelled')
  assert.ok(calls.some(([name]) => name === 'cancel'))
})

test('a transport without a sign-in page fails the connect with the script to run', async () => {
  const ctx = new Context()
  const bot = fakeBot(ctx, {
    loginUrl: () => null,
    loginState: async () => ({ state: 'idle', error: '' }),
    status: async () => ({ me: null, error: '未找到会话文件', authorized: false }),
    cancelLogin: async () => ({ state: 'idle' }),
  })
  registerAccount(bot)
  await ctx.plugin(FakeAccounts)
  const source = ctx.get('connectorAccounts').registrations[0].source
  source.start('connect')
  await until(() => source.snapshot().result?.outcome === 'failed')
  assert.match(source.snapshot().account.error, /scripts\/login\.mjs/)
})
