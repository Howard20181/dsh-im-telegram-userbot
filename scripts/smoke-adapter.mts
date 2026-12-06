/**
 * Adapter smoke test against the real Telegram account.
 *
 * Boots a bare Cordis context with the Satori core, the official Telegram adapter and this
 * package's grant store, waits for the account to come online, then exercises the core pipeline
 * against the real account: a formatted text message, an inline-`data:` image, a quoted reply, and
 * deletion.
 *
 * Not part of `npm test`: it needs a stored grant and a chat the account may post to.
 *
 * Usage:
 *   node scripts/smoke-adapter.mjs [--chat -1001234567890] [--keep]
 *
 * Credentials and the grant come from the DSH credential document; `DSH_TG_API_ID` /
 * `DSH_TG_API_HASH` override the application pair, and `TG_ACTIVE_ACCOUNT` picks the account.
 */

import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { Context } from '@deepseek-ai/cordis'
import Http from '@deepseek-ai/cordis-plugin-http'
import Satori, { Status, h } from '@deepseek-ai/cordis-plugin-im-core'
import TelegramBot, { type TelegramConfig } from '@deepseek-ai/cordis-plugin-im-adapter-telegram'

import { resolveApiCredentialsForScript } from '../lib/credentials.js'
import { createStore } from '../lib/grant.js'
import { sessionStringFromGrant } from '../lib/session-string.js'
import { createCredentialService, resolveAccount } from './mtcute-client.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_CHAT = '-1001234567890'

/** A 1×1 PNG, so the image path needs no network and no `file:` support. */
const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

/**
 * Poll until the bot reports ONLINE.
 *
 * @returns the bot.
 */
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

const resolvedApi = resolveApiCredentialsForScript()
const apiId = process.env.DSH_TG_API_ID === undefined ? resolvedApi.apiId : Number(process.env.DSH_TG_API_ID)
const apiHash = process.env.DSH_TG_API_HASH ?? resolvedApi.apiHash
assert.ok(Number.isFinite(apiId), 'api_id / api_hash 未配置：在插件页本插件的行上点「配置」，或设 DSH_TG_API_ID / DSH_TG_API_HASH')

const account = resolveAccount()
const session = sessionStringFromGrant(account.grant, account.userId)
assert.ok(session !== undefined, `账号 ${account.userId} 的授权记录没有可用的主数据中心或密钥`)

// Cordis validates this row against the adapter's own schema, which fills every field left out.
const config = {
  apiId,
  apiHash,
  account: { type: 'user', session },
} as TelegramConfig

const ctx = new Context()
const created = []
try {
  await ctx.plugin(Http, { timeout: 120_000 })
  await ctx.plugin(Satori)
  // The adapter stores the account's peer cache and callbacks through `telegram-store`; outside a
  // profile this process-local store hands it the grant and keeps everything else in memory.
  ctx.provide('telegram-store', createStore(createCredentialService(account)))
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
