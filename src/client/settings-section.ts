/**
 * The row's settings entry and the in-app dialog built from the official DSH UI primitives.
 *
 * @module dsh-im-telegram-userbot/client/settings-section
 */

import { React, ui } from './runtime.ts'
import { copyFor } from './copy.ts'
import type { SectionProps } from './contract.ts'
import { SettingsPanel } from './settings-panel.ts'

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
      React.createElement(SettingsPanel, { key: 'panel', copy, ctx, onClose: () => { setOpen(false) } }),
    ),
  )
}
