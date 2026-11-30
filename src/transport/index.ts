/**
 * The transport the adapter talks to: one implementation, MTProto inside the host process.
 *
 * @module dsh-im-telegram-userbot/transport
 */

export { GramjsTransport, TransportError } from './gramjs.ts'

import type { RowConfig } from '../config.ts'
import type { TransportConfig, TransportContext } from './gramjs.ts'
import { GramjsTransport } from './gramjs.ts'

/**
 * Build the transport for this account.
 *
 * @param config - resolved adapter configuration plus the credential resolver the plugin supplies.
 * @param ctx - the fields the transport reads from the plugin context.
 * @returns the transport instance.
 */
export function createTransport(config: RowConfig & TransportConfig, ctx: TransportContext): GramjsTransport {
  return new GramjsTransport(config, ctx)
}
