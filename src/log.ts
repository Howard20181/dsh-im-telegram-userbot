/**
 * Operator-facing log file.
 *
 * A profile's own log sink is not reachable from a plugin, and a background protocol failure
 * (a refused connect, an unparsable update) has no other trace. This appender writes one line
 * per event to a file the operator can tail, and keeps the profile logger as the fallback.
 *
 * @module dsh-im-telegram-userbot/log
 */

import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

/** A logger that tees to a file; every method is safe to call synchronously. */
export class FileLogger {
  /**
   * @param {string} path - absolute file path.
   * @param {object} [fallback] - the profile logger, used when the file cannot be written.
   */
  constructor(path, fallback) {
    this.path = path
    this.fallback = fallback
    this.available = true
    try {
      mkdirSync(dirname(path), { recursive: true })
    } catch {
      this.available = false
    }
  }

  /** Append one line, prefixing the level and time. */
  #write(level, message) {
    const line = `${new Date().toISOString()} ${level} ${message}\n`
    if (this.available) {
      try {
        appendFileSync(this.path, line, 'utf8')
        return
      } catch {
        this.available = false
      }
    }
    this.fallback?.[level === 'ERROR' ? 'error' : level === 'WARN' ? 'warn' : 'info']?.(message)
  }

  /** @param {string} message */
  info(message) { this.#write('INFO', message) }

  /** @param {string} message */
  warn(message) { this.#write('WARN', message) }

  /** @param {string} message */
  error(message) { this.#write('ERROR', message) }

  /** @param {string} message */
  debug(message) { this.#write('DEBUG', message) }
}
