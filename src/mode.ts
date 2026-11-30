/**
 * The adapter's single `text` mode: Telegram messages rendered as HTML.
 *
 * Handlers are pure and return a `{ html, text }` pair: the HTML is what the transport sends
 * with `parse_mode: 'html'`, the plain text is the fallback a rejected parse falls back to
 * (Telegram's HTML dialect is strict, and a message that shows raw tags is worse than one
 * that lost its bold). Every pair is tag-balanced by construction, so `assemble` may only
 * cut between nodes — a single node larger than the message limit is downgraded to plain
 * text and split on whitespace.
 *
 * Media handlers hand a `ResourceRef` to the pipeline (`ctx.resource`), which `upload`
 * resolves into a transport upload token; nothing here performs I/O.
 *
 * @module dsh-im-telegram-userbot/mode
 */

import { defineMode, ElementRegistry } from '@deepseek-ai/cordis-plugin-im-core'
import type {
  Element,
  LimitViolation,
  ModeTypes,
  Prepared,
  RenderContext,
  ResourceKind,
  ResourceMeta,
  ResourceRef,
} from '@deepseek-ai/cordis-plugin-im-core'

/** One Telegram message carries 4096 characters; keep a margin for the HTML escaping. */
const MAX_TEXT_CHARS = 3800
/** `check` refuses a draft the platform would refuse outright. */
const HARD_TEXT_LIMIT = 4096
/** Platform messages one logical message may use. */
const MAX_PARTS = 16

/** A rendered text pair: `html` is sent with `parse_mode: 'html'`, `text` is the plain fallback. */
interface TextPair {
  html: string
  text: string
}

/** A rendered media node: the resource placeholder the pipeline resolves before `serialize`. */
interface MediaNode {
  type: 'media'
  kind: ResourceKind
  ref: ResourceRef
}

/** What one element handler renders: text, or a media draft of its own. */
type TextNode = TextPair | MediaNode

/** One platform message before its resources are resolved. */
interface TextDraft {
  html: string
  text: string
  media?: MediaNode
}

/** The transport's request body for one platform message. */
export interface TextPayload {
  html: string
  text: string
  /** Upload token of `media`; absent on a text-only message. */
  mediaToken?: string
  mediaKind?: 'photo' | 'audio' | 'video' | 'file'
}

/** Node, draft and payload of the `text` mode. */
interface TextModeTypes extends ModeTypes {
  node: TextNode
  draft: TextDraft
  payload: TextPayload
}

/** Whether a rendered node carries text; a media node carries a resource instead. */
function isTextPair(node: TextNode): node is TextPair {
  return 'html' in node
}

/** Whether a rendered node is media rather than text. */
function isMediaNode(node: TextNode): node is MediaNode {
  return 'type' in node
}

const escapeHtml = (text: string) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const escapeAttr = (text: string) => escapeHtml(text).replace(/"/g, '&quot;')

/** @param html @param text */
const pair = (html: string, text: string): TextPair => ({ html, text })

/** Concatenate rendered children into one pair; media nodes are not text and are skipped. */
function merge(nodes: readonly TextNode[]): TextPair {
  let html = ''
  let text = ''
  for (const node of nodes) {
    if (!isTextPair(node)) continue
    html += node.html
    text += node.text
  }
  return { html, text }
}

/**
 * One block element: its text pair, with any media rendered inside it lifted to the node
 * stream (a media draft of its own) instead of being stringified into the text.
 *
 * @param el - the block element.
 * @param ctx - render context.
 * @param render - block wrapper.
 * @returns one or more nodes.
 */
function block(el: Element, ctx: RenderContext<TextModeTypes>, render: (inner: TextPair) => TextPair): TextNode[] {
  const nodes = ctx.render(el.children)
  const media = nodes.filter(isMediaNode)
  const inner = merge(nodes)
  const wrapped = render(inner)
  const out: TextNode[] = []
  if (wrapped.html !== '' || wrapped.text !== '') out.push(wrapped)
  out.push(...media)
  return out
}

/** `@name` mention; Telegram has no structured mention from a userbot message body. */
function atText(el: Element<'at'>): TextPair {
  const name = el.attrs.name ?? el.attrs.id ?? ''
  const label = `@${name}`
  return pair(escapeHtml(label), label)
}

/** One inline handler: the HTML keeps the tag, the plain text drops it. */
function inline(tag: 'b' | 'i' | 'u' | 's') {
  return (el: Element, ctx: RenderContext<TextModeTypes>): TextPair => {
    const inner = merge(ctx.render(el.children))
    return pair(`<${tag}>${inner.html}</${tag}>`, inner.text)
  }
}

/** The attributes a media handler reads; every media tag carries `src` and a subset of the rest. */
interface MediaAttrs {
  src: string
  alt?: string
  name?: string
  mime?: string
  width?: number
  height?: number
  duration?: number
}

/** One media handler per kind; `ctx.resource` is pure, the upload happens in `prepare`. */
function media(kind: ResourceKind) {
  return (el: { attrs: MediaAttrs }, ctx: RenderContext<TextModeTypes>): MediaNode => {
    const meta: ResourceMeta = {}
    if (typeof el.attrs.alt === 'string') meta.name = el.attrs.alt
    if (typeof el.attrs.name === 'string') meta.name = el.attrs.name
    if (typeof el.attrs.mime === 'string') meta.mime = el.attrs.mime
    if (typeof el.attrs.width === 'number') meta.width = el.attrs.width
    if (typeof el.attrs.height === 'number') meta.height = el.attrs.height
    if (typeof el.attrs.duration === 'number') meta.duration = el.attrs.duration
    return { type: 'media', kind, ref: ctx.resource(kind, el.attrs.src, meta) }
  }
}

/** Build the `text` mode. */
export function createTextMode() {
  const elements = new ElementRegistry<TextModeTypes>()
    .register('text', el => pair(escapeHtml(el.attrs.content ?? ''), el.attrs.content ?? ''))
    .register('p', (el, ctx) => block(el, ctx, inner => pair(`${inner.html}\n\n`, `${inner.text}\n\n`)))
    .register('br', () => pair('<br>', '\n'))
    .register('b', inline('b'))
    .register('i', inline('i'))
    .register('u', inline('u'))
    .register('s', inline('s'))
    .register('code', (el, ctx) => {
      const inner = merge(ctx.render(el.children))
      return pair(`<code>${inner.html}</code>`, inner.text)
    })
    .register('pre', (el, ctx) => block(el, ctx, inner => pair(`<pre>${inner.html}</pre>\n\n`, `${inner.text}\n\n`)))
    .register('a', (el, ctx) => {
      const inner = merge(ctx.render(el.children))
      const label = inner.text || el.attrs.href
      return pair(`<a href="${escapeAttr(el.attrs.href)}">${inner.html || escapeHtml(label)}</a>`, label)
    })
    .register('at', atText)
    .register('blockquote', (el, ctx) => block(el, ctx, inner => pair(`<blockquote>${inner.html}</blockquote>\n\n`, inner.text)))
    .register('hr', () => pair('────────\n\n', '────────\n\n'))
    .register('img', media('image'), { variants: ['inline'] })
    .register('file', media('file'))
    .register('audio', media('audio'))
    .register('video', media('video'))
  for (const tag of ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] as const) {
    elements.register(tag, (el, ctx) => block(el, ctx, inner => pair(`<b>${inner.html}</b>\n\n`, `${inner.text}\n\n`)))
  }
  return defineMode<TextModeTypes>()({
    id: 'text',
    elements,
    limits: {
      'limit.text.chars': HARD_TEXT_LIMIT,
      'limit.message.parts': MAX_PARTS,
    },
    assemble,
    serialize,
    check,
  })
}

/**
 * Group nodes into platform messages, then split any draft over the message limit.
 *
 * @param nodes - rendered nodes (`{html,text}` pairs and media).
 * @returns drafts, at least one.
 */
function assemble(nodes: TextNode[]): TextDraft[] {
  const drafts: TextDraft[] = []
  let current: TextDraft = { html: '', text: '' }
  const flush = () => {
    if (current.html.trim() !== '' || current.text.trim() !== '') drafts.push(current)
    current = { html: '', text: '' }
  }
  for (const node of nodes) {
    if (isMediaNode(node)) {
      flush()
      drafts.push({ media: node, html: '', text: '' })
      continue
    }
    if (node.html.length > MAX_TEXT_CHARS) {
      // A single oversized node (a huge code block) cannot be cut without breaking its tags.
      flush()
      for (const part of splitPlain(node.text)) drafts.push(part)
      continue
    }
    current = { html: current.html + node.html, text: current.text + node.text }
    if (current.text.length >= MAX_TEXT_CHARS) flush()
  }
  flush()
  const out: TextDraft[] = []
  for (const draft of drafts) {
    if (draft.media !== undefined || draft.text.length <= MAX_TEXT_CHARS) {
      out.push(draft)
      continue
    }
    for (const part of splitPair(draft)) out.push(part)
  }
  if (out.length === 0) out.push({ html: '', text: '' })
  return out
}

/** Split one pair at paragraph, then line, then hard boundaries. */
function splitPair(draft: TextDraft): TextPair[] {
  const parts: TextPair[] = []
  let html = draft.html
  let text = draft.text
  while (text.length > MAX_TEXT_CHARS) {
    let cutText = text.lastIndexOf('\n\n', MAX_TEXT_CHARS)
    if (cutText <= 0) cutText = text.lastIndexOf('\n', MAX_TEXT_CHARS)
    if (cutText <= 0) return splitPlain(draft.text)
    const ratio = html.length / text.length
    let cutHtml = Math.min(Math.round(cutText * ratio), html.length)
    const candidate = html.lastIndexOf('\n\n', cutHtml)
    if (candidate > 0) cutHtml = candidate
    else cutHtml = cutText
    parts.push({ html: html.slice(0, cutHtml).trimEnd(), text: text.slice(0, cutText).trimEnd() })
    html = html.slice(cutHtml).trimStart()
    text = text.slice(cutText).trimStart()
  }
  if (text !== '') parts.push({ html, text })
  return parts
}

/** Split plain text without any markup; the only safe cut for one oversized block. */
function splitPlain(text: string): TextPair[] {
  const parts: string[] = []
  let rest = text
  while (rest.length > MAX_TEXT_CHARS) {
    let cut = rest.lastIndexOf('\n', MAX_TEXT_CHARS)
    if (cut <= 0) cut = MAX_TEXT_CHARS
    parts.push(rest.slice(0, cut).trimEnd())
    rest = rest.slice(cut).trimStart()
  }
  if (rest !== '') parts.push(rest)
  return parts.map(part => ({ html: '', text: part }))
}

/**
 * Turn one draft into the transport's request body.
 *
 * @param prepared - draft plus resolved resources.
 * @returns `{html, text}` or `{html, text, mediaToken, mediaKind}`.
 */
function serialize(prepared: Prepared<TextDraft>): TextPayload {
  const draft = prepared.draft
  const body = { html: draft.html ?? '', text: draft.text ?? '' }
  if (draft.media === undefined) return body
  // `prepare` resolves every ref of a draft before `serialize` reads it.
  const resolved = prepared.resolved.get(draft.media.ref)!
  return {
    ...body,
    mediaToken: resolved.key,
    mediaKind: draft.media.kind === 'image' ? 'photo' : draft.media.kind,
  }
}

/**
 * Refuse a draft the platform would reject outright, before any request is made.
 *
 * @param draft - one platform message.
 * @returns the violations of that draft.
 */
function check(draft: TextDraft): LimitViolation[] {
  const violations: LimitViolation[] = []
  if ((draft.text ?? '').length > HARD_TEXT_LIMIT) {
    violations.push({
      kind: 'size',
      key: 'limit.text.chars',
      limit: HARD_TEXT_LIMIT,
      actual: draft.text.length,
      message: `a Telegram message holds at most ${HARD_TEXT_LIMIT} characters`,
    })
  }
  return violations
}
