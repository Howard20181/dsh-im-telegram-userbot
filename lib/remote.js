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
var __runInitializers = (this && this.__runInitializers) || function (thisArg, initializers, value) {
    var useValue = arguments.length > 2;
    for (var i = 0; i < initializers.length; i++) {
        value = useValue ? initializers[i].call(thisArg, value) : initializers[i].call(thisArg);
    }
    return useValue ? value : void 0;
};
var __esDecorate = (this && this.__esDecorate) || function (ctor, descriptorIn, decorators, contextIn, initializers, extraInitializers) {
    function accept(f) { if (f !== void 0 && typeof f !== "function") throw new TypeError("Function expected"); return f; }
    var kind = contextIn.kind, key = kind === "getter" ? "get" : kind === "setter" ? "set" : "value";
    var target = !descriptorIn && ctor ? contextIn["static"] ? ctor : ctor.prototype : null;
    var descriptor = descriptorIn || (target ? Object.getOwnPropertyDescriptor(target, contextIn.name) : {});
    var _, done = false;
    for (var i = decorators.length - 1; i >= 0; i--) {
        var context = {};
        for (var p in contextIn) context[p] = p === "access" ? {} : contextIn[p];
        for (var p in contextIn.access) context.access[p] = contextIn.access[p];
        context.addInitializer = function (f) { if (done) throw new TypeError("Cannot add initializers after decoration has completed"); extraInitializers.push(accept(f || null)); };
        var result = (0, decorators[i])(kind === "accessor" ? { get: descriptor.get, set: descriptor.set } : descriptor[key], context);
        if (kind === "accessor") {
            if (result === void 0) continue;
            if (result === null || typeof result !== "object") throw new TypeError("Object expected");
            if (_ = accept(result.get)) descriptor.get = _;
            if (_ = accept(result.set)) descriptor.set = _;
            if (_ = accept(result.init)) initializers.unshift(_);
        }
        else if (_ = accept(result)) {
            if (kind === "field") initializers.unshift(_);
            else descriptor[key] = _;
        }
    }
    if (target) Object.defineProperty(target, contextIn.name, descriptor);
    done = true;
};
import { Service } from '@deepseek-ai/cordis';
import { Remote } from '@deepseek-ai/dsh-typert-protocol';
import { SessionStore } from './sessions.js';
/** The remote the row page calls. */
let TelegramAccountsRemote = (() => {
    let _classSuper = Service;
    let _instanceExtraInitializers = [];
    let _list_decorators;
    let _switch_decorators;
    return class TelegramAccountsRemote extends _classSuper {
        static {
            const _metadata = typeof Symbol === "function" && Symbol.metadata ? Object.create(_classSuper[Symbol.metadata] ?? null) : void 0;
            _list_decorators = [Remote];
            _switch_decorators = [Remote];
            __esDecorate(this, null, _list_decorators, { kind: "method", name: "list", static: false, private: false, access: { has: obj => "list" in obj, get: obj => obj.list }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _switch_decorators, { kind: "method", name: "switch", static: false, private: false, access: { has: obj => "switch" in obj, get: obj => obj.switch }, metadata: _metadata }, null, _instanceExtraInitializers);
            if (_metadata) Object.defineProperty(this, Symbol.metadata, { enumerable: true, configurable: true, writable: true, value: _metadata });
        }
        /** What the plugin needs to read and write the session catalog. */
        config = __runInitializers(this, _instanceExtraInitializers);
        /**
         * @param ctx - plugin context, which provides the credential service.
         * @param config - the row's resolved configuration (`projectDir`).
         */
        constructor(ctx, config = {}) {
            super(ctx, 'telegramAccounts');
            this.config = config;
        }
        /** The store this remote and the adapter both read. */
        store() {
            return new SessionStore(this.ctx, this.config, this.ctx.logger);
        }
        /**
         * Every stored account.
         *
         * @returns the labels, with the active one marked.
         */
        async list() {
            const accounts = await this.store().list();
            return accounts.map(account => ({ name: account.name, active: account.active }));
        }
        /**
         * Make one stored account the adapter's account.
         *
         * @param name - the label the picker offered.
         * @returns the account now in effect.
         */
        async switch(name) {
            const result = await this.store().switchTo(name);
            return { name: result.name, active: true };
        }
    };
})();
export { TelegramAccountsRemote };
/**
 * Mount the account remote.
 *
 * @param ctx - plugin context.
 * @param config - the row's configuration.
 * @returns nothing; the service is registered on construction.
 */
export function apply(ctx, config = {}) {
    ctx.plugin(TelegramAccountsRemote, config);
}
//# sourceMappingURL=remote.js.map