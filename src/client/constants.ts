/**
 * Fixed addresses and references the browser half shares with the host half.
 *
 * @module dsh-im-telegram-userbot/client/constants
 */

/** Credential references this adapter reads; the host half resolves the same names. */
export const REF_ID = 'TG_API_ID'
export const REF_HASH = 'TG_API_HASH'

/** The row this package's patch declares, as the Plugins page keys row configuration. */
export const ROW_KEY = 'dsh-im-telegram-userbot#im-telegram'

/** The host half's QR route; same origin as this page, so no address is configured here. */
export const LOGIN_PATH = '/telegram-userbot/login'

/** The host half's settings page; opened as its own document so the row page stays a summary. */
export const SETTINGS_PATH = '/telegram-userbot/settings'

/** How often the panel re-reads the attempt while one is running. */
export const POLL_MS = 2000
