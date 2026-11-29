import assert from 'node:assert/strict'
import { test } from 'node:test'

import { CredentialServer } from '../src/credential-server.js'

/** A credential service that keeps values in memory, shaped like the real one. */
function provider() {
  const store = {}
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

const silent = { info: () => {}, warn: () => {} }

/** A context whose only service is `credentials`. */
const contextWith = service => ({ get: name => (name === 'credentials' ? service : undefined) })

/** Start a server on an ephemeral port and return its base URL plus the token it accepts. */
async function serving(service, config = { projectDir: '/nonexistent' }) {
  const server = new CredentialServer(contextWith(service), config, silent)
  const url = await server.start()
  const parsed = new URL(url)
  return { server, base: `http://127.0.0.1:${parsed.port}`, token: parsed.searchParams.get('token') }
}

const ID = '1234567'
const HASH = '0123456789abcdef0123456789abcdef'

test('the page refuses a request without the token', async () => {
  const service = provider()
  const { server, base } = await serving(service)
  try {
    const response = await fetch(`${base}/v1/credentials`)
    assert.equal(response.status, 401)
  } finally {
    await server.stop()
  }
})

test('saving a pair through HTTP stores it and reports the new state', async () => {
  const service = provider()
  const { server, base, token } = await serving(service)
  try {
    const page = await fetch(`${base}/credentials?token=${token}`)
    assert.equal(page.status, 200)
    assert.match(await page.text(), /api_hash/)

    const saved = await fetch(`${base}/v1/credentials`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ apiId: ID, apiHash: HASH }),
    })
    assert.equal(saved.status, 200)
    assert.deepEqual(await saved.json(), { configured: true, source: 'credentials', writable: true })
    assert.deepEqual(service.store, { TG_API_ID: ID, TG_API_HASH: HASH })
  } finally {
    await server.stop()
  }
})

test('a malformed pair is rejected with the reason, and nothing is stored', async () => {
  const service = provider()
  const { server, base, token } = await serving(service)
  try {
    const response = await fetch(`${base}/v1/credentials`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ apiId: 'nope', apiHash: HASH }),
    })
    assert.equal(response.status, 400)
    assert.match((await response.json()).message, /api_id/)
    assert.deepEqual(service.store, {})
  } finally {
    await server.stop()
  }
})

test('clearing through HTTP leaves the store empty', async () => {
  const service = provider()
  service.store.TG_API_ID = ID
  service.store.TG_API_HASH = HASH
  const { server, base, token } = await serving(service)
  try {
    const response = await fetch(`${base}/v1/credentials/clear`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
    })
    assert.equal(response.status, 200)
    assert.equal((await response.json()).configured, false)
    assert.deepEqual(service.store, {})
  } finally {
    await server.stop()
  }
})

test('saving notifies the card so it can reconnect', async () => {
  const service = provider()
  const { server, base, token } = await serving(service)
  let notified = 0
  server.onSaved = () => { notified += 1 }
  try {
    await fetch(`${base}/v1/credentials`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ apiId: ID, apiHash: HASH }),
    })
    assert.equal(notified, 1)
  } finally {
    await server.stop()
  }
})
