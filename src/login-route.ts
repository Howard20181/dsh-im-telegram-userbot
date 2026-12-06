/**
 * The two HTTP routes behind the QR panel on the plugin's settings page.
 *
 * The panel is part of the page DSH already serves, so the routes live on that server instead of
 * a second listener: the browser calls them same-origin, with the session it already has, and the
 * page needs no address of its own. Both require an authenticated Peer.
 *
 * @module dsh-im-telegram-userbot/login-route
 */

import type { IncomingMessage, ServerResponse } from 'node:http'

import qrcode from 'qrcode-generator'

import type { LoginService } from './login-service.ts'
import type { LeveledLogger } from './log.ts'
import type { ServiceContext } from './credentials.ts'

/** Absolute path the panel polls for state and posts its actions to. */
export const LOGIN_PATH = '/telegram-userbot/login'

/** Absolute path of the QR image the panel draws while a token is live. */
export const LOGIN_QR_PATH = `${LOGIN_PATH}/qr.svg`

/** Largest JSON body accepted by one action. */
const MAX_BODY = 1 << 14

/** The route-registration surface this module uses. */
interface RouteServer {
  /**
   * @param route - match kind, path, owning handler, and admission rule.
   * @returns the disposer removing the route.
   */
  register(route: {
    kind: 'exact'
    path: string
    auth?: 'anonymous' | 'required' | 'deny'
    handler: (request: IncomingMessage, response: ServerResponse) => void | Promise<void>
  }): () => void
}

/** One action the panel posts. */
interface LoginAction {
  /** `start` opens a QR round; `cancel` abandons it; `password` answers a two-step prompt. */
  action?: string
  /** Two-step password, for `password`. */
  password?: string
}

/**
 * Register the panel's routes if this profile serves pages.
 *
 * @param ctx - plugin context, which may provide `webServer`.
 * @param login - the attempt the routes drive.
 * @param logger - logger with `info` / `warn`.
 * @returns the disposer removing the routes, or null when the profile serves no pages.
 */
export function registerLoginRoutes(
  ctx: ServiceContext | undefined,
  login: LoginService,
  logger: LeveledLogger,
): (() => void) | null {
  if (typeof ctx?.get !== 'function') return null
  const server = ctx.get('webServer') as RouteServer | undefined
  if (server === undefined || typeof server.register !== 'function') {
    logger.warn('[telegram] 这个 profile 不提供 webServer，扫码登录只能在有界面的 profile 里使用')
    return null
  }
  const disposeState = server.register({
    kind: 'exact',
    path: LOGIN_PATH,
    auth: 'required',
    handler: (request, response) => handleState(login, request, response),
  })
  const disposeQr = server.register({
    kind: 'exact',
    path: LOGIN_QR_PATH,
    auth: 'required',
    handler: (request, response) => handleQr(login, request, response),
  })
  return () => {
    disposeState()
    disposeQr()
  }
}

/** Answer the state route: GET reads the attempt, POST drives it. */
async function handleState(login: LoginService, request: IncomingMessage, response: ServerResponse): Promise<void> {
  try {
    if (request.method === 'GET' || request.method === 'HEAD') {
      json(response, 200, login.status())
      return
    }
    if (request.method !== 'POST') {
      json(response, 405, { message: 'method not allowed' })
      return
    }
    const action = await readAction(request)
    if (action.action === 'start') {
      json(response, 200, await login.startQr())
      return
    }
    if (action.action === 'cancel') {
      await login.reset()
      json(response, 200, login.status())
      return
    }
    if (action.action === 'password') {
      json(response, 200, await login.submitPassword(action.password ?? ''))
      return
    }
    json(response, 400, { message: `unknown action ${String(action.action)}` })
  } catch (error) {
    json(response, 400, { message: error instanceof Error ? error.message : String(error) })
  }
}

/** Answer the QR image route from the attempt's live token. */
function handleQr(login: LoginService, request: IncomingMessage, response: ServerResponse): void {
  const token = login.status().qr
  if (token === null) {
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
    response.end('no login token')
    return
  }
  response.writeHead(200, { 'content-type': 'image/svg+xml; charset=utf-8', 'cache-control': 'no-store' })
  response.end(renderQr(token.url))
}

/**
 * Render one string as a scannable QR code.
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
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  response.end(JSON.stringify(body))
}

/** Read the JSON action body, bounded. */
async function readAction(request: IncomingMessage): Promise<LoginAction> {
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    const buffer = chunk as Buffer
    size += buffer.length
    if (size > MAX_BODY) throw new Error('请求体过大')
    chunks.push(buffer)
  }
  if (chunks.length === 0) return {}
  const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (parsed === null || typeof parsed !== 'object') return {}
  const action: LoginAction = {}
  if ('action' in parsed && typeof parsed.action === 'string') action.action = parsed.action
  if ('password' in parsed && typeof parsed.password === 'string') action.password = parsed.password
  return action
}
