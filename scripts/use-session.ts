/**
 * Switch the Telegram account the adapter runs as.
 *
 * Copies one prepared session over the active session file. The adapter watches that file and
 * reconnects on its own, so the switch needs no DSH restart.
 *
 * Usage:
 *   node scripts/use-session.mjs --list                     # sessions available in state/accounts/
 *   node scripts/use-session.mjs work                       # switch to state/accounts/work.txt
 *   node scripts/use-session.mjs --file path/to/session.txt # switch to any session string file
 *   node scripts/use-session.mjs --from-telethon other.session   # import, then switch
 *
 * Prepare a session for another account with `node scripts/login.mjs --to state/accounts/work.txt`
 * (that is the "add an account" step), or import an existing Telethon file with
 * `node scripts/import-session.mjs --from other.session --to state/accounts/work.txt`.
 */

import { copyFile, mkdir, readdir, readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const ACTIVE = join(ROOT, 'state', 'session.txt')
const ACCOUNTS = join(ROOT, 'state', 'accounts')
const args = process.argv.slice(2)

async function list() {
  await mkdir(ACCOUNTS, { recursive: true })
  const files = (await readdir(ACCOUNTS)).filter(name => name.endsWith('.txt')).sort()
  if (files.length === 0) {
    console.log(`state/accounts/ 里还没有备好的会话。`)
    console.log('准备一个：node scripts/login.mjs --to state/accounts/<名字>.txt')
    return
  }
  const active = (await readFile(ACTIVE, 'utf8').catch(() => '')).trim()
  for (const name of files) {
    const path = join(ACCOUNTS, name)
    const text = (await readFile(path, 'utf8')).trim()
    console.log(`${text === active ? '*' : ' '} ${name.replace(/\.txt$/, '')}`)
  }
  console.log('\n* = 当前生效；切换：node scripts/use-session.mjs <名字>')
}

/** Copy one session over the active file. */
async function use(file) {
  const text = (await readFile(file, 'utf8')).trim()
  if (text === '') throw new Error(`${file} 是空的`)
  await mkdir(dirname(ACTIVE), { recursive: true })
  await copyFile(file, ACTIVE)
  console.log(`已切换：${file}`)
  console.log(`生效文件：${ACTIVE}（适配器会自动重连；日志里应出现 switched to <id>）`)
}

if (args.includes('--list') || args.length === 0) {
  await list()
} else {
  const fileIndex = args.indexOf('--file')
  const telethonIndex = args.indexOf('--from-telethon')
  if (telethonIndex >= 0) {
    const source = resolve(args[telethonIndex + 1])
    const { execFileSync } = await import('node:child_process')
    execFileSync(process.execPath, [join(ROOT, 'scripts', 'import-session.mjs'), '--from', source, '--to', ACTIVE], {
      stdio: 'inherit',
    })
    console.log(`已切换：${source}（由 Telethon 会话导入）`)
  } else if (fileIndex >= 0) {
    await use(resolve(args[fileIndex + 1]))
  } else {
    const name = args[0]
    const candidate = name.endsWith('.txt') ? join(ACCOUNTS, name) : join(ACCOUNTS, `${name}.txt`)
    await use(candidate)
  }
}
