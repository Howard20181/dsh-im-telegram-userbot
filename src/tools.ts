/**
 * The contact and block operations as tools the model calls.
 *
 * These are writes on somebody else's account, so each one takes an explicit action rather than a
 * free-form request: the model names what it wants, and the module decides which Telegram call that
 * is. Nobody's phone number is ever read from or written to the address book — a person is named by
 * id or username, and the account never shares its own number with a contact.
 *
 * The registration is a plain object on `ctx.tools`, which is the shape the Host's tool registry
 * takes; this package depends on no tooling package of its own.
 *
 * @module dsh-im-telegram-userbot/tools
 */

import {
  listContacts,
  removeContacts,
  saveContact,
  setBlocked,
  type ContactTarget,
} from './contacts.ts'
import type { CredentialConfig, ServiceContext } from './credentials.ts'
import type { LeveledLogger } from './log.ts'

/** The services this module waits for before registering. */
export const inject = ['tools']

/** One tool the registry accepts. */
interface ToolRegistration {
  readonly name: string
  readonly description: string
  readonly parameters: Record<string, unknown>
  readonly output: {
    readonly schema: Record<string, unknown>
    readonly render: (args: unknown, value: string) => { type: 'text', text: string }[]
  }
  readonly execute: (args: Record<string, unknown>) => Promise<string>
}

/** The tool registry this module registers on. */
interface ToolRegistry {
  /**
   * @param tool - the definition to publish.
   * @returns the disposer that withdraws it.
   */
  register(tool: ToolRegistration): () => void
}

/** What the tools read from the row they belong to. */
export interface ToolDeps {
  /** Plugin context, which resolves the tool registry and `credentials`, and owns the registration. */
  ctx: ServiceContext & ToolEffectContext
  /** The configuration the running row resolved. */
  config: () => CredentialConfig
  /** The account the row runs, or null when nothing is signed in. */
  authorize: () => Promise<string | null>
  /** Logger the MTProto client reports through. */
  logger: LeveledLogger
}

/** The lifecycle seam a registration is an effect on. */
interface ToolEffectContext {
  /**
   * @param dispose - runs when the row stops.
   * @param label - what the effect is for, in diagnostics.
   * @returns whatever the context returns for the effect.
   */
  effect(dispose: () => unknown, label: string): unknown
}

/** One person as every tool answer describes them. */
interface PersonResult {
  /** Telegram's numeric user id. */
  id: string
  /** Display name as Telegram holds it. */
  title: string
  /** Username without `@`, empty when the person has none. */
  username: string
}

/** Render one person as the line a model reads. */
function personLine(person: PersonResult): string {
  const handle = person.username === '' ? '' : ` (@${person.username})`
  return `${person.title}${handle} — id ${person.id}`
}

/** The output every tool in this module declares. */
const TEXT_OUTPUT = {
  schema: { type: 'string' },
  render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
}

/**
 * Register the contact and block tools.
 *
 * @param deps - what the tools read.
 * @returns nothing; the registration is an effect on the row.
 */
export function registerTelegramTools(deps: ToolDeps): void {
  const { ctx } = deps
  // A profile that mounts no tool registry simply has no tools to offer; the row still runs.
  const tools = ctx.get('tools') as ToolRegistry | undefined
  if (tools === undefined || typeof tools.register !== 'function') {
    deps.logger.warn('[telegram] 这个 profile 不提供 tools 服务，联系人与拉黑工具不可用')
    return
  }

  /** Resolve the account or refuse with the step that is missing. */
  const account = async (): Promise<string> => {
    const id = await deps.authorize()
    if (id === null) throw new Error('还没有登录 Telegram 账号：先在插件页本行完成扫码登录')
    return id
  }

  // Registered now and released with the row: the registry is already mounted, so the definition
  // must be visible to the model as soon as this row starts, not on first disposal.
  const disposeContacts = tools.register({
    name: 'telegram_contacts',
    description: 'Read or change the Telegram account\'s address book. A person is named by user id or username; phone numbers are never read or written, and the account never shares its own number with a contact. Use action "list" to see the book, "add" to add or rename one contact, "remove" to delete contacts.',
    parameters: {
      action: { type: 'string', required: true, enum: ['list', 'add', 'remove'], description: 'Address-book operation.' },
      user: { type: 'string', description: 'For add and remove: user id, or username with or without @. A phone number is refused.' },
      users: { type: 'array', items: { type: 'string' }, description: 'For remove: several people at once. Takes precedence over user.' },
      firstName: { type: 'string', description: 'For add: first name to store.' },
      lastName: { type: 'string', description: 'For add: last name, when the person has one.' },
    },
    output: TEXT_OUTPUT,
    async execute(raw) {
      const args = raw as { action: string, user?: string, users?: string[], firstName?: string, lastName?: string }
      const id = await account()
      switch (args.action) {
        case 'list': {
          const contacts = await listContacts(ctx, deps.config(), id, deps.logger)
          if (contacts.length === 0) return '通讯录是空的。'
          return contacts.map(contact => `${personLine(contact)}${contact.blocked ? ' — 已拉黑' : ''}`).join('\n')
        }
        case 'add': {
          if (args.firstName === undefined) throw new Error('add 需要 firstName')
          const person = await saveContact(
            ctx, deps.config(), id,
            { user: targetOf(args.user) },
            { firstName: args.firstName, ...args.lastName === undefined ? {} : { lastName: args.lastName } },
            deps.logger,
          )
          return `已写入通讯录：${personLine(person)}`
        }
        case 'remove': {
          const removed = await removeContacts(ctx, deps.config(), id, targetsOf(args.users, args.user), deps.logger)
          if (removed.length === 0) return '这些人都不是通讯录里的联系人，没有可删除的。'
          return `已从通讯录删除：\n${removed.map(person => personLine(person)).join('\n')}`
        }
        default: throw new Error(`未知的 action：${String(args.action)}`)
      }
    },
  })
  ctx.effect(() => disposeContacts, 'dsh-im-telegram-userbot: contact tools')

  const disposeBlock = tools.register({
    name: 'telegram_block',
    description: 'Block or unblock a Telegram user, so they can no longer start conversations with this account. Names the person by user id or username; a phone number is refused. Use "list" to see who is blocked.',
    parameters: {
      action: { type: 'string', required: true, enum: ['block', 'unblock', 'list'], description: 'Block-list operation.' },
      user: { type: 'string', description: 'For block and unblock: user id, or username with or without @.' },
    },
    output: TEXT_OUTPUT,
    async execute(raw) {
      const args = raw as { action: string, user?: string }
      const id = await account()
      switch (args.action) {
        case 'list': {
          const contacts = await listContacts(ctx, deps.config(), id, deps.logger)
          const blocked = contacts.filter(contact => contact.blocked)
          if (blocked.length === 0) return '没有拉黑任何人。'
          return blocked.map(personLine).join('\n')
        }
        case 'block':
        case 'unblock': {
          const person = await setBlocked(
            ctx, deps.config(), id, { user: targetOf(args.user) }, args.action === 'block', deps.logger,
          )
          return args.action === 'block'
            ? `已拉黑：${personLine(person)}`
            : `已取消拉黑：${personLine(person)}`
        }
        default: throw new Error(`未知的 action：${String(args.action)}`)
      }
    },
  })
  ctx.effect(() => disposeBlock, 'dsh-im-telegram-userbot: block tools')
}

/**
 * One person, refusing anything that looks like a phone number.
 *
 * Telegram accepts a phone number wherever it accepts a peer, so the shape is what keeps this
 * module from ever asking for one: digits after a leading `+` are a number, and a username or an id
 * never starts with one.
 *
 * @param value - what the model named.
 * @returns the peer to resolve.
 * @throws Error when nothing was named or a phone number was.
 */
function targetOf(value: string | undefined): string {
  if (value === undefined) throw new Error('user 必填：给一个 user id 或 username')
  const text = value.trim()
  if (text === '') throw new Error('user 不能为空：给一个 user id 或 username')
  if (/^\+\d/.test(text)) {
    throw new Error('不接受手机号码：用 user id 或 username 指定联系人')
  }
  return text
}

/** The people a removal names, from either parameter. */
function targetsOf(users: string[] | undefined, user: string | undefined): ContactTarget[] {
  const named = users !== undefined && users.length > 0 ? users : user === undefined ? [] : [user]
  if (named.length === 0) throw new Error('remove 需要 users 或 user')
  return named.map(value => ({ user: targetOf(value) }))
}
