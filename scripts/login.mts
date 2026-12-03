/**
 * Authorize a Telegram account for the in-process transport and store the session string.
 *
 * Runs the real MTProto login (phone, code, optional two-step password) inside Node, so the
 * adapter needs neither a daemon nor the terminal afterwards.
 *
 * Usage: node scripts/login.mjs [--to PATH] [--force]
 *   credentials: DSH_TG_API_ID / DSH_TG_API_HASH when set, otherwise TG_API_ID / TG_API_HASH from
 *   the DSH credential store; the Plugins page is the usual place to set that pair.
 *
 * The written file is a migration input: the plugin imports it into `TG_SESSIONS` on its next
 * start and reads the credential store from then on.
 */

import { createInterface } from 'node:readline/promises'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { TelegramClient } from 'teleproto'
import { StringSession } from 'teleproto/sessions'

import { resolveApiCredentialsForScript } from '../lib/credentials.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const toIndex = args.indexOf('--to')
const to = resolve(toIndex >= 0 ? args[toIndex + 1] : join(ROOT, 'state', 'session.txt'))

/**
 * Resolve `api_id` / `api_hash` the same way the plugin does, minus the harness context.
 *
 * @returns {{ apiId: number, apiHash: string }} the credentials.
 */
function credentials() {
  const resolved = resolveApiCredentialsForScript()
  if (!Number.isFinite(resolved.apiId) || typeof resolved.apiHash !== 'string') {
    throw new Error('缺少 api_id / api_hash：在插件页 Telegram 卡片点「设置 API 凭据」，或设 DSH_TG_API_ID / DSH_TG_API_HASH')
  }
  return { apiId: resolved.apiId, apiHash: resolved.apiHash }
}

const { apiId, apiHash } = credentials()
const session = new StringSession('')
const client = new TelegramClient(session, apiId, apiHash, { connectionRetries: 3 })
const rl = createInterface({ input: process.stdin, output: process.stdout })

try {
  await client.start({
    phoneNumber: async () => (await rl.question('手机号（国际格式，如 +8613800000000）：')).trim(),
    password: async () => (await rl.question('两步验证密码：')).trim(),
    phoneCode: async () => (await rl.question('Telegram 收到的验证码：')).trim(),
    onError: error => { console.error('登录失败：', error?.message ?? error) },
  })
  const me = await client.getMe()
  const text = session.save()
  if (text === '') throw new Error('会话未保存：登录没有完成')
  await mkdir(dirname(to), { recursive: true })
  await writeFile(to, `${text}\n`, 'utf8')
  console.log(`登录成功：id=${me.id} username=${me.username ?? '-'}`)
  console.log(`会话已写入 ${to}`)
} finally {
  rl.close()
  await client.disconnect().catch(() => {})
}
