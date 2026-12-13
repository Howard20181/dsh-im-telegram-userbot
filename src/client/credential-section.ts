/**
 * The credential section of the row page: the application credentials every account shares.
 *
 * The values go straight to the harness credential store through the credentials remote, never
 * into the profile patch — the same store the host half reads before each connection.
 *
 * @module dsh-im-telegram-userbot/client/credential-section
 */

import { React, ui } from './runtime.ts'
import { REF_HASH, REF_ID } from './constants.ts'
import { copyFor } from './copy.ts'
import { failureText } from './message.ts'
import type { SectionProps } from './contract.ts'

/** The form's staged values, and what the Host last reported about the stored pair. */
interface CredentialFormState {
  idText: string
  hashText: string
  configured: boolean
  writable: boolean
  saving: boolean
  message: string
  failed: boolean
}

/**
 * @param text - the staged api_id.
 * @returns true for the 5–10 digit form my.telegram.org issues.
 */
const validId = (text: string): boolean => /^\d{5,10}$/.test(text.trim())

/**
 * @param text - the staged api_hash.
 * @returns true for the 32 hexadecimal characters my.telegram.org issues.
 */
const validHash = (text: string): boolean => /^[0-9a-fA-F]{32}$/.test(text.trim())

/**
 * The credential section of the row page.
 * @param props - the view asked for, plus `ctx` from this registration's injection.
 * @returns the row's one-liner, or the credential form.
 */
export function CredentialSection(props: SectionProps): React.ReactElement {
  const ctx = props.ctx
  const copy = copyFor(ctx.locale?.current ?? 'zh')
  const [state, setState] = React.useState<CredentialFormState>({
    idText: '', hashText: '', configured: false, writable: true, saving: false, message: '', failed: false,
  })

  const refresh = React.useCallback(async (): Promise<void> => {
    const response = await ctx.remote.credentials.describe([REF_ID, REF_HASH])
    if (!response.ok) return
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

  const save = async (): Promise<void> => {
    const apiId = state.idText.trim()
    const apiHash = state.hashText.trim()
    if (!validId(apiId)) {
      setState(previous => ({ ...previous, message: copy.badId, failed: true }))
      return
    }
    if (!validHash(apiHash)) {
      setState(previous => ({ ...previous, message: copy.badHash, failed: true }))
      return
    }
    setState(previous => ({ ...previous, saving: true, message: '', failed: false }))
    try {
      const first = await ctx.remote.credentials.set(REF_ID, apiId)
      if (first.ok === false) throw new Error(first.message ?? 'set failed')
      const second = await ctx.remote.credentials.set(REF_HASH, apiHash)
      if (second.ok === false) throw new Error(second.message ?? 'set failed')
      await refresh()
      setState(previous => ({ ...previous, saving: false, idText: '', hashText: '', message: copy.saved, failed: false }))
    } catch (error) {
      setState(previous => ({
        ...previous, saving: false, message: `${copy.failed}：${failureText(error)}`, failed: true,
      }))
    }
  }

  const hint = state.writable ? (state.configured ? copy.configured : copy.unset) : copy.readOnly
  const children: React.ReactNode[] = [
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
        onEdit: (text: string) => setState(previous => ({ ...previous, idText: text, message: '' })),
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
        onEdit: (text: string) => setState(previous => ({ ...previous, hashText: text, message: '' })),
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
