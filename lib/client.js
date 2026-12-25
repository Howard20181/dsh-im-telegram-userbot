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
// src/client/settings-panel.ts
/**
* The Telegram row settings panel, rendered with the official DSH client primitives.
*
* It keeps the same state/search/options routes as the host half; only the presentation moved
* from the self-contained HTML document into React so buttons, inputs, switches, the modal and the
* select styling all come from DSH's own design system.
*
* @module dsh-im-telegram-userbot/client/settings-panel
*/
/** Route answering the effective configuration and accepting a replacement. */
const STATE_PATH = "/telegram-userbot/settings/state";
/** Route searching Telegram chats and senders. */
const SEARCH_PATH = "/telegram-userbot/settings/search";
/** Route listing DSH presets, model providers and provider models. */
const OPTIONS_PATH = "/telegram-userbot/settings/options";
/**
* Whether a stored list entry has a usable platform id.
* @param entry - hydrated or raw entry.
* @returns the id string, or empty when malformed.
*/
function entryId(entry) {
	return typeof entry === "string" ? entry : entry.id;
}
/**
* Turn stored ids into labelled entries using the local label cache.
* @param list - raw ids or entries from the configuration.
* @param labels - labels remembered from directory search results.
* @returns entries shown as chips.
*/
function hydrateList(list, labels) {
	if (!Array.isArray(list)) return [];
	const out = [];
	for (const raw of list) if (typeof raw === "string") {
		const known = labels[raw];
		out.push({
			id: raw,
			title: known?.title || raw,
			group: known?.group === true
		});
	} else if (raw !== null && typeof raw === "object" && typeof raw.id === "string") {
		const known = labels[raw.id];
		const title = raw.title && raw.title !== raw.id ? raw.title : known?.title || raw.title || raw.id;
		out.push({
			id: raw.id,
			title,
			group: raw.group === true || known?.group === true
		});
	}
	return out;
}
/**
* Serialize selected chips back to the platform ids the host validates.
* @param list - selected entries.
* @returns non-empty id strings in selection order.
*/
function plainIds(list) {
	const out = [];
	for (const item of list) {
		const id = entryId(item);
		if (id !== "") out.push(id);
	}
	return out;
}
/**
* Normalize the state route's config into the editable draft.
* @param body - state route configuration.
* @param labels - labels known so far.
* @returns a detached draft safe to mutate.
*/
function normalizeConfig(body, labels) {
	const config = JSON.parse(JSON.stringify(body));
	config.apiHash = void 0;
	if (!Array.isArray(config.sources)) config.sources = [];
	for (const source of config.sources) {
		source.chats = hydrateList(source.chats, labels);
		source.users = hydrateList(source.users, labels);
		if (source.store !== "all" && source.store !== "addressed") source.store = "addressed";
		if (source.writable !== true) source.writable = false;
		if (!source.dispatch || typeof source.dispatch !== "object") delete source.dispatch;
		else {
			const dispatch = source.dispatch;
			if (!dispatch.agentPreset) dispatch.agentPreset = "chat-reply";
			if (!dispatch.provider) dispatch.provider = "";
			if (!dispatch.model) dispatch.model = "";
			if (!dispatch.cwd) dispatch.cwd = "";
			if (dispatch.delivery !== "steer" && dispatch.delivery !== "followup" && dispatch.delivery !== "inject") dispatch.delivery = "steer";
			if (dispatch.prompt === void 0) dispatch.prompt = "";
		}
	}
	return config;
}
/**
* Build the POST body from the draft, converting chips and removing absent optional fields.
* @param draft - current editable draft.
* @returns wire configuration accepted by the row schema.
*/
function payloadFromDraft(draft) {
	const payload = JSON.parse(JSON.stringify(draft));
	delete payload.apiHash;
	if (payload.apiId === null || payload.apiId === void 0) delete payload.apiId;
	payload.sources = (Array.isArray(payload.sources) ? payload.sources : []).map((source) => {
		const out = {
			...source,
			chats: plainIds(source.chats),
			users: plainIds(source.users)
		};
		if (!out.dispatch || typeof out.dispatch !== "object") delete out.dispatch;
		return out;
	});
	return payload;
}
/**
* Keep an existing value selectable when a catalog does not list it.
* @param options - catalog entries.
* @param value - currently stored value.
* @param suffix - explanation appended to the fallback label.
* @returns options including the current value.
*/
function withCurrentOption(options, value, suffix) {
	const list = options.slice();
	const current = value || "";
	if (current === "") return list;
	if (list.some((option) => option.value === current)) return list;
	list.unshift({
		value: current,
		label: current + suffix
	});
	return list;
}
/**
* Render a preference dropdown with the same official `Menu` and trigger treatment the
* automatic-review settings page uses for model and reasoning choices.
* @param props - current value, options and change handler.
* @returns the trigger + official menu popup.
*/
function Select(props) {
	const { value, options, onChange, ariaLabel, disabled = false } = props;
	const [open, setOpen] = React.useState(false);
	const selected = options.find((option) => option.value === value);
	const items = options.map((option) => {
		const label = option.label + (option.disabled === true ? " · 当前不可用" : "");
		return {
			id: option.value,
			disabled: option.disabled === true,
			label: option.description === void 0 ? label : React.createElement("span", { className: "dsh-telegram-menu-option" }, React.createElement("span", null, label), React.createElement("small", { className: "dsh-telegram-menu-hint" }, option.description))
		};
	});
	return React.createElement(ui.Menu, {
		open: open && !disabled,
		onClose: () => {
			setOpen(false);
		},
		items,
		selectedId: value,
		portal: true,
		autoFocus: true,
		align: "start",
		minWidthFromAnchor: true,
		onSelect: (id) => {
			setOpen(false);
			onChange(id);
		},
		anchor: React.createElement("button", {
			type: "button",
			className: "dsh-telegram-menu-trigger",
			value,
			disabled,
			"aria-label": ariaLabel,
			"aria-haspopup": "menu",
			"aria-expanded": open,
			onClick: () => {
				setOpen(!open);
			}
		}, React.createElement("span", { className: "dsh-telegram-menu-value" }, selected === void 0 ? value || "请选择" : selected.label + (selected.disabled === true ? " · 当前不可用" : "")), React.createElement(ui.IconChevronDownOutlineRegular, { size: 16 }))
	});
}
/**
* Render one field label, control and optional help line.
* @param label - visible label.
* @param control - control atom.
* @param help - optional help text.
* @returns the field wrapper.
*/
function Field(props) {
	return React.createElement("div", { className: "dsh-telegram-field" }, React.createElement("div", { className: "dsh-telegram-label" }, props.label), props.control, props.help ? React.createElement("div", { className: "dsh-telegram-help" }, props.help) : null);
}
/**
* Render the in-app settings dialog body.
* @param props - localized dialog copy and close handler.
* @returns the panel element.
*/
function SettingsPanel(props) {
	const { copy, ctx, onClose } = props;
	const [loggedIn, setLoggedIn] = React.useState(false);
	const [account, setAccount] = React.useState(null);
	const [rowApiOverride, setRowApiOverride] = React.useState(false);
	const [draft, setDraft] = React.useState(null);
	const [dirty, setDirty] = React.useState(false);
	const [saving, setSaving] = React.useState(false);
	const [status, setStatus] = React.useState({ text: "读取中…" });
	const [presets, setPresets] = React.useState([]);
	const [providers, setProviders] = React.useState([]);
	const [optionsError, setOptionsError] = React.useState("");
	const [models, setModels] = React.useState({});
	const [modelErrors, setModelErrors] = React.useState({});
	const [labels, setLabels] = React.useState({});
	const [queries, setQueries] = React.useState({});
	const [search, setSearch] = React.useState(null);
	const draftRef = React.useRef(null);
	const dirtyRef = React.useRef(false);
	const labelsRef = React.useRef({});
	const modelsRef = React.useRef({});
	const modelErrorsRef = React.useRef({});
	const pendingModelsRef = React.useRef({});
	const searchSeqRef = React.useRef(0);
	const searchTimersRef = React.useRef({});
	const labelsWarmedRef = React.useRef(false);
	function setDraftBoth(next) {
		draftRef.current = next;
		setDraft(next);
	}
	function touch() {
		dirtyRef.current = true;
		setDirty(true);
		setStatus({
			text: "有未保存的改动",
			kind: "edited"
		});
	}
	function mutate(mutator) {
		const current = draftRef.current;
		if (current === null) return;
		mutator(current);
		setDraft({ ...current });
		touch();
	}
	function rememberLabels(entries) {
		if (entries.length === 0) return;
		const next = { ...labelsRef.current };
		for (const entry of entries) if (typeof entry?.id === "string") next[entry.id] = {
			id: entry.id,
			title: entry.title || entry.id,
			group: entry.group === true
		};
		labelsRef.current = next;
		setLabels(next);
	}
	function requestModels(provider) {
		if (!provider) return Promise.resolve();
		if (Object.prototype.hasOwnProperty.call(modelsRef.current, provider)) return Promise.resolve();
		const pending = pendingModelsRef.current[provider];
		if (pending !== void 0) return pending;
		const request = fetch(OPTIONS_PATH + "?provider=" + encodeURIComponent(provider)).then((response) => response.json()).then((body) => {
			modelsRef.current = {
				...modelsRef.current,
				[provider]: Array.isArray(body.models) ? body.models : []
			};
			modelErrorsRef.current = {
				...modelErrorsRef.current,
				[provider]: body.message ? String(body.message) : ""
			};
			setModels(modelsRef.current);
			setModelErrors(modelErrorsRef.current);
		}).catch((error) => {
			modelsRef.current = {
				...modelsRef.current,
				[provider]: []
			};
			modelErrorsRef.current = {
				...modelErrorsRef.current,
				[provider]: String(error)
			};
			setModels(modelsRef.current);
			setModelErrors(modelErrorsRef.current);
		}).then(() => {
			delete pendingModelsRef.current[provider];
		});
		pendingModelsRef.current = {
			...pendingModelsRef.current,
			[provider]: request
		};
		return request;
	}
	function syncModels(provider, chooseFirstIfMissing) {
		const current = draftRef.current;
		if (current === null) return;
		const offered = modelsRef.current[provider] || [];
		let changed = false;
		if (offered.length > 0) for (const source of current.sources) {
			const dispatch = source.dispatch;
			if (!dispatch || dispatch.provider !== provider) continue;
			if (!offered.some((option) => option.value === dispatch.model) && (chooseFirstIfMissing || !dispatch.model)) {
				dispatch.model = offered[0].value;
				changed = true;
			}
		}
		if (changed) {
			setDraft({ ...current });
			touch();
		}
	}
	function requestAndSync(provider, chooseFirstIfMissing) {
		if (!provider) return;
		requestModels(provider).then(() => {
			syncModels(provider, chooseFirstIfMissing);
		});
	}
	async function loadData(silent) {
		if (!silent) setStatus({ text: "读取中…" });
		try {
			const [stateResponse, optionsResponse] = await Promise.all([fetch(STATE_PATH), fetch(OPTIONS_PATH)]);
			const body = await stateResponse.json();
			let options = null;
			try {
				options = await optionsResponse.json();
			} catch {
				options = null;
			}
			if (body.message && body.config === void 0) {
				if (!silent) setStatus({
					text: String(body.message),
					kind: "error"
				});
				return false;
			}
			const resultConfig = body.config || {};
			const normalized = normalizeConfig(resultConfig, labelsRef.current);
			setLoggedIn(body.loggedIn === true);
			setAccount(body.account ?? null);
			setRowApiOverride(resultConfig.apiId !== void 0 && resultConfig.apiId !== null || resultConfig.hasApiHash === true);
			dirtyRef.current = false;
			setDirty(false);
			setDraftBoth(normalized);
			if (options !== null) {
				setPresets(Array.isArray(options.presets) ? options.presets : []);
				setProviders(Array.isArray(options.providers) ? options.providers : []);
				setOptionsError(options.message ? String(options.message) : "");
			} else setOptionsError("无法读取 DSH 的预设与模型提供方列表");
			setStatus({ text: body.loggedIn === true ? `已登录：${body.account || ""} · 修改后点击保存` : "未登录 —— 只能查看" });
			const wanted = /* @__PURE__ */ new Set();
			for (const source of normalized.sources) {
				const provider = source.dispatch?.provider || "";
				if (provider) wanted.add(provider);
			}
			wanted.forEach((provider) => {
				requestAndSync(provider, false);
			});
			if (body.loggedIn === true && !labelsWarmedRef.current) {
				labelsWarmedRef.current = true;
				fetch(SEARCH_PATH + "?q=").then((response) => response.json()).then((result) => {
					rememberLabels(Array.isArray(result.entries) ? result.entries : []);
					if (dirtyRef.current) return;
					const current = draftRef.current;
					if (current === null) return;
					for (const source of current.sources) {
						source.chats = hydrateList(source.chats, labelsRef.current);
						source.users = hydrateList(source.users, labelsRef.current);
					}
					setDraft({ ...current });
				}).catch(() => {});
			}
			return true;
		} catch (error) {
			if (!silent) setStatus({
				text: "读取失败：" + String(error),
				kind: "error"
			});
			return false;
		}
	}
	React.useEffect(() => {
		loadData(false);
	}, []);
	function scheduleSearch(key, query, kind) {
		setQueries((previous) => ({
			...previous,
			[key]: query
		}));
		const timer = searchTimersRef.current[key];
		if (timer !== void 0) clearTimeout(timer);
		const trimmed = query.trim();
		if (trimmed === "") {
			setSearch((previous) => previous?.key === key ? null : previous);
			return;
		}
		const handle = setTimeout(() => {
			runSearch(key, trimmed, kind);
		}, 320);
		searchTimersRef.current = {
			...searchTimersRef.current,
			[key]: handle
		};
	}
	async function runSearch(key, query, kind) {
		const seq = ++searchSeqRef.current;
		setSearch({
			key,
			loading: true,
			entries: [],
			message: ""
		});
		try {
			const body = await (await fetch(SEARCH_PATH + "?q=" + encodeURIComponent(query.trim()))).json();
			if (seq !== searchSeqRef.current) return;
			if (body.message) {
				setSearch({
					key,
					loading: false,
					entries: [],
					message: String(body.message)
				});
				return;
			}
			const entries = (Array.isArray(body.entries) ? body.entries : []).filter((entry) => kind === "users" ? entry.group !== true : entry.group === true);
			rememberLabels(entries);
			setSearch({
				key,
				loading: false,
				entries,
				message: ""
			});
		} catch (error) {
			if (seq !== searchSeqRef.current) return;
			setSearch({
				key,
				loading: false,
				entries: [],
				message: String(error)
			});
		}
	}
	function addEntry(sourceIndex, field, entry) {
		mutate((current) => {
			const source = current.sources[sourceIndex];
			if (!source) return;
			const selected = hydrateList(source[field], labelsRef.current);
			if (selected.some((existing) => existing.id === entry.id)) return;
			selected.push({
				id: entry.id,
				title: entry.title || entry.id,
				group: entry.group === true
			});
			source[field] = selected;
		});
		rememberLabels([entry]);
		const key = sourceIndex + ":" + field;
		setQueries((previous) => ({
			...previous,
			[key]: ""
		}));
		setSearch((previous) => previous?.key === key ? null : previous);
	}
	function removeEntry(sourceIndex, field, entryIndex) {
		mutate((current) => {
			const source = current.sources[sourceIndex];
			if (!source) return;
			const selected = hydrateList(source[field], labelsRef.current);
			selected.splice(entryIndex, 1);
			source[field] = selected;
		});
	}
	async function save() {
		const current = draftRef.current;
		if (current === null || !dirtyRef.current) return;
		for (let index = 0; index < current.sources.length; index++) {
			const id = current.sources[index].id;
			if (!id || id.trim() === "") {
				setStatus({
					text: `保存失败：第 ${index + 1} 条规则缺少规则 ID`,
					kind: "error"
				});
				return;
			}
		}
		const payload = payloadFromDraft(current);
		setStatus({ text: "保存中…" });
		setSaving(true);
		try {
			const body = await (await fetch(STATE_PATH, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ config: payload })
			})).json();
			setSaving(false);
			if (body.message) {
				setStatus({
					text: "保存失败：" + String(body.message),
					kind: "error"
				});
				return;
			}
			dirtyRef.current = false;
			setDirty(false);
			setStatus({ text: "已保存，正在确认配置已生效…" });
			setTimeout(() => {
				if (dirtyRef.current) {
					setStatus({
						text: "已保存；检测到新的改动，未自动重新读取",
						kind: "edited"
					});
					return;
				}
				loadData(true).then((ok) => {
					if (ok && !dirtyRef.current) setStatus({ text: "已保存并生效 · " + (account ? "已登录：" + account : "未登录") });
					else if (!ok) setStatus({ text: "已提交保存；本行重建中，稍后点「重新读取」确认" });
				});
			}, 1400);
		} catch (error) {
			setSaving(false);
			setStatus({
				text: "保存失败：" + String(error),
				kind: "error"
			});
		}
	}
	function modelOptions(provider, currentModel) {
		if (!provider) return [{
			value: "",
			label: "请先选择模型提供方"
		}];
		if (!Object.prototype.hasOwnProperty.call(modelsRef.current, provider)) return [{
			value: currentModel,
			label: (currentModel || "正在读取模型列表…") + (currentModel ? "（正在读取…）" : "")
		}];
		const list = modelsRef.current[provider] || [];
		if (list.length === 0) {
			if (currentModel) return [{
				value: currentModel,
				label: currentModel + (modelErrorsRef.current[provider] ? "（当前值；未能读取模型列表）" : "（当前值；该提供方没有公布模型）")
			}];
			return [{
				value: "",
				label: modelErrorsRef.current[provider] ? "未能读取模型列表" : "该提供方没有可选的模型"
			}];
		}
		return withCurrentOption(list, currentModel, "（当前值，不在可选列表）");
	}
	function inputControl(value, placeholder, onChange, options = {}) {
		return React.createElement(ui.Input, {
			className: "dsh-telegram-input" + (options.className ? " " + options.className : ""),
			type: options.type || "text",
			value: value === void 0 || value === null ? "" : String(value),
			placeholder,
			"aria-label": options.ariaLabel,
			autoComplete: options.type === "password" ? "new-password" : "off",
			onChange: (event) => {
				onChange(event.target.value);
			}
		});
	}
	function switchRow(label, description, checked, onChange) {
		return React.createElement("div", { className: "dsh-telegram-switch-row" }, React.createElement("div", { className: "dsh-telegram-switch-text" }, React.createElement("div", { className: "dsh-telegram-switch-label" }, label), React.createElement("div", { className: "dsh-telegram-help" }, description)), React.createElement(ui.Switch, {
			checked,
			onChange,
			label
		}));
	}
	function picker(sourceIndex, source, field, kind, placeholder, help, emptyLabel) {
		const key = sourceIndex + ":" + field;
		const query = queries[key] || "";
		const selected = hydrateList(source[field], labels);
		const currentSearch = search?.key === key ? search : null;
		const chips = selected.length === 0 ? [React.createElement("span", { className: "dsh-telegram-empty-chip" }, emptyLabel)] : selected.map((entry, entryIndex) => {
			const title = entry.title || entry.id;
			const showTitle = title !== entry.id;
			return React.createElement("span", {
				className: "dsh-telegram-chip",
				key: entry.id + ":" + String(entryIndex)
			}, showTitle ? React.createElement("span", { className: "dsh-telegram-chip-title" }, title) : null, showTitle && entry.group ? React.createElement("span", { className: "dsh-telegram-chip-kind" }, "群") : null, React.createElement("span", { className: "dsh-telegram-chip-id" }, entry.id), React.createElement(ui.Button, {
				variant: "ghost",
				size: "sm",
				className: "dsh-telegram-chip-remove",
				"aria-label": "移除 " + (title || entry.id),
				title: "移除 " + (title || entry.id),
				onClick: () => {
					removeEntry(sourceIndex, field, entryIndex);
				}
			}, "×"));
		});
		const results = currentSearch === null ? null : React.createElement("div", { className: "dsh-telegram-results" }, currentSearch.loading ? React.createElement("div", { className: "dsh-telegram-result-empty" }, query === "" ? "正在读取最近会话与通讯录…" : "搜索中…") : currentSearch.message !== "" ? React.createElement("div", { className: "dsh-telegram-result-empty" }, currentSearch.message) : currentSearch.entries.length === 0 ? React.createElement("div", { className: "dsh-telegram-result-empty" }, "没有匹配结果，试试名字、用户名或其他关键词") : currentSearch.entries.map((entry) => React.createElement(ui.Button, {
			key: entry.id,
			variant: "ghost",
			size: "sm",
			className: "dsh-telegram-result-item",
			onClick: () => {
				addEntry(sourceIndex, field, entry);
			}
		}, React.createElement("span", { className: "dsh-telegram-result-kind" }, entry.group ? "群" : "人"), React.createElement("span", { className: "dsh-telegram-result-name" }, entry.title || entry.id), React.createElement("span", { className: "dsh-telegram-result-id" }, entry.id))));
		return React.createElement("div", { className: "dsh-telegram-picker" }, React.createElement("div", { className: "dsh-telegram-chips" }, ...chips), React.createElement("div", { className: "dsh-telegram-searchline" }, inputControl(query, placeholder, (next) => {
			scheduleSearch(key, next, kind);
		}, { ariaLabel: field === "chats" ? "搜索聊天" : "搜索发送者" }), React.createElement(ui.Button, {
			variant: "outline",
			size: "sm",
			className: "dsh-telegram-search-button",
			onClick: () => {
				runSearch(key, queries[key] || "", kind);
			}
		}, "搜索")), results, React.createElement("div", { className: "dsh-telegram-help" }, help));
	}
	function dispatchBlock(source) {
		const dispatch = source.dispatch;
		if (!dispatch) return null;
		const presetOptions = withCurrentOption(presets, dispatch.agentPreset, "（当前值，不在预设列表）");
		const providerOptions = withCurrentOption(providers, dispatch.provider, "（当前值，不在提供方列表）");
		const modelList = modelOptions(dispatch.provider, dispatch.model);
		return React.createElement("div", { className: "dsh-telegram-subcard" }, React.createElement("div", { className: "dsh-telegram-subcard-title" }, "自动回复的会话配置"), React.createElement("div", { className: "dsh-telegram-help" }, "这些字段决定用哪个 agent 预设、模型和目录来回答消息。"), React.createElement("div", { className: "dsh-telegram-grid" }, React.createElement(Field, {
			label: "Agent 预设（agentPreset）",
			control: React.createElement(Select, {
				value: dispatch.agentPreset,
				options: presetOptions,
				ariaLabel: "Agent 预设（agentPreset）",
				onChange: (value) => {
					mutate((current) => {
						current.sources.find((item) => item === source).dispatch.agentPreset = value;
					});
				}
			}),
			help: "来自 DSH 当前已注册的 agent 预设；读取失败时保留当前值。"
		}), React.createElement(Field, {
			label: "模型提供方（provider）",
			control: React.createElement(Select, {
				value: dispatch.provider,
				options: providerOptions,
				ariaLabel: "模型提供方（provider）",
				onChange: (value) => {
					mutate((current) => {
						current.sources.find((item) => item === source).dispatch.provider = value;
					});
					requestAndSync(value, true);
				}
			}),
			help: "来自 DSH 当前已注册的模型提供方；切换后会刷新模型列表。"
		})), React.createElement("div", { className: "dsh-telegram-grid" }, React.createElement(Field, {
			label: "模型 ID（model）",
			control: React.createElement(Select, {
				value: dispatch.model,
				options: modelList,
				ariaLabel: "模型 ID（model）",
				onChange: (value) => {
					mutate((current) => {
						current.sources.find((item) => item === source).dispatch.model = value;
					});
				}
			}),
			help: "来自所选提供方公布的模型目录；读取失败时保留当前值。"
		}), React.createElement(Field, {
			label: "工作目录（cwd）",
			control: inputControl(dispatch.cwd, "C:/Users/me/.dsh/im", (value) => {
				mutate((current) => {
					current.sources.find((item) => item === source).dispatch.cwd = value;
				});
			}, {
				className: "dsh-telegram-mono",
				ariaLabel: "工作目录（cwd）"
			}),
			help: "必须是已存在的绝对路径。"
		})), React.createElement("div", { className: "dsh-telegram-grid" }, React.createElement(Field, {
			label: "消息如何送达 agent",
			control: React.createElement(Select, {
				value: dispatch.delivery,
				options: [
					{
						value: "steer",
						label: "steer · 插入当前回合"
					},
					{
						value: "followup",
						label: "followup · 作为后续消息"
					},
					{
						value: "inject",
						label: "inject · 直接注入"
					}
				],
				ariaLabel: "消息如何送达 agent",
				onChange: (value) => {
					mutate((current) => {
						current.sources.find((item) => item === source).dispatch.delivery = value;
					});
				}
			})
		})), React.createElement(Field, {
			label: "分派提示词",
			control: React.createElement("textarea", {
				className: "dsh-telegram-textarea",
				value: dispatch.prompt || "",
				placeholder: "可选：给分派会话的额外说明",
				"aria-label": "分派提示词",
				onChange: (event) => {
					mutate((current) => {
						current.sources.find((item) => item === source).dispatch.prompt = event.target.value;
					});
				}
			})
		}));
	}
	function ruleCard(source, index) {
		const hasDispatch = source.dispatch !== void 0 && source.dispatch !== null;
		const ruleKey = source.id || "规则 " + String(index + 1);
		return React.createElement("div", {
			className: "dsh-telegram-card dsh-telegram-rule-card",
			key: String(index)
		}, React.createElement("div", { className: "dsh-telegram-rule-head" }, React.createElement("div", { className: "dsh-telegram-rule-title" }, React.createElement("span", { className: "dsh-telegram-rule-badge" }, "规则 " + String(index + 1)), React.createElement("h3", { className: "dsh-telegram-rule-name" }, source.id || "未命名规则")), React.createElement(ui.Button, {
			variant: "ghost",
			size: "sm",
			className: "dsh-telegram-danger",
			onClick: () => {
				if (typeof confirm === "function" && !confirm("删除规则「" + ruleKey + "」？删除后需要点击保存才会生效。")) return;
				mutate((current) => {
					current.sources.splice(index, 1);
				});
			}
		}, "删除规则")), React.createElement(Field, {
			label: "规则 ID",
			control: inputControl(source.id, "telegram-home", (value) => {
				mutate((current) => {
					current.sources[index].id = value;
				});
			}, { ariaLabel: "规则 ID" }),
			help: "决定会话存储与分派键；修改后会被视为一条新规则。"
		}), React.createElement(Field, {
			label: "接收哪些聊天",
			control: picker(index, source, "chats", "chats", "按群名或频道名搜索；留空点搜索可列出最近会话", "不选表示这个账号的所有聊天都准入。", "未选择 · 当前准入这个账号的所有聊天")
		}), React.createElement(Field, {
			label: "接收哪些人",
			control: picker(index, source, "users", "users", "按联系人名字或用户名搜索", "不选表示不按发送者过滤。", "未选择 · 不限制发送者")
		}), React.createElement("div", { className: "dsh-telegram-grid" }, React.createElement(Field, {
			label: "存储范围",
			control: React.createElement(Select, {
				value: source.store,
				options: [{
					value: "addressed",
					label: "只存 @ 到本账号的消息"
				}, {
					value: "all",
					label: "存全部消息（历史需要）"
				}],
				ariaLabel: "存储范围",
				onChange: (value) => {
					mutate((current) => {
						current.sources[index].store = value;
					});
				}
			})
		})), switchRow("允许会话往这些聊天发消息", "关闭时仍会接收和存储，但不会发出任何回复。", source.writable === true, (next) => {
			mutate((current) => {
				current.sources[index].writable = next;
			});
		}), switchRow("交给分派会话自动回复", "关闭时消息只入库，不会交给 agent 回答。", hasDispatch, (next) => {
			mutate((current) => {
				const target = current.sources[index];
				if (!next) {
					target.dispatch = null;
					return;
				}
				let defaultPreset = "chat-reply";
				if (presets.find((option) => option.value === "chat-reply") === void 0) defaultPreset = presets.find((option) => option.disabled !== true)?.value || "chat-reply";
				const defaultProvider = providers[0]?.value || "";
				target.dispatch = {
					agentPreset: defaultPreset,
					provider: defaultProvider,
					model: "",
					cwd: "",
					delivery: "steer",
					prompt: ""
				};
			});
			if (next) {
				const provider = draftRef.current?.sources[index]?.dispatch?.provider || "";
				if (provider) requestAndSync(provider, true);
			}
		}), hasDispatch ? dispatchBlock(source) : null);
	}
	function rulesSection(current) {
		const out = [];
		out.push(React.createElement("div", {
			className: "dsh-telegram-section-head",
			key: "section-head"
		}, React.createElement("div", { className: "dsh-telegram-section-heading" }, React.createElement("div", { className: "dsh-telegram-section-title" }, React.createElement("h2", { className: "dsh-telegram-section-title-text" }, "准入规则"), React.createElement("span", { className: "dsh-telegram-count-pill" }, String(current.sources.length))), React.createElement("p", { className: "dsh-telegram-section-sub" }, "决定哪些聊天、哪些人的消息会被接收，以及要不要自动回复。")), React.createElement(ui.Button, {
			variant: "outline",
			size: "sm",
			onClick: () => {
				mutate((draftCurrent) => {
					draftCurrent.sources.push({
						id: "telegram-" + String(draftCurrent.sources.length + 1),
						chats: [],
						users: [],
						writable: false,
						store: "addressed"
					});
				});
			}
		}, "+ 新增规则")));
		if (current.sources.length === 0) out.push(React.createElement("div", {
			className: "dsh-telegram-empty-state",
			key: "empty"
		}, React.createElement("b", null, "还没有准入规则"), React.createElement("span", null, "添加规则并选择聊天后，这个账号才会接收消息；不配置时消息不会入库，也不会被回答。")));
		else current.sources.forEach((source, index) => {
			out.push(ruleCard(source, index));
		});
		return out;
	}
	function generalSection(current) {
		return React.createElement("div", {
			className: "dsh-telegram-card",
			key: "general"
		}, React.createElement("h2", { className: "dsh-telegram-card-title" }, "通用设置"), React.createElement(Field, {
			label: "富消息（标题、列表、表格）",
			control: React.createElement(Select, {
				value: current.richMessages,
				options: [
					{
						value: "auto",
						label: "自动 · 仅机器人账号启用"
					},
					{
						value: "on",
						label: "开启"
					},
					{
						value: "off",
						label: "关闭"
					}
				],
				ariaLabel: "富消息",
				onChange: (value) => {
					mutate((d) => {
						d.richMessages = value;
					});
				}
			}),
			help: "用户账号如果要发送富消息，请选择「开启」。"
		}), React.createElement("details", { className: "dsh-telegram-advanced" }, React.createElement("summary", { className: "dsh-telegram-advanced-summary" }, "路径、API 凭据与调试"), React.createElement("div", { className: "dsh-telegram-advanced-body" }, React.createElement(Field, {
			label: "项目目录",
			control: inputControl(current.projectDir, "", (value) => {
				mutate((d) => {
					d.projectDir = value;
				});
			}, {
				className: "dsh-telegram-mono",
				ariaLabel: "项目目录"
			}),
			help: "日志默认落在这个目录的 logs/ 下。"
		}), React.createElement(Field, {
			label: "日志文件",
			control: inputControl(current.logFile, "", (value) => {
				mutate((d) => {
					d.logFile = value;
				});
			}, {
				className: "dsh-telegram-mono",
				ariaLabel: "日志文件"
			}),
			help: "每一条连接和操作记录都会追加到这里。"
		}), React.createElement("div", { className: "dsh-telegram-api-credentials" }, React.createElement("div", { className: "dsh-telegram-subcard-title" }, "API 凭据（与上方凭据表单同步）"), React.createElement("div", { className: "dsh-telegram-help" }, "api_id 与 api_hash 保存在 DSH 凭据（TG_API_ID / TG_API_HASH），不是行配置；这里和插件行页面上方的凭据表单读写同一份数据。"), rowApiOverride ? React.createElement("div", { className: "dsh-telegram-banner dsh-telegram-api-override" }, "注意：当前行配置里还固定了 apiId / apiHash 覆盖值，它们优先于 DSH 凭据。要让两处完全一致，请在 profile 的 im-telegram 行配置中删除 apiId / apiHash。") : null, React.createElement(CredentialSection, { ctx })), switchRow("记录卡片与按钮的调试日志", "排查挂载、扫码与设置保存问题时开启。", current.debug === true, (next) => {
			mutate((d) => {
				d.debug = next;
			});
		}))));
	}
	const statusClass = "dsh-telegram-status" + (status.kind ? " dsh-telegram-status-" + status.kind : "");
	const titleBar = React.createElement("div", { className: "dsh-telegram-settings-bar" }, React.createElement("strong", { className: "dsh-telegram-settings-bar-title" }, copy.settingsDialogTitle), React.createElement(ui.Button, {
		variant: "ghost",
		size: "sm",
		onClick: onClose
	}, copy.settingsClose));
	if (draft === null) return React.createElement("div", { className: "dsh-telegram-settings-view" }, titleBar, React.createElement("div", { className: "dsh-telegram-settings-scroll" }, React.createElement("div", { className: "dsh-telegram-empty-state" }, React.createElement("b", null, "Telegram 设置"), React.createElement("span", null, status.text), React.createElement("div", { className: "dsh-telegram-retry" }, React.createElement(ui.Button, {
		variant: "outline",
		size: "sm",
		onClick: () => {
			loadData(false);
		}
	}, "重新读取")))));
	return React.createElement("div", { className: "dsh-telegram-settings-view" }, titleBar, React.createElement("div", { className: "dsh-telegram-settings-scroll" }, !loggedIn ? React.createElement("div", { className: "dsh-telegram-banner" }, "这个账号还没有登录。登录后才能读取联系人和搜索聊天——请先在插件页本行的「配置」里完成扫码登录，再回到这一页。") : null, optionsError !== "" ? React.createElement("div", { className: "dsh-telegram-banner" }, "读取 DSH 预设或模型提供方列表时遇到问题：" + optionsError) : null, ...rulesSection(draft), generalSection(draft)), React.createElement("div", { className: "dsh-telegram-settings-footer" }, React.createElement("div", { className: statusClass }, status.text), React.createElement(ui.Button, {
		variant: "outline",
		size: "md",
		disabled: saving,
		onClick: () => {
			if (dirtyRef.current && typeof confirm === "function" && !confirm("放弃未保存的改动并重新读取？")) return;
			loadData(false);
		}
	}, "重新读取"), React.createElement(ui.Button, {
		variant: "primary",
		size: "md",
		disabled: !loggedIn || !dirty || saving,
		onClick: () => {
			save();
		}
	}, saving ? "保存中…" : "保存更改")));
}
// src/client/settings-section.ts
/**
* The row's settings entry and the in-app dialog built from the official DSH UI primitives.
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
	}, React.createElement(SettingsPanel, {
		key: "panel",
		copy,
		ctx,
		onClose: () => {
			setOpen(false);
		}
	})));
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
}, meta: () => ({ stylesheets: { 'settings.css': { text: () => "/* Telegram settings panel layout. Controls themselves come from DSH's official UI primitives;\n   the native selects and textarea reuse the official design tokens and select arrow. */\n[role=\"dialog\"].dsh-telegram-settings-modal {\n  width: min(980px, calc(100vw - 48px));\n  height: min(840px, calc(100vh - 48px));\n  max-width: 100%;\n  max-height: 100%;\n  padding: 0;\n  gap: 0;\n  overflow: hidden;\n}\n\n.dsh-telegram-settings-view {\n  display: flex;\n  flex-direction: column;\n  width: 100%;\n  height: 100%;\n  min-height: 0;\n  background: var(--dsw-alias-bg-layer-2);\n  color: var(--dsw-alias-label-primary);\n}\n\n.dsh-telegram-settings-bar {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 12px;\n  padding: 12px 20px;\n  border-bottom: 1px solid var(--dsw-alias-border-l3, rgba(128, 128, 128, .24));\n}\n\n.dsh-telegram-settings-bar-title {\n  font-size: 15px;\n  line-height: 22px;\n  font-weight: 600;\n}\n\n.dsh-telegram-settings-scroll {\n  flex: 1 1 auto;\n  min-height: 0;\n  overflow: auto;\n  padding: 18px 24px 24px;\n}\n\n.dsh-telegram-settings-footer {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  padding: 12px 20px;\n  border-top: 1px solid var(--dsw-alias-border-l3, rgba(128, 128, 128, .24));\n  background: var(--dsw-alias-bg-layer-2);\n}\n\n.dsh-telegram-status {\n  flex: 1 1 auto;\n  min-width: 0;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n  font-size: 12px;\n  line-height: 18px;\n  color: var(--dsw-alias-label-tertiary);\n}\n\n.dsh-telegram-status-edited { color: var(--dsw-alias-label-primary); font-weight: 500; }\n.dsh-telegram-status-error { color: var(--dsw-alias-state-error-primary, #c93b3b); }\n\n.dsh-telegram-section-head {\n  display: flex;\n  align-items: flex-start;\n  justify-content: space-between;\n  gap: 16px;\n  margin: 2px 2px 12px;\n}\n\n.dsh-telegram-section-heading { flex: 1 1 auto; min-width: 0; }\n\n.dsh-telegram-section-title {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n}\n\n.dsh-telegram-section-title-text {\n  margin: 0;\n  font-size: 15px;\n  line-height: 22px;\n  font-weight: 600;\n}\n\n.dsh-telegram-section-sub {\n  margin: 2px 0 0;\n  font-size: 12px;\n  line-height: 18px;\n  color: var(--dsw-alias-label-tertiary);\n}\n\n.dsh-telegram-count-pill {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  min-width: 20px;\n  height: 18px;\n  padding: 0 7px;\n  border-radius: 999px;\n  background: var(--dsw-alias-bg-layer-1);\n  color: var(--dsw-alias-label-secondary);\n  font-size: 11px;\n  font-variant-numeric: tabular-nums;\n}\n\n.dsh-telegram-card {\n  box-sizing: border-box;\n  border: .5px solid var(--dsw-alias-border-l4, rgba(128, 128, 128, .24));\n  border-radius: var(--dsw-radius-lg, 12px);\n  background: var(--dsw-alias-bg-layer-1);\n  padding: 16px 18px 18px;\n  margin: 0 0 14px;\n}\n\n.dsh-telegram-rule-card { padding-top: 14px; }\n\n.dsh-telegram-card-title {\n  margin: 0;\n  font-size: 14px;\n  line-height: 22px;\n  font-weight: 600;\n}\n\n.dsh-telegram-rule-head {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 12px;\n}\n\n.dsh-telegram-rule-title {\n  display: flex;\n  align-items: center;\n  gap: 9px;\n  min-width: 0;\n}\n\n.dsh-telegram-rule-badge {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  flex: none;\n  height: 20px;\n  padding: 0 8px;\n  border-radius: 999px;\n  background: var(--dsw-alias-bg-layer-2);\n  color: var(--dsw-alias-label-secondary);\n  font-size: 11px;\n  font-weight: 600;\n  font-variant-numeric: tabular-nums;\n}\n\n.dsh-telegram-rule-name {\n  margin: 0;\n  font-size: 14px;\n  line-height: 22px;\n  font-weight: 600;\n  white-space: nowrap;\n  overflow: hidden;\n  text-overflow: ellipsis;\n}\n\nbutton.dsh-telegram-danger { color: var(--dsw-alias-state-error-primary, #c93b3b); }\n\n.dsh-telegram-field {\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n  margin-top: 14px;\n  min-width: 0;\n}\n\n.dsh-telegram-label {\n  font-size: 13px;\n  line-height: 18px;\n  font-weight: 500;\n  color: var(--dsw-alias-label-primary);\n}\n\n.dsh-telegram-help {\n  margin: 0;\n  font-size: 12px;\n  line-height: 18px;\n  color: var(--dsw-alias-label-tertiary);\n}\n\n.dsh-telegram-grid {\n  display: grid;\n  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));\n  gap: 0 16px;\n}\n\n.dsh-telegram-grid > .dsh-telegram-field { margin-top: 14px; }\n\n.dsh-telegram-field .dsh-telegram-input { width: 100%; }\n.dsh-telegram-mono input { font-family: var(--ds-font-family-code, ui-monospace, Consolas, monospace); font-size: 12.5px; }\n\n/* Same trigger treatment as the official automatic-review preference dropdowns: a borderless\n   36px field-height button with a trailing chevron; choices open in the official Menu surface. */\n.dsh-telegram-menu-trigger {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 12px;\n  width: 100%;\n  height: 36px;\n  padding: 0 14px;\n  border: 0;\n  border-radius: var(--dsw-radius-md);\n  background: var(--dsw-alias-bg-module-platform);\n  color: var(--dsw-alias-label-primary);\n  font: inherit;\n  cursor: pointer;\n  text-align: left;\n}\n\n.dsh-telegram-menu-trigger > .dsh-telegram-menu-value {\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.dsh-telegram-menu-trigger > svg { flex: none; }\n\n@media (hover: hover) {\n  .dsh-telegram-menu-trigger:hover:enabled { background: var(--dsw-alias-interactive-bg-hover); }\n}\n\n.dsh-telegram-menu-trigger[aria-expanded='true'] { background: var(--dsw-alias-interactive-bg-hover); }\n.dsh-telegram-menu-trigger:disabled { color: var(--dsw-alias-label-tertiary); cursor: default; }\n\n.dsh-telegram-menu-hint {\n  display: block;\n  margin-top: 2px;\n  max-width: 32ch;\n  color: var(--dsw-alias-label-tertiary);\n  font-size: 12px;\n  line-height: 18px;\n  white-space: normal;\n}\n\n.dsh-telegram-textarea {\n  box-sizing: border-box;\n  width: 100%;\n  min-height: 72px;\n  padding: 6px 10px;\n  border: .5px solid var(--dsw-alias-border-l4, rgba(128, 128, 128, .32));\n  border-radius: var(--dsw-radius-md, 8px);\n  font: inherit;\n  font-size: 14px;\n  line-height: 22px;\n  color: var(--dsw-alias-label-primary);\n  background: var(--dsw-alias-bg-layer-1);\n  resize: vertical;\n  outline: none;\n}\n\n.dsh-telegram-textarea::placeholder { color: var(--dsw-alias-label-tertiary); }\n.dsh-telegram-textarea:focus { border-color: var(--dsw-alias-state-business-primary, #4f7df3); }\n\n.dsh-telegram-switch-row {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 16px;\n  margin-top: 12px;\n  padding: 10px 12px;\n  border: .5px solid var(--dsw-alias-border-l4, rgba(128, 128, 128, .2));\n  border-radius: var(--dsw-radius-md, 8px);\n}\n\n.dsh-telegram-switch-text { min-width: 0; }\n.dsh-telegram-switch-label { font-size: 13px; line-height: 18px; font-weight: 500; }\n\n.dsh-telegram-subcard {\n  margin-top: 12px;\n  padding: 14px 14px 16px;\n  border: .5px solid var(--dsw-alias-border-l4, rgba(128, 128, 128, .2));\n  border-radius: var(--dsw-radius-md, 8px);\n  background: var(--dsw-alias-bg-layer-2);\n}\n\n.dsh-telegram-subcard-title {\n  margin: 0 0 2px;\n  font-size: 13px;\n  line-height: 18px;\n  font-weight: 600;\n}\n\n.dsh-telegram-picker { margin-top: 0; }\n\n.dsh-telegram-chips {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 6px;\n  min-height: 28px;\n  margin-bottom: 8px;\n}\n\n.dsh-telegram-empty-chip {\n  padding: 4px 10px;\n  border: .5px dashed var(--dsw-alias-border-l4, rgba(128, 128, 128, .3));\n  border-radius: 999px;\n  font-size: 12px;\n  color: var(--dsw-alias-label-tertiary);\n}\n\n.dsh-telegram-chip {\n  display: inline-flex;\n  align-items: center;\n  gap: 6px;\n  max-width: 100%;\n  padding: 3px 4px 3px 9px;\n  border: .5px solid var(--dsw-alias-border-l4, rgba(128, 128, 128, .24));\n  border-radius: 999px;\n  background: var(--dsw-alias-bg-layer-2);\n  font-size: 12px;\n  line-height: 18px;\n}\n\n.dsh-telegram-chip-title {\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n  max-width: 240px;\n  font-weight: 500;\n}\n\n.dsh-telegram-chip-kind {\n  padding: 0 5px;\n  border-radius: 4px;\n  background: var(--dsw-alias-bg-layer-1);\n  color: var(--dsw-alias-label-secondary);\n  font-size: 10.5px;\n  font-weight: 600;\n}\n\n.dsh-telegram-chip-id {\n  font-family: var(--ds-font-family-code, ui-monospace, Consolas, monospace);\n  font-size: 11px;\n  color: var(--dsw-alias-label-tertiary);\n  white-space: nowrap;\n}\n\n.dsh-telegram-chip button.dsh-telegram-chip-remove {\n  flex: none;\n  width: 20px;\n  height: 20px;\n  min-height: 20px;\n  padding: 0;\n  border-radius: 999px;\n  font-size: 14px;\n  line-height: 1;\n}\n\n.dsh-telegram-searchline {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n}\n\n.dsh-telegram-searchline .dsh-telegram-input { flex: 1 1 auto; min-width: 0; }\n.dsh-telegram-searchline .dsh-telegram-search-button { flex: 0 0 auto; white-space: nowrap; }\n\n.dsh-telegram-results {\n  display: flex;\n  flex-direction: column;\n  margin-top: 8px;\n  padding: 4px;\n  max-height: 240px;\n  overflow: auto;\n  border: .5px solid var(--dsw-alias-border-l4, rgba(128, 128, 128, .24));\n  border-radius: var(--dsw-radius-md, 8px);\n  background: var(--dsw-alias-bg-layer-1);\n}\n\n.dsh-telegram-result-empty {\n  padding: 8px 10px;\n  font-size: 12px;\n  line-height: 18px;\n  color: var(--dsw-alias-label-tertiary);\n}\n\n.dsh-telegram-results button.dsh-telegram-result-item {\n  width: 100%;\n  height: auto;\n  min-height: 32px;\n  justify-content: flex-start;\n  gap: 8px;\n  padding: 5px 8px;\n  border-radius: 6px;\n  font-size: 13px;\n  font-weight: 400;\n  text-align: left;\n}\n\n.dsh-telegram-result-kind {\n  flex: none;\n  padding: 1px 6px;\n  border-radius: 4px;\n  background: var(--dsw-alias-bg-layer-2);\n  color: var(--dsw-alias-label-secondary);\n  font-size: 10.5px;\n  font-weight: 600;\n}\n\n.dsh-telegram-result-name {\n  min-width: 0;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.dsh-telegram-result-id {\n  flex: none;\n  margin-left: auto;\n  font-family: var(--ds-font-family-code, ui-monospace, Consolas, monospace);\n  font-size: 11px;\n  color: var(--dsw-alias-label-tertiary);\n}\n\n.dsh-telegram-empty-state {\n  display: flex;\n  flex-direction: column;\n  align-items: center;\n  gap: 6px;\n  padding: 28px 20px;\n  border: .5px dashed var(--dsw-alias-border-l4, rgba(128, 128, 128, .3));\n  border-radius: var(--dsw-radius-lg, 12px);\n  margin-bottom: 14px;\n  text-align: center;\n  color: var(--dsw-alias-label-tertiary);\n  font-size: 12.5px;\n  line-height: 18px;\n}\n\n.dsh-telegram-empty-state b { color: var(--dsw-alias-label-primary); font-size: 14px; font-weight: 600; }\n.dsh-telegram-retry { margin-top: 6px; }\n\n.dsh-telegram-banner {\n  margin-bottom: 14px;\n  padding: 10px 12px;\n  border-radius: var(--dsw-radius-md, 8px);\n  background: rgba(240, 160, 32, .12);\n  border: .5px solid rgba(240, 160, 32, .36);\n  font-size: 12.5px;\n  line-height: 18px;\n}\n\n.dsh-telegram-advanced {\n  margin-top: 14px;\n  padding-top: 14px;\n  border-top: .5px solid var(--dsw-alias-border-l3, rgba(128, 128, 128, .24));\n}\n\n.dsh-telegram-advanced-summary {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  list-style: none;\n  cursor: pointer;\n  user-select: none;\n  font-size: 13px;\n  line-height: 18px;\n  font-weight: 500;\n}\n\n.dsh-telegram-advanced-summary::-webkit-details-marker { display: none; }\n.dsh-telegram-advanced-summary::after { content: '展开'; font-size: 12px; font-weight: 400; color: var(--dsw-alias-state-business-primary, #4f7df3); }\n.dsh-telegram-advanced[open] > .dsh-telegram-advanced-summary::after { content: '收起'; }\n.dsh-telegram-advanced-body { padding-bottom: 2px; }\n\n.dsh-telegram-api-credentials {\n  margin-top: 14px;\n  padding-top: 14px;\n  border-top: .5px solid var(--dsw-alias-border-l3, rgba(128, 128, 128, .24));\n}\n\n.dsh-telegram-api-credentials .dsh-telegram-cred {\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n  margin-top: 10px;\n}\n\n.dsh-telegram-api-credentials .dsh-telegram-cred-lead {\n  margin: 0;\n  font-size: 12px;\n  line-height: 18px;\n  color: var(--dsw-alias-label-tertiary);\n}\n\n.dsh-telegram-api-credentials .dsh-telegram-cred-state {\n  margin: 0;\n  font-size: 12px;\n  line-height: 18px;\n  color: var(--dsw-alias-label-secondary);\n}\n\n.dsh-telegram-api-credentials .dsh-telegram-cred-ok,\n.dsh-telegram-api-credentials .dsh-telegram-cred-error {\n  margin: 0;\n  font-size: 12px;\n  line-height: 18px;\n}\n\n.dsh-telegram-api-credentials .dsh-telegram-cred-ok { color: var(--dsw-alias-state-success-primary, #2e7d32); }\n.dsh-telegram-api-credentials .dsh-telegram-cred-error { color: var(--dsw-alias-state-error-primary, #c93b3b); }\n\n.dsh-telegram-banner.dsh-telegram-api-override { margin: 8px 0 0; }\n\n@media (max-width: 560px) {\n  .dsh-telegram-settings-scroll { padding: 14px; }\n  .dsh-telegram-settings-bar, .dsh-telegram-settings-footer { padding-left: 14px; padding-right: 14px; }\n  .dsh-telegram-section-head { flex-direction: column; gap: 8px; }\n  .dsh-telegram-card { padding: 14px; }\n}\n" } } }) })
