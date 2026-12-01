/**
 * The transport the adapter talks to: one implementation, MTProto inside the host process.
 *
 * @module dsh-im-telegram-userbot/transport
 */

export { TeleprotoTransport, TransportError } from './teleproto.ts'

import type { RowConfig } from '../config.ts'
import type { TransportConfig, TransportContext } from './teleproto.ts'
import { TeleprotoTransport } from './teleproto.ts'

/**
 * Build the transport for this account.
 *
 * @param config - resolved adapter configuration plus the credential resolver the plugin supplies.
 * @param ctx - the fields the transport reads from the plugin context.
 * @returns the transport instance.
 */
export function createTransport(config: RowConfig & TransportConfig, ctx: TransportContext): TeleprotoTransport {
  return new TeleprotoTransport(config, ctx)
}
