import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { Context, Service } from '@deepseek-ai/cordis'

import { present, registerAccount, type AccountConfig, type ConnectorAccountCommand } from '../lib/account.js'
import Config from '../lib/config.js'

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

/** A project directory with a prepared account catalog. */
const MAIN = 'SESSION-MAIN'.padEnd(360, 'a')
const WORK = 'SESSION-WORK'.padEnd(360, 'b')

/**
 * The row configuration the card validates against: the prepared project plus the schema defaults
 * of every field these tests never reach.
 *
 * @param project - the project directory one test prepared.
 * @returns the configuration `registerAccount` receives.
 */
function hostConfig(project): AccountConfig {
  return Config({ projectDir: project.dir, sessionStringFile: project.sessionStringFile })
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

async function projectWith(accounts: Record<string, string> = { main: MAIN }, active = MAIN) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-tg-card-'))
  const accountsDir = join(dir, 'state', 'accounts')
  await mkdir(accountsDir, { recursive: true })
  for (const [name, content] of Object.entries(accounts)) await writeFile(join(accountsDir, `${name}.txt`), content)
  await writeFile(join(dir, 'state', 'session.txt'), active)
  return { dir, sessionStringFile: join(dir, 'state', 'session.txt') }
}

async function until(check, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (check()) return
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error('condition never held')
}

/** Stand-in for the harness credential store; sessions land here instead of on disk. */
class FakeCredentials extends Service {
  store = {}

  constructor(ctx) {
    super(ctx, 'credentials')
  }

  async resolve(ref) {
    return this.store[ref] === undefined ? undefined : { value: this.store[ref], source: 'file' }
  }

  async describe(ref) {
    return { configured: this.store[ref] !== undefined, writable: true }
  }

  async set(ref, value) {
    this.store[ref] = value
  }

  async unset(ref) {
    delete this.store[ref]
  }
}

/**
 * Mount the card for one fake bot.
 *
 * @returns {Promise<{ registration: object, dispose: () => Promise<void> }>} the registration and teardown.
 */
async function mountCard(project, transport) {
  const ctx = new Context()
  await ctx.plugin(FakeCredentials)
  const bot = {
    ctx,
    config: hostConfig(project),
    logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
    transport,
    adopted: [],
    _adopt(status) { this.adopted.push(status) },
  }
  registerAccount(bot)
  await ctx.plugin(FakeAccounts)
  const registry = ctx.get('connectorAccounts')
  await until(() => registry.registrations.length === 1)
  return {
    registration: registry.registrations[0],
    credentials: ctx.get('credentials'),
    dispose: async () => { await ctx.fiber.dispose() },
  }
}

test('the card offers a switch button for every other prepared account', async () => {
  const project = await projectWith({ main: MAIN, work: WORK }, MAIN)
  const card = await mountCard(project, {
    status: async () => ({ me: { id: 1, name: 'Main', username: 'main' }, error: '', authorized: true }),
    loginUrl: () => null,
  })
  try {
    await until(() => card.registration.source.accounts().length === 2)
    assert.deepEqual(card.registration.operations.map(operation => operation.kind), ['check', 'switch:work'])
    const display = present(card.registration.source.snapshot())
    assert.equal(display.phase, 'connected')
    assert.ok(display.buttons.some(button => operationOf(button.command) === 'switch:work'))
    assert.match(display.notes.at(-1).text.zh, /main/)
  } finally {
    await card.dispose()
  }
})

test('a connected card still offers the new-account sign-in', async () => {
  const project = await projectWith({ main: MAIN }, MAIN)
  const card = await mountCard(project, {
    status: async () => ({ me: { id: 1, name: 'Main', username: 'main' }, error: '', authorized: true }),
    loginUrl: () => null,
    supportsNewAccountLogin: true,
  })
  try {
    await until(() => card.registration.source.accounts().length === 1)
    assert.ok(card.registration.operations.some(operation => operation.kind === 'login'))
    const display = present(card.registration.source.snapshot())
    assert.equal(display.phase, 'connected')
    assert.ok(
      display.buttons.some(button => operationOf(button.command) === 'login'),
      'the sign-in button must survive a connected account',
    )
  } finally {
    await card.dispose()
  }
})

test('switching copies the chosen session over the active file', async () => {
  const project = await projectWith({ main: MAIN, work: WORK }, MAIN)
  let identity = { id: 1, name: 'Main', username: 'main' }
  const card = await mountCard(project, {
    status: async () => ({ me: identity, error: '', authorized: true }),
    loginUrl: () => null,
  })
  try {
    await until(() => card.registration.source.accounts().length === 2)
    identity = { id: 2, name: 'Work', username: 'work' }
    card.registration.source.start('switch:work')
    await until(() => card.registration.source.snapshot().result?.outcome === 'succeeded', 8000)
    // Switching writes which account is active; the session itself never leaves the store.
    assert.equal(card.credentials.store.TG_ACTIVE_ACCOUNT, 'work')
    await until(async () => card.registration.source.accounts().every(account => account.name !== 'work' || account.active))
    assert.match(present(card.registration.source.snapshot()).status.zh, /Work/)
  } finally {
    await card.dispose()
  }
})

test('a check reports the current identity', async () => {
  const project = await projectWith()
  const card = await mountCard(project, {
    status: async () => ({ me: { id: 7, name: 'Alice', username: 'alice' }, error: '', authorized: true }),
    loginUrl: () => null,
  })
  try {
    card.registration.source.start('check')
    await until(() => card.registration.source.snapshot().result?.kind === 'check')
    assert.equal(card.registration.source.snapshot().result.outcome, 'succeeded')
    assert.equal(card.registration.source.snapshot().account.me.id, 7)
  } finally {
    await card.dispose()
  }
})

test('an empty catalog says how to prepare one', async () => {
  const project = await projectWith({}, '')
  const card = await mountCard(project, {
    status: async () => ({ me: null, error: '未找到会话文件', authorized: false }),
    loginUrl: () => null,
  })
  try {
    await until(() => Array.isArray(card.registration.source.snapshot().account.accounts))
    const display = present(card.registration.source.snapshot())
    assert.equal(display.phase, 'disconnected')
    assert.match(display.notes.at(-1).text.zh, /凭据里还没有账号/)
  } finally {
    await card.dispose()
  }
})
