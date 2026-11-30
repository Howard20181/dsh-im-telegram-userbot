import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

test('the package declares a client half the browser can load', () => {
  assert.deepEqual(manifest.dsh.client.platform, 'web')
  assert.equal(manifest.exports['./client'], './lib/client.js')
  assert.ok(manifest.files.includes('lib'), 'the published files must carry lib/')
})

test('the bundle registers through the client module loader with the package id', () => {
  assert.match(source, /window\.__ModuleLoader__\.load\(/)
  assert.match(source, /id: 'dsh-im-telegram-userbot'/)
  assert.match(source, /exports\.apply = apply/)
  assert.match(source, /exports\.inject = inject/)
})

test('the form occupies the row configuration slot of this bundle row', () => {
  assert.match(source, /name: 'plugins\.row\.config'/)
  assert.match(source, /const ROW_KEY = 'dsh-im-telegram-userbot#im-telegram'/)
  assert.match(source, /key: ROW_KEY/)
})

test('the form writes the same credential references the host reads', () => {
  assert.match(source, /const REF_ID = 'TG_API_ID'/)
  assert.match(source, /const REF_HASH = 'TG_API_HASH'/)
  assert.match(source, /remote\.credentials\.set/)
  assert.match(source, /remote\.credentials\.describe/)
})

test('the form validates both halves before writing either', () => {
  assert.match(source, /\^\\d\{5,10\}\$/)
  assert.match(source, /\^\[0-9a-fA-F\]\{32\}\$/)
})
