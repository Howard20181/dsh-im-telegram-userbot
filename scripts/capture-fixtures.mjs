/**
 * Capture daemon JSON as a test fixture.
 *
 * Starts the daemon through the adapter's own supervisor, reads one page of platform
 * history, and writes it to `tests/fixtures/messages.json`. Run it when the decode tests
 * need a payload recorded from the real Telegram API.
 *
 * Usage:
 *   node scripts/capture-fixtures.mjs [--chat -1001234567890] [--limit 20]
 *
 * Environment: `DSH_TG_SESSION`, `DSH_TG_PYTHON`, `DSH_TG_API_ID`, `DSH_TG_API_HASH`.
 */

import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { DaemonClient } from '../src/daemon.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const chatFlag = args.indexOf('--chat')
const limitFlag = args.indexOf('--limit')
const chatId = Number(chatFlag >= 0 ? args[chatFlag + 1] : '-1004449790609')
const limit = Number(limitFlag >= 0 ? args[limitFlag + 1] : 20)

const config = {
  account: 'fixture',
  sessionFile: process.env.DSH_TG_SESSION,
  apiId: Number(process.env.DSH_TG_API_ID),
  apiHash: process.env.DSH_TG_API_HASH,
  python: process.env.DSH_TG_PYTHON ?? join(ROOT, '.venv', 'Scripts', 'python.exe'),
  projectDir: ROOT,
  logFile: join(ROOT, 'logs', 'fixtures-daemon.log'),
  mediaDir: join(ROOT, 'state', 'media'),
  host: '127.0.0.1',
  port: 0,
  token: undefined,
  autostart: true,
  requestTimeoutMs: 30000,
  pollTimeoutMs: 5000,
  perChatRate: 1,
  globalRate: 5,
  eventBuffer: 100,
  debug: false,
}
assert.ok(config.sessionFile, 'DSH_TG_SESSION is required')
assert.ok(Number.isFinite(chatId), 'chatId must be numeric')

const logger = { info: console.log, warn: console.warn, error: console.error, debug: () => {} }
const client = new DaemonClient(config, { logger })
try {
  const status = await client.start()
  console.log(`daemon up, account ${status.me?.id}`)
  const page = await client.messages({ chatId, limit })
  const text = `${JSON.stringify(page, null, 2)}\n`
  const target = join(ROOT, 'tests', 'fixtures', 'messages.json')
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, text, 'utf8')
  console.log(`wrote ${page.messages.length} messages to ${target}`)
} finally {
  await client.shutdown()
}
