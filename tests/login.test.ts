import assert from 'node:assert/strict'
import { test } from 'node:test'

import { grantKey, homeDcOf, isGrant, userAccountId, type TelegramGrant } from '../lib/grant.js'
import { sessionStringFromGrant } from '../lib/session-string.js'
import { LoginService } from '../lib/login-service.js'
import { readStringSession, serializeBasicDcOption } from '@mtcute/core/utils.js'

/**
 * One grant as the official store persists it.
 *
 * The data center entry is built by mtcute, the library that reads it back.
 *
 * @param options - data center id, address, port and key size.
 * @returns the grant.
 */
function makeGrant({ dcId = 5, ip = '91.108.56.109', port = 443, keyBytes = 256, key = undefined } = {}): TelegramGrant {
  const descriptor = Buffer.from(serializeBasicDcOption({ id: dcId, ipAddress: ip, port }))
  return {
    v: 1 as const,
    keys: { [String(dcId)]: key ?? Buffer.alloc(keyBytes, 7).toString('base64') },
    kv: { dc_main: descriptor.toString('base64') },
  }
}

test('a grant is read back as its home data center', () => {
  const dc = homeDcOf(makeGrant())
  assert.deepEqual(dc, { id: 5, ipAddress: '91.108.56.109', port: 443 })
})

test('a grant without a readable data center yields nothing', () => {
  assert.equal(homeDcOf({ v: 1, keys: {}, kv: {} }), undefined)
  const short: TelegramGrant = { v: 1, keys: {}, kv: { dc_main: Buffer.from([2, 5, 0]).toString('base64') } }
  assert.equal(homeDcOf(short), undefined)
})

test('an IPv6 home data center yields nothing: the session format is IPv4 only', () => {
  const descriptor = Buffer.from(serializeBasicDcOption({
    id: 2,
    ipAddress: '2001:67c:4e8:f002::a',
    port: 443,
    ipv6: true,
  }))
  const grant: TelegramGrant = {
    v: 1,
    keys: { '2': Buffer.alloc(256, 7).toString('base64') },
    kv: { dc_main: descriptor.toString('base64') },
  }
  assert.equal(homeDcOf(grant), undefined)
})

test('an account id is a user account id and keys the grant record', () => {
  assert.equal(userAccountId(1000000001), 'telegram:user:1000000001')
  assert.equal(grantKey('telegram:user:1000000001'), 'im-telegram-store/user-1000000001')
  assert.throws(() => grantKey('telegram:default'), /not a user account id/)
})

test('a login in progress keys its grant under the pending record', () => {
  assert.equal(grantKey('telegram:pending'), 'im-telegram-store/pending')
})

test('a grant becomes the session string the official adapter names an account by', () => {
  const session = sessionStringFromGrant(makeGrant(), 1000000001)
  assert.ok(typeof session === 'string')
  const parsed = readStringSession(session)
  assert.equal(parsed.self?.userId, 1000000001)
  assert.equal(parsed.primaryDcs.main.id, 5)
  assert.equal(parsed.primaryDcs.main.ipAddress, '91.108.56.109')
  assert.equal(parsed.primaryDcs.main.port, 443)
})

test('a grant without a usable data center yields no session string', () => {
  const grant = makeGrant()
  grant.keys = {}
  assert.equal(sessionStringFromGrant(grant, 1000000001), undefined)
  assert.equal(sessionStringFromGrant(makeGrant(), 0), undefined)
})

test('only a version 1 grant with both maps is accepted', () => {
  assert.equal(isGrant(makeGrant()), true)
  assert.equal(isGrant({ v: 2, keys: {}, kv: {} }), false)
  assert.equal(isGrant({ v: 1, keys: {}, kv: 'no' }), false)
  assert.equal(isGrant(null), false)
})

test('an attempt reports its phase and never invents an account', () => {
  const service = new LoginService({}, { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} })
  const status = service.status()
  assert.equal(status.state, 'idle')
  assert.equal(status.me, null)
  assert.equal(status.qr, null)
})

test('a password is refused when the attempt is not asking for one', async () => {
  const service = new LoginService({}, { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} })
  await assert.rejects(() => service.submitPassword('secret'), /不需要两步验证密码/)
})
