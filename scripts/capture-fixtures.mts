/**
 * Capture platform JSON as a test fixture.
 *
 * Connects the transport, reads one page of platform history, and writes it to
 * `tests/fixtures/messages.json`. Run it when the decode tests need a payload recorded from the
 * real Telegram API.
 *
 * Usage:
 *   node scripts/capture-fixtures.mjs [--chat -1001234567890] [--limit 20]
 *
 * Environment: `DSH_TG_API_ID`, `DSH_TG_API_HASH` (or `DSH_TG_ENV_FILE`).
 */

import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { TeleprotoTransport } from '../lib/transport/teleproto.js'
import { resolveApiCredentialsForScript } from '../lib/credentials.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const chatFlag = args.indexOf('--chat')
const limitFlag = args.indexOf('--limit')
const chatId = Number(chatFlag >= 0 ? args[chatFlag + 1] : '-1001234567890')
const limit = Number(limitFlag >= 0 ? args[limitFlag + 1] : 20)

/** Read `KEY=VALUE` lines without printing the values. */
async function readDotenv(path) {
  const values: Record<string, string> = {}
  const text = await readFile(path, 'utf8').catch(() => '')
  for (const line of text.split('\n')) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+?)\s*$/.exec(line)
    if (match) values[match[1]] = match[2].replace(/^["']|["']$/g, '')
  }
  return values
}

const dotenv: Record<string, string> = process.env.DSH_TG_ENV_FILE === undefined
  ? {}
  : await readDotenv(process.env.DSH_TG_ENV_FILE)
const resolvedApi = process.env.DSH_TG_ENV_FILE === undefined
  ? resolveApiCredentialsForScript({ projectDir: ROOT })
  : { apiId: Number(dotenv.TG_API_ID), apiHash: dotenv.TG_API_HASH, source: 'dotenv' }
const config = {
  account: 'fixture',
  sessionStringFile: join(ROOT, 'state', 'session.txt'),
  apiId: process.env.DSH_TG_API_ID === undefined ? resolvedApi.apiId : Number(process.env.DSH_TG_API_ID),
  apiHash: process.env.DSH_TG_API_HASH ?? resolvedApi.apiHash,
  projectDir: ROOT,
  pollTimeoutMs: 5000,
  eventBuffer: 100,
}
assert.ok(Number.isFinite(config.apiId), 'api_id / api_hash 未配置：在插件页 Telegram 卡片设置，或设 DSH_TG_API_ID / DSH_TG_API_HASH')
assert.ok(Number.isFinite(chatId), 'chatId must be numeric')

const logger = { info: console.log, warn: console.warn, error: console.error, debug: () => {} }
const transport = new TeleprotoTransport(config, { logger })
try {
  const status = await transport.start()
  assert.ok(status.me !== null, status.error || 'the session is not authorized')
  console.log(`connected as ${status.me.id}`)
  const page = await transport.messages({ chatId, limit })
  const text = `${JSON.stringify(page, null, 2)}\n`
  const target = join(ROOT, 'tests', 'fixtures', 'messages.json')
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, text, 'utf8')
  console.log(`wrote ${page.messages.length} messages to ${target}`)
} finally {
  await transport.stop()
}
