import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { Context, Service } from '@deepseek-ai/cordis'

import { present, registerAccount, type AccountConfig, type ConnectorAccountCommand } from '../lib/account.js'
import Config from '../lib/config.js'
import { provideSources } from '../lib/index.js'
import { FileLogger } from '../lib/log.js'
import { LoginService } from '../lib/login-service.js'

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

/** Stand-in for the harness credential store: references, records and the two update events. */
class FakeCredentials extends Service {
  static current: FakeCredentials | undefined

  refs: Record<string, string> = {}

  records = new Map<string, any>()

  constructor(ctx) {
    super(ctx, 'credentials')
    FakeCredentials.current = this
  }

  async resolve(ref) {
    return this.refs[ref] === undefined ? undefined : { value: this.refs[ref], source: 'file' }
  }

  async describe(ref) {
    return { configured: this.refs[ref] !== undefined, writable: true }
  }

  async set(ref, value) {
    this.refs[ref] = value
    this.ctx.emit('credentials/reference-updated', ref)
  }

  async unset(ref) {
    delete this.refs[ref]
    this.ctx.emit('credentials/reference-updated', ref)
  }

  async readRecord(key) {
    return this.records.get(key)
  }

  async listRecords() {
    return [...this.records.entries()].map(([key, record]) => ({ key, kind: record.kind }))
  }

  async modifyRecord(key, mutate) {
    const next = await mutate(this.records.get(key))
    if (next !== undefined) this.records.set(key, next)
    return this.records.get(key)
  }

  async deleteRecord(key) {
    this.records.delete(key)
  }

  /**
   * Report that one stored record changed, as the credential service does after a write.
   *
   * @param key - record address that changed.
   */
  emitRecordUpdated(key: any): void {
    this.ctx.emit('credentials/record-updated', key)
  }

}

/**
 * The row configuration the card validates against: every field these tests never reach takes its
 * schema default.
 *
 * @returns the configuration `registerAccount` receives.
 */
function rowConfig(pin) {
  return Config(pin === undefined ? {} : { account: pin })
}

/**
 * The page operation one button starts.
 *
 * @param command - what the button does.
 * @returns the operation of a start button, or undefined for the cancel and open commands.
 */
function operationOf(command: ConnectorAccountCommand): string | undefined {
  return command.kind === 'start' ? command.operation : undefined
}

async function until(check, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error('condition never held')
}

/**
 * Mount the card for one row.
 *
 * @param prepared - the records and references the store starts with.
 * @param pin - the row's account pin, when the test gives one.
 * @returns {Promise<{ registration: object, credentials: FakeCredentials, dispose: () => Promise<void> }>}.
 */
async function mountCard(prepared, pin) {
  const ctx = new Context()
  await ctx.plugin(FakeCredentials)
  const store = FakeCredentials.current
  if (store === undefined) throw new Error('fake credential service did not mount')
  for (const [key, record] of prepared.records) store.records.set(key, record)
  store.refs = { ...prepared.refs }
  const telegram = new Map()
  for (const [key, record] of prepared.records) {
    const match = /^im-telegram-store\/user-(\d+)$/.exec(key)
    if (match !== null && record.kind === 'grant') telegram.set(`telegram:user:${match[1]}`, record.payload)
  }
  ctx.provide('telegram-store', { readGrant: async account => telegram.get(account) })
  const bot = {
    ctx,
    config: rowConfig(pin),
    logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
    login: new LoginService({}, { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }),
  }
  registerAccount(bot)
  await ctx.plugin(FakeAccounts)
  const registry = ctx.get('connectorAccounts')
  await until(() => registry.registrations.length === 1)
  return {
    registration: registry.registrations[0],
    credentials: store,
    dispose: async () => { await ctx.fiber.dispose() },
  }
}

/**
 * The records of a credential store holding the given accounts, with a usable application pair.
 *
 * @param ids - Telegram user ids with a stored grant.
 * @returns the prepared records and references.
 */
function storeWith(ids) {
  const records = new Map(ids.map(id => [`im-telegram-store/user-${id}`, { kind: 'grant', payload: { v: 1, keys: {}, kv: {} } }]))
  return { records, refs: { TG_API_ID: '123456', TG_API_HASH: 'a'.repeat(32) } }
}

test('the card lists every stored account and marks the one the row runs', async () => {
  const card = await mountCard(storeWith([42, 77]), 77)
  try {
    await until(() => card.registration.source.accounts().length === 2)
    assert.deepEqual(card.registration.source.accounts(), [
      { id: '42', active: false },
      { id: '77', active: true },
    ])
    assert.deepEqual(card.registration.operations.map(operation => operation.kind), ['check', 'switch:42'])
    const display = present(card.registration.source.snapshot())
    // The row pins 77, so no button can replace it.
    assert.deepEqual(display.buttons.map(button => operationOf(button.command)), ['check'])
    assert.match(display.notes.map(note => note.text.zh).join(' '), /本行固定使用账号 77/)
  } finally {
    await card.dispose()
  }
})

test('the card registers no sign-in operation: that lives on the row page', async () => {
  const card = await mountCard(storeWith([42]), 42)
  try {
    await until(() => card.registration.source.accounts().length === 1)
    assert.ok(card.registration.operations.every(operation => operation.kind !== 'login'))
    const display = present(card.registration.source.snapshot())
    assert.ok(display.buttons.every(button => operationOf(button.command) !== 'login'))
  } finally {
    await card.dispose()
  }
})

test('switching records the chosen user id as active', async () => {
  const card = await mountCard(storeWith([42, 77]), undefined)
  try {
    await until(() => card.registration.source.accounts().length === 2)
    assert.deepEqual(card.registration.operations.map(operation => operation.kind), ['check', 'switch:42', 'switch:77'])
    card.registration.source.start('switch:77')
    await until(() => card.registration.source.snapshot().result?.outcome === 'succeeded')
    assert.equal(card.credentials.refs.TG_ACTIVE_ACCOUNT, '77')
    await until(() => card.registration.source.accounts().some(account => account.id === '77' && account.active))
    assert.equal(card.registration.source.accounts().filter(account => account.active).length, 1)
  } finally {
    await card.dispose()
  }
})

test('a pinned row refuses a switch instead of recording one that cannot take effect', async () => {
  const card = await mountCard(storeWith([42, 77]), 42)
  try {
    await until(() => card.registration.source.accounts().length === 2)
    card.registration.source.start('switch:77')
    await until(() => card.registration.source.snapshot().result?.outcome === 'failed')
    assert.equal(card.credentials.refs.TG_ACTIVE_ACCOUNT, undefined)
    assert.match(card.registration.source.snapshot().result.failure.text.zh, /本行固定使用账号 42/)
  } finally {
    await card.dispose()
  }
})

test('a switch to an account with no stored grant fails without writing the reference', async () => {
  const card = await mountCard(storeWith([42]), undefined)
  try {
    await until(() => card.registration.source.accounts().length === 1)
    card.registration.source.start('switch:404')
    await until(() => card.registration.source.snapshot().result?.outcome === 'failed')
    assert.equal(card.credentials.refs.TG_ACTIVE_ACCOUNT, undefined)
    assert.match(card.registration.source.snapshot().result.failure.text.zh, /凭据里没有账号 404/)
  } finally {
    await card.dispose()
  }
})

test('a check reports why an account without a usable grant cannot connect', async () => {
  const card = await mountCard(storeWith([42]), 42)
  try {
    await until(() => card.registration.source.accounts().length === 1)
    card.registration.source.start('check')
    await until(() => card.registration.source.snapshot().result?.kind === 'check')
    assert.equal(card.registration.source.snapshot().result.outcome, 'failed')
    assert.match(card.registration.source.snapshot().result.failure.text.zh, /没有可用的主数据中心或密钥/)
    assert.equal(card.registration.source.snapshot().account.me, null)
  } finally {
    await card.dispose()
  }
})

test('an empty catalog says how to prepare one', async () => {
  const card = await mountCard(storeWith([]), undefined)
  try {
    await until(() => Array.isArray(card.registration.source.snapshot().account.accounts))
    const display = present(card.registration.source.snapshot())
    assert.equal(display.phase, 'disconnected')
    assert.match(display.notes.at(-1).text.zh, /凭据里还没有账号/)
  } finally {
    await card.dispose()
  }
})

test('a grant written after the card mounted shows up', async () => {
  const card = await mountCard(storeWith([]), undefined)
  try {
    await until(() => card.registration.source.accounts().length === 0)
    card.credentials.records.set('im-telegram-store/user-42', { kind: 'grant', payload: { v: 1, keys: {}, kv: {} } })
    card.credentials.emitRecordUpdated('im-telegram-store/user-42')
    await until(() => card.registration.source.accounts().length === 1)
    assert.deepEqual(card.registration.source.accounts(), [{ id: '42', active: true }])
  } finally {
    await card.dispose()
  }
})

/** Stand-in for the IM host: records the admission rules plugins provide and their withdrawals. */
class FakeIm extends Service {
  rules = []

  withdrawn = []

  sources = {
    provide: rule => {
      this.rules.push(rule)
      return () => { this.withdrawn.push(rule) }
    },
  }

  constructor(ctx) {
    super(ctx, 'im')
  }
}

/** Logger that records the lines the row wrote instead of appending them to a file. */
class RecordingLogger extends FileLogger {
  lines = []

  constructor() {
    super(join(tmpdir(), 'dsh-im-telegram-userbot-register.test.log'))
  }

  info(message) { this.lines.push(['info', message]) }

  warn(message) { this.lines.push(['warn', message]) }

  error(message) { this.lines.push(['error', message]) }

  debug(message) { this.lines.push(['debug', message]) }

  /**
   * @param level - the level to read.
   * @returns the messages recorded at that level, in order.
   */
  at(level) {
    return this.lines.filter(([recorded]) => recorded === level).map(([, message]) => message)
  }
}

/**
 * Provide one row's admission rules and wait for the IM host to take them.
 *
 * @param sources - the rules the row configuration names.
 * @returns the fake host, the logger, the resolved row configuration, and the fiber's disposer.
 */
async function provideRow(sources) {
  const ctx = new Context()
  await ctx.plugin(FakeIm)
  const im = ctx.get('im')
  const logger = new RecordingLogger()
  const config = { ...Config({ sources }), projectDir: '.', logFile: 'x.log' }
  provideSources(ctx, config, '42', logger)
  await new Promise(resolve => setTimeout(resolve, 20))
  return {
    im,
    logger,
    config,
    dispose: async () => { await ctx.fiber.dispose() },
  }
}

test('every configured rule is provided under the row account, with its own fields untouched', async () => {
  const dispatch = { agentPreset: 'default', provider: 'deepseek', model: 'deepseek-chat', cwd: '/tmp/work', delivery: 'steer' }
  const row = await provideRow([
    { id: 'family', chats: ['-100'], users: ['7'], writable: true, store: 'all', dispatch },
    { id: 'quiet' },
  ])
  try {
    assert.equal(row.im.rules.length, 2)
    assert.deepEqual(row.im.rules[0], {
      id: 'family',
      bot: 'telegram:user:42',
      chats: ['-100'],
      users: ['7'],
      writable: true,
      store: 'all',
      dispatch: row.config.sources[0].dispatch,
    })
    // A rule that names no dispatcher carries none: the host stores its messages and answers nothing.
    assert.deepEqual(row.im.rules[1], {
      id: 'quiet',
      bot: 'telegram:user:42',
      chats: [],
      users: [],
      writable: false,
      store: 'addressed',
    })
  } finally {
    await row.dispose()
  }
})

test('a row without sources provides nothing and warns that no message is admitted', async () => {
  const row = await provideRow([])
  try {
    assert.deepEqual(row.im.rules, [])
    assert.equal(row.logger.at('warn').length, 1)
    assert.match(row.logger.at('warn')[0], /没有 sources/)
  } finally {
    await row.dispose()
  }
})

test('disposing the fiber withdraws every provided rule', async () => {
  const row = await provideRow([{ id: 'first' }, { id: 'second' }])
  assert.equal(row.im.rules.length, 2)
  assert.deepEqual(row.im.withdrawn, [])
  await row.dispose()
  assert.deepEqual(row.im.withdrawn.map(rule => rule.id).sort(), ['first', 'second'])
})
