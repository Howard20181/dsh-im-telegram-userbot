/**
 * Whether a value could be an application id.
 *
 * @param {unknown} value - candidate.
 * @returns {boolean} true when it is all digits and the right length.
 */
export function isApiId(value: unknown): boolean;
/**
 * Whether a value could be an application hash.
 *
 * @param {unknown} value - candidate.
 * @returns {boolean} true when it is 32 hex characters.
 */
export function isApiHash(value: unknown): boolean;
/**
 * Whether a context can reach the harness credential service.
 *
 * @param {object} ctx - plugin context.
 * @returns {boolean} true when `ctx.get('credentials')` answers with a service.
 */
export function isCredentialService(ctx: object): boolean;
/**
 * Resolve the application credentials for a connection attempt.
 *
 * Called before every connect, so a value saved on the Plugins page reaches the next attempt
 * without restarting the plugin.
 *
 * @param {object} ctx - plugin context.
 * @param {object} config - row configuration (`apiId`, `apiHash`, `projectDir`).
 * @returns {Promise<{apiId?: number, apiHash?: string, source: string}>} the credentials.
 */
export function resolveApiCredentials(ctx: object, config?: object): Promise<{
    apiId?: number;
    apiHash?: string;
    source: string;
}>;
/**
 * Report whether the application credentials are configured, without reading the values, plus
 * whether the current source can be rewritten from the Plugins page.
 *
 * @param {object} ctx - plugin context.
 * @param {object} config - row configuration.
 * @returns {Promise<{configured: boolean, source: string, writable: boolean}>} the state.
 */
export function describeApiCredentials(ctx: object, config?: object): Promise<{
    configured: boolean;
    source: string;
    writable: boolean;
}>;
/**
 * Store both application credentials in the harness credential store.
 *
 * Validation happens before any write, so a typo cannot leave the pair half-saved.
 *
 * @param {object} ctx - plugin context providing `credentials`.
 * @param {{ apiId: string|number, apiHash: string }} values - the pair to store.
 * @returns {Promise<void>} resolves once both are written.
 * @throws {Error} when the service is absent, or either value has the wrong format.
 */
export function storeApiCredentials(ctx: object, values: {
    apiId: string | number;
    apiHash: string;
}): Promise<void>;
/**
 * Remove both application credentials from the harness credential store.
 *
 * @param {object} ctx - plugin context providing `credentials`.
 * @returns {Promise<void>} resolves once both are removed.
 */
export function clearApiCredentials(ctx: object): Promise<void>;
/**
 * Parse the `refs:` block of a DSH credentials document.
 *
 * The document is YAML owned by another package, and this module only needs two scalar entries
 * from one mapping. Malformed input yields no values rather than a partial guess.
 *
 * @param {string} text - the credentials document.
 * @returns {Record<string, string>} reference to value.
 */
export function parseCredentialRefs(text: string): Record<string, string>;
/**
 * Resolve credentials for a command-line script, which runs outside the harness and has no
 * context: the DSH credential store first, then the environment, then the legacy dotenv.
 *
 * @param {{ dshHome?: string, env?: Record<string, string|undefined>, projectDir?: string }} options - locations.
 * @returns {{ apiId?: number, apiHash?: string, source: string }} the credentials.
 */
export function resolveApiCredentialsForScript(options?: {
    dshHome?: string;
    env?: Record<string, string | undefined>;
    projectDir?: string;
}): {
    apiId?: number;
    apiHash?: string;
    source: string;
};
/** Credential reference holding the application id. */
export const API_ID_REF: "TG_API_ID";
/** Credential reference holding the application hash. */
export const API_HASH_REF: "TG_API_HASH";
