import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { Context, Service } from '@deepseek-ai/cordis'

import { present, registerAccount } from '../src/account.js'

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

async function projectWith(accounts = { main: MAIN }, active = MAIN) {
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

/**
 * Mount the card for one fake bot.
 *
 * @returns {Promise<{ registration: object, dispose: () => Promise<void> }>} the registration and teardown.
 */
async function mountCard(project, transport) {
  const ctx = new Context()
  const bot = {
    ctx,
    config: { projectDir: project.dir, sessionStringFile: project.sessionStringFile },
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
    assert.deepEqual(card.registration.operations.map(operation => operation.kind), ['check', 'credentials', 'switch:work'])
    const display = present(card.registration.source.snapshot())
    assert.equal(display.phase, 'connected')
    assert.ok(display.buttons.some(button => button.command.operation === 'switch:work'))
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
      display.buttons.some(button => button.command.operation === 'login'),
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
    assert.equal((await readFile(project.sessionStringFile, 'utf8')).trim(), WORK)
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
    assert.match(display.notes.at(-1).text.zh, /state\/accounts\//)
  } finally {
    await card.dispose()
  }
})
