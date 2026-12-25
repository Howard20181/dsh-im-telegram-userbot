window.__ModuleLoader__.load({ id: "dsh-im-telegram-userbot", factory: (require) => {
const module = { exports: {} };
const exports = module.exports;
Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
// src/client/constants.ts
/**
* Fixed addresses and references the browser half shares with the host half.
*
* @module dsh-im-telegram-userbot/client/constants
*/
/** Credential references this adapter reads; the host half resolves the same names. */
const REF_ID = "TG_API_ID";
const REF_HASH = "TG_API_HASH";
/** The row this package's patch declares, as the Plugins page keys row configuration. */
const ROW_KEY = "dsh-im-telegram-userbot#im-telegram";
/** The host half's QR route; same origin as this page, so no address is configured here. */
const LOGIN_PATH = "/telegram-userbot/login";
/** The host half's settings page; opened as its own document so the row page stays a summary. */
const SETTINGS_PATH = "/telegram-userbot/settings";
/** How often the panel re-reads the attempt while one is running. */
const POLL_MS = 2e3;
// src/client/runtime.ts
/** React as the loader serves it. */
const React = require("react");
/** UI primitives as the loader serves them. */
const ui = require("@deepseek-ai/dsh-client-ui-primitives/client");
// src/client/copy.ts
/** Chinese copy. */
const ZH = {
	summarySet: "已配置 api_id / api_hash",
	summaryUnset: "未配置 API 凭据",
	title: "Telegram API 凭据",
	lead: "这两项由 my.telegram.org → API development tools 提供，是应用标识，所有账号共用；不等于账号密码，也不等于凭据记录里的登录授权（grant）。",
	idLabel: "api_id",
	idHint: "5–10 位数字。",
	hashLabel: "api_hash",
	hashHint: "32 位十六进制。",
	configured: "已配置，填入新值可覆盖。",
	unset: "尚未配置。",
	save: "保存到 DSH 凭据",
	saving: "保存中…",
	saved: "已保存，连接会使用新的凭据。",
	badId: "api_id 应该是 5–10 位数字。",
	badHash: "api_hash 应该是 32 位十六进制字符。",
	readOnly: "当前凭据存储只读，无法在这里保存。",
	failed: "保存失败",
	loginTitle: "扫码登录",
	loginLead: "用手机 Telegram「设置 → 设备 → 扫描二维码」扫这里出现的码，就为这个插件登录一个用户账号。登录产生的授权会写进 DSH 凭据，之后的连接都用它。",
	loginStart: "开始扫码",
	loginWaiting: "等待手机确认…这次不扫的话，码过期后会自动换新码。",
	loginPassword: "这个账号有两步验证密码：",
	loginPasswordHint: "提示：",
	loginSubmit: "提交",
	loginCancel: "取消",
	settingsTitle: "准入与行为",
	settingsDialogTitle: "Telegram 设置",
	settingsLead: "注册哪些聊天、放行哪些发送者、消息交给谁回答，以及富消息与调试开关。聊天和发送者从 Telegram 里选，不用填 id。",
	settingsOpen: "打开设置页",
	settingsClose: "关闭",
	settingsHint: "设置页会在应用内打开，需要先登录账号才能读取联系人与搜索聊天。",
	loginDone: "已登录",
	loginFailed: "登录失败"
};
/** English copy. */
const EN = {
	summarySet: "api_id / api_hash configured",
	summaryUnset: "API credentials missing",
	title: "Telegram API credentials",
	lead: "Both come from my.telegram.org → API development tools. They identify the application, are shared by every account, and are neither your password nor the account grant stored in the DSH credential records.",
	idLabel: "api_id",
	idHint: "5–10 digits.",
	hashLabel: "api_hash",
	hashHint: "32 hexadecimal characters.",
	configured: "Configured; entering new values replaces them.",
	unset: "Not configured yet.",
	save: "Save to DSH credentials",
	saving: "Saving…",
	saved: "Saved. The next connection uses the new pair.",
	badId: "api_id must be 5–10 digits.",
	badHash: "api_hash must be 32 hexadecimal characters.",
	readOnly: "The credential store is read-only here.",
	failed: "Save failed",
	loginTitle: "Sign in with a QR code",
	loginLead: "Scan the code below with Telegram on your phone (Settings → Devices → Scan a QR code) to sign a user account in for this plugin. The authorization it produces is written to the DSH credential store, and later connections reuse it.",
	loginStart: "Show the code",
	loginWaiting: "Waiting for the phone… an unscanned code is replaced when it expires.",
	loginPassword: "This account uses a two-step password:",
	loginPasswordHint: "Hint: ",
	loginSubmit: "Submit",
	loginCancel: "Cancel",
	loginDone: "Signed in",
	loginFailed: "Sign-in failed",
	settingsTitle: "Admission and behavior",
	settingsDialogTitle: "Telegram settings",
	settingsLead: "Which chats are admitted, which senders may speak, who answers them, plus rich messages and debug logging. Chats and senders are picked from Telegram, so no id has to be typed.",
	settingsOpen: "Open settings",
	settingsClose: "Close",
	settingsHint: "The settings page opens inside the app; signing an account in comes first, so it can read contacts and search chats."
};
/**
* Copy for the active language.
* @param locale - the locale service's `current`, if any.
* @returns Chinese copy for a `zh*` language, English otherwise.
*/
function copyFor(locale) {
	return String(locale ?? "").toLowerCase().startsWith("zh") ? ZH : EN;
}
// src/client/message.ts
/**
* @module dsh-im-telegram-userbot/client/message
*/
/**
* The text to show for a rejected call.
* @param error - the rejection reason, whose type is unknown by definition.
* @returns the message of an `Error`, or the string form of anything else.
*/
function failureText(error) {
	return error instanceof Error ? error.message : String(error);
}
// src/client/credential-section.ts
/**
* The credential section of the row page: the application credentials every account shares.
*
* The values go straight to the harness credential store through the credentials remote, never
* into the profile patch — the same store the host half reads before each connection.
*
* @module dsh-im-telegram-userbot/client/credential-section
*/
/**
* @param text - the staged api_id.
* @returns true for the 5–10 digit form my.telegram.org issues.
*/
const validId = (text) => /^\d{5,10}$/.test(text.trim());
/**
* @param text - the staged api_hash.
* @returns true for the 32 hexadecimal characters my.telegram.org issues.
*/
const validHash = (text) => /^[0-9a-fA-F]{32}$/.test(text.trim());
/**
* The credential section of the row page.
* @param props - the view asked for, plus `ctx` from this registration's injection.
* @returns the row's one-liner, or the credential form.
*/
function CredentialSection(props) {
	const ctx = props.ctx;
	const copy = copyFor(ctx.locale?.current ?? "zh");
	const [state, setState] = React.useState({
		idText: "",
		hashText: "",
		configured: false,
		writable: true,
		saving: false,
		message: "",
		failed: false
	});
	const refresh = React.useCallback(async () => {
		const response = await ctx.remote.credentials.describe([REF_ID, REF_HASH]);
		if (!response.ok) return;
		const id = response.value[REF_ID];
		const hash = response.value[REF_HASH];
		setState((previous) => ({
			...previous,
			configured: id?.configured === true && hash?.configured === true,
			writable: id?.writable !== false && hash?.writable !== false
		}));
	}, [ctx]);
	React.useEffect(() => {
		refresh();
		const off = ctx.remote.$on("credentials/reference-updated", () => {
			refresh();
		});
		return () => {
			if (typeof off === "function") off();
		};
	}, [refresh, ctx]);
	if (props.view === "summary") return React.createElement("span", null, state.configured ? copy.summarySet : copy.summaryUnset);
	const save = async () => {
		const apiId = state.idText.trim();
		const apiHash = state.hashText.trim();
		if (!validId(apiId)) {
			setState((previous) => ({
				...previous,
				message: copy.badId,
				failed: true
			}));
			return;
		}
		if (!validHash(apiHash)) {
			setState((previous) => ({
				...previous,
				message: copy.badHash,
				failed: true
			}));
			return;
		}
		setState((previous) => ({
			...previous,
			saving: true,
			message: "",
			failed: false
		}));
		try {
			const first = await ctx.remote.credentials.set(REF_ID, apiId);
			if (first.ok === false) throw new Error(first.message ?? "set failed");
			const second = await ctx.remote.credentials.set(REF_HASH, apiHash);
			if (second.ok === false) throw new Error(second.message ?? "set failed");
			await refresh();
			setState((previous) => ({
				...previous,
				saving: false,
				idText: "",
				hashText: "",
				message: copy.saved,
				failed: false
			}));
		} catch (error) {
			setState((previous) => ({
				...previous,
				saving: false,
				message: `${copy.failed}：${failureText(error)}`,
				failed: true
			}));
		}
	};
	const hint = state.writable ? state.configured ? copy.configured : copy.unset : copy.readOnly;
	const children = [React.createElement("p", {
		key: "lead",
		className: "dsh-telegram-cred-lead"
	}, copy.lead), React.createElement("p", {
		key: "state",
		className: "dsh-telegram-cred-state"
	}, hint)];
	if (state.writable) children.push(React.createElement(ui.SettingsSecretField, {
		key: "id",
		id: "plugin-config-telegram-api-id",
		label: copy.idLabel,
		hint: copy.idHint,
		disabled: state.saving,
		text: state.idText,
		configured: state.configured,
		stateLabel: state.configured ? copy.configured : copy.unset,
		onEdit: (text) => setState((previous) => ({
			...previous,
			idText: text,
			message: ""
		}))
	}), React.createElement(ui.SettingsSecretField, {
		key: "hash",
		id: "plugin-config-telegram-api-hash",
		label: copy.hashLabel,
		hint: copy.hashHint,
		disabled: state.saving,
		text: state.hashText,
		configured: state.configured,
		stateLabel: state.configured ? copy.configured : copy.unset,
		onEdit: (text) => setState((previous) => ({
			...previous,
			hashText: text,
			message: ""
		}))
	}), React.createElement(ui.Button, {
		key: "save",
		variant: "primary",
		size: "sm",
		onClick: () => {
			save();
		},
		children: state.saving ? copy.saving : copy.save
	}));
	if (state.message !== "") children.push(React.createElement("p", {
		key: "message",
		className: state.failed ? "dsh-telegram-cred-error" : "dsh-telegram-cred-ok",
		role: "status"
	}, state.message));
	return React.createElement("div", { className: "dsh-telegram-cred" }, children);
}
// src/client/login-section.ts
/**
* The QR sign-in panel of the row page.
*
* The host half owns the attempt: this panel only starts one, redraws the token the server
* rotates, and reports the outcome. Nothing about the code crosses the page boundary except the
* image URL, which is the same origin this page was served from.
*
* @module dsh-im-telegram-userbot/client/login-section
*/
/** Phases during which the panel keeps re-reading the attempt. */
const RUNNING_STATES = [
	"starting",
	"qr",
	"password_required",
	"verifying"
];
/**
* The QR sign-in panel of the row page.
* @param props - the view asked for, plus `ctx` from this registration's injection.
* @returns the row's empty summary, or the sign-in panel.
*/
function LoginSection(props) {
	const ctx = props.ctx;
	const copy = copyFor(ctx.locale?.current ?? "zh");
	const [state, setState] = React.useState({
		status: null,
		busy: false,
		password: "",
		message: "",
		nonce: 0
	});
	const call = React.useCallback(async (body) => {
		const init = body === void 0 ? { credentials: "same-origin" } : {
			method: "POST",
			credentials: "same-origin",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body)
		};
		const response = await fetch(LOGIN_PATH, init);
		const payload = await response.json().catch(() => null);
		if (!response.ok) throw new Error(payload?.message ?? `${response.status}`);
		return payload;
	}, []);
	/** Read the attempt; a failure here is the plugin being absent, not a login problem. */
	const poll = React.useCallback(async () => {
		try {
			const status = await call();
			setState((previous) => ({
				...previous,
				status
			}));
		} catch {
			setState((previous) => ({
				...previous,
				status: null
			}));
		}
	}, [call]);
	React.useEffect(() => {
		poll();
	}, [poll]);
	const running = state.status !== null && RUNNING_STATES.includes(state.status.state);
	React.useEffect(() => {
		if (!running) return void 0;
		const timer = setInterval(() => {
			poll();
		}, POLL_MS);
		return () => {
			clearInterval(timer);
		};
	}, [running, poll]);
	if (props.view === "summary") return React.createElement("span", null, "");
	const run = async (body) => {
		setState((previous) => ({
			...previous,
			busy: true,
			message: ""
		}));
		try {
			const status = await call(body);
			setState((previous) => ({
				...previous,
				busy: false,
				status,
				password: "",
				nonce: previous.nonce + 1
			}));
		} catch (error) {
			setState((previous) => ({
				...previous,
				busy: false,
				message: `${copy.loginFailed}：${failureText(error)}`
			}));
		}
	};
	const status = state.status;
	const children = [React.createElement("h3", {
		key: "title",
		className: "dsh-telegram-login-title"
	}, copy.loginTitle), React.createElement("p", {
		key: "lead",
		className: "dsh-telegram-cred-lead"
	}, copy.loginLead)];
	if (status === null) children.push(React.createElement("p", {
		key: "absent",
		className: "dsh-telegram-cred-state"
	}, copy.loginFailed));
	else if (status.state === "authorized" && status.me !== null) children.push(React.createElement("p", {
		key: "ok",
		className: "dsh-telegram-cred-ok",
		role: "status"
	}, `${copy.loginDone}：${status.me.name || status.me.username || status.me.id} (@${status.me.username || "-"})`));
	else if (status.state === "password_required") {
		children.push(React.createElement("p", {
			key: "pwd",
			className: "dsh-telegram-cred-state"
		}, copy.loginPassword));
		if (status.hint) children.push(React.createElement("p", {
			key: "hint",
			className: "dsh-telegram-cred-lead"
		}, `${copy.loginPasswordHint}${status.hint}`));
		children.push(React.createElement(ui.SettingsSecretField, {
			key: "pwd-field",
			id: "plugin-config-telegram-2fa",
			label: copy.loginPassword,
			hint: "",
			disabled: state.busy,
			text: state.password,
			configured: false,
			stateLabel: "",
			onEdit: (text) => setState((previous) => ({
				...previous,
				password: text
			}))
		}));
		children.push(React.createElement(ui.Button, {
			key: "pwd-submit",
			variant: "primary",
			size: "sm",
			disabled: state.busy,
			onClick: () => {
				run({
					action: "password",
					password: state.password
				});
			},
			children: copy.loginSubmit
		}));
	} else if (status.state === "qr" || status.state === "starting") {
		children.push(React.createElement("p", {
			key: "wait",
			className: "dsh-telegram-cred-state"
		}, copy.loginWaiting));
		children.push(React.createElement("img", {
			key: "qr",
			className: "dsh-telegram-login-qr",
			alt: copy.loginTitle,
			src: `${LOGIN_PATH}/qr.svg?v=${state.nonce}`,
			width: 240,
			height: 240
		}));
		children.push(React.createElement(ui.Button, {
			key: "cancel",
			size: "sm",
			disabled: state.busy,
			onClick: () => {
				run({ action: "cancel" });
			},
			children: copy.loginCancel
		}));
	} else children.push(React.createElement(ui.Button, {
		key: "start",
		variant: "primary",
		size: "sm",
		disabled: state.busy,
		onClick: () => {
			run({ action: "start" });
		},
		children: state.busy ? copy.loginWaiting : copy.loginStart
	}));
	const failure = status !== null && status.state === "failed" ? status.error : "";
	const message = state.message || failure;
	if (message !== "") children.push(React.createElement("p", {
		key: "message",
		className: "dsh-telegram-cred-error",
		role: "status"
	}, message));
	return React.createElement("div", { className: "dsh-telegram-login" }, children);
}
// src/client/settings-section.ts
/**
* The row's settings entry and the in-app dialog that displays the settings document.
*
* The fields themselves live on a document of their own: their pickers search Telegram, which a
* row section cannot do without turning every keystroke into a Remote call.
* The desktop shell denies `window.open` for app URLs; its `dsh-app` protocol forwards non-asset
* paths to the Host, so an iframe loads the same authenticated route in the web app and desktop.
*
* @module dsh-im-telegram-userbot/client/settings-section
*/
/**
* The row's settings entry.
* @param props - the row page props.
* @returns the section that opens the settings page.
*/
function SettingsSection(props) {
	const ctx = props.ctx;
	const copy = copyFor(ctx.locale?.current ?? "zh");
	const [open, setOpen] = React.useState(false);
	return React.createElement("div", { className: "dsh-telegram-settings" }, React.createElement("h4", { key: "title" }, copy.settingsTitle), React.createElement("p", { key: "lead" }, copy.settingsLead), React.createElement(ui.Button, {
		key: "open",
		variant: "primary",
		size: "sm",
		onClick: () => {
			setOpen(true);
		},
		children: copy.settingsOpen
	}), React.createElement("p", { key: "hint" }, copy.settingsHint), React.createElement(ui.Modal, {
		key: "modal",
		open,
		onClose: () => {
			setOpen(false);
		},
		title: copy.settingsDialogTitle,
		headless: true,
		className: "dsh-telegram-settings-modal"
	}, React.createElement("div", {
		key: "view",
		className: "dsh-telegram-settings-view"
	}, React.createElement("div", {
		key: "bar",
		className: "dsh-telegram-settings-bar"
	}, React.createElement("strong", {
		key: "title",
		className: "dsh-telegram-settings-bar-title"
	}, copy.settingsDialogTitle), React.createElement(ui.Button, {
		key: "close",
		size: "sm",
		onClick: () => {
			setOpen(false);
		},
		children: copy.settingsClose
	})), React.createElement("iframe", {
		key: "frame",
		src: SETTINGS_PATH,
		title: copy.settingsDialogTitle,
		className: "dsh-telegram-settings-frame"
	}))));
}
// src/client/row-section.ts
/**
* The row page: the application credentials, then the QR sign-in panel, then the settings entry.
*
* @module dsh-im-telegram-userbot/client/row-section
*/
/**
* The row page, or its one-liner while the Plugins page renders a summary.
* @param props - the view asked for, plus `ctx` from this registration's injection.
* @returns the section the row page renders.
*/
function RowSection(props) {
	if (props.view === "summary") return React.createElement(CredentialSection, props);
	return React.createElement("div", null, React.createElement(CredentialSection, props), React.createElement(LoginSection, props), React.createElement(SettingsSection, props));
}
// src/client/index.ts
/**
* Browser half of the adapter: the API credential form, the QR sign-in panel, and the settings
* entry on the bundle's row page.
*
* DSH serves one client bundle per package that declares `dsh.client`; the browser peer is this
* entry, which `scripts/build-client.mts` bundles into `lib/client.js` inside the
* `window.__ModuleLoader__.load({ id, factory, meta })` wrapper that registers it under the package
* name. React and the UI primitives are resolved through the loader's `require` at runtime and are
* never bundled.
*
* @module dsh-im-telegram-userbot/client
*/
/** Services this client half needs: the slot registry, the credentials remote, and the locale. */
const inject = [
	"slots",
	"remote",
	"remote.credentials",
	"locale"
];
/**
* Register the row's configuration page.
* @param ctx - client root context.
*/
function apply(ctx) {
	ctx.effect(() => ctx.slots.inject("plugins.row.config", () => ctx.slots.register({
		name: "plugins.row.config",
		key: ROW_KEY,
		inject: () => ({ ctx })
	}, RowSection)), "dsh-im-telegram-userbot: row page");
}
exports.apply = apply;
exports.inject = inject;

return module.exports;
}, meta: () => ({ stylesheets: { 'settings.css': { text: () => "/* In-app settings viewer: the host route is the same origin in the web app and in the desktop\n   shell (dsh-app forwards non-asset paths to the host), so an iframe works in both. */\n[role=\"dialog\"].dsh-telegram-settings-modal {\n  width: min(1040px, calc(100vw - 48px));\n  height: min(860px, calc(100vh - 48px));\n  max-width: 100%;\n  max-height: 100%;\n  padding: 0;\n  gap: 0;\n  overflow: hidden;\n}\n\n.dsh-telegram-settings-view {\n  display: flex;\n  flex-direction: column;\n  width: 100%;\n  height: 100%;\n  min-height: 0;\n}\n\n.dsh-telegram-settings-bar {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 12px;\n  padding: 12px 16px;\n  border-bottom: 1px solid var(--dsw-alias-border-secondary, rgba(128, 128, 128, .28));\n}\n\n.dsh-telegram-settings-bar-title {\n  font-size: 14px;\n  font-weight: 600;\n  color: var(--dsw-alias-label-primary, inherit);\n}\n\n.dsh-telegram-settings-frame {\n  display: block;\n  flex: 1 1 auto;\n  width: 100%;\n  min-height: 0;\n  border: 0;\n  background: transparent;\n}\n" } } }) })
