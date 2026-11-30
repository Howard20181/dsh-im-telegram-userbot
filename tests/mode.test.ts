import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createTextMode } from '../src/mode.ts'

const mode = createTextMode()
const pair = (html, text) => ({ html, text })

test('one paragraph becomes one draft', () => {
  const drafts = mode.assemble([pair('<b>hi</b>\n\n', 'hi\n\n')], {}, {})
  assert.equal(drafts.length, 1)
  assert.equal(drafts[0].html, '<b>hi</b>\n\n')
  assert.equal(drafts[0].text, 'hi\n\n')
})

test('a media node becomes its own draft', () => {
  const ref = { kind: 'image', src: 'satori:telegram/42/media?chat=1&message=2' }
  const drafts = mode.assemble([pair('before\n\n', 'before\n\n'), { type: 'media', kind: 'image', ref }], {}, {})
  assert.equal(drafts.length, 2)
  assert.equal(drafts[0].text, 'before\n\n')
  assert.equal(drafts[1].media.ref, ref)
})

test('text over the message limit is split into several drafts', () => {
  const paragraph = pair(`${'x'.repeat(1000)}\n\n`, `${'x'.repeat(1000)}\n\n`)
  const drafts = mode.assemble([paragraph, paragraph, paragraph, paragraph, paragraph], {}, {})
  assert.ok(drafts.length >= 2, `expected a split, got ${drafts.length}`)
  for (const draft of drafts) assert.ok(draft.text.length <= 4096, `draft of ${draft.text.length} chars`)
})

test('one oversized node is downgraded to plain text instead of breaking its tags', () => {
  const body = 'line\n'.repeat(2000)
  const drafts = mode.assemble([pair(`<pre>${body}</pre>`, body)], {}, {})
  assert.ok(drafts.length >= 2)
  for (const draft of drafts) {
    assert.equal(draft.html, '')
    assert.ok(draft.text.length <= 3800)
  }
})

test('serialize resolves a media token through the prepared resources', () => {
  const ref = { kind: 'image', src: 'file:///tmp/a.png' }
  const prepared = {
    draft: { media: { type: 'media', kind: 'image', ref }, html: 'cap', text: 'cap' },
    resolved: new Map([[ref, { key: 'upload-token' }]]),
  }
  assert.deepEqual(mode.serialize(prepared, {}), {
    html: 'cap',
    text: 'cap',
    mediaToken: 'upload-token',
    mediaKind: 'photo',
  })
})

test('serialize keeps a text draft free of media fields', () => {
  const prepared = { draft: { html: '<b>x</b>', text: 'x' }, resolved: new Map() }
  assert.deepEqual(mode.serialize(prepared, {}), { html: '<b>x</b>', text: 'x' })
})

test('check refuses a draft the platform would reject', () => {
  assert.deepEqual(mode.check({ text: 'x'.repeat(4097) }).length, 1)
  assert.deepEqual(mode.check({ text: 'x'.repeat(100) }), [])
})
