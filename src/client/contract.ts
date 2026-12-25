/**
 * The browser contracts this bundle runs against: the DSH client module loader that registers it,
 * the module table entries it resolves through that loader, and the client context its row page
 * reads.
 *
 * None of these packages are dependencies of this one — the browser half is served by the running
 * harness, so the loader supplies React and the UI primitives at runtime and only their types come
 * from a package.
 *
 * @module dsh-im-telegram-userbot/client/contract
 */

import type * as ReactNS from 'react'

/** Resolves one specifier through the loader's module table. */
export type LoaderRequire = (specifier: string) => unknown

/** One bundle entry, as `window.__ModuleLoader__.load` receives it. */
export interface ClientBundleEntry {
  /** Package name the loader serves this bundle under. */
  id: string
  /** Builds the module's exports; the loader calls it once, with its own `require`. */
  factory: (require: LoaderRequire) => unknown
  /** Stylesheets the loader installs before the first render. */
  meta: () => { stylesheets: Record<string, { text: () => string }> }
}

declare global {
  interface Window {
    /** Registry the DSH host installs before it evaluates any client bundle. */
    __ModuleLoader__: { load(entry: ClientBundleEntry): void }
  }
}

/** Props the bundle passes to the primitives' `Button`; the rest of its surface stays unused. */
export interface ButtonProps {
  /** Fill family this bundle asks for. */
  variant?: 'primary' | 'ghost' | 'outline' | 'toolbar'
  /** Control height this bundle asks for. */
  size?: 'md' | 'sm'
  /** True while the section's own request is in flight. */
  disabled?: boolean
  /** Runs the section's request. */
  onClick?: () => void
  /** Extra class for spacing or layout adjustments owned by this bundle. */
  className?: string
  /** Accessible name for icon-only buttons. */
  'aria-label'?: string
  /** Native tooltip text. */
  title?: string
  /** Button label. */
  children?: ReactNS.ReactNode
}

/** Props the bundle passes to the official single-line `Input`. */
export interface InputProps {
  /** Controlled text or number value. */
  value?: string | number
  /** Placeholder shown while empty. */
  placeholder?: string
  /** Input type such as text, password, or number. */
  type?: string
  /** Accessible name. */
  'aria-label'?: string
  /** Browser autocomplete hint. */
  autoComplete?: string
  /** Extra class on the wrapper around the native input. */
  className?: string
  /** Called on every edit. */
  onChange?: (event: { target: { value: string } }) => void
}

/** Props the bundle passes to the official `Switch`. */
export interface SwitchProps {
  /** Current on/off state. */
  checked: boolean
  /** Called with the requested next state. */
  onChange: (next: boolean) => void
  /** Accessible label of the switch. */
  label: string
  /** Whether the switch refuses input. */
  disabled?: boolean
}

/** Props the bundle passes to the primitives' `Modal`; a headless dialog holds the settings view. */
export interface ModalProps {
  /** Whether the dialog is open. */
  open: boolean
  /** Called when the mask, Escape, or the dialog's own close button asks to dismiss it. */
  onClose: () => void
  /** Accessible name of the dialog. */
  title: string
  /** Render children directly in the card instead of the default header and body. */
  headless?: boolean
  /** Extra class on the dialog card, used by this bundle's shipped CSS. */
  className?: string
  /** Dialog contents. */
  children?: ReactNS.ReactNode
}

/** One selectable row of the official `Menu` dropdown. */
export interface MenuEntry {
  /** Value passed to `onSelect` when the row is chosen. */
  id: string
  /** Visible row label. */
  label: ReactNS.ReactNode
  /** Whether the row cannot be chosen. */
  disabled?: boolean
}

/** Props the bundle passes to the official `Menu` popup used by the auto-review-style dropdowns. */
export interface MenuProps {
  /** Whether the popup is open. */
  open: boolean
  /** Trigger element the menu is anchored to. */
  anchor: ReactNS.ReactNode
  /** Rows to show. */
  items?: readonly MenuEntry[]
  /** Currently selected row id. */
  selectedId?: string
  /** Called with the selected row id. */
  onSelect?: (id: string) => void
  /** Called when Escape, outside click, or a selection dismisses the popup. */
  onClose: () => void
  /** Render the popup into document.body so overflow does not clip it. */
  portal?: boolean
  /** Move focus into the menu when it opens. */
  autoFocus?: boolean
  /** Horizontal alignment against the anchor. */
  align?: 'start' | 'end'
  /** Make the popup at least as wide as the trigger. */
  minWidthFromAnchor?: boolean
}

/** Props of the official chevron icon used by preference triggers. */
export interface IconProps {
  /** Icon edge length in pixels. */
  size?: number
  /** Extra class for color or layout. */
  className?: string
}

/** Props the bundle passes to the primitives' `SettingsSecretField`. */
export interface SecretFieldProps {
  /** Id of the input, which the primitives pair with their own label. */
  id: string
  /** Visible label. */
  label: string
  /** One-line explanation under the control. */
  hint: string
  /** Draft text the operator typed; the field never reads the stored value back. */
  text: string
  /** True while the section's own request is in flight. */
  disabled: boolean
  /** Whether the Host reports a stored value for this reference. */
  configured: boolean
  /** Copy describing the configured state. */
  stateLabel: string
  /** Reports one keystroke as the new draft. */
  onEdit: (text: string) => void
}

/** The subset of `@deepseek-ai/dsh-client-ui-primitives/client` this bundle renders. */
export interface UiPrimitives {
  /** The styled button atom. */
  Button: ReactNS.ComponentType<ButtonProps>
  /** The official single-line text input. */
  Input: ReactNS.ComponentType<InputProps>
  /** The official switch toggle. */
  Switch: ReactNS.ComponentType<SwitchProps>
  /** The centered dialog over a page mask, rendered through a body portal. */
  Modal: ReactNS.ComponentType<ModalProps>
  /** The official anchored dropdown menu with check/fill selection and full keyboard support. */
  Menu: ReactNS.ComponentType<MenuProps>
  /** Chevron icon used by the official preference triggers. */
  IconChevronDownOutlineRegular: ReactNS.ComponentType<IconProps>
  /** The write-only credential control. */
  SettingsSecretField: ReactNS.ComponentType<SecretFieldProps>
}

/** One credential reference as the Host reports it. */
export interface CredentialInfo {
  /** Whether a value is stored for the reference. */
  configured: boolean
  /** Whether this surface may replace the stored value. */
  writable: boolean
}

/** A Remote call's answer: the value the Host returned, or the refusal it reported. */
export type RemoteResult<T> = { ok: true; value: T } | { ok: false; message?: string }

/** A Remote call's answer when it returns no value. */
export type RemoteOutcome = { ok: true } | { ok: false; message?: string }

/** The `credentials` Remote namespace, which carries the store the host half reads. */
export interface CredentialsRemote {
  /**
   * @param refs - reference names to report on.
   * @returns one report per name, keyed by that name.
   */
  describe(refs: string[]): Promise<RemoteResult<Record<string, CredentialInfo>>>
  /**
   * Stores one value. The value crosses in this direction only: no read path returns it.
   * @param ref - reference name to store under.
   * @param value - the non-empty value.
   */
  set(ref: string, value: string): Promise<RemoteOutcome>
}

/** The `remote` service, as this bundle reads it. */
export interface RemoteService {
  /** Namespace holding the credential store. */
  credentials: CredentialsRemote
  /**
   * Subscribes to a Host event forwarded by the Remote layer.
   * @param event - the forwarded event name.
   * @param listener - receives the event payload.
   * @returns the disposer removing the listener.
   */
  $on(event: 'credentials/reference-updated', listener: (ref: string) => void): () => void
}

/** Props every section of this bundle receives from the slot renderer. */
export interface SectionProps {
  /** `summary` asks for the row's one-liner; any other value renders the full section. */
  view?: string
  /** The client root context this registration injected. */
  ctx: ClientContext
}

/** The `plugins.row.config` entry this bundle registers. */
export interface RowConfigRegistration {
  /** Slot name the Plugins page renders row configuration through. */
  name: 'plugins.row.config'
  /** Row this section configures. */
  key: string
  /** Builds the props the section receives. */
  inject: () => { ctx: ClientContext }
}

/** The `slots` service, as this bundle registers into it. */
export interface SlotsService {
  /**
   * Runs `callback` once the slot is declared, and again after it is redeclared.
   * @param name - slot name to wait for.
   * @param callback - registers the entries, and returns their disposer.
   * @returns the disposer withdrawing the callback.
   */
  inject(name: 'plugins.row.config', callback: () => () => void): () => void
  /**
   * @param registration - slot name, row key, and the props to inject.
   * @param component - the section rendered in the row.
   * @returns the disposer removing the entry.
   */
  register(registration: RowConfigRegistration, component: ReactNS.ComponentType<SectionProps>): () => void
}

/** The client root context this registration reads. */
export interface ClientContext {
  /** Locale service; `current` names the active language. */
  locale?: { current?: string }
  /** Remote namespaces the browser half reaches the Host through. */
  remote: RemoteService
  /** Slot registry the row page registers into. */
  slots: SlotsService
  /**
   * Registers a contribution that is released with the owning fiber.
   * @param callback - registers the contribution, and returns its disposer.
   * @param label - diagnosable name of the contribution.
   */
  effect(callback: () => () => void, label: string): void
}

/** Phase of the host half's sign-in attempt, as the panel renders it. */
export type LoginState = 'idle' | 'starting' | 'qr' | 'password_required' | 'verifying' | 'authorized' | 'failed'

/**
 * What `GET /telegram-userbot/login` answers with.
 *
 * Mirrors `LoginStatus` in `src/login-service.ts`; the browser face holds its own copy because it
 * cannot reach the host half's modules, which import Node built-ins.
 */
export interface LoginStatus {
  /** Phase of the attempt. */
  state: LoginState
  /** Reason the last attempt failed. */
  error: string
  /** Two-step password hint Telegram sent. */
  hint: string
  /** The authorized account, once Telegram confirms it. */
  me: { id: number; username: string; name: string } | null
  /** Where the credentials were saved. */
  savedTo: string
  /** The live QR token, or null outside a QR round. */
  qr: { url: string; expires: number } | null
}

/** One action the panel posts to the login route. */
export type LoginAction =
  | { action: 'start' }
  | { action: 'cancel' }
  | { action: 'password'; password: string }
