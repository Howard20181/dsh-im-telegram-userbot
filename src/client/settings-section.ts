/**
 * The row's settings entry.
 *
 * The fields themselves live on a document of their own: their pickers search Telegram, which a
 * row section cannot do without turning every keystroke into a Remote call.
 *
 * @module dsh-im-telegram-userbot/client/settings-section
 */

import { React, ui } from './runtime.ts'
import { SETTINGS_PATH } from './constants.ts'
import { copyFor } from './copy.ts'
import type { SectionProps } from './contract.ts'

/**
 * The row's settings entry.
 * @param props - the row page props.
 * @returns the section that opens the settings page.
 */
export function SettingsSection(props: SectionProps): React.ReactElement {
  const ctx = props.ctx
  const copy = copyFor(ctx.locale?.current ?? 'zh')
  return React.createElement('div', { className: 'dsh-telegram-settings' },
    React.createElement('h4', { key: 'title' }, copy.settingsTitle),
    React.createElement('p', { key: 'lead' }, copy.settingsLead),
    React.createElement(ui.Button, {
      key: 'open',
      variant: 'primary',
      size: 'sm',
      // A user click, so the new tab is not treated as an unrequested popup.
      onClick: () => { window.open(SETTINGS_PATH, '_blank', 'noreferrer') },
      children: copy.settingsOpen,
    }),
    React.createElement('p', { key: 'hint' }, copy.settingsHint),
  )
}
