import assert from 'node:assert/strict'
import { test } from 'node:test'

import { registerAccount } from '../src/account.js'

/** A registry that records what a plugin registers and hands back a disposer. */
function fakeRegistry() {
  const registered = []
  return {
    registered,
    register(registration) {
      registered.push(registration)
      return () => { registered.length = 0 }
    },
  }
}

/** A bot whose daemon answers health and login requests from a script. */
function fakeBot(registry, daemon) {
  return {
    ctx: {
      get: name => (name === 'connectorAccounts' ? registry : undefined),
      effect: run => run(),
      logger: { debug: () => {}, warn: () => {}, error: () => {} },
    },
    daemon,
    adopted: [],
    _adopt(status) { this.adopted.push(status) },
  }
}

/** Wait until `check` holds (the source publishes on its own schedule). */
async function until(check, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (check()) return
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error('condition never held')
}

test('registration carries the page identity, actions and copy', () => {
  const registry = fakeRegistry()
  const bot = fakeBot(registry, { request: async () => ({ status: { me: null, error: '' } }) })
  registerAccount(bot)
  assert.equal(registry.registered.length, 1)
  const registration = registry.registered[0]
  assert.equal(registration.key, 'telegram-userbot')
  assert.equal(registration.packageName, 'dsh-im-telegram-userbot')
  assert.deepEqual(registration.operations.map(operation => operation.kind), ['check', 'connect'])
  assert.equal(registration.copy.title.zh, 'Telegram 用户会话')
  assert.deepEqual(registration.source.snapshot().account, { me: null, operation: null, result: null, error: '' })
})

test('a check reads the daemon and publishes the connected account', async () => {
  const registry = fakeRegistry()
  const bot = fakeBot(registry, { request: async () => ({ status: { me: { id: 42, name: 'DemoUser' }, error: '' } }) })
  registerAccount(bot)
  const source = registry.registered[0].source
  source.start('check')
  await until(() => source.snapshot().result?.outcome === 'succeeded')
  assert.equal(source.snapshot().account.me.id, 42)
  assert.equal(bot.adopted.length, 1)
})

test('a connect offers the local authorization page and settles when the daemon says authorized', async () => {
  const registry = fakeRegistry()
  let logins = 0
  const bot = fakeBot(registry, {
    loginUrl: () => 'http://127.0.0.1:5000/login?token=abc',
    request: async path => {
      if (path === '/v1/login') {
        logins += 1
        return logins === 1 ? { state: 'code_sent', error: '' } : { state: 'authorized', error: '', me: { id: 42, name: 'DemoUser' } }
      }
      return { status: { me: { id: 42, name: 'DemoUser' }, error: '' } }
    },
  })
  registerAccount(bot)
  const source = registry.registered[0].source
  const id = source.start('connect')
  const operation = source.snapshot().operation
  assert.equal(operation.authorizationUrl, 'http://127.0.0.1:5000/login?token=abc')
  assert.equal(operation.cancellable, true)
  await until(() => source.snapshot().result?.outcome === 'succeeded', 5000)
  assert.equal(source.snapshot().account.me.id, 42)
  assert.equal(id, operation.id)
})

test('a cancel settles the operation as cancelled and tells the daemon', async () => {
  const registry = fakeRegistry()
  const calls = []
  const bot = fakeBot(registry, {
    loginUrl: () => 'http://127.0.0.1:5000/login?token=abc',
    request: async (path, init) => {
      calls.push([path, init?.method])
      return { state: 'code_sent', error: '' }
    },
  })
  registerAccount(bot)
  const source = registry.registered[0].source
  const id = source.start('connect')
  await source.cancel(id)
  assert.equal(source.snapshot().result?.outcome, 'cancelled')
  assert.ok(calls.some(([path, method]) => path === '/v1/login/cancel' && method === 'POST'))
})
