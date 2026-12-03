/**
 * Operator configuration of the Telegram userbot adapter.
 *
 * `apiId` / `apiHash` come from `my.telegram.org` and live in the secrets file rather than in
 * the profile patch. Everything else has a working default.
 *
 * @module dsh-im-telegram-userbot/config
 */

import z from '@deepseek-ai/schemastery'

/** Validated row configuration. */
export const Config = z.object({
  /** Stable account label of `bot.id` (`telegram:<account>`); it is the value `sources[].bot` matches. */
  account: z.string().default('default'),
  /** Telegram `api_id`, pinned in the row; wins over the credential store when set. */
  apiId: z.number(),
  /** Telegram `api_hash`, pinned in the row; wins over the credential store when set. */
  apiHash: z.string(),
  /**
   * Directory holding `logs/`, and `state/` for the one-time migration of pre-credential-store
   * session files; defaults to this package's own directory.
   */
  projectDir: z.string(),
  /** File this adapter appends its log to; defaults to `<projectDir>/logs/telegram-<account>.log`. */
  logFile: z.string(),
  /** How long one `events` long poll blocks before it answers empty. */
  pollTimeoutMs: z.natural().default(25000),
  /** Event ring size kept for a reconnecting consumer. */
  eventBuffer: z.natural().default(2000),
  /** Log every decoded inbound event; noisy, for diagnosis only. */
  debug: z.boolean().default(false),
})

/** Validated row configuration, with every schema default applied. */
export type RowConfig = ReturnType<typeof Config>

export default Config
