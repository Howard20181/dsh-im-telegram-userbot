/**
 * The QR sign-in panel of the row page.
 *
 * The host half owns the attempt: this panel only starts one, redraws the token the server
 * rotates, and reports the outcome. Nothing about the code crosses the page boundary except the
 * image URL, which is the same origin this page was served from.
 *
 * @module dsh-im-telegram-userbot/client/login-section
 */

import { React, ui } from './runtime.ts'
import { LOGIN_PATH, POLL_MS } from './constants.ts'
import { copyFor } from './copy.ts'
import { failureText } from './message.ts'
import type { LoginAction, LoginState, LoginStatus, SectionProps } from './contract.ts'

/** The panel's staged values, and the attempt the Host last reported. */
interface LoginPanelState {
  status: LoginStatus | null
  busy: boolean
  password: string
  message: string
  nonce: number
}

/** Phases during which the panel keeps re-reading the attempt. */
const RUNNING_STATES: readonly LoginState[] = ['starting', 'qr', 'password_required', 'verifying']

/**
 * The QR sign-in panel of the row page.
 * @param props - the view asked for, plus `ctx` from this registration's injection.
 * @returns the row's empty summary, or the sign-in panel.
 */
export function LoginSection(props: SectionProps): React.ReactElement {
  const ctx = props.ctx
  const copy = copyFor(ctx.locale?.current ?? 'zh')
  const [state, setState] = React.useState<LoginPanelState>({
    status: null, busy: false, password: '', message: '', nonce: 0,
  })

  const call = React.useCallback(async (body?: LoginAction): Promise<LoginStatus | null> => {
    const init: RequestInit = body === undefined
      ? { credentials: 'same-origin' }
      : {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }
    const response = await fetch(LOGIN_PATH, init)
    // The route answers with the status on success and with `{ message }` on a refusal.
    const payload = await response.json().catch(() => null) as (LoginStatus & { message?: string }) | null
    if (!response.ok) throw new Error(payload?.message ?? `${response.status}`)
    return payload
  }, [])

  /** Read the attempt; a failure here is the plugin being absent, not a login problem. */
  const poll = React.useCallback(async (): Promise<void> => {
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

  const running = state.status !== null && RUNNING_STATES.includes(state.status.state)

  React.useEffect(() => {
    if (!running) return undefined
    const timer = setInterval(() => { void poll() }, POLL_MS)
    return () => { clearInterval(timer) }
  }, [running, poll])

  if (props.view === 'summary') return React.createElement('span', null, '')

  const run = async (body: LoginAction): Promise<void> => {
    setState(previous => ({ ...previous, busy: true, message: '' }))
    try {
      const status = await call(body)
      setState(previous => ({ ...previous, busy: false, status, password: '', nonce: previous.nonce + 1 }))
    } catch (error) {
      setState(previous => ({
        ...previous, busy: false, message: `${copy.loginFailed}：${failureText(error)}`,
      }))
    }
  }

  const status = state.status
  const children: React.ReactNode[] = [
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
      children.push(React.createElement(
        'p',
        { key: 'hint', className: 'dsh-telegram-cred-lead' },
        `${copy.loginPasswordHint}${status.hint}`,
      ))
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
      onEdit: (text: string) => setState(previous => ({ ...previous, password: text })),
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
