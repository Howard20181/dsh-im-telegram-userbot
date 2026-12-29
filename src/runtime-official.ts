/**
 * Resolve the official Telegram packages from the running DSH installation.
 *
 * The desktop and source runtimes ship the adapter and store builds matching their own Cordis
 * and IM package versions. Prefer those copies when present so a DSH upgrade does not leave this
 * plugin loading an older official package; fall back to the bundled dependencies for CLI
 * scripts and installations that do not expose the official packages on disk.
 *
 * No official implementation is restated here: both loaders only import the official modules.
 *
 * @module dsh-im-telegram-userbot/runtime-official
 */

import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

/** Package name of the official Telegram adapter. */
export const ADAPTER_PACKAGE = '@deepseek-ai/cordis-plugin-im-adapter-telegram'

/** Package name of the official Telegram store. */
export const STORE_PACKAGE = '@deepseek-ai/dsh-im-telegram-store'

/** The official adapter module surface. */
export type OfficialAdapterModule = typeof import('@deepseek-ai/cordis-plugin-im-adapter-telegram')

/** The official store module surface. */
export type OfficialStoreModule = typeof import('@deepseek-ai/dsh-im-telegram-store')

/** One cached load per package and process. */
const loaded = new Map<string, Promise<unknown>>()

/** Import a package from the running DSH host installation, or return undefined. */
async function importFromHost<T>(specifier: string): Promise<T | undefined> {
  const hostEntry = process.argv[1]
  if (typeof hostEntry !== 'string' || hostEntry === '') return undefined
  try {
    const resolved = createRequire(hostEntry).resolve(specifier)
    return await import(pathToFileURL(resolved).href) as T
  } catch {
    // The host installation has no physical copy (for example a standalone CLI): use the fallback.
    return undefined
  }
}

/** Load one official package, preferring the host copy over the bundled dependency. */
function loadOfficial<T>(specifier: string): Promise<T> {
  let pending = loaded.get(specifier) as Promise<T> | undefined
  if (pending === undefined) {
    pending = (async () => {
      const fromHost = await importFromHost<T>(specifier)
      if (fromHost !== undefined) return fromHost
      return await import(specifier) as T
    })()
    loaded.set(specifier, pending)
  }
  return pending
}

/**
 * Load the official Telegram adapter module.
 *
 * @returns the module namespace, cached after the first call.
 */
export function loadOfficialAdapter(): Promise<OfficialAdapterModule> {
  return loadOfficial<OfficialAdapterModule>(ADAPTER_PACKAGE)
}

/**
 * Load the official Telegram store plugin module.
 *
 * @returns the module namespace, cached after the first call.
 */
export function loadOfficialStore(): Promise<OfficialStoreModule> {
  return loadOfficial<OfficialStoreModule>(STORE_PACKAGE)
}
