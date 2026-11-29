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

    const COPY = {
      zh: {
        summarySet: '已配置 api_id / api_hash',
        summaryUnset: '未配置 API 凭据',
        title: 'Telegram API 凭据',
        lead: '这两项由 my.telegram.org → API development tools 提供，是应用标识，所有账号共用；不等于账号密码，也不等于 session.txt 里的登录授权。',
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
      },
      en: {
        summarySet: 'api_id / api_hash configured',
        summaryUnset: 'API credentials missing',
        title: 'Telegram API credentials',
        lead: 'Both come from my.telegram.org → API development tools. They identify the application, are shared by every account, and are neither your password nor the session in session.txt.',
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
      }, CredentialSection)), 'dsh-im-telegram-userbot: row credential page')
    }

    exports.apply = apply
    exports.inject = inject
    return module.exports
  },
  meta: () => ({ stylesheets: {} }),
})
