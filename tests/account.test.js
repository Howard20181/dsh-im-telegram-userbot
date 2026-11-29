import assert from 'node:assert/strict'
import { test } from 'node:test'

import { present } from '../src/account.js'

const account = me => ({ me, operation: null, result: null, error: '' })

test('a signed-out account offers sign-in and check', () => {
  const display = present({ account: account(null) })
  assert.equal(display.phase, 'disconnected')
  assert.deepEqual(display.buttons.map(button => button.command.kind), ['start', 'start'])
  assert.deepEqual(display.buttons.map(button => button.command.operation), ['connect', 'check'])
  assert.equal(display.status.zh, '未登录')
})

test('a connected account reports who it is and offers a check', () => {
  const display = present({ account: account({ id: 42, name: 'DemoUser', username: 'demo_user' }) })
  assert.equal(display.phase, 'connected')
  assert.deepEqual(display.buttons.map(button => button.command.operation), ['check'])
  assert.match(display.status.zh, /DemoUser/)
  assert.equal(display.notes[0].text.zh, '@demo_user')
})

test('a running login offers the authorization page and a cancel', () => {
  const display = present({
    account: account(null),
    operation: { id: 'op-1', kind: 'connect', phase: 'connecting', cancellable: true, authorizationUrl: 'http://127.0.0.1:1/login?token=t' },
  })
  assert.equal(display.phase, 'connecting')
  assert.deepEqual(display.buttons.map(button => button.command.kind), ['open', 'cancel'])
})

test('an error is reported as the section failure', () => {
  const display = present({ account: { me: null, operation: null, result: null, error: '会话未登录' } })
  assert.equal(display.failure.text.zh, '会话未登录')
})
