/**
 * Health check for the stored account sessions.
 *
 * A session string stops working when the device is revoked, the account is deleted, or Telegram
 * invalidates the authorization. Nothing in the credential document says so, so the only honest
 * way to keep the account list accurate is to ask Telegram once per stored account, which this
 * module does on a slow schedule and reports as valid / removed / renamed.
 *
 * The same round trip learns who each account actually is, which is why the labels are refreshed
 * here: a label the operator never chose (`main`, `default`) becomes the account's own name.
 *
 * @module dsh-im-telegram-userbot/session-check
 */

import { Logger, TelegramClient } from 'telegram'
import { LogLevel } from 'telegram/extensions/Logger.js'
import { StringSession } from 'telegram/sessions/index.js'

import type { LeveledLogger } from './log.ts'
import { MIN_SESSION_LENGTH, isAccountLabel } from './sessions.ts'

/** How long one account gets to answer before it counts as unverified rather than dead. */
const CHECK_TIMEOUT_MS = 20_000

/** Errors that mean the session itself is gone, as opposed to a network problem. */
const DEAD_SESSION_CODES = [
  'AUTH_KEY_UNREGISTERED',
  'AUTH_KEY_INVALID',
  'SESSION_REVOKED',
  'SESSION_EXPIRED',
  'USER_DEACTIVATED',
  'USER_DEACTIVATED_BAN',
]

/** The account fields a label is built from; a Telegram user object satisfies them. */
interface AccountIdentity {
  /** First name as the account reports it. */
  firstName?: string
  /** Last name as the account reports it. */
  lastName?: string
  /** Username without the `@`, when the account has one. */
  username?: string
  /** Platform user id, used only when the account has no name. */
  id?: unknown
}

/** One probe's answer: the account behind the session, or how the session failed. */
type ProbeVerdict =
  | { alive: true; user: AccountIdentity }
  | { alive: false; dead: boolean }

/**
 * Whether a failure proves the session is dead.
 *
 * A timeout, a DNS failure, or a FloodWait proves nothing about the authorization, so treating
 * them as death would delete working accounts on a bad network.
 *
 * @param error - provider or transport failure.
 * @returns true only for authorization failures.
 */
export function isDeadSession(error: unknown): boolean {
  const text = String((error as { message?: unknown } | undefined)?.message ?? error ?? '')
  return DEAD_SESSION_CODES.some(code => text.includes(code))
}

/**
 * Turn whatever an account calls itself into a label.
 *
 * @param user - the account.
 * @returns a label usable in the credential document.
 */
export function labelFor(user: AccountIdentity): string {
  const full = [user?.firstName, user?.lastName].filter(Boolean).join(' ').trim()
  const candidate = full !== '' ? full : (user?.username ?? (user?.id === undefined ? '' : String(user.id)))
  const cleaned = String(candidate).replace(/[\u0000-\u001f/\\]/g, ' ').trim().slice(0, 48)
  return isAccountLabel(cleaned) ? cleaned : `account-${String(user?.id ?? Date.now())}`
}

/**
 * Make a label unique among the ones already taken.
 *
 * @param desired - the label the account asked for.
 * @param taken - labels in use, which is mutated.
 * @returns a label no one else holds.
 */
export function uniqueLabel(desired: string, taken: Set<string>): string {
  if (!taken.has(desired)) {
    taken.add(desired)
    return desired
  }
  for (let suffix = 2; ; suffix++) {
    const candidate = `${desired} (${suffix})`.slice(0, 64)
    if (!taken.has(candidate)) {
      taken.add(candidate)
      return candidate
    }
  }
}

/**
 * Ask Telegram about one stored session.
 *
 * @param account - credentials to use.
 * @param logger - logger with `warn`.
 * @returns the verdict.
 */
async function probe(
  account: { apiId: number; apiHash: string; session: string },
  logger: LeveledLogger | undefined,
): Promise<ProbeVerdict> {
  const client = new TelegramClient(new StringSession(account.session), account.apiId, account.apiHash, {
    connectionRetries: 1,
    useWSS: false,
    autoReconnect: false,
    // A probe must not print; a revoked session is an expected answer here.
    baseLogger: new Logger(LogLevel.NONE),
  })
  let timer = null
  try {
    await Promise.race([
      (async () => {
        await client.connect()
        return client.getMe()
      })(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('CHECK_TIMEOUT')), CHECK_TIMEOUT_MS)
      }),
    ])
    const user = await client.getMe()
    return { alive: true, user }
  } catch (error) {
    if (isDeadSession(error)) return { alive: false, dead: true }
    logger?.warn?.(`[telegram] 账号校验暂时无法完成（保留）：${String((error as { message?: unknown } | undefined)?.message ?? error)}`)
    return { alive: false, dead: false }
  } finally {
    if (timer !== null) clearTimeout(timer)
    await client.destroy?.().catch(() => {})
  }
}

/**
 * Verify every stored account and propose the new catalog.
 *
 * @param options - the check.
 * @param options.apiId - application id.
 * @param options.apiHash - application hash.
 * @param options.sessions - current catalog.
 * @param options.active - label currently in use.
 * @param [options.logger] - logger with `warn` / `info`.
 * @returns the verdict.
 */
export async function verifySessions({
  apiId,
  apiHash,
  sessions,
  active,
  logger,
}: {
  apiId: number
  apiHash: string
  sessions: Record<string, string>
  active: string
  logger?: LeveledLogger
}): Promise<{
  sessions: Record<string, string>
  active: string
  removed: string[]
  renamed: Array<{ from: string; to: string }>
}> {
  const kept: Record<string, string> = {}
  const removed: string[] = []
  const renamed: Array<{ from: string; to: string }> = []
  const taken = new Set<string>()
  let nextActive = active
  for (const [label, session] of Object.entries(sessions)) {
    if (typeof session !== 'string' || session.length < MIN_SESSION_LENGTH) {
      removed.push(label)
      continue
    }
    const verdict = await probe({ apiId, apiHash, session }, logger)
    if (!verdict.alive) {
      if (verdict.dead) {
        removed.push(label)
        logger?.info?.(`[telegram] 账号 ${label} 的会话已失效，已从凭据中移除`)
      } else {
        // Unverified, not dead: keep it under its current label.
        kept[label] = session
        taken.add(label)
      }
      continue
    }
    const desired = labelFor(verdict.user)
    const finalLabel = uniqueLabel(desired === label ? label : desired, taken)
    if (finalLabel !== label) renamed.push({ from: label, to: finalLabel })
    kept[finalLabel] = session
    if (nextActive === label) nextActive = finalLabel
  }
  if (kept[nextActive] === undefined) {
    nextActive = Object.keys(kept).sort()[0] ?? ''
  }
  return { sessions: kept, active: nextActive, removed, renamed }
}
