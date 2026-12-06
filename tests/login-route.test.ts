import assert from 'node:assert/strict'
import { test } from 'node:test'

import { LOGIN_PATH, LOGIN_QR_PATH, registerLoginRoutes } from '../lib/login-route.js'

/** Stand-in for the page server: records the routes a plugin registers. */
class FakeWebServer {
  routes = []

  register(route) {
    this.routes.push(route)
    return () => {
      this.routes = this.routes.filter(candidate => candidate !== route)
    }
  }

  /** @param path - the route's path. @returns the registered route. */
  route(path) {
    return this.routes.find(candidate => candidate.path === path)
  }
}

/** Stand-in for the request the page server hands a route; the body is what `readAction` reads. */
class FakeRequest {
  method: any

  body: any

  constructor(method: any, body: any = undefined) {
    this.method = method
    this.body = body
  }

  async *[Symbol.asyncIterator]() {
    if (this.body !== undefined) yield Buffer.from(this.body)
  }
}

/** Stand-in for the response a route writes: the status, headers and body it produced. */
class FakeResponse {
  status = 0

  headers = {}

  body = ''

  writeHead(status, headers) {
    this.status = status
    this.headers = headers
  }

  end(chunk = '') {
    this.body = typeof chunk === 'string' ? chunk : String(chunk)
  }
}

/**
 * The stand-in for `LoginService`: each method records the call and answers with a payload the
 * tests can recognise in the response body.
 *
 * @returns the service and the ordered names of the calls it answered.
 */
function fakeLogin(): any {
  const calls = []
  /** The status the panel reads; a reset clears what an attempt left behind. */
  const state = { state: 'idle', error: '', hint: '', me: null, savedTo: '', qr: null }
  return {
    calls,
    state,
    status() {
      calls.push('status')
      return { ...state }
    },
    async startQr() {
      calls.push('startQr')
      return {
        state: 'qr',
        error: '',
        hint: '',
        me: null,
        savedTo: '',
        qr: { url: 'tg://login?token=abc', expires: 1700000000000 },
      }
    },
    async reset() {
      calls.push('reset')
      state.state = 'idle'
      state.qr = null
    },
    async submitPassword(password) {
      calls.push('submitPassword')
      return { state: 'verifying', error: '', hint: '', me: null, savedTo: '', qr: null, password }
    },
  }
}

/**
 * The logger the routes receive, recording every warning it is given.
 *
 * @param warnings - the array the warnings are appended to.
 * @returns a logger with the four leveled methods.
 */
function recordingLogger(warnings) {
  return {
    info: () => {},
    warn: message => { warnings.push(message) },
    error: () => {},
    debug: () => {},
  }
}

/**
 * Register the panel's routes against a fake page server.
 *
 * @param server - the page server to register on, or undefined for a profile that serves no pages.
 * @returns the server, the attempt, the warnings, and the route disposer.
 */
function mountPanel(server = new FakeWebServer()) {
  const login = fakeLogin()
  const warnings = []
  const logger = recordingLogger(warnings)
  const ctx = { get: name => (name === 'webServer' ? server : undefined) }
  const dispose = registerLoginRoutes(ctx, login, logger)
  return { server, login, warnings, dispose }
}

/**
 * Call one registered route.
 *
 * @param route - the route the fake server recorded.
 * @param request - the request to hand it.
 * @returns the response the route wrote.
 */
async function call(route, request) {
  const response = new FakeResponse()
  await route.handler(request, response)
  return response
}

test('a profile without a web server mounts no routes and says where the panel can run', () => {
  const warnings = []
  const dispose = registerLoginRoutes({ get: () => undefined }, fakeLogin(), recordingLogger(warnings))
  assert.equal(dispose, null)
  assert.match(warnings.join(' '), /webServer/)
})

test('a context without service lookup mounts no routes and stays silent', () => {
  const warnings = []
  const dispose = registerLoginRoutes(undefined, fakeLogin(), recordingLogger(warnings))
  assert.equal(dispose, null)
  assert.deepEqual(warnings, [])
})

test('the panel registers one state route and one QR route, both authenticated', () => {
  const { server, dispose } = mountPanel()
  assert.deepEqual(server.routes.map(route => [route.kind, route.path, route.auth]), [
    ['exact', LOGIN_PATH, 'required'],
    ['exact', LOGIN_QR_PATH, 'required'],
  ])
  dispose()
  assert.deepEqual(server.routes, [])
})

test('GET reports the attempt as it stands', async () => {
  const { server, login } = mountPanel()
  const response = await call(server.route(LOGIN_PATH), new FakeRequest('GET'))
  assert.equal(response.status, 200)
  assert.equal(response.headers['content-type'], 'application/json; charset=utf-8')
  assert.deepEqual(JSON.parse(response.body), { ...login.state })
  assert.deepEqual(login.calls, ['status'])
})

test('POST start opens a QR round and answers with what the attempt reports', async () => {
  const { server, login } = mountPanel()
  const response = await call(server.route(LOGIN_PATH), new FakeRequest('POST', '{"action":"start"}'))
  assert.equal(response.status, 200)
  assert.equal(JSON.parse(response.body).state, 'qr')
  assert.equal(JSON.parse(response.body).qr.url, 'tg://login?token=abc')
  assert.deepEqual(login.calls.filter(name => name !== 'status'), ['startQr'])
})

test('POST cancel resets the attempt and answers with its cleared status', async () => {
  const { server, login } = mountPanel()
  login.state.state = 'qr'
  login.state.qr = { url: 'tg://login?token=abc', expires: 1 }
  const response = await call(server.route(LOGIN_PATH), new FakeRequest('POST', '{"action":"cancel"}'))
  assert.equal(response.status, 200)
  assert.deepEqual(JSON.parse(response.body), { ...login.state })
  assert.equal(JSON.parse(response.body).state, 'idle')
  assert.equal(JSON.parse(response.body).qr, null)
  assert.deepEqual(login.calls.filter(name => name !== 'status'), ['reset'])
})

test('POST password hands the two-step password to the attempt', async () => {
  const { server, login } = mountPanel()
  const response = await call(server.route(LOGIN_PATH), new FakeRequest('POST', '{"action":"password","password":"hunter2"}'))
  assert.equal(response.status, 200)
  assert.equal(JSON.parse(response.body).password, 'hunter2')
  assert.deepEqual(login.calls.filter(name => name !== 'status'), ['submitPassword'])
})

test('POST password without a field submits an empty password', async () => {
  const { server } = mountPanel()
  const response = await call(server.route(LOGIN_PATH), new FakeRequest('POST', '{"action":"password"}'))
  assert.equal(response.status, 200)
  assert.equal(JSON.parse(response.body).password, '')
})

test('POST with an unknown action is rejected without touching the attempt', async () => {
  const { server, login } = mountPanel()
  const response = await call(server.route(LOGIN_PATH), new FakeRequest('POST', '{"action":"ping"}'))
  assert.equal(response.status, 400)
  assert.deepEqual(JSON.parse(response.body), { message: 'unknown action ping' })
  assert.deepEqual(login.calls, [])
})

test('a non-POST method on the action route is refused', async () => {
  const { server, login } = mountPanel()
  const response = await call(server.route(LOGIN_PATH), new FakeRequest('PUT', '{"action":"start"}'))
  assert.equal(response.status, 405)
  assert.deepEqual(JSON.parse(response.body), { message: 'method not allowed' })
  assert.deepEqual(login.calls, [])
})

test('a body over the size limit is refused before the attempt starts', async () => {
  const { server, login } = mountPanel()
  const oversized = `${'{"action":"start","pad":"'}${'a'.repeat(20_000)}`
  const response = await call(server.route(LOGIN_PATH), new FakeRequest('POST', oversized))
  assert.equal(response.status, 400)
  assert.equal(JSON.parse(response.body).message, '请求体过大')
  assert.deepEqual(login.calls, [])
})

test('a body that is not JSON is refused', async () => {
  const { server, login } = mountPanel()
  const response = await call(server.route(LOGIN_PATH), new FakeRequest('POST', 'nope'))
  assert.equal(response.status, 400)
  assert.equal(typeof JSON.parse(response.body).message, 'string')
  assert.deepEqual(login.calls, [])
})

test('the QR route answers 404 while no token is live', async () => {
  const { server } = mountPanel()
  const response = await call(server.route(LOGIN_QR_PATH), new FakeRequest('GET'))
  assert.equal(response.status, 404)
  assert.equal(response.body, 'no login token')
  assert.match(response.headers['content-type'], /text\/plain/)
})

test('the QR route draws the live token as an SVG image', async () => {
  const { server, login } = mountPanel()
  login.state.qr = { url: 'tg://login?token=abc', expires: 1700000000000 }
  const response = await call(server.route(LOGIN_QR_PATH), new FakeRequest('GET'))
  assert.equal(response.status, 200)
  assert.match(response.headers['content-type'], /image\/svg\+xml/)
  assert.match(response.body, /^<svg/)
})
