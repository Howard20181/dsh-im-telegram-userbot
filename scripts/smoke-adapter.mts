/**
 * Adapter smoke test against the real Telegram account.
 *
 * Boots a bare Cordis context with the Satori core and this adapter (no dsh-im, no loader),
 * waits for the session, then exercises the whole core pipeline against the real account:
 * a formatted text message, an inline-`data:` image, a quoted reply, and deletion.
 *
 * Not part of `npm test`: it needs an authorized session and a chat the account may post to.
 *
 * Usage:
 *   node scripts/smoke-adapter.mjs [--chat -1001234567890] [--keep]
 *
 * Credentials and the session come from the DSH credential store; `DSH_TG_API_ID` /
 * `DSH_TG_API_HASH` override the pair, and `TG_*` variables in the environment override the rest.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { Context } from '@deepseek-ai/cordis'
import Http from '@deepseek-ai/cordis-plugin-http'
import Satori, { Status, h } from '@deepseek-ai/cordis-plugin-im-core'

import TelegramBot from '../lib/index.js'
import { parseCredentialRefs, resolveApiCredentialsForScript } from '../lib/credentials.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_CHAT = '-1001234567890'

// A bare Cordis context mounts no credential service, so the document's values reach the adapter
// through the environment the store itself would layer.
const credentialRefs = (() => {
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  try {
    return parseCredentialRefs(readFileSync(join(home, '.credentials.yaml'), 'utf8'))
  } catch {
    return {}
  }
})()
for (const ref of ['TG_API_ID', 'TG_API_HASH', 'TG_SESSIONS', 'TG_ACTIVE_ACCOUNT']) {
  if (process.env[ref] === undefined && credentialRefs[ref] !== undefined) process.env[ref] = credentialRefs[ref]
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

const resolvedApi = resolveApiCredentialsForScript()
const config = {
  account: process.env.DSH_TG_ACCOUNT ?? 'default',
  apiId: process.env.DSH_TG_API_ID === undefined ? resolvedApi.apiId : Number(process.env.DSH_TG_API_ID),
  apiHash: process.env.DSH_TG_API_HASH ?? resolvedApi.apiHash,
  logFile: join(ROOT, 'logs', 'smoke-adapter.log'),
  pollTimeoutMs: 5000,
  debug: true,
}
assert.ok(Number.isFinite(config.apiId), 'api_id / api_hash 未配置：在插件页本插件的行上点「配置」，或设 DSH_TG_API_ID / DSH_TG_API_HASH')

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
