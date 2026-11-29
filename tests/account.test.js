import assert from 'node:assert/strict'
import { test } from 'node:test'

import { present } from '../src/account.js'

/** A disconnected view with no prepared account and no sign-in page. */
const account = (me, extra = {}) => ({ me, operation: null, result: null, error: '', accounts: [], canLogin: false, ...extra })

test('an account with no session offers only a check', () => {
  const display = present({ account: account(null) })
  assert.equal(display.phase, 'disconnected')
  assert.deepEqual(display.buttons.map(button => button.command.operation), ['check'])
  assert.equal(display.status.zh, '未登录')
  assert.deepEqual(display.connect, { kind: 'start', operation: 'check' })
})

test('a connected account reports who it is and the active session file', () => {
  const display = present({
    account: account(
      { id: 42, name: 'DemoUser', username: 'demo_user' },
      { accounts: [{ name: 'main', path: 'x', active: true }, { name: 'work', path: 'y', active: false }] },
    ),
  })
  assert.equal(display.phase, 'connected')
  assert.match(display.status.zh, /DemoUser/)
  assert.deepEqual(display.buttons.map(button => button.command.operation), ['switch:work', 'check'])
  assert.deepEqual(display.notes.map(note => note.text.zh), ['@demo_user', '会话文件：main'])
})

test('a connected account can still sign in another one', () => {
  const display = present({
    account: account(
      { id: 42, name: 'DemoUser', username: 'demo_user' },
      { canSignInNewAccount: true, accounts: [{ name: 'main', path: 'x', active: true }] },
    ),
  })
  assert.deepEqual(display.buttons.map(button => button.command.operation), ['login', 'check'])
  assert.equal(display.buttons[0].label.zh, '登录新账号')
})

test('a running sign-in offers the new-account page and a cancel', () => {
  const display = present({
    account: account(null, { canSignInNewAccount: true }),
    operation: { id: 'op-3', kind: 'login', phase: 'connecting', cancellable: true, authorizationUrl: 'http://127.0.0.1:1/login?token=t' },
  })
  assert.equal(display.phase, 'connecting')
  assert.equal(display.buttons[0].label.zh, '打开登录新账号页')
  assert.deepEqual(display.buttons.map(button => button.command.kind), ['open', 'cancel'])
})

test('the sign-in button appears only where the transport offers a sign-in page', () => {
  const withPage = present({ account: account(null, { canLogin: true }) })
  assert.deepEqual(withPage.buttons.map(button => button.command.operation), ['connect', 'check'])
  const withoutPage = present({ account: account(null, { canLogin: false }) })
  assert.deepEqual(withoutPage.buttons.map(button => button.command.operation), ['check'])
})

test('a running switch shows what it is switching to and no buttons', () => {
  const display = present({
    account: account(null),
    operation: { id: 'op-1', kind: 'switch:work', phase: 'connecting', cancellable: false },
  })
  assert.equal(display.phase, 'connecting')
  assert.equal(display.status.zh, '正在切换到 work')
  assert.deepEqual(display.buttons, [])
})

test('a running login offers the authorization page and a cancel', () => {
  const display = present({
    account: account(null, { canLogin: true }),
    operation: {
      id: 'op-2', kind: 'connect', phase: 'connecting', cancellable: true,
      authorizationUrl: 'http://127.0.0.1:1/login?token=t',
    },
  })
  assert.equal(display.phase, 'connecting')
  assert.deepEqual(display.buttons.map(button => button.command.kind), ['open', 'cancel'])
})

test('an error is reported as the section failure', () => {
  const display = present({ account: { ...account(null), error: '会话未登录' } })
  assert.equal(display.failure.text.zh, '会话未登录')
})

test('an empty catalog explains how to prepare one', () => {
  const display = present({ account: account(null) })
  assert.match(display.notes.at(-1).text.zh, /state\/accounts\//)
})
