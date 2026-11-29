/**
 * The loopback server behind the card's "设置 API 凭据" operation.
 *
 * Same shape as the login server: bind loopback, require a per-start token in the query string,
 * and serve one page. Unlike the login server it is not tied to a state machine — the operator
 * fills two fields, saves, and the values go straight into the harness credential store.
 *
 * @module dsh-im-telegram-userbot/credential-server
 */

import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'

import { CREDENTIALS_PAGE } from './credentials-page.js'
import { clearApiCredentials, describeApiCredentials, migrateLegacyDotenv, storeApiCredentials } from './credentials.js'

/** Largest JSON body accepted by one request. */
const MAX_BODY = 1 << 16

/** How long the page stays reachable without a save. */
const IDLE_TIMEOUT_MS = 15 * 60_000

/** One short-lived credential server. */
export class CredentialServer {
  /**
   * @param {object} ctx - plugin context, which provides the credential service.
   * @param {object} config - row configuration, for the fallback sources.
   * @param {object} logger - logger with `info` / `warn`.
   */
  constructor(ctx, config, logger) {
    this.ctx = ctx
    this.config = config
    this.logger = logger
    this.server = null
    this.token = randomBytes(16).toString('hex')
    this.url = null
    this.idle = null
    /** Called once a save succeeded, so the card can refresh the connection. */
    this.onSaved = null
  }

  /**
   * Start listening on a free loopback port.
   *
   * @returns {Promise<string>} the page URL the card offers.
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
    this.url = `http://127.0.0.1:${port}/credentials?token=${encodeURIComponent(this.token)}`
    this.logger.info(`[telegram] 凭据页已就绪：http://127.0.0.1:${port}/credentials`)
    this.#armIdle()
    return this.url
  }

  /** Stop listening; the URL stops working at once. */
  async stop() {
    if (this.idle !== null) clearTimeout(this.idle)
    this.idle = null
    const server = this.server
    this.server = null
    this.url = null
    if (server !== null) await new Promise(resolve => server.close(() => resolve()))
  }

  /** Close the page if nobody saves in time, so a forgotten tab leaves no listener. */
  #armIdle() {
    if (this.idle !== null) clearTimeout(this.idle)
    this.idle = setTimeout(() => {
      void this.stop()
    }, IDLE_TIMEOUT_MS)
    this.idle.unref?.()
  }

  /** Route one request. */
  async #handle(request, response) {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    const authorized = request.headers.authorization === `Bearer ${this.token}` || url.searchParams.get('token') === this.token
    if (!authorized) return json(response, 401, { message: 'missing or wrong token' })
    try {
      if (request.method === 'GET' && url.pathname === '/credentials') {
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
        response.end(CREDENTIALS_PAGE.replace('__TOKEN__', this.token))
        return
      }
      if (request.method === 'GET' && url.pathname === '/v1/credentials') {
        return json(response, 200, await describeApiCredentials(this.ctx, this.config))
      }
      if (request.method === 'POST' && url.pathname === '/v1/credentials') {
        const body = await readJson(request)
        await storeApiCredentials(this.ctx, { apiId: body.apiId, apiHash: body.apiHash })
        this.logger.info('[telegram] api_id / api_hash 已写入 DSH 凭据')
        this.#armIdle()
        this.onSaved?.()
        return json(response, 200, await describeApiCredentials(this.ctx, this.config))
      }
      if (request.method === 'POST' && url.pathname === '/v1/credentials/clear') {
        await clearApiCredentials(this.ctx)
        this.logger.info('[telegram] api_id / api_hash 已从 DSH 凭据中清除')
        this.#armIdle()
        return json(response, 200, await describeApiCredentials(this.ctx, this.config))
      }
      if (request.method === 'POST' && url.pathname === '/v1/credentials/migrate') {
        const result = await migrateLegacyDotenv(this.ctx, this.config.projectDir)
        if (!result.migrated) return json(response, 400, { message: 'state/telegram.env 里没有可用的 api_id / api_hash' })
        this.logger.info('[telegram] 已把 state/telegram.env 的凭据迁移到 DSH 凭据')
        this.#armIdle()
        this.onSaved?.()
        return json(response, 200, await describeApiCredentials(this.ctx, this.config))
      }
      return json(response, 404, { message: 'not found' })
    } catch (error) {
      this.logger.warn(`[telegram] 凭据页请求失败：${error?.message ?? error}`)
      return json(response, 400, { message: error?.message ?? String(error) })
    }
  }
}

/**
 * Write one JSON response.
 *
 * @param {import('node:http').ServerResponse} response - target.
 * @param {number} status - HTTP status.
 * @param {object} body - payload.
 * @returns {void}
 */
function json(response, status, body) {
  const text = JSON.stringify(body)
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  response.end(text)
}

/**
 * Read one JSON request body, bounded.
 *
 * @param {import('node:http').IncomingMessage} request - source.
 * @returns {Promise<object>} the parsed body.
 * @throws {Error} when the body is too large or is not an object.
 */
async function readJson(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > MAX_BODY) throw new Error('请求体过大')
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (text.trim() === '') return {}
  const parsed = JSON.parse(text)
  if (parsed === null || typeof parsed !== 'object') throw new Error('请求体必须是 JSON 对象')
  return parsed
}
