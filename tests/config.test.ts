import assert from 'node:assert/strict'
import { test } from 'node:test'

import Config from '../lib/config.js'

test('a row without sources admits nothing', () => {
  assert.deepEqual(Config({}).sources, [])
})

test('a rule admits any chat of the account unless it names some', () => {
  const [rule] = Config({ sources: [{ id: 'home' }] }).sources
  assert.deepEqual(rule, { id: 'home', chats: [], users: [], writable: false, store: 'addressed' })
})

test('a rule keeps the chats, senders, rights and dispatcher it names', () => {
  const [rule] = Config({
    sources: [{
      id: 'home',
      chats: ['-1001234567890'],
      users: ['1000000001'],
      writable: true,
      store: 'all',
      dispatch: {
        agentPreset: 'chat-reply',
        provider: 'command-code',
        model: 'deepseek/deepseek-v4.1-flash',
        cwd: 'C:\\dsh\\im',
        delivery: 'followup',
      },
    }],
  }).sources
  assert.deepEqual(rule, {
    id: 'home',
    chats: ['-1001234567890'],
    users: ['1000000001'],
    writable: true,
    store: 'all',
    dispatch: {
      agentPreset: 'chat-reply',
      provider: 'command-code',
      model: 'deepseek/deepseek-v4.1-flash',
      cwd: 'C:\\dsh\\im',
      delivery: 'followup',
    },
  })
})

test('a dispatcher missing a field the host requires is refused at load', () => {
  assert.throws(() => Config({ sources: [{ id: 'home', dispatch: { agentPreset: 'chat-reply' } }] }))
})
