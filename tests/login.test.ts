import assert from 'node:assert/strict'
import { test } from 'node:test'

import { LoginServer } from '../lib/login-server.js'
import { LoginService } from '../lib/login-service.js'

const logger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }

/** The status the page renders, as the state machine reports it. */
type LoginStatus = ReturnType<LoginService['status']>

/**
 * A stand-in for the MTProto login state machine: every step settles at once and keeps its state
 * on the attempt's own fields, so no client is ever connected.
 */
class FakeLogin extends LoginService {
  constructor() {
    super({ apiId: 1, apiHash: 'x', projectDir: '/tmp' }, logger)
  }

  override async start(phone: string | undefined): Promise<LoginStatus> {
    if (!String(phone ?? '').startsWith('+')) throw new Error('手机号要用国际格式')
    this.phone = String(phone ?? '')
    this.state = 'code_sent'
    return this.status()
  }

  override submitCode(code: string | undefined): LoginStatus {
    if (this.state !== 'code_sent') throw new Error('当前没有等待验证码的登录')
    this.state = code === '000000' ? 'failed' : 'authorized'
    this.savedTo = `/tmp/${code}.txt`
    if (this.state === 'failed') this.error = '验证码不正确'
    return this.status()
  }

  override submitPassword(password: string | undefined): LoginStatus {
    this.state = password === '' ? 'password_required' : 'authorized'
    return this.status()
  }
}

/** One JSON answer of the login API, as the page reads it. */
interface LoginAnswer {
  state?: string
  message?: string
  savedTo?: string
}

/**
 * The JSON body of one answer.
 *
 * @param response - the answer.
 * @returns its parsed body.
 */
async function answerOf(response: Response): Promise<LoginAnswer> {
  return await response.json() as LoginAnswer
}

/** Start a server over the fake login and return its origin plus a token-aware fetch. */
async function serve() {
  const server = new LoginServer(new FakeLogin(), logger)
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
    assert.equal((await answerOf(started)).state, 'code_sent')

    const bad = await site.post('/v1/login/start', { phone: '138' })
    assert.equal(bad.status, 400)
    assert.match((await answerOf(bad)).message, /国际格式/)

    const code = await site.post('/v1/login/code', { code: '12345' })
    assert.equal((await answerOf(code)).state, 'authorized')

    const status = await answerOf(await site.get('/v1/login'))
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
  const login = new FakeLogin()
  const server = new LoginServer(login, logger)
  const url = await server.start()
  const token = new URL(url).searchParams.get('token')
  const origin = new URL(url).origin
  try {
    const missing = await fetch(`${origin}/v1/login/qr.svg?token=${token}`)
    assert.equal(missing.status, 404)

    const idle = login.status()
    login.status = () => ({ ...idle, state: 'qr', qr: { url: 'tg://login?token=YWJj', expires: Date.now() + 30_000 } })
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
