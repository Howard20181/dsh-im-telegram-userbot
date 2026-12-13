/**
 * Fixtures the HTTP route tests share.
 *
 * A route here is a handler the page server calls with one request and one response; the tests
 * drive it directly, so an assertion reads the status, headers and body the handler produced
 * instead of opening a socket.
 *
 * @module dsh-im-telegram-userbot/tests/route-harness
 */

import type { IncomingMessage, ServerResponse } from 'node:http'

import type { LeveledLogger } from '../lib/log.js'

/** One route as the page server receives it. */
export interface Route {
  /** Path matching is exact for every route this package registers. */
  kind: 'exact'
  /** Absolute path the route answers. */
  path: string
  /** Whether the page server requires a session before the route runs. */
  auth?: 'anonymous' | 'required' | 'deny'
  /** The handler the page server calls. */
  handler: (request: IncomingMessage, response: ServerResponse) => void | Promise<void>
}

/** Stand-in for the page server: records the routes a plugin registers. */
export class FakeWebServer {
  routes: Route[] = []

  /**
   * Record one route.
   *
   * @param route - the route the plugin registers.
   * @returns the disposer removing it again.
   */
  register(route: Route): () => void {
    this.routes.push(route)
    return () => {
      this.routes = this.routes.filter(candidate => candidate !== route)
    }
  }

  /**
   * Find one recorded route.
   *
   * @param path - absolute path to look for.
   * @returns the route, or undefined when none is registered there.
   */
  route(path: string): Route | undefined {
    return this.routes.find(candidate => candidate.path === path)
  }
}

/** Stand-in for the request the page server hands a route; the body is what `readJson` reads. */
export class FakeRequest {
  method: string

  body: string | undefined

  url: string | undefined

  /**
   * @param method - HTTP method the route sees.
   * @param body - raw body chunks are produced from; omitted means an empty body.
   * @param url - request target, which the picker route reads its query from.
   */
  constructor(method: string, body?: string, url?: string) {
    this.method = method
    this.body = body
    this.url = url
  }

  /** Yield the body as one chunk, as an incoming request does. */
  async *[Symbol.asyncIterator](): AsyncGenerator<Buffer> {
    if (this.body !== undefined) yield Buffer.from(this.body)
  }
}

/** Stand-in for the response a route writes: the status, headers and body it produced. */
export class FakeResponse {
  status = 0

  headers: Record<string, string> = {}

  body = ''

  /**
   * @param status - status the route wrote.
   * @param headers - headers the route wrote.
   */
  writeHead(status: number, headers: Record<string, string>): void {
    this.status = status
    this.headers = headers
  }

  /** @param chunk - body the route wrote. */
  end(chunk: string | Buffer = ''): void {
    this.body = typeof chunk === 'string' ? chunk : String(chunk)
  }

  /** @returns the body parsed as JSON. */
  json(): Record<string, unknown> {
    return JSON.parse(this.body) as Record<string, unknown>
  }
}

/**
 * Call one recorded route.
 *
 * The fixtures implement only what a route reads, so the two casts are where the stand-ins meet
 * the `node:http` types.
 *
 * @param route - the route the fake server recorded.
 * @param request - the request to hand it.
 * @returns the response the route wrote.
 */
export async function callRoute(route: Route, request: FakeRequest): Promise<FakeResponse> {
  const response = new FakeResponse()
  await route.handler(request as unknown as IncomingMessage, response as unknown as ServerResponse)
  return response
}

/**
 * The logger the routes receive, recording every warning it is given.
 *
 * @param warnings - the array the warnings are appended to; a fresh one by default.
 * @returns a logger with the four leveled methods.
 */
export function recordingLogger(warnings: string[] = []): LeveledLogger {
  return {
    info: () => {},
    warn: (message: string) => { warnings.push(message) },
    error: () => {},
    debug: () => {},
  }
}

/**
 * Let the work a route started after answering run to completion.
 *
 * The settings route answers before it persists, so a test that asserts the write landed must
 * yield the event loop once. `setImmediate` does that without waiting on a clock.
 */
export async function flushPending(): Promise<void> {
  await new Promise<void>(resolve => { setImmediate(resolve) })
}
