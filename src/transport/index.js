/**
 * Transport selection: the adapter talks to one interface, and the row config picks the
 * implementation. `gramjs` runs MTProto inside the host process; `daemon` uses the Python
 * Telethon process over loopback HTTP.
 *
 * @module dsh-im-telegram-userbot/transport
 */

import { DaemonTransport } from './daemon.js'
import { GramjsTransport, TransportError } from './gramjs.js'

export { DaemonTransport } from './daemon.js'
export { GramjsTransport, TransportError } from './gramjs.js'

/**
 * Build the transport the row asked for.
 *
 * @param {object} config - resolved adapter configuration (`transport` decides).
 * @param {object} ctx - plugin context.
 * @returns {DaemonTransport | GramjsTransport} the transport instance.
 * @throws {TransportError} for an unknown transport name.
 */
export function createTransport(config, ctx) {
  switch (config.transport) {
    case 'gramjs': return new GramjsTransport(config, ctx)
    case 'daemon': return new DaemonTransport(config, ctx)
    default: throw new TransportError('bad_request', `unknown transport "${config.transport}"`)
  }
}
