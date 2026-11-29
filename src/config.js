/**
 * Operator configuration of the Telegram userbot adapter.
 *
 * `sessionFile`, `apiId`, `apiHash` and `python` are required: the daemon cannot start
 * without an authorized Telethon session and the interpreter that has Telethon installed.
 * Everything else has a working default.
 *
 * @module dsh-im-telegram-userbot/config
 */

import z from '@deepseek-ai/schemastery'

/** Validated row configuration. */
export const Config = z.object({
  /**
   * Where the MTProto connection lives: `gramjs` runs it inside this process, `daemon` uses
   * the Python Telethon daemon over loopback HTTP.
   */
  transport: z.union(['gramjs', 'daemon']).default('gramjs'),
  /** Stable account label of `bot.id` (`telegram:<account>`); it is the value `sources[].bot` matches. */
  account: z.string().default('default'),
  /** `gramjs`: file holding the StringSession produced by `scripts/login.mjs` or `scripts/import-session.mjs`. */
  sessionStringFile: z.string(),
  /** `daemon`: absolute path of the authorized Telethon SQLite session file. */
  sessionFile: z.string(),
  /**
   * Dotenv file holding `TG_API_ID` / `TG_API_HASH`; defaults to `<projectDir>/state/telegram.env`.
   * Keeps the account credentials out of the profile patch, which is not a secret store.
   */
  secretsFile: z.string(),
  /** Telegram `api_id`; wins over the secrets file when set. */
  apiId: z.number(),
  /** Telegram `api_hash`; wins over the secrets file when set. */
  apiHash: z.string(),
  /** `daemon`: interpreter that can `import telethon` (usually `<project>/.venv/Scripts/python.exe`). */
  python: z.string(),
  /** Directory holding `daemon/`; defaults to the directory above this package's `src/`. */
  projectDir: z.string(),
  /** Directory or file the daemon appends its log to; defaults to `<projectDir>/logs/daemon.log`. */
  logFile: z.string(),
  /** Where uploaded and downloaded media are staged; defaults to `<session dir>/media`. */
  mediaDir: z.string(),
  /** Loopback address the daemon binds. */
  host: z.string().default('127.0.0.1'),
  /** Fixed daemon port; `0` lets the daemon pick one and publish it in a port file. */
  port: z.natural().default(0),
  /** Bearer token of the daemon; generated per process when omitted. */
  token: z.string(),
  /** Start the daemon with the adapter; `false` attaches to one that is already running. */
  autostart: z.boolean().default(true),
  /** Deadline of one daemon request (connect, send, history). */
  requestTimeoutMs: z.natural().default(30000),
  /** How long one `events` long poll blocks before it answers empty. */
  pollTimeoutMs: z.natural().default(25000),
  /** Daemon-side rate limits: tokens per second per chat and across the account. */
  perChatRate: z.number().default(1),
  globalRate: z.number().default(5),
  /** Event ring size the daemon keeps for a reconnecting adapter. */
  eventBuffer: z.natural().default(2000),
  /** Log every decoded inbound event; noisy, for diagnosis only. */
  debug: z.boolean().default(false),
})

export default Config
