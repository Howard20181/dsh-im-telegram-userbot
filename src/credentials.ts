/**
 * Telegram application credentials, stored where DSH stores every other secret.
 *
 * `api_id` and `api_hash` identify the application, not the account: they are the same for every
 * account this installation signs in, and losing them costs a trip to my.telegram.org rather than
 * a new login. They live in the harness credential store (`.credentials.yaml` under the DSH home),
 * which the Plugins page can write, and never in a configuration file or the repository.
 *
 * Resolution order, highest first:
 *
 * ```text
 * row config apiId / apiHash      (an operator pinned them in cordis.yml)
 * > harness credential store      (the Plugins page writes here)
 * > process environment           (CI, one-shot compositions)
 * > state/telegram.env            (legacy dotenv; still read so old installs keep working)
 * ```
 *
 * @module dsh-im-telegram-userbot/credentials
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/** Credential reference holding the application id. */
export const API_ID_REF = 'TG_API_ID'

/** Credential reference holding the application hash. */
export const API_HASH_REF = 'TG_API_HASH'

/** An application id is the decimal number my.telegram.org displays. */
const API_ID_PATTERN = /^\d{5,10}$/

/** An application hash is 32 hexadecimal characters. */
const API_HASH_PATTERN = /^[0-9a-fA-F]{32}$/

/** Where a resolved pair came from; `none` means every source was empty. */
export type CredentialSource = 'config' | 'credentials' | 'dotenv' | 'env' | 'dsh-credentials' | 'none'

/** The application credential pair, resolved but possibly incomplete. */
export interface ResolvedApiCredentials {
  /** Decimal application id, absent while unconfigured. */
  apiId?: number
  /** 32-character hexadecimal application hash, absent while unconfigured. */
  apiHash?: string
  /** Which source answered. */
  source: CredentialSource
}

/** Row configuration fields this module reads. */
export interface CredentialConfig {
  /** `api_id` pinned in the row; wins over every store. */
  apiId?: string | number
  /** `api_hash` pinned in the row. */
  apiHash?: string
  /** Directory holding the legacy `state/telegram.env`. */
  projectDir?: string
}

/** The harness credential service calls made by this package. */
export interface CredentialService {
  /** @param ref - credential reference name. @returns the stored value, if any. */
  resolve(ref: string): Promise<{ value?: string } | undefined>
  /** @param ref - credential reference name. @returns whether the ref is set and writable. */
  describe(ref: string): Promise<{ writable?: boolean }>
  /** @param ref - credential reference name. @param value - plaintext value. */
  set(ref: string, value: string): Promise<void>
  /** @param ref - credential reference name. */
  unset(ref: string): Promise<void>
}

/**
 * The part of a Cordis context this package uses: named service lookup.
 *
 * Deliberately structural rather than the full `Context`, so tests can stand in a two-line object
 * and so no module here depends on the Cordis type graph.
 */
export interface ServiceContext {
  /** @param name - service name. @returns the mounted service, or undefined. */
  get(name: string): unknown
}

/**
 * Read the mounted credential service.
 *
 * @param ctx - plugin context, which may be absent when a helper runs outside the harness.
 * @returns the service, or undefined when the profile mounts none.
 */
export function credentialService(ctx: ServiceContext | undefined): CredentialService | undefined {
  if (typeof ctx?.get !== 'function') return undefined
  return ctx.get('credentials') as CredentialService | undefined
}

/**
 * Whether a value could be an application id.
 *
 * @param value - candidate.
 * @returns true when it is all digits and the right length.
 */
export function isApiId(value: unknown): boolean {
  return typeof value === 'string'
    ? API_ID_PATTERN.test(value.trim())
    : Number.isInteger(value) && API_ID_PATTERN.test(String(value))
}

/**
 * Whether a value could be an application hash.
 *
 * @param value - candidate.
 * @returns true when it is 32 hex characters.
 */
export function isApiHash(value: unknown): boolean {
  return typeof value === 'string' && API_HASH_PATTERN.test(value.trim())
}

/**
 * Read the legacy dotenv file, if this installation still has one.
 *
 * @param projectDir - the adapter's project directory.
 * @returns whatever the file holds.
 */
function readLegacyDotenv(projectDir: string): { apiId?: string; apiHash?: string } {
  try {
    const text = readFileSync(join(projectDir, 'state', 'telegram.env'), 'utf8')
    const values: Record<string, string> = {}
    for (const line of text.split('\n')) {
      const match = /^\s*(TG_API_ID|TG_API_HASH)\s*=\s*(.+?)\s*$/.exec(line)
      if (match) values[match[1]] = match[2].replace(/^["']|["']$/g, '')
    }
    return { apiId: values.TG_API_ID, apiHash: values.TG_API_HASH }
  } catch {
    return {}
  }
}

/**
 * Resolve one reference through the mounted credential service, falling back to the process
 * environment when no service is mounted.
 *
 * A mounted service is authoritative: it layers the environment itself, so asking it twice would
 * only make the precedence harder to reason about.
 *
 * @param ctx - plugin context, which may provide `credentials`.
 * @param ref - credential reference.
 * @returns the value, or undefined while unconfigured.
 */
async function resolveRef(ctx: ServiceContext | undefined, ref: string): Promise<string | undefined> {
  const credentials = credentialService(ctx)
  if (credentials !== undefined) {
    const resolved = await credentials.resolve(ref)
    return resolved?.value
  }
  const ambient = process.env[ref]
  return ambient === undefined || ambient === '' ? undefined : ambient
}

/**
 * Whether a context can reach the harness credential service.
 *
 * @param ctx - plugin context.
 * @returns true when `ctx.get('credentials')` answers with a service.
 */
export function isCredentialService(ctx: ServiceContext | undefined): boolean {
  return credentialService(ctx) !== undefined
}

/**
 * Resolve the application credentials for a connection attempt.
 *
 * Called before every connect, so a value saved on the Plugins page reaches the next attempt
 * without restarting the plugin.
 *
 * @param ctx - plugin context.
 * @param config - row configuration (`apiId`, `apiHash`, `projectDir`).
 * @returns the credentials.
 */
export async function resolveApiCredentials(
  ctx: ServiceContext | undefined,
  config: CredentialConfig = {},
): Promise<ResolvedApiCredentials> {
  if (config.apiId !== undefined && isApiId(config.apiId) && isApiHash(config.apiHash)) {
    return { apiId: Number(config.apiId), apiHash: String(config.apiHash), source: 'config' }
  }
  const storedId = await resolveRef(ctx, API_ID_REF)
  const storedHash = await resolveRef(ctx, API_HASH_REF)
  if (isApiId(storedId) && isApiHash(storedHash)) {
    return { apiId: Number(storedId), apiHash: storedHash as string, source: 'credentials' }
  }
  const legacy = readLegacyDotenv(config.projectDir ?? process.cwd())
  if (isApiId(legacy.apiId) && isApiHash(legacy.apiHash)) {
    return { apiId: Number(legacy.apiId), apiHash: legacy.apiHash as string, source: 'dotenv' }
  }
  return { apiId: undefined, apiHash: undefined, source: 'none' }
}

/**
 * Report whether the application credentials are configured, without reading the values, plus
 * whether the current source can be rewritten from the Plugins page.
 *
 * @param ctx - plugin context.
 * @param config - row configuration.
 * @returns the state.
 */
export async function describeApiCredentials(
  ctx: ServiceContext | undefined,
  config: CredentialConfig = {},
): Promise<{ configured: boolean; source: CredentialSource; writable: boolean }> {
  const credentials = credentialService(ctx)
  let writable = false
  if (credentials !== undefined) {
    try {
      const info = await credentials.describe(API_ID_REF)
      writable = info.writable === true
    } catch {
      writable = false
    }
  }
  const resolved = await resolveApiCredentials(ctx, config)
  return {
    configured: resolved.apiId !== undefined && resolved.apiHash !== undefined,
    source: resolved.source,
    writable,
  }
}

/**
 * Store both application credentials in the harness credential store.
 *
 * Validation happens before any write, so a typo cannot leave the pair half-saved.
 *
 * @param ctx - plugin context providing `credentials`.
 * @param values - the pair to store.
 * @returns resolves once both are written.
 * @throws when the service is absent, or either value has the wrong format.
 */
export async function storeApiCredentials(
  ctx: ServiceContext | undefined,
  values: { apiId?: string | number; apiHash?: string },
): Promise<void> {
  const credentials = credentialService(ctx)
  if (credentials === undefined) {
    throw new Error('当前 profile 没有挂载 DSH 凭据服务，无法保存 api_id / api_hash')
  }
  const apiId = String(values.apiId ?? '').trim()
  const apiHash = String(values.apiHash ?? '').trim()
  if (!isApiId(apiId)) throw new Error('api_id 应该是 my.telegram.org 上显示的 5–10 位数字')
  if (!isApiHash(apiHash)) throw new Error('api_hash 应该是 32 位十六进制字符')
  await credentials.set(API_ID_REF, apiId)
  await credentials.set(API_HASH_REF, apiHash)
}

/**
 * Remove both application credentials from the harness credential store.
 *
 * @param ctx - plugin context providing `credentials`.
 * @returns resolves once both are removed.
 */
export async function clearApiCredentials(ctx: ServiceContext | undefined): Promise<void> {
  const credentials = credentialService(ctx)
  if (credentials === undefined) return
  await credentials.unset(API_ID_REF)
  await credentials.unset(API_HASH_REF)
}

/**
 * Parse the `refs:` block of a DSH credentials document.
 *
 * The document is YAML owned by another package, and this module only needs two scalar entries
 * from one mapping. Malformed input yields no values rather than a partial guess.
 *
 * @param text - the credentials document.
 * @returns reference to value.
 */
export function parseCredentialRefs(text: string): Record<string, string> {
  const refs: Record<string, string> = {}
  let inside = false
  for (const line of String(text).split('\n')) {
    if (/^refs:\s*$/.test(line)) {
      inside = true
      continue
    }
    if (!inside) continue
    if (/^\S/.test(line)) break
    const match = /^\s{2}([A-Za-z_][A-Za-z0-9_]*):\s*(.*?)\s*$/.exec(line)
    if (match === null) continue
    const value = match[2].replace(/^["']|["']$/g, '')
    if (value !== '') refs[match[1]] = value
  }
  return refs
}

/** Locations a command-line script resolves credentials from. */
export interface ScriptCredentialOptions {
  /** DSH home holding `.credentials.yaml`; defaults to `$DSH_HOME` or `~/.dsh`. */
  dshHome?: string
  /** Environment to read; defaults to `process.env`. */
  env?: Record<string, string | undefined>
  /** Directory holding the legacy `state/telegram.env`. */
  projectDir?: string
}

/**
 * Resolve credentials for a command-line script, which runs outside the harness and has no
 * context: the DSH credential store first, then the environment, then the legacy dotenv.
 *
 * @param options - locations.
 * @returns the credentials.
 */
export function resolveApiCredentialsForScript(options: ScriptCredentialOptions = {}): ResolvedApiCredentials {
  const env = options.env ?? process.env
  if (isApiId(env.DSH_TG_API_ID) && isApiHash(env.DSH_TG_API_HASH)) {
    return { apiId: Number(env.DSH_TG_API_ID), apiHash: env.DSH_TG_API_HASH, source: 'env' }
  }
  const home = options.dshHome ?? env.DSH_HOME ?? join(process.env.USERPROFILE ?? process.env.HOME ?? '.', '.dsh')
  let refs: Record<string, string> = {}
  try {
    refs = parseCredentialRefs(readFileSync(join(home, '.credentials.yaml'), 'utf8'))
  } catch {
    refs = {}
  }
  if (isApiId(refs[API_ID_REF]) && isApiHash(refs[API_HASH_REF])) {
    return { apiId: Number(refs[API_ID_REF]), apiHash: refs[API_HASH_REF], source: 'dsh-credentials' }
  }
  if (isApiId(env[API_ID_REF]) && isApiHash(env[API_HASH_REF])) {
    return { apiId: Number(env[API_ID_REF]), apiHash: env[API_HASH_REF], source: 'env' }
  }
  const legacy = readLegacyDotenv(options.projectDir ?? process.cwd())
  if (isApiId(legacy.apiId) && isApiHash(legacy.apiHash)) {
    return { apiId: Number(legacy.apiId), apiHash: legacy.apiHash as string, source: 'dotenv' }
  }
  return { apiId: undefined, apiHash: undefined, source: 'none' }
}
