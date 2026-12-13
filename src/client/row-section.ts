/**
 * The row page: the application credentials, then the QR sign-in panel, then the settings entry.
 *
 * @module dsh-im-telegram-userbot/client/row-section
 */

import { React } from './runtime.ts'
import { CredentialSection } from './credential-section.ts'
import { LoginSection } from './login-section.ts'
import { SettingsSection } from './settings-section.ts'
import type { SectionProps } from './contract.ts'

/**
 * The row page, or its one-liner while the Plugins page renders a summary.
 * @param props - the view asked for, plus `ctx` from this registration's injection.
 * @returns the section the row page renders.
 */
export function RowSection(props: SectionProps): React.ReactElement {
  if (props.view === 'summary') return React.createElement(CredentialSection, props)
  return React.createElement(
    'div',
    null,
    React.createElement(CredentialSection, props),
    React.createElement(LoginSection, props),
    React.createElement(SettingsSection, props),
  )
}
