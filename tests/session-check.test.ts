import assert from 'node:assert/strict'
import { test } from 'node:test'

import { isDeadSession, labelFor, uniqueLabel } from '../lib/session-check.js'

test('a label prefers the account name, then its username, then its id', () => {
  assert.equal(labelFor({ firstName: 'Alex', lastName: 'Wang', username: 'example_user' }), 'Alex Wang')
  assert.equal(labelFor({ firstName: 'Alex', username: 'example_user' }), 'Alex')
  assert.equal(labelFor({ username: 'demo_user' }), 'demo_user')
  assert.equal(labelFor({ id: 42 }), '42')
})

test('a label never carries separators or control characters', () => {
  assert.equal(labelFor({ firstName: 'a/b', lastName: 'c\\d' }), 'a b c d')
  assert.ok(labelFor({ firstName: 'x'.repeat(200) }).length <= 48)
})

test('duplicate labels are numbered instead of colliding', () => {
  const taken = new Set<string>()
  assert.equal(uniqueLabel('Alex Wang', taken), 'Alex Wang')
  assert.equal(uniqueLabel('Alex Wang', taken), 'Alex Wang (2)')
  assert.equal(uniqueLabel('Alex Wang', taken), 'Alex Wang (3)')
})

test('only authorization failures count as a dead session', () => {
  assert.equal(isDeadSession(new Error('401: AUTH_KEY_UNREGISTERED')), true)
  assert.equal(isDeadSession(new Error('SESSION_REVOKED')), true)
  assert.equal(isDeadSession(new Error('CHECK_TIMEOUT')), false)
  assert.equal(isDeadSession(new Error('ECONNRESET')), false)
  assert.equal(isDeadSession(undefined), false)
})
