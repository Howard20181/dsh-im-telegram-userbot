/**
 * The account remote: what the row's configuration page needs from the Host.
 *
 * The browser cannot read credential values and cannot enumerate references, so the account list
 * and the switch action have to come from here. Both ends touch only the same two references the
 * plugin itself uses, which keeps the browser a view over the store rather than a second source of
 * truth.
 *
 * @module dsh-im-telegram-userbot/remote
 */
import type { Context } from '@deepseek-ai/cordis';
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
/** One account as the picker shows it. */
export interface AccountSummary {
    /** Label the credential document stores the session under. */
    readonly name: string;
    /** Whether this is the account the adapter connects as. */
    readonly active: boolean;
}
/** The remote the row page calls. */
export declare class TelegramAccountsRemote extends TypertRemoteService {
    /** What the plugin needs to read and write the session catalog. */
    private config;
    /**
     * @param ctx - plugin context, which provides the credential service.
     * @param config - the row's resolved configuration (`projectDir`).
     */
    constructor(ctx: Context, config?: Record<string, unknown>);
    /** The store this remote and the adapter both read. */
    private store;
    /**
     * Every stored account.
     *
     * @returns the labels, with the active one marked.
     */
    list(): Promise<AccountSummary[]>;
    /**
     * Make one stored account the adapter's account.
     *
     * @param name - the label the picker offered.
     * @returns the account now in effect.
     */
    switch(name: string): Promise<AccountSummary>;
}
/**
 * Mount the account remote.
 *
 * @param ctx - plugin context.
 * @param config - the row's configuration.
 * @returns nothing; the service is registered on construction.
 */
export declare function apply(ctx: Context, config?: Record<string, unknown>): void;
