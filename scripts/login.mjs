/**
 * Authorize a Telegram account for the in-process transport and store the session string.
 *
 * Runs the real MTProto login (phone, code, optional two-step password) inside Node, so the
 * adapter needs neither a daemon nor the terminal afterwards.
 *
 * Usage: node scripts/login.mjs [--to PATH] [--force]
 *   credentials: DSH_TG_API_ID / DSH_TG_API_HASH, or state/telegram.env
 */

import { createInterface } from 'node:readline/promises'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { TelegramClient } from 'telegram'
import { StringSession } from 'telegram/sessions/index.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const toIndex = args.indexOf('--to')
const to = resolve(toIndex >= 0 ? args[toIndex + 1] : join(ROOT, 'state', 'session.txt'))

/** Read TG_API_ID / TG_API_HASH from the environment or the dotenv file. */
async function credentials() {
  let values = {}
  try {
    const text = await readFile(join(ROOT, 'state', 'telegram.env'), 'utf8')
    for (const line of text.split('\n')) {
      const match = /^\s*(TG_API_ID|TG_API_HASH)\s*=\s*(.+?)\s*$/.exec(line)
      if (match) values[match[1]] = match[2].replace(/^["']|["']$/g, '')
    }
  } catch {
    // The environment is enough.
  }
  const apiId = Number(process.env.DSH_TG_API_ID ?? values.TG_API_ID)
  const apiHash = process.env.DSH_TG_API_HASH ?? values.TG_API_HASH
  if (!Number.isFinite(apiId) || !apiHash) {
    throw new Error('TG_API_ID / TG_API_HASH 缺失：写入状态目录的 telegram.env，或设为环境变量')
  }
  return { apiId, apiHash }
}

const { apiId, apiHash } = await credentials()
const session = new StringSession('')
const client = new TelegramClient(session, apiId, apiHash, { connectionRetries: 3, useWSS: false })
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
