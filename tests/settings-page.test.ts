import assert from 'node:assert/strict'
import { test } from 'node:test'

import { renderSettingsPage } from '../lib/settings-page.js'

const page = renderSettingsPage({ state: '/settings/state', search: '/settings/search', options: '/settings/options' })

test('the settings page hydrates stored ids and serializes picked entries back to ids', () => {
  // Stored rule values are id strings, while the pickers keep { id, title, group } entries locally.
  assert.match(page, /function hydrateList\(/)
  assert.match(page, /function normalizeConfig\(/)
  assert.match(page, /function plainIds\(/)
  assert.match(page, /function payloadFromDraft\(/)
  assert.match(page, /out\.chats = plainIds\(source\.chats\)/)
  assert.match(page, /out\.users = plainIds\(source\.users\)/)
  assert.match(page, /delete out\.dispatch/)
  assert.match(page, /if \(!source\.dispatch \|\| typeof source\.dispatch !== 'object'\) delete source\.dispatch/)
  assert.match(page, /window\.self !== window\.top/)
})

test('the settings page exposes the embedded layout adjustments and safer save flow', () => {
  assert.match(page, /document\.body\.className = 'embedded'/)
  assert.match(page, /function updateSaveButton\(/)
  assert.match(page, /function warmLabels\(/)
  assert.match(page, /正在确认配置已生效/)
  assert.match(page, /options\.kind === 'users'/)
  assert.match(page, /entry\.group === true/)
})

test('the dispatch fields select from DSH presets, providers, and provider models', () => {
  assert.match(page, /var OPTIONS_BASE = "\/settings\/options"/)
  assert.match(page, /function ensureOptions\(/)
  assert.match(page, /function ensureModels\(/)
  assert.match(page, /function withCurrentOption\(/)
  assert.match(page, /Agent 预设（agentPreset）',[\s\S]*?selectInput\(/)
  assert.match(page, /模型提供方（provider）',[\s\S]*?selectInput\(/)
  assert.match(page, /模型 ID（model）', modelSelect/)
  assert.doesNotMatch(page, /textInput\(d\.agentPreset|textInput\(d\.provider|textInput\(d\.model/)
})
