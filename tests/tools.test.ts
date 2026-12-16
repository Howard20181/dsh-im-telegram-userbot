import assert from 'node:assert/strict'
import { test } from 'node:test'

import { User } from '@mtcute/core'

import { installFakeAuthorizedClient } from './contacts-harness.ts'
import { rawUser } from './directory-harness.ts'
import { useClient } from './fake-authorized-client.ts'
import { recordingLogger } from './route-harness.ts'

// The client factory has to be in place before the contact module the tools call resolves it.
installFakeAuthorizedClient()
const { registerTelegramTools } = await import('../lib/tools.js')

/** One tool a test captured. */
interface CapturedTool {
  name: string
  description: string
  parameters: Record<string, { enum?: string[], required?: boolean }>
  output: { schema: unknown, render: (args: unknown, value: string) => unknown }
  execute: (args: Record<string, unknown>) => Promise<string>
}

/**
 * Register the tools against a stand-in context.
 *
 * @param options - whether an account is signed in, and whether a registry is mounted.
 * @returns the captured tools and the warnings the registration produced.
 */
function mount(options: { signedIn?: boolean, noRegistry?: boolean } = {}): {
  tools: Map<string, CapturedTool>
  warnings: string[]
} {
  const tools = new Map<string, CapturedTool>()
  const warnings: string[] = []
  const registry = {
    register(tool: CapturedTool) {
      tools.set(tool.name, tool)
      return () => tools.delete(tool.name)
    },
  }
  registerTelegramTools({
    ctx: {
      get: (name: string) => {
        if (name === 'tools') return options.noRegistry === true ? undefined : registry
        return undefined
      },
      effect: (dispose: () => unknown) => dispose,
    } as never,
    config: () => ({}),
    authorize: async () => (options.signedIn === false ? null : '4242'),
    logger: recordingLogger(warnings),
  })
  return { tools, warnings }
}

/** A client whose address book is one person. */
function installOneContact(): { added: unknown[] } {
  const added: unknown[] = []
  useClient({
    async getContacts() {
      return [{ id: 1, displayName: 'Ann', username: 'ann' } as never]
    },
    async addContact(request: never) { added.push(request); return { id: 2, displayName: 'Bob', username: null } as never },
    async deleteContacts() { return [] },
    async blockUser() {},
    async unblockUser() {},
    async getUser() { return { id: 3, displayName: 'Target', username: null } as never },
    async call() { return { users: [] } },
  })
  return { added }
}

test('two tools are registered with the actions they document', () => {
  const { tools } = mount()
  assert.deepEqual([...tools.keys()].sort(), ['telegram_block', 'telegram_contacts'])
  assert.deepEqual(tools.get('telegram_contacts')?.parameters.action?.enum, ['list', 'add', 'remove'])
  assert.deepEqual(tools.get('telegram_block')?.parameters.action?.enum, ['block', 'unblock', 'list'])
  // The person is always named, and the parameter documents that a number is refused.
  assert.equal(tools.get('telegram_block')?.parameters.user?.required, undefined)
  assert.match(tools.get('telegram_contacts')?.description ?? '', /phone numbers are never read or written/i)
})

test('a profile with no tool registry says so and registers nothing', () => {
  const { tools, warnings } = mount({ noRegistry: true })
  assert.equal(tools.size, 0)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0] ?? '', /tools/)
})

test('every action refuses before a sign-in, naming the missing step', async () => {
  installOneContact()
  const { tools } = mount({ signedIn: false })
  for (const name of ['telegram_contacts', 'telegram_block']) {
    await assert.rejects(
      () => tools.get(name)!.execute({ action: 'list' }),
      /还没有登录/,
      `${name} 未登录时应当拒绝`,
    )
  }
})

test('a phone number is refused as a way to name a person', async () => {
  const { added } = installOneContact()
  const { tools } = mount()
  await assert.rejects(
    () => tools.get('telegram_contacts')!.execute({ action: 'add', user: '+15551234567', firstName: 'X' }),
    /不接受手机号码/,
  )
  await assert.rejects(
    () => tools.get('telegram_block')!.execute({ action: 'block', user: '+15551234567' }),
    /不接受手机号码/,
  )
  assert.equal(added.length, 0, '被拒绝的手机号不应产生任何写入')
})

test('add without a first name is refused', async () => {
  const { added } = installOneContact()
  const { tools } = mount()
  await assert.rejects(() => tools.get('telegram_contacts')!.execute({ action: 'add', user: 'ann' }), /firstName/)
  assert.equal(added.length, 0)
})

test('add without a person is refused', async () => {
  const { added } = installOneContact()
  const { tools } = mount()
  await assert.rejects(() => tools.get('telegram_contacts')!.execute({ action: 'add', firstName: 'X' }), /user/)
  assert.equal(added.length, 0)
})

test('remove without anyone named is refused', async () => {
  installOneContact()
  const { tools } = mount()
  await assert.rejects(() => tools.get('telegram_contacts')!.execute({ action: 'remove' }), /users 或 user/)
})

test('an unknown action is refused rather than silently succeeding', async () => {
  installOneContact()
  const { tools } = mount()
  await assert.rejects(() => tools.get('telegram_contacts')!.execute({ action: 'rename' }), /未知的 action/)
  await assert.rejects(() => tools.get('telegram_block')!.execute({ action: 'ban' }), /未知的 action/)
})

test('list answers one line per person', async () => {
  installOneContact()
  const { tools } = mount()
  const answer = await tools.get('telegram_contacts')!.execute({ action: 'list' })
  assert.match(answer, /Ann/)
  assert.match(answer, /@ann/)
})

test('an empty address book says so instead of answering nothing', async () => {
  useClient({
    async getContacts() { return [] },
    async call() { return { users: [] } },
  })
  const { tools } = mount()
  assert.match(await tools.get('telegram_contacts')!.execute({ action: 'list' }), /空/)
  assert.match(await tools.get('telegram_block')!.execute({ action: 'list' }), /没有拉黑/)
})

test('the block list marks who is blocked', async () => {
  useClient({
   async getContacts() { return [new User(rawUser(1, { firstName: 'Ann' }))] },
    async call() { return { users: [rawUser(1, { firstName: 'Ann' })] } },
  })
  const { tools } = mount()
  assert.match(await tools.get('telegram_block')!.execute({ action: 'list' }), /Ann/)
})

test('a blocked person who is not in the address book is still listed', async () => {
  useClient({
    async getContacts() { return [] },
    async call() { return { users: [rawUser(5, { firstName: 'Stranger' })] } },
  })
  const { tools } = mount()
  const answer = await tools.get('telegram_block')!.execute({ action: 'list' })
  assert.match(answer, /Stranger/)
  assert.doesNotMatch(answer, /没有拉黑/)
})

test('each tool renders its answer as text', () => {
  const { tools } = mount()
  for (const tool of tools.values()) {
    const rendered = tool.output.render({}, 'hello') as { type: string, text: string }[]
    assert.deepEqual(rendered, [{ type: 'text', text: 'hello' }])
  }
})
