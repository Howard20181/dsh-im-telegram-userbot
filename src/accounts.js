/**
 * The account catalog behind the Plugins page card.
 *
 * One file per Telegram account lives under `state/accounts/`; `state/session.txt` is the one
 * the adapter currently runs as. Switching is a file copy, which the gramjs transport notices
 * and reconnects with — so the card can offer one button per prepared account and no terminal
 * is involved.
 *
 * @module dsh-im-telegram-userbot/accounts
 */

import { copyFile, mkdir, readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'

/** Shortest plausible StringSession; shorter files are scratch files, not accounts. */
const MIN_SESSION_LENGTH = 100

/** Read a session file, or '' when it is missing. */
async function readSession(path) {
  try {
    return (await readFile(path, 'utf8')).trim()
  } catch {
    return ''
  }
}

/** One prepared account. */
export class AccountCatalog {
  /**
   * @param {object} config - resolved adapter configuration.
   * @param {object} logger - logger with `warn`.
   */
  constructor(config, logger) {
    this.dir = join(config.projectDir, 'state', 'accounts')
    this.active = config.sessionStringFile
    this.logger = logger
  }

  /**
   * Every prepared account, with the one whose content matches the active session marked.
   *
   * @returns {Promise<Array<{ name: string, path: string, active: boolean }>>}
   */
  async list() {
    await mkdir(this.dir, { recursive: true })
    const files = (await readdir(this.dir)).filter(name => name.endsWith('.txt')).sort()
    const current = await readSession(this.active)
    const accounts = []
    for (const file of files) {
      const path = join(this.dir, file)
      const content = await readSession(path)
      // A stray empty or half-written file must not become a switch target.
      if (content.length < MIN_SESSION_LENGTH) continue
      accounts.push({ name: file.replace(/\.txt$/, ''), path, active: current !== '' && content === current })
    }
    return accounts
  }

  /**
   * Point the active session at one prepared account.
   *
   * @param {string} name - account name, without `.txt`.
   * @returns {Promise<{ name: string, path: string }>} the account now in effect.
   * @throws {Error} when the account does not exist or its session is empty.
   */
  async switchTo(name) {
    const path = join(this.dir, `${name}.txt`)
    const content = await readSession(path)
    if (content.length < MIN_SESSION_LENGTH) throw new Error(`账号 ${name} 没有可用的会话文件（${path}）`)
    await mkdir(join(this.active, '..'), { recursive: true })
    await copyFile(path, this.active)
    this.logger.info(`[telegram] 已切换到账号 ${name}`)
    return { name, path }
  }

  /**
   * Watch the catalog so the card can offer a button per account.
   *
   * @param {() => void} onChange - called after a burst of directory changes.
   * @returns {() => void} stops watching.
   */
  watch(onChange) {
    let closed = false
    let timer = null
    const schedule = () => {
      if (closed) return
      clearTimeout(timer)
      timer = setTimeout(() => { onChange() }, 600)
    }
    // `fs.watch` on a directory is not available on every filesystem; the card still works,
    // it just updates on the next refresh.
    let watcher = null
    void (async () => {
      try {
        await mkdir(this.dir, { recursive: true })
        const { watch } = await import('node:fs')
        watcher = watch(this.dir, schedule)
        watcher.on('error', () => { /* reported once by the failed refresh */ })
      } catch (error) {
        this.logger.warn(`[telegram] 无法监听账号目录：${error?.message ?? error}`)
      }
    })()
    return () => {
      closed = true
      clearTimeout(timer)
      watcher?.close()
    }
  }

  /** Whether any prepared account exists at all. */
  async any() {
    try {
      const stats = await stat(this.dir)
      if (!stats.isDirectory()) return false
      return (await this.list()).length > 0
    } catch {
      return false
    }
  }
}
