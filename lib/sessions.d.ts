/**
 * Whether a label can name an account.
 *
 * @param {string} label - candidate.
 * @returns {boolean} true when it is non-empty, short enough, and free of control characters.
 */
export function isAccountLabel(label: string): boolean;
/**
 * Parse the catalog reference.
 *
 * A malformed document reads as empty rather than as a partial catalog: guessing here would let
 * a truncated write silently drop sessions.
 *
 * @param {string|undefined} text - raw reference value.
 * @returns {Record<string, string>} label to session.
 */
export function parseSessions(text: string | undefined): Record<string, string>;
/**
 * Serialize a catalog for storage.
 *
 * @param {Record<string, string>} sessions - label to session.
 * @returns {string} the JSON document.
 */
export function formatSessions(sessions: Record<string, string>): string;
/**
 * Resolve the active session for a command-line script, which has no plugin context.
 *
 * Reads the same two references out of the DSH credential document, then falls back to the legacy
 * `state/session.txt` so a script keeps working on an installation that has not migrated yet.
 *
 * @param {{ dshHome?: string, env?: Record<string, string|undefined>, projectDir?: string }} options - locations.
 * @returns {{ session: string, account: string, source: string }} the session and where it came from.
 */
export function resolveSessionForScript(options?: {
    dshHome?: string;
    env?: Record<string, string | undefined>;
    projectDir?: string;
}): {
    session: string;
    account: string;
    source: string;
};
/** Reference holding the JSON catalog. */
export const SESSIONS_REF: "TG_SESSIONS";
/** Reference holding the active account label. */
export const ACTIVE_ACCOUNT_REF: "TG_ACTIVE_ACCOUNT";
/** Shortest plausible StringSession; shorter values are scratch data, not accounts. */
export const MIN_SESSION_LENGTH: 100;
/** The account catalog as the plugin sees it. */
export class SessionStore {
    /**
     * @param {object} ctx - plugin context, which provides the credential service.
     * @param {object} config - row configuration (`projectDir` for the legacy import).
     * @param {object} logger - logger with `info` / `warn`.
     */
    constructor(ctx: object, config: object, logger: object);
    ctx: object;
    config: object;
    logger: object;
    /**
     * Every stored account.
     *
     * @returns {Promise<Array<{ name: string, active: boolean }>>} labels, active first.
     */
    list(): Promise<Array<{
        name: string;
        active: boolean;
    }>>;
    /**
     * The label in use, with its session.
     *
     * @returns {Promise<{ name: string, session: string } | null>} the active account, or null.
     */
    active(): Promise<{
        name: string;
        session: string;
    } | null>;
    /**
     * Make one stored account active.
     *
     * @param {string} name - account label.
     * @returns {Promise<{ name: string }>} the account now in effect.
     * @throws {Error} when the label is unknown.
     */
    switchTo(name: string): Promise<{
        name: string;
    }>;
    /**
     * Store one session under a label, replacing any value already there.
     *
     * @param {string} name - account label.
     * @param {string} session - the StringSession.
     * @param {{ makeActive?: boolean }} [options] - whether to switch to it afterwards.
     * @returns {Promise<{ name: string }>} the stored account.
     * @throws {Error} when the label or session is unusable.
     */
    add(name: string, session: string, options?: {
        makeActive?: boolean;
    }): Promise<{
        name: string;
    }>;
    /**
     * Remove one stored account.
     *
     * @param {string} name - account label.
     * @returns {Promise<void>} resolves once the catalog stops listing it.
     */
    remove(name: string): Promise<void>;
    /**
     * Merge sessions found in the legacy files into the store.
     *
     * Existing stored values always win: a file left behind by an old installation must not replace
     * a session the operator already moved over.
     *
     * @returns {Promise<{ imported: string[], alreadyStored: number }>} what the merge did.
     */
    importLegacy(): Promise<{
        imported: string[];
        alreadyStored: number;
    }>;
    /**
     * The catalog exactly as stored, without any health check.
     *
     * @returns {Promise<{ sessions: Record<string,string>, active: string }>} the raw catalog.
     */
    raw(): Promise<{
        sessions: Record<string, string>;
        active: string;
    }>;
    /**
     * Replace the catalog, writing only what actually changed.
     *
     * @param {{ sessions: Record<string,string>, active: string }} next - the new catalog.
     * @returns {Promise<void>} resolves once the store matches.
     */
    replace(next: {
        sessions: Record<string, string>;
        active: string;
    }): Promise<void>;
    #private;
}
