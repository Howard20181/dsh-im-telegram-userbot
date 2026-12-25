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
  const [open, setOpen] = React.useState(false)
  return React.createElement('div', { className: 'dsh-telegram-settings' },
    React.createElement('h4', { key: 'title' }, copy.settingsTitle),
    React.createElement('p', { key: 'lead' }, copy.settingsLead),
    React.createElement(ui.Button, {
      key: 'open',
      variant: 'primary',
      size: 'sm',
      onClick: () => { setOpen(true) },
      children: copy.settingsOpen,
    }),
    React.createElement('p', { key: 'hint' }, copy.settingsHint),
    React.createElement(ui.Modal, {
      key: 'modal',
      open,
      onClose: () => { setOpen(false) },
      title: copy.settingsDialogTitle,
      headless: true,
      className: 'dsh-telegram-settings-modal',
    },
      React.createElement('div', { key: 'view', className: 'dsh-telegram-settings-view' },
        React.createElement('div', { key: 'bar', className: 'dsh-telegram-settings-bar' },
          React.createElement('strong', { key: 'title', className: 'dsh-telegram-settings-bar-title' }, copy.settingsDialogTitle),
          React.createElement(ui.Button, {
            key: 'close',
            size: 'sm',
            onClick: () => { setOpen(false) },
            children: copy.settingsClose,
          }),
        ),
        React.createElement('iframe', {
          key: 'frame',
          src: SETTINGS_PATH,
          title: copy.settingsDialogTitle,
          className: 'dsh-telegram-settings-frame',
        }),
      ),
    ),
  )
}
