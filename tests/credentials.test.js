import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  API_HASH_REF,
  API_ID_REF,
  clearApiCredentials,
  describeApiCredentials,
  isApiHash,
  isApiId,
  migrateLegacyDotenv,
  parseCredentialRefs,
  resolveApiCredentials,
  storeApiCredentials,
} from '../src/credentials.js'

/** A credential service that keeps values in memory, shaped like the real one. */
function provider(initial = {}) {
  const store = { ...initial }
  return {
    store,
    async resolve(ref) {
      return store[ref] === undefined ? undefined : { value: store[ref], source: 'file' }
    },
    async describe(ref) {
      return { configured: store[ref] !== undefined, writable: true }
    },
    async set(ref, value) {
      if (value === '') throw new Error('empty value')
      store[ref] = value
    },
    async unset(ref) {
      delete store[ref]
    },
  }
}

/** A context whose only service is `credentials`. */
const contextWith = service => ({ get: name => (name === 'credentials' ? service : undefined) })

const ID = '1234567'
const HASH = '0123456789abcdef0123456789abcdef'

test('an api id is digits and an api hash is 32 hex characters', () => {
  assert.equal(isApiId('1234567'), true)
  assert.equal(isApiId('12'), false)
  assert.equal(isApiId('abcdefg'), false)
  assert.equal(isApiHash(HASH), true)
  assert.equal(isApiHash('0123456789abcdef0123456789abcde'), false)
  assert.equal(isApiHash(`${HASH}z`), false)
})

test('credentials come from the harness store when it holds a pair', async () => {
  const service = provider({ [API_ID_REF]: ID, [API_HASH_REF]: HASH })
  const resolved = await resolveApiCredentials(contextWith(service), { projectDir: '/nonexistent' })
  assert.deepEqual(resolved, { apiId: Number(ID), apiHash: HASH, source: 'credentials' })
})

test('a configured row wins over the store', async () => {
  const service = provider({ [API_ID_REF]: ID, [API_HASH_REF]: HASH })
  const resolved = await resolveApiCredentials(contextWith(service), {
    projectDir: '/nonexistent', apiId: 7654321, apiHash: 'ffffffffffffffffffffffffffffffff',
  })
  assert.equal(resolved.apiId, 7654321)
  assert.equal(resolved.source, 'config')
})

test('an unconfigured installation resolves to nothing rather than a partial pair', async () => {
  const service = provider({ [API_ID_REF]: ID })
  const resolved = await resolveApiCredentials(contextWith(service), { projectDir: '/nonexistent' })
  assert.equal(resolved.apiId, undefined)
  assert.equal(resolved.source, 'none')
})

test('storing validates both halves before writing either', async () => {
  const service = provider()
  await assert.rejects(() => storeApiCredentials(contextWith(service), { apiId: 'abc', apiHash: HASH }), /api_id/)
  assert.deepEqual(service.store, {})
  await assert.rejects(() => storeApiCredentials(contextWith(service), { apiId: ID, apiHash: 'short' }), /api_hash/)
  assert.deepEqual(service.store, {})
  await storeApiCredentials(contextWith(service), { apiId: ID, apiHash: HASH })
  assert.deepEqual(service.store, { [API_ID_REF]: ID, [API_HASH_REF]: HASH })
})

test('storing without a credential service fails instead of silently doing nothing', async () => {
  await assert.rejects(
    () => storeApiCredentials(contextWith(undefined), { apiId: ID, apiHash: HASH }),
    /没有挂载 DSH 凭据服务/,
  )
})

test('describe reports configuration without exposing values', async () => {
  const service = provider({ [API_ID_REF]: ID, [API_HASH_REF]: HASH })
  const described = await describeApiCredentials(contextWith(service), { projectDir: '/nonexistent' })
  assert.deepEqual(described, { configured: true, source: 'credentials', writable: true })
  assert.equal(JSON.stringify(described).includes(HASH), false)
})

test('clearing removes both halves', async () => {
  const service = provider({ [API_ID_REF]: ID, [API_HASH_REF]: HASH })
  await clearApiCredentials(contextWith(service))
  assert.deepEqual(service.store, {})
})

test('the refs block is read without touching records or foreign keys', () => {
  const document = [
    'version: 1',
    'refs:',
    `  ${API_ID_REF}: "${ID}"`,
    `  ${API_HASH_REF}: ${HASH}`,
    '  OTHER_SECRET: sk-test',
    'records:',
    '  some/key: {kind: api-key}',
  ].join('\n')
  assert.deepEqual(parseCredentialRefs(document), {
    [API_ID_REF]: ID,
    [API_HASH_REF]: HASH,
    OTHER_SECRET: 'sk-test',
  })
})

test('a document without a refs block yields nothing', () => {
  assert.deepEqual(parseCredentialRefs('version: 1\nrecords:\n  a: b\n'), {})
})

test('a legacy dotenv can be migrated in one call', async () => {
  const service = provider()
  const result = await migrateLegacyDotenv(contextWith(service), '/nonexistent')
  assert.deepEqual(result, { migrated: false })
  assert.deepEqual(service.store, {})
})
