/**
 * Load the official Telegram adapter that belongs to the running DSH installation.
 *
 * DSH's desktop/runtime directory ships the adapter build matching its own Cordis and IM
 * packages. Prefer that copy so a DSH upgrade cannot leave this plugin carrying an older adapter
 * with incompatible peer packages; fall back to the bundled adapter for CLI scripts and
 * installations that do not expose the official copy.
 *
 * @module dsh-im-telegram-userbot/adapter-runtime
 */

import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

/** The official adapter package name. */
export const ADAPTER_PACKAGE = '@deepseek-ai/cordis-plugin-im-adapter-telegram'

/** The adapter module surface. */
export type AdapterModule = typeof import('@deepseek-ai/cordis-plugin-im-adapter-telegram')

/** One cached load per process. */
let loaded: Promise<AdapterModule> | undefined

/** Resolve and load the adapter, preferring the running DSH installation. */
async function importAdapter(): Promise<AdapterModule> {
  const hostEntry = process.argv[1]
  if (typeof hostEntry === 'string' && hostEntry !== '') {
    try {
      const resolved = createRequire(hostEntry).resolve(ADAPTER_PACKAGE)
      return await import(pathToFileURL(resolved).href) as AdapterModule
    } catch {
      // The host installation has no physical copy (for example a CLI script): use the fallback.
    }
  }
  return await import(ADAPTER_PACKAGE) as AdapterModule
}

/**
 * Load the official adapter module for this process.
 *
 * @returns the module namespace, cached after the first call.
 */
export function loadOfficialAdapter(): Promise<AdapterModule> {
  loaded ??= importAdapter()
  return loaded
}
