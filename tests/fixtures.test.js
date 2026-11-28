import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'

import { inboundMessage } from '../src/decode.js'

const bot = { mediaUrl: ({ chatId, messageId }) => `satori:telegram/42/media?chat=${chatId}&message=${messageId}` }
const env = { selfId: '42', selfUsername: 'demo_user', bot }
const fixture = JSON.parse(await readFile(new URL('./fixtures/messages.json', import.meta.url), 'utf8'))

/** Flatten an element tree into an array of nodes. */
function flatten(node, out = []) {
  out.push(node)
  for (const child of node.children ?? []) if (child && typeof child === 'object') flatten(child, out)
  return out
}

test('every recorded message decodes into a distinct namespaced id', () => {
  const ids = fixture.messages.map(described => inboundMessage(described, env).id)
  assert.equal(new Set(ids).size, ids.length, 'message ids must be unique across the fixture')
  for (const [index, id] of ids.entries()) {
    const chatId = String(fixture.messages[index].chat.id)
    assert.ok(id.startsWith(`${chatId}:`), `${id} must be namespaced by its chat`)
  }
})

test('every recorded message has content and a chat ref', () => {
  for (const described of fixture.messages) {
    const message = inboundMessage(described, env)
    assert.ok(flatten(message.content).length > 1, `message ${message.id} has no content`)
    assert.equal(message.chat.id, String(described.chat.id))
    assert.equal(message.chat.type, 'group')
    assert.equal(typeof message.time, 'number')
  }
})

test('recorded media points at the internal route of this bot', () => {
  const withMedia = fixture.messages.filter(described => described.media !== null)
  assert.ok(withMedia.length > 0, 'the fixture must keep at least one media message')
  for (const described of withMedia) {
    const message = inboundMessage(described, env)
    const media = flatten(message.content).find(node => ['img', 'video', 'audio', 'file'].includes(node.type))
    assert.ok(media !== undefined, `message ${message.id} lost its media element`)
    assert.equal(media.attrs.src, `satori:telegram/42/media?chat=${described.chat.id}&message=${described.id}`)
  }
})

test('the sender of every recorded message keeps its platform id', () => {
  for (const described of fixture.messages) {
    const message = inboundMessage(described, env)
    assert.equal(message.sender.id, String(described.sender.id))
    assert.equal(message.sender.isBot, described.sender.isBot)
  }
})
