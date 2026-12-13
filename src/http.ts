/**
 * The JSON conventions both panels' routes share.
 *
 * The routes answer same-origin requests from a page DSH already serves and are mounted only on a
 * profile that serves pages, so they need no own listener and no CORS handling.
 *
 * @module dsh-im-telegram-userbot/http
 */

import type { IncomingMessage, ServerResponse } from 'node:http'

/** Largest JSON body an action-sized request may carry. */
export const MAX_BODY = 1 << 14

/** Write one JSON answer that no cache may reuse. */
export function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  response.end(JSON.stringify(body))
}

/** Write one HTML answer that no cache may reuse. */
export function html(response: ServerResponse, body: string): void {
  response.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
  })
  response.end(body)
}

/**
 * Read a JSON request body.
 *
 * @param request - the incoming request.
 * @param limit - largest body accepted, in bytes.
 * @returns the parsed object, or an empty object for an empty body.
 * @throws Error when the body exceeds `limit` or is not a JSON object.
 */
export async function readJson(
  request: IncomingMessage,
  limit: number = MAX_BODY,
): Promise<Record<string, unknown>> {
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    const buffer = chunk as Buffer
    size += buffer.length
    if (size > limit) throw new Error('请求体过大')
    chunks.push(buffer)
  }
  if (chunks.length === 0) return {}
  const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('请求体必须是 JSON 对象')
  }
  return parsed as Record<string, unknown>
}
