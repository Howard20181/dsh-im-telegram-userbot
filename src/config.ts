/**
 * Operator configuration of the Telegram user account row.
 *
 * `apiId` / `apiHash` come from `my.telegram.org` and live in the secrets file rather than in the
 * profile patch. The account itself is a grant record in the same credential store; the row only
 * names which one when a profile holds several.
 *
 * @module dsh-im-telegram-userbot/config
 */

import z from '@deepseek-ai/schemastery'

/** Validated shape of the dispatcher part of one admission rule. */
export interface SourceDispatchConfig {
  /** Agent preset of the dispatcher session. */
  agentPreset: string
  /** Explicit model-provider route. */
  provider: string
  /** Model id on that route. */
  model: string
  /** Absolute working directory of the dispatcher session. */
  cwd: string
  /** How a dispatched message reaches the agent. */
  delivery: 'steer' | 'followup' | 'inject'
}

/** Validated shape of one admission rule. */
export interface SourceConfig {
  /** Stable id of the rule. */
  id: string
  /** Platform chat ids the rule admits; empty admits any chat of the account. */
  chats: string[]
  /** Sender allowlist of platform user ids; empty admits any sender. */
  users: string[]
  /** Sessions may publish into the admitted chats. */
  writable: boolean
  /** `all` keeps chat history, `addressed` stores only messages that address this account. */
  store: 'all' | 'addressed'
  /** Absent, admitted messages are stored and never answered. */
  dispatch?: SourceDispatchConfig | undefined
}

/**
 * The dispatcher session one admission rule hands its addressed messages to.
 *
 * The first four fields have no default on the IM host, so a rule that declares a dispatcher must
 * name them; `delivery` falls back to the host's `steer`.
 */
const SourceDispatch: z<SourceDispatchConfig> = z.object({
  /** Agent preset of the dispatcher session. */
  agentPreset: z.string().required(),
  /** Explicit model-provider route. */
  provider: z.string().required(),
  /** Model id on that route. */
  model: z.string().required(),
  /** Absolute working directory of the dispatcher session. */
  cwd: z.string().required(),
  /** How a dispatched message reaches the agent. */
  delivery: z.union(['steer', 'followup', 'inject'] as const),
})

/**
 * One admission rule this row provides to the IM host. The `bot` field is this row's account, so a
 * rule names only what an operator decides: which chats and senders it admits, and where the
 * messages go.
 */
const Source: z<SourceConfig> = z.object({
  /** Stable id of the rule; the IM host keys stored chats and the dispatcher session by it. */
  id: z.string().required(),
  /** Platform chat ids the rule admits; empty admits any chat of the account. */
  chats: z.array(z.string()).default([]),
  /** Sender allowlist of platform user ids; empty admits any sender. */
  users: z.array(z.string()).default([]),
  /** Sessions may publish into the admitted chats. */
  writable: z.boolean().default(false),
  /** `all` keeps chat history, `addressed` stores only messages that address this account. */
  store: z.union(['all', 'addressed'] as const).default('addressed'),
  /** Absent, admitted messages are stored and never answered. */
  dispatch: z.union([SourceDispatch, z.const(undefined)]),
})

/** Validated row configuration. */
export interface RowConfig {
  /** Telegram user id of the account this row runs, when pinned. */
  account?: string | number | undefined
  /** Telegram `api_id` pinned in the row. */
  apiId?: number | undefined
  /** Telegram `api_hash` pinned in the row. */
  apiHash?: string | undefined
  /** Directory holding `logs/`. */
  projectDir?: string | undefined
  /** File this plugin appends its log to. */
  logFile?: string | undefined
  /** Whether the plugin creates and appends to {@link logFile}. */
  logEnabled: boolean
  /** How rich messages are sent. */
  richMessages: 'auto' | 'on' | 'off'
  /** Admission rules this row provides to the IM host. */
  sources: SourceConfig[]
  /** Whether the card logs its mounts and operations. */
  debug: boolean
}

/**
 * Validated row configuration. The input side is untyped on purpose: schemastery accepts a partial
 * row manifest and fills every default; the typed output is {@link RowConfig}.
 */
export const Config: z<any, RowConfig> = z.object({
  /**
   * Telegram user id of the account this row runs. Absent, the account `TG_ACTIVE_ACCOUNT` names
   * is used, and a profile with exactly one stored account needs neither.
   */
  account: z.union([z.string(), z.number()]),
  /** Telegram `api_id`, pinned in the row; wins over the credential store when set. */
  apiId: z.number(),
  /** Telegram `api_hash`, pinned in the row; wins over the credential store when set. */
  apiHash: z.string(),
  /** Directory holding `logs/`; defaults to this package's own directory. */
  projectDir: z.string(),
  /** File this plugin appends its log to; defaults to `<projectDir>/logs/telegram-<account>.log`. */
  logFile: z.string(),
  /**
   * Send rich messages, which carry headings, lists and tables instead of plain text. `auto`
   * enables them for bot accounts only, so a user account needs `on` to use them.
   */
  richMessages: z.union(['auto', 'on', 'off'] as const).default('auto'),
  /**
   * Admission rules this row provides to the IM host. A row names no rule, or names rules that do
   * not admit the chat, and the host stores and answers nothing.
   */
  sources: z.array(Source).default([]),
  /** Whether the plugin creates and appends to its operator log file. */
  logEnabled: z.boolean().default(true),
  /** Log the card's phase and button operations after every mount. */
  debug: z.boolean().default(false),
})

export default Config
