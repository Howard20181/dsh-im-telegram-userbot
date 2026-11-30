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

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { randomBytes } from 'node:crypto'

import qrcode from 'qrcode-generator'

import { LOGIN_PAGE } from './login-page.ts'
import type { LoginService } from './login-service.ts'
import type { LeveledLogger } from './log.ts'

/** Largest JSON body accepted by one request. */
const MAX_BODY = 1 << 20

/** Body fields the page posts; a key is absent when the form sent nothing. */
interface LoginRequestBody {
  /** Phone number in international form, e.g. `+8613800000000`. */
  phone?: string
  /** The login code Telegram sent. */
  code?: string
  /** Two-step password. */
  password?: string
}

/** One short-lived login server. */
export class LoginServer {
  /** The login state machine this server drives. */
  readonly login: LoginService

  /** Logger with `info`. */
  readonly logger: LeveledLogger

  /** The listening server; null before `start()` and after `stop()`. */
  server: Server | null

  /** Per-server bearer token; every route requires it. */
  readonly token: string

  /** Authorization URL; null while nothing listens. */
  url: string | null

  /**
   * @param login - the login state machine.
   * @param logger - logger with `warn`.
   */
  constructor(login: LoginService, logger: LeveledLogger) {
    this.login = login
    this.logger = logger
    this.server = null
    this.token = randomBytes(16).toString('hex')
    this.url = null
  }

  /**
   * Start listening on a free loopback port.
   *
   * @returns the authorization URL the card offers.
   */
  async start(): Promise<string> {
    if (this.server !== null) return this.url!
    const server = createServer((request, response) => {
      void this.#handle(request, response)
    })
    await new Promise<void>((resolve, reject) => {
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
  async stop(): Promise<void> {
    const server = this.server
    this.server = null
    this.url = null
    if (server !== null) await new Promise<void>(resolve => server.close(() => resolve()))
  }

  /** Route one request. */
  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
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
        const qr: { url: string } | null | undefined = this.login.status().qr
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
      return json(response, 400, { message: error instanceof Error ? error.message : String(error) })
    }
  }
}

/**
 * Render a login URL as a scannable QR code.
 *
 * @param text - the `tg://login?token=…` URL.
 * @returns an SVG document.
 */
function renderQr(text: string): string {
  const qr = qrcode(0, 'M')
  qr.addData(text)
  qr.make()
  return qr.createSvgTag({ cellSize: 6, margin: 3, scalable: true })
}

/** Write one JSON answer. */
function json(response: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  response.end(text)
}

/** Read a JSON object body, bounded. */
async function readJson(request: IncomingMessage): Promise<LoginRequestBody> {
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    size += chunk.length
    if (size > MAX_BODY) throw new Error('请求体过大')
    chunks.push(chunk)
  }
  if (chunks.length === 0) return {}
  const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (parsed === null || typeof parsed !== 'object') return {}
  const body: LoginRequestBody = {}
  if ('phone' in parsed && typeof parsed.phone === 'string') body.phone = parsed.phone
  if ('code' in parsed && typeof parsed.code === 'string') body.code = parsed.code
  if ('password' in parsed && typeof parsed.password === 'string') body.password = parsed.password
  return body
}
