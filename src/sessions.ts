/**
 * The account store: Telegram sessions live in the harness credential store, not on disk.
 *
 * A session string is a bearer credential — whoever holds it is the account — so it belongs with
 * the other secrets rather than in `state/accounts/*.txt`. Two references hold the whole catalog:
 *
 * ```text
 * TG_SESSIONS         JSON object: label -> StringSession
 * TG_ACTIVE_ACCOUNT   the label currently in use
 * ```
 *
 * Keeping the catalog in one reference is what makes it enumerable: the credential seam exposes
 * neither enumeration nor values for references, so a per-account reference would leave the UI
 * with no way to list what exists.
 *
 * Existing installations keep working: {@link SessionStore.importLegacy} merges what it finds in
 * `state/session.txt` and `state/accounts/*.txt` into the store without ever overwriting a stored
 * session, so the files can be deleted once the operator sees the accounts in the UI.
 *
 * @module dsh-im-telegram-userbot/sessions
 */

import { readFileSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { credentialService, parseCredentialRefs } from './credentials.ts'
import type { CredentialConfig, ScriptCredentialOptions, ServiceContext } from './credentials.ts'
import type { LeveledLogger } from './log.ts'

/** Reference holding the JSON catalog. */
export const SESSIONS_REF = 'TG_SESSIONS'

/** Reference holding the active account label. */
export const ACTIVE_ACCOUNT_REF = 'TG_ACTIVE_ACCOUNT'

/** Shortest plausible StringSession; shorter values are scratch data, not accounts. */
export const MIN_SESSION_LENGTH = 100

/** Longest label the picker will display. */
const MAX_LABEL_LENGTH = 64

/**
 * Whether a label can name an account.
 *
 * @param label - candidate.
 * @returns true when it is non-empty, short enough, and free of control characters.
 */
export function isAccountLabel(label: string): boolean {
  return typeof label === 'string'
    && label.length > 0
    && label.length <= MAX_LABEL_LENGTH
    && !/[\u0000-\u001f/\\]/.test(label)
}

/**
 * Parse the catalog reference.
 *
 * A malformed document reads as empty rather than as a partial catalog: guessing here would let
 * a truncated write silently drop sessions.
 *
 * @param text - raw reference value.
 * @returns label to session.
 */
export function parseSessions(text: string | undefined): Record<string, string> {
  if (typeof text !== 'string' || text.trim() === '') return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return {}
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
  const sessions: Record<string, string> = {}
  for (const [label, session] of Object.entries(parsed)) {
    if (!isAccountLabel(label)) continue
    if (typeof session !== 'string' || session.length < MIN_SESSION_LENGTH) continue
    sessions[label] = session
  }
  return sessions
}

/**
 * Serialize a catalog for storage.
 *
 * @param sessions - label to session.
 * @returns the JSON document.
 */
export function formatSessions(sessions: Record<string, string>): string {
  return JSON.stringify(sessions)
}

/** Read one reference through the mounted credential service, or undefined. */
async function readRef(ctx: ServiceContext | undefined, ref: string): Promise<string | undefined> {
  const credentials = credentialService(ctx)
  if (credentials === undefined) return undefined
  const resolved = await credentials.resolve(ref)
  return resolved?.value
}

/** Write one reference through the mounted credential service. */
async function writeRef(ctx: ServiceContext | undefined, ref: string, value: string): Promise<void> {
  const credentials = credentialService(ctx)
  if (credentials === undefined) throw new Error('当前 profile 没有挂载 DSH 凭据服务，无法保存会话')
  await credentials.set(ref, value)
}

/**
 * Resolve the active session for a command-line script, which has no plugin context.
 *
 * Reads the same two references out of the DSH credential document, then falls back to the legacy
 * `state/session.txt` so a script keeps working on an installation that has not migrated yet.
 *
 * @param options - locations.
 * @returns the session and where it came from.
 */
export function resolveSessionForScript(
  options: ScriptCredentialOptions = {},
): { session: string; account: string; source: string } {
  const env = options.env ?? process.env
  const home = options.dshHome ?? env.DSH_HOME ?? join(process.env.USERPROFILE ?? process.env.HOME ?? '.', '.dsh')
  let refs: Record<string, string> = {}
  try {
    refs = parseCredentialRefs(readFileSync(join(home, '.credentials.yaml'), 'utf8'))
  } catch {
    refs = {}
  }
  const sessions = parseSessions(refs[SESSIONS_REF])
  const labels = Object.keys(sessions).sort()
  if (labels.length > 0) {
    const stored = refs[ACTIVE_ACCOUNT_REF]
    const account = typeof stored === 'string' && sessions[stored] !== undefined
      ? stored
      : (sessions.default !== undefined ? 'default' : labels[0])
    return { session: sessions[account], account, source: 'dsh-credentials' }
  }
  try {
    const single = readFileSync(join(options.projectDir ?? process.cwd(), 'state', 'session.txt'), 'utf8').trim()
    if (single.length >= MIN_SESSION_LENGTH) return { session: single, account: 'default', source: 'file' }
  } catch {
    // No file either: the caller reports the missing session.
  }
  return { session: '', account: '', source: 'none' }
}

/** The account catalog as the plugin sees it. */
export class SessionStore {
  /** Plugin context, which provides the credential service. */
  ctx: ServiceContext | undefined

  /** Row configuration (`projectDir` for the legacy import). */
  config: CredentialConfig

  /** Logger taking the account status lines. */
  logger: LeveledLogger

  /**
   * @param ctx - plugin context, which provides the credential service.
   * @param config - row configuration (`projectDir` for the legacy import).
   * @param logger - logger with `info` / `warn`.
   */
  constructor(ctx: ServiceContext | undefined, config: CredentialConfig, logger: LeveledLogger) {
    this.ctx = ctx
    this.config = config
    this.logger = logger
  }

  /**
   * Every stored account.
   *
   * @returns labels, active first.
   */
  async list(): Promise<Array<{ name: string; active: boolean }>> {
    const sessions = parseSessions(await readRef(this.ctx, SESSIONS_REF))
    const active = await this.#activeLabel(sessions)
    return Object.keys(sessions)
      .sort()
      .map(name => ({ name, active: name === active }))
  }

  /**
   * The label in use, with its session.
   *
   * @returns the active account, or null.
   */
  async active(): Promise<{ name: string; session: string } | null> {
    const sessions = parseSessions(await readRef(this.ctx, SESSIONS_REF))
    const label = await this.#activeLabel(sessions)
    if (label === null) return null
    return { name: label, session: sessions[label] }
  }

  /**
   * Make one stored account active.
   *
   * @param name - account label.
   * @returns the account now in effect.
   * @throws when the label is unknown.
   */
  async switchTo(name: string): Promise<{ name: string }> {
    const sessions = parseSessions(await readRef(this.ctx, SESSIONS_REF))
    if (sessions[name] === undefined) throw new Error(`凭据里没有账号 ${name}`)
    await writeRef(this.ctx, ACTIVE_ACCOUNT_REF, name)
    this.logger.info(`[telegram] 已切换到账号 ${name}`)
    return { name }
  }

  /**
   * Store one session under a label, replacing any value already there.
   *
   * @param name - account label.
   * @param session - the StringSession.
   * @param [options] - whether to switch to it afterwards.
   * @returns the stored account.
   * @throws when the label or session is unusable.
   */
  async add(
    name: string,
    session: string,
    options: { makeActive?: boolean } = {},
  ): Promise<{ name: string }> {
    if (!isAccountLabel(name)) throw new Error('账号名只能包含字母、数字、下划线和短横线')
    if (typeof session !== 'string' || session.length < MIN_SESSION_LENGTH) throw new Error('会话字符串太短，不是有效的 StringSession')
    const sessions = parseSessions(await readRef(this.ctx, SESSIONS_REF))
    sessions[name] = session
    await writeRef(this.ctx, SESSIONS_REF, formatSessions(sessions))
    if (options.makeActive !== false) await writeRef(this.ctx, ACTIVE_ACCOUNT_REF, name)
    this.logger.info(`[telegram] 账号 ${name} 的会话已写入 DSH 凭据`)
    return { name }
  }

  /**
   * Remove one stored account.
   *
   * @param name - account label.
   * @returns resolves once the catalog stops listing it.
   */
  async remove(name: string): Promise<void> {
    const sessions = parseSessions(await readRef(this.ctx, SESSIONS_REF))
    if (sessions[name] === undefined) return
    delete sessions[name]
    await writeRef(this.ctx, SESSIONS_REF, formatSessions(sessions))
    const remaining = await this.#activeLabel(sessions)
    if (remaining !== null) await writeRef(this.ctx, ACTIVE_ACCOUNT_REF, remaining)
  }

  /**
   * Merge sessions found in the legacy files into the store.
   *
   * Existing stored values always win: a file left behind by an old installation must not replace
   * a session the operator already moved over.
   *
   * @returns what the merge did.
   */
  async importLegacy(): Promise<{ imported: string[]; alreadyStored: number }> {
    const projectDir = this.config.projectDir ?? process.cwd()
    const found: Record<string, string> = {}
    // Named files first: a session that appears in both places takes its proper label, and the
    // duplicate `state/session.txt` copy is dropped further down instead of naming it `default`.
    const dir = join(projectDir, 'state', 'accounts')
    const files = await readdir(dir).catch(() => [])
    for (const file of files) {
      if (!file.endsWith('.txt')) continue
      const content = await readFile(join(dir, file), 'utf8').catch(() => '')
      const session = content.trim()
      if (session.length < MIN_SESSION_LENGTH) continue
      found[file.slice(0, -'.txt'.length)] = session
    }
    const single = await readFile(join(projectDir, 'state', 'session.txt'), 'utf8').catch(() => '')
    if (single.trim().length >= MIN_SESSION_LENGTH && !Object.values(found).includes(single.trim())) {
      found.default = single.trim()
    }
    const sessions = parseSessions(await readRef(this.ctx, SESSIONS_REF))
    const seen = new Set(Object.values(sessions))
    const imported: string[] = []
    let alreadyStored = 0
    for (const [label, session] of Object.entries(found)) {
      if (sessions[label] !== undefined) {
        alreadyStored += 1
        continue
      }
      // `state/session.txt` usually duplicates one file in `state/accounts/`; importing it again
      // would list the same account twice under a second name.
      if (seen.has(session)) continue
      seen.add(session)
      sessions[label] = session
      imported.push(label)
    }
    if (imported.length > 0) {
      await writeRef(this.ctx, SESSIONS_REF, formatSessions(sessions))
      this.logger.info(`[telegram] 已把 ${imported.length} 个旧会话文件导入 DSH 凭据：${imported.join(', ')}`)
    }
    if (await readRef(this.ctx, ACTIVE_ACCOUNT_REF) === undefined) {
      const label = await this.#activeLabel(sessions)
      if (label !== null) await writeRef(this.ctx, ACTIVE_ACCOUNT_REF, label)
    }
    return { imported, alreadyStored }
  }

  /**
   * The catalog exactly as stored, without any health check.
   *
   * @returns the raw catalog.
   */
  async raw(): Promise<{ sessions: Record<string, string>; active: string }> {
    const sessions = parseSessions(await readRef(this.ctx, SESSIONS_REF))
    const stored = await readRef(this.ctx, ACTIVE_ACCOUNT_REF)
    return { sessions, active: typeof stored === 'string' ? stored : '' }
  }

  /**
   * Replace the catalog, writing only what actually changed.
   *
   * @param next - the new catalog.
   * @returns resolves once the store matches.
   */
  async replace(next: { sessions: Record<string, string>; active: string }): Promise<void> {
    const current = await this.raw()
    const sameSessions = formatSessions(current.sessions) === formatSessions(next.sessions)
    if (!sameSessions) await writeRef(this.ctx, SESSIONS_REF, formatSessions(next.sessions))
    if (next.active !== '' && current.active !== next.active) {
      await writeRef(this.ctx, ACTIVE_ACCOUNT_REF, next.active)
    }
  }

  /**
   * The label the store considers active: the stored pointer, else the only account, else `default`.
   *
   * @param sessions - the catalog.
   * @returns the active label, or null while the catalog is empty.
   */
  async #activeLabel(sessions: Record<string, string>): Promise<string | null> {
    const labels = Object.keys(sessions).sort()
    if (labels.length === 0) return null
    const stored = await readRef(this.ctx, ACTIVE_ACCOUNT_REF)
    if (typeof stored === 'string' && sessions[stored] !== undefined) return stored
    if (sessions.default !== undefined) return 'default'
    return labels[0]
  }
}
