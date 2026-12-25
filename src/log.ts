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

/** Log levels this appender writes, spelled as they appear in the file. */
export type LogLevel = 'INFO' | 'WARN' | 'ERROR' | 'DEBUG'

/** The four leveled methods a logger exposes; the profile logger satisfies it. */
export interface LeveledLogger {
  /** @param message - line to record. */
  info(message: string): void
  /** @param message - line to record. */
  warn(message: string): void
  /** @param message - line to record. */
  error(message: string): void
  /** @param message - line to record. */
  debug(message: string): void
}

/** A logger that tees to a file; every method is safe to call synchronously. */
export class FileLogger implements LeveledLogger {
  /** Whether writing is enabled at all; a disabled logger creates no file and drops every line. */
  readonly enabled: boolean

  /** Absolute path of the file being appended to. */
  readonly path: string

  /** Profile logger used once the file becomes unwritable, if one was supplied. */
  readonly fallback: LeveledLogger | undefined

  /** Whether the file can still be written; cleared permanently after the first failure. */
  available: boolean

  /**
   * @param path - absolute file path.
   * @param fallback - the profile logger, used when the file cannot be written.
   * @param enabled - false disables file logging entirely, without creating parent directories.
   */
  constructor(path: string, fallback?: LeveledLogger, enabled = true) {
    this.path = path
    this.fallback = fallback
    this.enabled = enabled
    this.available = enabled
    if (!enabled) return
    try {
      mkdirSync(dirname(path), { recursive: true })
    } catch {
      this.available = false
    }
  }

  /**
   * Append one line, prefixing the level and time.
   *
   * @param level - level tag written after the timestamp.
   * @param message - text of the line.
   */
  #write(level: LogLevel, message: string): void {
    if (!this.enabled) return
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

  /** @param message - line to record. */
  info(message: string): void { this.#write('INFO', message) }

  /** @param message - line to record. */
  warn(message: string): void { this.#write('WARN', message) }

  /** @param message - line to record. */
  error(message: string): void { this.#write('ERROR', message) }

  /** @param message - line to record. */
  debug(message: string): void { this.#write('DEBUG', message) }
}
