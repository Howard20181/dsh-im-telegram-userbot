/**
 * Browser half of the adapter: the API credential form on the bundle's row page.
 *
 * DSH serves one client bundle per package that declares `dsh.client`; the browser peer is this
 * file, which registers a `plugins.row.config` entry for the `im-telegram` row. The values it
 * collects go straight to the harness credential store through the credentials remote, never into
 * the profile patch — the same store the host half reads before each connection.
 *
 * Written against the client module contract by hand: `window.__ModuleLoader__.load` receives the
 * factory and resolves `react` and the UI primitives through the loader's module table, so this
 * package needs no client build step.
 *
 * @module dsh-im-telegram-userbot/client
 */

window.__ModuleLoader__.load({
  id: 'dsh-im-telegram-userbot',
  factory: require => {
    const module = { exports: {} }
    const exports = module.exports
    const React = /** @type {any} */ (require('react'))
    const ui = /** @type {any} */ (require('@deepseek-ai/dsh-client-ui-primitives/client'))

    /** Credential references this adapter reads; the host half resolves the same names. */
    const REF_ID = 'TG_API_ID'
    const REF_HASH = 'TG_API_HASH'
    /** The row this package's patch declares, as the Plugins page keys row configuration. */
    const ROW_KEY = 'dsh-im-telegram-userbot#im-telegram'
    /** The host half's QR route; same origin as this page, so no address is configured here. */
    const LOGIN_PATH = '/telegram-userbot/login'
    /** How often the panel re-reads the attempt while one is running. */
    const POLL_MS = 2000

    const COPY = {
      zh: {
        summarySet: '已配置 api_id / api_hash',
        summaryUnset: '未配置 API 凭据',
        title: 'Telegram API 凭据',
        lead: '这两项由 my.telegram.org → API development tools 提供，是应用标识，所有账号共用；不等于账号密码，也不等于凭据记录里的登录授权（grant）。',
        idLabel: 'api_id',
        idHint: '5–10 位数字。',
        hashLabel: 'api_hash',
        hashHint: '32 位十六进制。',
        configured: '已配置，填入新值可覆盖。',
        unset: '尚未配置。',
        save: '保存到 DSH 凭据',
        saving: '保存中…',
        saved: '已保存，连接会使用新的凭据。',
        badId: 'api_id 应该是 5–10 位数字。',
        badHash: 'api_hash 应该是 32 位十六进制字符。',
        readOnly: '当前凭据存储只读，无法在这里保存。',
        failed: '保存失败',
        loginTitle: '扫码登录',
        loginLead: '用手机 Telegram「设置 → 设备 → 扫描二维码」扫这里出现的码，就为这个插件登录一个用户账号。登录产生的授权会写进 DSH 凭据，之后的连接都用它。',
        loginStart: '开始扫码',
        loginWaiting: '等待手机确认…这次不扫的话，码过期后会自动换新码。',
        loginPassword: '这个账号有两步验证密码：',
        loginPasswordHint: '提示：',
        loginSubmit: '提交',
        loginCancel: '取消',
        loginDone: '已登录',
        loginFailed: '登录失败',
      },
      en: {
        summarySet: 'api_id / api_hash configured',
        summaryUnset: 'API credentials missing',
        title: 'Telegram API credentials',
        lead: 'Both come from my.telegram.org → API development tools. They identify the application, are shared by every account, and are neither your password nor the account grant stored in the DSH credential records.',
        idLabel: 'api_id',
        idHint: '5–10 digits.',
        hashLabel: 'api_hash',
        hashHint: '32 hexadecimal characters.',
        configured: 'Configured; entering new values replaces them.',
        unset: 'Not configured yet.',
        save: 'Save to DSH credentials',
        saving: 'Saving…',
        saved: 'Saved. The next connection uses the new pair.',
        badId: 'api_id must be 5–10 digits.',
        badHash: 'api_hash must be 32 hexadecimal characters.',
        readOnly: 'The credential store is read-only here.',
        failed: 'Save failed',
        loginTitle: 'Sign in with a QR code',
        loginLead: 'Scan the code below with Telegram on your phone (Settings → Devices → Scan a QR code) to sign a user account in for this plugin. The authorization it produces is written to the DSH credential store, and later connections reuse it.',
        loginStart: 'Show the code',
        loginWaiting: 'Waiting for the phone… an unscanned code is replaced when it expires.',
        loginPassword: 'This account uses a two-step password:',
        loginPasswordHint: 'Hint: ',
        loginSubmit: 'Submit',
        loginCancel: 'Cancel',
        loginDone: 'Signed in',
        loginFailed: 'Sign-in failed',
      },
    }

    /** Copy for the Active language, falling back to English. */
    const copyFor = locale => (String(locale ?? '').toLowerCase().startsWith('zh') ? COPY.zh : COPY.en)

    const validId = text => /^\d{5,10}$/.test(String(text).trim())
    const validHash = text => /^[0-9a-fA-F]{32}$/.test(String(text).trim())

    /**
     * The credential section of the row page.
     *
     * @param {object} props - page view, plus `ctx` from this registration's injection.
     * @returns {any} the section.
     */
    function CredentialSection(props) {
      const ctx = props.ctx
      const copy = copyFor(ctx.locale?.current ?? 'zh')
      const [state, setState] = React.useState({
        idText: '', hashText: '', configured: false, writable: true, saving: false, message: '', failed: false,
      })

      const refresh = React.useCallback(async () => {
        const response = await ctx.remote.credentials.describe([REF_ID, REF_HASH])
        if (response?.ok !== true) return
        const id = response.value[REF_ID]
        const hash = response.value[REF_HASH]
        setState(previous => ({
          ...previous,
          configured: id?.configured === true && hash?.configured === true,
          writable: id?.writable !== false && hash?.writable !== false,
        }))
      }, [ctx])

      React.useEffect(() => {
        void refresh()
        // Another surface (or another browser) may change the pair; keep this form honest.
        const off = ctx.remote.$on('credentials/reference-updated', () => { void refresh() })
        return () => { if (typeof off === 'function') off() }
      }, [refresh, ctx])

      if (props.view === 'summary') {
        return React.createElement('span', null, state.configured ? copy.summarySet : copy.summaryUnset)
      }

      const save = async () => {
        const apiId = state.idText.trim()
        const apiHash = state.hashText.trim()
        if (!validId(apiId)) return setState(previous => ({ ...previous, message: copy.badId, failed: true }))
        if (!validHash(apiHash)) return setState(previous => ({ ...previous, message: copy.badHash, failed: true }))
        setState(previous => ({ ...previous, saving: true, message: '', failed: false }))
        try {
          const first = await ctx.remote.credentials.set(REF_ID, apiId)
          if (first?.ok === false) throw new Error(first.message ?? 'set failed')
          const second = await ctx.remote.credentials.set(REF_HASH, apiHash)
          if (second?.ok === false) throw new Error(second.message ?? 'set failed')
          await refresh()
          setState(previous => ({ ...previous, saving: false, idText: '', hashText: '', message: copy.saved, failed: false }))
        } catch (error) {
          setState(previous => ({ ...previous, saving: false, message: `${copy.failed}：${error?.message ?? error}`, failed: true }))
        }
      }

      const hint = state.writable ? (state.configured ? copy.configured : copy.unset) : copy.readOnly
      const children = [
        React.createElement('p', { key: 'lead', className: 'dsh-telegram-cred-lead' }, copy.lead),
        React.createElement('p', { key: 'state', className: 'dsh-telegram-cred-state' }, hint),
      ]
      if (state.writable) {
        children.push(
          React.createElement(ui.SettingsSecretField, {
            key: 'id',
            id: 'plugin-config-telegram-api-id',
            label: copy.idLabel,
            hint: copy.idHint,
            disabled: state.saving,
            text: state.idText,
            configured: state.configured,
            stateLabel: state.configured ? copy.configured : copy.unset,
            onEdit: text => setState(previous => ({ ...previous, idText: text, message: '' })),
          }),
          React.createElement(ui.SettingsSecretField, {
            key: 'hash',
            id: 'plugin-config-telegram-api-hash',
            label: copy.hashLabel,
            hint: copy.hashHint,
            disabled: state.saving,
            text: state.hashText,
            configured: state.configured,
            stateLabel: state.configured ? copy.configured : copy.unset,
            onEdit: text => setState(previous => ({ ...previous, hashText: text, message: '' })),
          }),
          React.createElement(ui.Button, {
            key: 'save',
            variant: 'primary',
            size: 'sm',
            onClick: () => { void save() },
            children: state.saving ? copy.saving : copy.save,
          }),
        )
      }
      if (state.message !== '') {
        children.push(React.createElement('p', {
          key: 'message',
          className: state.failed ? 'dsh-telegram-cred-error' : 'dsh-telegram-cred-ok',
          role: 'status',
        }, state.message))
      }
      return React.createElement('div', { className: 'dsh-telegram-cred' }, children)
    }

    /**
     * The QR sign-in panel of the row page.
     *
     * The host half owns the attempt: this panel only starts one, redraws the token the server
     * rotates, and reports the outcome. Nothing about the code crosses the page boundary except
     * the image URL, which is the same origin this page was served from.
     *
     * @param {object} props - page view, plus `ctx` from this registration's injection.
     * @returns {any} the section.
     */
    function LoginSection(props) {
      const ctx = props.ctx
      const copy = copyFor(ctx.locale?.current ?? 'zh')
      const [state, setState] = React.useState({
        status: null, busy: false, password: '', message: '', nonce: 0,
      })

      const call = React.useCallback(async (body) => {
        const init = body === undefined
          ? { credentials: 'same-origin' }
          : {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          }
        const response = await fetch(LOGIN_PATH, init)
        const payload = await response.json().catch(() => null)
        if (!response.ok) throw new Error(payload?.message ?? `${response.status}`)
        return payload
      }, [])

      /** Read the attempt; a failure here is the plugin being absent, not a login problem. */
      const poll = React.useCallback(async () => {
        try {
          const status = await call()
          setState(previous => ({ ...previous, status }))
        } catch {
          setState(previous => ({ ...previous, status: null }))
        }
      }, [call])

      React.useEffect(() => {
        void poll()
      }, [poll])

      const running = state.status !== null
        && ['starting', 'qr', 'password_required', 'verifying'].includes(state.status.state)

      React.useEffect(() => {
        if (!running) return undefined
        const timer = setInterval(() => { void poll() }, POLL_MS)
        return () => { clearInterval(timer) }
      }, [running, poll])

      if (props.view === 'summary') return React.createElement('span', null, '')

      const run = async (body) => {
        setState(previous => ({ ...previous, busy: true, message: '' }))
        try {
          const status = await call(body)
          setState(previous => ({ ...previous, busy: false, status, password: '', nonce: previous.nonce + 1 }))
        } catch (error) {
          setState(previous => ({ ...previous, busy: false, message: `${copy.loginFailed}：${error?.message ?? error}` }))
        }
      }

      const status = state.status
      const children = [
        React.createElement('h3', { key: 'title', className: 'dsh-telegram-login-title' }, copy.loginTitle),
        React.createElement('p', { key: 'lead', className: 'dsh-telegram-cred-lead' }, copy.loginLead),
      ]

      if (status === null) {
        children.push(React.createElement('p', { key: 'absent', className: 'dsh-telegram-cred-state' }, copy.loginFailed))
      } else if (status.state === 'authorized' && status.me !== null) {
        children.push(React.createElement('p', {
          key: 'ok',
          className: 'dsh-telegram-cred-ok',
          role: 'status',
        }, `${copy.loginDone}：${status.me.name || status.me.username || status.me.id} (@${status.me.username || '-'})`))
      } else if (status.state === 'password_required') {
        children.push(React.createElement('p', { key: 'pwd', className: 'dsh-telegram-cred-state' }, copy.loginPassword))
        if (status.hint) {
          children.push(React.createElement('p', { key: 'hint', className: 'dsh-telegram-cred-lead' }, `${copy.loginPasswordHint}${status.hint}`))
        }
        children.push(React.createElement(ui.SettingsSecretField, {
          key: 'pwd-field',
          id: 'plugin-config-telegram-2fa',
          label: copy.loginPassword,
          hint: '',
          disabled: state.busy,
          text: state.password,
          configured: false,
          stateLabel: '',
          onEdit: text => setState(previous => ({ ...previous, password: text })),
        }))
        children.push(React.createElement(ui.Button, {
          key: 'pwd-submit',
          variant: 'primary',
          size: 'sm',
          disabled: state.busy,
          onClick: () => { void run({ action: 'password', password: state.password }) },
          children: copy.loginSubmit,
        }))
      } else if (status.state === 'qr' || status.state === 'starting') {
        children.push(React.createElement('p', { key: 'wait', className: 'dsh-telegram-cred-state' }, copy.loginWaiting))
        children.push(React.createElement('img', {
          key: 'qr',
          className: 'dsh-telegram-login-qr',
          alt: copy.loginTitle,
          src: `${LOGIN_PATH}/qr.svg?v=${state.nonce}`,
          width: 240,
          height: 240,
        }))
        children.push(React.createElement(ui.Button, {
          key: 'cancel',
          size: 'sm',
          disabled: state.busy,
          onClick: () => { void run({ action: 'cancel' }) },
          children: copy.loginCancel,
        }))
      } else {
        children.push(React.createElement(ui.Button, {
          key: 'start',
          variant: 'primary',
          size: 'sm',
          disabled: state.busy,
          onClick: () => { void run({ action: 'start' }) },
          children: state.busy ? copy.loginWaiting : copy.loginStart,
        }))
      }

      const failure = status !== null && status.state === 'failed' ? status.error : ''
      const message = state.message || failure
      if (message !== '') {
        children.push(React.createElement('p', {
          key: 'message',
          className: 'dsh-telegram-cred-error',
          role: 'status',
        }, message))
      }
      return React.createElement('div', { className: 'dsh-telegram-login' }, children)
    }

    /**
     * The row page: the application credentials, then the QR sign-in panel.
     *
     * @param {object} props - page view, plus `ctx` from this registration's injection.
     * @returns {any} the section.
     */
    function RowSection(props) {
      if (props.view === 'summary') return React.createElement(CredentialSection, props)
      return React.createElement(
        'div',
        null,
        React.createElement(CredentialSection, props),
        React.createElement(LoginSection, props),
      )
    }

    /** Services this client half needs: the slot registry, the credentials remote, and the locale. */
    const inject = ['slots', 'remote', 'remote.credentials', 'locale']

    /**
     * Register the row's configuration page.
     *
     * @param {object} ctx - client root context.
     * @returns {void}
     */
    function apply(ctx) {
      ctx.effect(() => ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
        name: 'plugins.row.config',
        key: ROW_KEY,
        inject: () => ({ ctx }),
      }, RowSection)), 'dsh-im-telegram-userbot: row page')
    }

    exports.apply = apply
    exports.inject = inject
    return module.exports
  },
  meta: () => ({ stylesheets: {} }),
})
