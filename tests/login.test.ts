import assert from 'node:assert/strict'
import { test } from 'node:test'

import { LoginServer } from '../src/login-server.ts'
import { LoginService } from '../src/login-service.ts'

const logger = { info: () => {}, warn: () => {}, error: () => {} }

/** A stand-in for the MTProto login state machine. */
function fakeLogin() {
  const state = { state: 'idle', phone: '', error: '', hint: '', me: null, savedTo: '' }
  return {
    status: () => ({ ...state }),
    async start(phone) {
      if (!phone.startsWith('+')) throw new Error('手机号要用国际格式')
      state.phone = phone
      state.state = 'code_sent'
      return { ...state }
    },
    submitCode(code) {
      if (state.state !== 'code_sent') throw new Error('当前没有等待验证码的登录')
      state.state = code === '000000' ? 'failed' : 'authorized'
      state.savedTo = `/tmp/${code}.txt`
      if (state.state === 'failed') state.error = '验证码不正确'
      return { ...state }
    },
    submitPassword(password) {
      state.state = password === '' ? 'password_required' : 'authorized'
      return { ...state }
    },
  }
}

/** Start a server over the fake login and return its origin plus a token-aware fetch. */
async function serve() {
  const server = new LoginServer(fakeLogin(), logger)
  const url = await server.start()
  const origin = new URL(url).origin
  const token = new URL(url).searchParams.get('token')
  return {
    server,
    origin,
    token,
    get: (path, auth = true) => fetch(
      auth ? `${origin}${path}?token=${token}` : `${origin}${path}`,
      { headers: auth ? { Authorization: `Bearer ${token}` } : {} },
    ),
    post: (path, body) => fetch(`${origin}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  }
}

test('the page is served only with the token', async () => {
  const site = await serve()
  try {
    const page = await site.get('/login')
    assert.equal(page.status, 200)
    assert.match(await page.text(), /登录新的 Telegram 账号/)
    const denied = await site.get('/login', false)
    assert.equal(denied.status, 401)
  } finally {
    await site.server.stop()
  }
})

test('the phone, code and password endpoints drive the login', async () => {
  const site = await serve()
  try {
    const started = await site.post('/v1/login/start', { phone: '+8613800000000' })
    assert.equal(started.status, 200)
    assert.equal((await started.json()).state, 'code_sent')

    const bad = await site.post('/v1/login/start', { phone: '138' })
    assert.equal(bad.status, 400)
    assert.match((await bad.json()).message, /国际格式/)

    const code = await site.post('/v1/login/code', { code: '12345' })
    assert.equal((await code.json()).state, 'authorized')

    const status = await (await site.get('/v1/login')).json()
    assert.equal(status.state, 'authorized')
    assert.equal(status.savedTo, '/tmp/12345.txt')
  } finally {
    await site.server.stop()
  }
})

test('a stopped server no longer answers', async () => {
  const site = await serve()
  await site.server.stop()
  await assert.rejects(() => site.get('/login'))
})

test('the QR endpoint renders an svg of the current token, and 404s before one exists', async () => {
  const login = fakeLogin()
  const server = new LoginServer(login, logger)
  const url = await server.start()
  const token = new URL(url).searchParams.get('token')
  const origin = new URL(url).origin
  try {
    const missing = await fetch(`${origin}/v1/login/qr.svg?token=${token}`)
    assert.equal(missing.status, 404)

    login.status = () => ({ state: 'qr', qr: { url: 'tg://login?token=YWJj', expires: Date.now() + 30_000 } })
    const image = await fetch(`${origin}/v1/login/qr.svg?token=${token}`)
    assert.equal(image.status, 200)
    assert.match(image.headers.get('content-type') ?? '', /svg/)
    const svg = await image.text()
    assert.match(svg, /^<svg/)
    assert.ok(svg.length > 1000, 'a real QR matrix is much larger than an empty svg')
  } finally {
    await server.stop()
  }
})

test('the page offers scanning first and the phone form as a fallback', async () => {
  const site = await serve()
  try {
    const html = await (await site.get('/login')).text()
    assert.match(html, /扫码/)
    assert.match(html, /改用手机号登录/)
    assert.match(html, /\/v1\/login\/qr\.svg/)
  } finally {
    await site.server.stop()
  }
})

test('the login service refuses a code nobody waits for', () => {
  const service = new LoginService({ apiId: 1, apiHash: 'x', projectDir: '/tmp' }, logger)
  assert.throws(() => service.submitCode('123'), /没有等待验证码/)
  assert.throws(() => service.submitPassword('x'), /不需要两步验证密码/)
  assert.equal(service.status().state, 'idle')
})
