/**
 * The loopback HTTP server behind the card's sign-in operation.
 *
 * It exists only for the duration of one login: the card starts it, publishes
 * `http://127.0.0.1:<port>/login?token=…` as the operation's authorization page, and DSH opens
 * that page. The server binds loopback and requires the token in the query string, so no other
 * local process can drive the account.
 *
 * @module dsh-im-telegram-userbot/login-server
 */

import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'

import qrcode from 'qrcode-generator'

import { LOGIN_PAGE } from './login-page.ts'

/** Largest JSON body accepted by one request. */
const MAX_BODY = 1 << 20

/** One short-lived login server. */
export class LoginServer {
  /**
   * @param {import('./login-service.ts').LoginService} login - the login state machine.
   * @param {object} logger - logger with `warn`.
   */
  constructor(login, logger) {
    this.login = login
    this.logger = logger
    this.server = null
    this.token = randomBytes(16).toString('hex')
    this.url = null
  }

  /**
   * Start listening on a free loopback port.
   *
   * @returns {Promise<string>} the authorization URL the card offers.
   */
  async start() {
    if (this.server !== null) return this.url
    const server = createServer((request, response) => {
      void this.#handle(request, response)
    })
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject)
        resolve()
      })
    })
    this.server = server
    const address = server.address()
    const port = typeof address === 'object' && address !== null ? address.port : 0
    this.url = `http://127.0.0.1:${port}/login?token=${encodeURIComponent(this.token)}`
    this.logger.info(`[telegram] 登录页已就绪：http://127.0.0.1:${port}/login`)
    return this.url
  }

  /** Stop listening; the URL stops working at once. */
  async stop() {
    const server = this.server
    this.server = null
    this.url = null
    if (server !== null) await new Promise(resolve => server.close(() => resolve()))
  }

  /** Route one request. */
  async #handle(request, response) {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    const authorized = request.headers.authorization === `Bearer ${this.token}` || url.searchParams.get('token') === this.token
    if (!authorized) return json(response, 401, { message: 'missing or wrong token' })
    try {
      if (request.method === 'GET' && url.pathname === '/login') {
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        response.end(LOGIN_PAGE.replace('__TOKEN__', this.token))
        return
      }
      if (request.method === 'GET' && url.pathname === '/v1/login') {
        return json(response, 200, this.login.status())
      }
      if (request.method === 'GET' && url.pathname === '/v1/login/qr.svg') {
        const qr = this.login.status().qr
        if (qr === null || qr === undefined) {
          response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
          response.end('no qr token yet')
          return
        }
        const svg = renderQr(qr.url)
        response.writeHead(200, { 'content-type': 'image/svg+xml; charset=utf-8', 'cache-control': 'no-store' })
        response.end(svg)
        return
      }
      if (request.method === 'POST' && url.pathname === '/v1/login/qr') {
        return json(response, 200, await this.login.startQr())
      }
      if (request.method === 'POST' && url.pathname === '/v1/login/start') {
        const body = await readJson(request)
        return json(response, 200, await this.login.start(body.phone))
      }
      if (request.method === 'POST' && url.pathname === '/v1/login/code') {
        const body = await readJson(request)
        return json(response, 200, this.login.submitCode(body.code))
      }
      if (request.method === 'POST' && url.pathname === '/v1/login/password') {
        const body = await readJson(request)
        return json(response, 200, this.login.submitPassword(body.password))
      }
      return json(response, 404, { message: 'not found' })
    } catch (error) {
      return json(response, 400, { message: error?.message ?? String(error) })
    }
  }
}

/**
 * Render a login URL as a scannable QR code.
 *
 * @param {string} text - the `tg://login?token=…` URL.
 * @returns {string} an SVG document.
 */
function renderQr(text) {
  const qr = qrcode(0, 'M')
  qr.addData(text)
  qr.make()
  return qr.createSvgTag({ cellSize: 6, margin: 3, scalable: true })
}

/** Write one JSON answer. */
function json(response, status, body) {
  const text = JSON.stringify(body)
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  response.end(text)
}

/** Read a JSON object body, bounded. */
async function readJson(request) {
  let size = 0
  const chunks = []
  for await (const chunk of request) {
    size += chunk.length
    if (size > MAX_BODY) throw new Error('请求体过大')
    chunks.push(chunk)
  }
  if (chunks.length === 0) return {}
  const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  return parsed !== null && typeof parsed === 'object' ? parsed : {}
}
