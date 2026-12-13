/**
 * Browser half of the adapter: the API credential form, the QR sign-in panel, and the settings
 * entry on the bundle's row page.
 *
 * DSH serves one client bundle per package that declares `dsh.client`; the browser peer is this
 * entry, which `scripts/build-client.mts` bundles into `lib/client.js` inside the
 * `window.__ModuleLoader__.load({ id, factory, meta })` wrapper that registers it under the package
 * name. React and the UI primitives are resolved through the loader's `require` at runtime and are
 * never bundled.
 *
 * @module dsh-im-telegram-userbot/client
 */

import { ROW_KEY } from './constants.ts'
import { RowSection } from './row-section.ts'
import type { ClientContext } from './contract.ts'

/** Services this client half needs: the slot registry, the credentials remote, and the locale. */
export const inject: readonly string[] = ['slots', 'remote', 'remote.credentials', 'locale']

/**
 * Register the row's configuration page.
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
    name: 'plugins.row.config',
    key: ROW_KEY,
    inject: () => ({ ctx }),
  }, RowSection)), 'dsh-im-telegram-userbot: row page')
}
