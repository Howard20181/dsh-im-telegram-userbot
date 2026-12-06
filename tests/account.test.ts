import assert from 'node:assert/strict'
import { test } from 'node:test'

import { present, type ConnectorAccountCommand } from '../lib/account.js'

/** A disconnected view with no stored account. */
const account = (me, extra = {}) => ({ me, operation: null, result: null, error: '', accounts: [], ...extra })

/**
 * The page operation one button starts.
 *
 * @param command - what the button does.
 * @returns the operation of a start button, or undefined for the cancel and open commands.
 */
function operationOf(command: ConnectorAccountCommand): string | undefined {
  return command.kind === 'start' ? command.operation : undefined
}

test('an account with no stored session offers only a check', () => {
  const display = present({ account: account(null) })
  assert.equal(display.phase, 'disconnected')
  assert.deepEqual(display.buttons.map(button => operationOf(button.command)), ['check'])
  assert.equal(display.status.zh, '未登录')
  assert.deepEqual(display.connect, { kind: 'start', operation: 'check' })
})

test('missing API credentials are reported as a note, not as a second button', () => {
  const display = present({ account: account(null, { apiConfigured: false }) })
  assert.deepEqual(display.buttons.map(button => operationOf(button.command)), ['check'])
  assert.match(display.notes.map(note => note.text.zh).join(' '), /API 凭据未配置/)
  assert.match(display.notes.map(note => note.text.zh).join(' '), /点「配置」/)
})

test('a connected account reports who it is and the account in effect', () => {
  const display = present({
    account: account(
      { id: 42, name: 'Alice', username: 'alice' },
      { accounts: [{ id: '42', active: true }, { id: '77', active: false }] },
    ),
  })
  assert.equal(display.phase, 'connected')
  assert.match(display.status.zh, /Alice/)
  assert.deepEqual(display.buttons.map(button => operationOf(button.command)), ['switch:77', 'check'])
  assert.deepEqual(display.notes.map(note => note.text.zh), ['@alice', '当前账号：42'])
})

test('the card has no sign-in operation: signing in happens on the row page', () => {
  const display = present({
    account: account({ id: 42, name: 'Alice', username: 'alice' }, { accounts: [{ id: '42', active: true }] }),
  })
  assert.deepEqual(display.buttons.map(button => operationOf(button.command)), ['check'])
})

test('an account without a username shows no username note', () => {
  const display = present({ account: account({ id: 42, name: 'Alice', username: '' }, { accounts: [{ id: '42', active: true }] }) })
  assert.deepEqual(display.notes.map(note => note.text.zh), ['当前账号：42'])
})

test('a running switch shows the account being recorded and no buttons', () => {
  const display = present({
    account: account(null),
    operation: { id: 'op-1', kind: 'switch:77', phase: 'connecting', cancellable: false },
  })
  assert.equal(display.phase, 'connecting')
  assert.equal(display.status.zh, '正在记录账号 77')
  assert.deepEqual(display.buttons, [])
})

test('an error is reported as the section failure', () => {
  const display = present({ account: { ...account(null), error: '账号 42 的授权记录没有可用的主数据中心或密钥' } })
  assert.match(display.failure.text.zh, /没有可用的主数据中心/)
})

test('an empty catalog explains how to prepare one', () => {
  const display = present({ account: account(null) })
  assert.match(display.notes.at(-1).text.zh, /凭据里还没有账号/)
})
