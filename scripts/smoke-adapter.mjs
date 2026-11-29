/**
 * Adapter smoke test against the real Telegram account.
 *
 * Boots a bare Cordis context with the Satori core and this adapter (no dsh-im, no loader),
 * waits for the session, then exercises the whole core pipeline against the real daemon:
 * a formatted text message, an inline-`data:` image, a quoted reply, and deletion.
 *
 * Not part of `npm test`: it needs the authorized session, the interpreter with Telethon and
 * a chat the account may post to.
 *
 * Usage:
 *   node scripts/smoke-adapter.mjs [--chat -1001234567890] [--keep]
 *
 * Environment: `DSH_TG_TRANSPORT` (`gramjs` by default, `daemon` for the Python transport),
 * `DSH_TG_API_ID`, `DSH_TG_API_HASH` (or `DSH_TG_ENV_FILE` pointing at a dotenv file holding
 * `TG_API_ID` / `TG_API_HASH`), and for the daemon transport `DSH_TG_SESSION` / `DSH_TG_PYTHON`.
 */

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { Context } from '@deepseek-ai/cordis'
import Http from '@deepseek-ai/cordis-plugin-http'
import Satori, { Status, h } from '@deepseek-ai/cordis-plugin-im-core'

import TelegramBot from '../src/index.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_CHAT = '-1004449790609'

/** Read `KEY=VALUE` lines without printing the values. */
async function readDotenv(path) {
  const values = {}
  const text = await readFile(path, 'utf8').catch(() => '')
  for (const line of text.split('\n')) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+?)\s*$/.exec(line)
    if (match) values[match[1]] = match[2].replace(/^["']|["']$/g, '')
  }
  return values
}

/** A 1×1 PNG, so the image path needs no network and no `file:` support. */
const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

/** Poll until the bot reports ONLINE. */
async function waitOnline(ctx, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const bot = ctx.bots[0]
    if (bot !== undefined && bot.status === Status.ONLINE) return bot
    if (bot !== undefined && bot.fiber?.state === 3) {
      await bot.fiber.await().catch(error => { throw new Error(`the adapter failed to start: ${error?.message ?? error}`) })
    }
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  throw new Error('the adapter never reached ONLINE')
}

const args = process.argv.slice(2)
const chatFlag = args.indexOf('--chat')
const chatId = chatFlag >= 0 ? String(args[chatFlag + 1]) : DEFAULT_CHAT
const keep = args.includes('--keep')

const dotenv = process.env.DSH_TG_ENV_FILE === undefined
  ? {}
  : await readDotenv(process.env.DSH_TG_ENV_FILE)
const config = {
  transport: process.env.DSH_TG_TRANSPORT ?? 'gramjs',
  account: process.env.DSH_TG_ACCOUNT ?? 'default',
  sessionStringFile: join(ROOT, 'state', 'session.txt'),
  sessionFile: process.env.DSH_TG_SESSION,
  apiId: Number(process.env.DSH_TG_API_ID ?? dotenv.TG_API_ID),
  apiHash: process.env.DSH_TG_API_HASH ?? dotenv.TG_API_HASH,
  python: process.env.DSH_TG_PYTHON ?? join(ROOT, '.venv', 'Scripts', 'python.exe'),
  logFile: join(ROOT, 'logs', 'smoke-daemon.log'),
  pollTimeoutMs: 5000,
  debug: true,
}
assert.ok(Number.isFinite(config.apiId), 'DSH_TG_API_ID is required')
assert.ok(config.transport !== 'daemon' || config.sessionFile !== undefined, 'DSH_TG_SESSION is required for the daemon transport')

const ctx = new Context()
const created = []
try {
  await ctx.plugin(Http, { timeout: 120_000 })
  await ctx.plugin(Satori)
  await ctx.plugin(TelegramBot, config)
  const bot = await waitOnline(ctx)
  console.log(`online as ${bot.sid} (id=${bot.id})`)

  const target = { chat: { id: chatId, type: 'group' } }

  const text = await bot.send(target, h(
    'message',
    h('p', 'DSH Telegram userbot smoke: ', h('b', 'bold'), ', ', h('code', 'code'), ', ', h('a', { href: 'https://example.com' }, 'link')),
  ))
  console.log('text part', text.handle.parts[0].id, 'mode', text.handle.mode, 'report', JSON.stringify(text.report))
  created.push(text.handle)

  const image = await bot.send(target, h(
    'message',
    h('p', 'image below'),
    h('p', h('img', { src: `data:image/png;base64,${PIXEL}`, alt: 'pixel.png' })),
  ))
  console.log('image parts', image.handle.parts.map(part => `${part.id}:${part.kind}`).join(','))
  created.push(image.handle)

  const reply = await bot.send(
    target,
    h('message', h('quote', { id: text.handle.parts[0].id }), h('p', 'quoted reply')),
  )
  console.log('reply part', reply.handle.parts[0].id)
  created.push(reply.handle)

  if (!keep) {
    for (const handle of created) await bot.delete(handle)
    console.log('deleted', created.map(handle => handle.parts[0].id).join(','))
  }
  console.log('SMOKE OK')
} finally {
  await ctx.fiber.dispose()
}
