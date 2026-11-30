/**
 * The transport the adapter talks to: one implementation, MTProto inside the host process.
 *
 * @module dsh-im-telegram-userbot/transport
 */

export { GramjsTransport, TransportError } from './gramjs.ts'

import { GramjsTransport } from './gramjs.ts'

/**
 * Build the transport for this account.
 *
 * @param {object} config - resolved adapter configuration.
 * @param {object} ctx - plugin context.
 * @returns {GramjsTransport} the transport instance.
 */
export function createTransport(config, ctx) {
  return new GramjsTransport(config, ctx)
}
