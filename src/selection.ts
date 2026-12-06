/**
 * Which Telegram account a row runs.
 *
 * `@deepseek-ai/dsh-im-telegram-store` keeps one grant per account as a credential record keyed
 * `im-telegram-store/user-<id>`, so the account directory is the record list. `TG_ACTIVE_ACCOUNT`
 * holds the numeric user id an operator picked; a row that names its own `account` overrides it,
 * and a profile with exactly one stored account needs neither.
 *
 * @module dsh-im-telegram-userbot/selection
 */

import { credentialService, type ServiceContext } from './credentials.ts'
import { GRANT_PREFIX } from './grant.ts'

/** Credential reference naming the chosen account; its value is a numeric Telegram user id. */
export const ACTIVE_ACCOUNT_REF = 'TG_ACTIVE_ACCOUNT'

/** The account a row pins, when it pins one. */
export interface AccountPin {
  /** Telegram user id of the account this row runs. */
  account?: string | number
}

/**
 * Normalize a Telegram user id given as a number or a decimal string.
 *
 * @param value - candidate id.
 * @returns the id as a decimal string, or null when it is not a positive id.
 */
export function normalizeUserId(value: unknown): string | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? String(value) : null
  }
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return /^[1-9]\d*$/.test(trimmed) ? trimmed : null
}

/**
 * Every account with a stored grant.
 *
 * @param ctx - plugin context providing `credentials`.
 * @returns the ids in ascending order; empty when the profile stores none.
 */
export async function listAccountIds(ctx: ServiceContext | undefined): Promise<string[]> {
  const credentials = credentialService(ctx)
  if (credentials === undefined) return []
  const prefix = GRANT_PREFIX
  const ids: string[] = []
  for (const entry of await credentials.listRecords()) {
    if (!entry.key.startsWith(prefix)) continue
    const id = normalizeUserId(entry.key.slice(prefix.length))
    if (id !== null && !ids.includes(id)) ids.push(id)
  }
  return ids.sort((left, right) => Number(left) - Number(right))
}

/**
 * The account an operator picked in the credential store.
 *
 * @param ctx - plugin context providing `credentials`.
 * @returns its user id, or null when nothing is stored or the stored value is not an id.
 */
export async function readActiveAccount(ctx: ServiceContext | undefined): Promise<string | null> {
  const credentials = credentialService(ctx)
  if (credentials === undefined) return null
  const resolved = await credentials.resolve(ACTIVE_ACCOUNT_REF)
  return normalizeUserId(resolved?.value)
}

/**
 * Record one account as the chosen one.
 *
 * @param ctx - plugin context providing `credentials`.
 * @param id - Telegram user id.
 * @returns resolves once the reference is stored.
 * @throws Error when the profile mounts no credential service.
 */
export async function writeActiveAccount(ctx: ServiceContext | undefined, id: string): Promise<void> {
  const credentials = credentialService(ctx)
  if (credentials === undefined) throw new Error('当前 profile 没有挂载 DSH 凭据服务，无法记录当前账号')
  await credentials.set(ACTIVE_ACCOUNT_REF, id)
}

/**
 * The account a row runs: its own pin, else the picked account, else the only stored one.
 *
 * @param ctx - plugin context providing `credentials`.
 * @param config - the row configuration.
 * @returns the user id, or null when nothing names one account.
 */
export async function selectAccount(ctx: ServiceContext | undefined, config: AccountPin = {}): Promise<string | null> {
  const pinned = normalizeUserId(config.account)
  if (pinned !== null) return pinned
  const picked = await readActiveAccount(ctx)
  if (picked !== null) return picked
  const ids = await listAccountIds(ctx)
  return ids.length === 1 ? ids[0] : null
}
