/**
 * Import an existing Telethon SQLite session into the teleproto `StringSession` file the
 * adapter reads, so switching transports needs no re-login.
 *
 * teleproto decodes the same dc / address / port / auth_key layout Telethon stores, so the
 * conversion is a straight re-encoding of the `sessions` row.
 *
 * Usage: node scripts/import-session.mjs [--from PATH] [--to PATH]
 *   --from  Telethon session file (default: state/user.session)
 *   --to    StringSession file to write (default: state/session.txt)
 */

import { DatabaseSync } from 'node:sqlite'
import { copyFile, mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const argOf = (name, fallback) => {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : fallback
}
const from = resolve(argOf('--from', join(ROOT, 'state', 'user.session')))
const to = resolve(argOf('--to', join(ROOT, 'state', 'session.txt')))

/** Encode one Telethon `sessions` row as a teleproto StringSession. */
function encode({ dcId, address, port, authKey }) {
  const addressBuffer = Buffer.from(address, 'latin1')
  const lengthBuffer = Buffer.alloc(2)
  lengthBuffer.writeInt16BE(addressBuffer.length, 0)
  const portBuffer = Buffer.alloc(2)
  portBuffer.writeInt16BE(port, 0)
  const payload = Buffer.concat([
    Buffer.from([dcId]),
    lengthBuffer,
    addressBuffer,
    portBuffer,
    Buffer.from(authKey),
  ])
  // Version prefix `1` selects teleproto' own decoder; its Telethon branch reads this layout.
  return `1${payload.toString('base64')}`
}

// A copy is opened read-only: Telethon may hold the original, and a live SQLite file cannot
// always be opened immutable.
const copy = `${from}.import-copy`
await copyFile(from, copy)
let row
try {
  const db = new DatabaseSync(copy, { readOnly: true })
  row = db.prepare('SELECT dc_id, server_address, port, auth_key FROM sessions').get()
  db.close()
} finally {
  await rm(copy, { force: true })
}
if (row === undefined) throw new Error(`no session row in ${from}`)

const session = encode({
  dcId: Number(row.dc_id),
  address: String(row.server_address),
  port: Number(row.port),
  authKey: row.auth_key,
})
await mkdir(dirname(to), { recursive: true })
await writeFile(to, `${session}\n`, 'utf8')
console.log(`imported dc=${row.dc_id} ${row.server_address}:${row.port} key=${row.auth_key.length}B`)
console.log(`wrote ${to} (${session.length} chars)`)
