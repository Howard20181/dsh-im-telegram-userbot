import assert from 'node:assert/strict'
import { test } from 'node:test'

const { TelegramReader } = await import('../scripts/mtcute-client.mjs')
const { MAX_ATTACHMENT_BYTES, PROBE_DOWNLOAD_LIMIT_BYTES } = await import('../lib/telegram-format.js')

/** A reader over a fake client that records every byte download it was asked for. */
function readerWith(media: Record<string, unknown>, data: Uint8Array): { reader: any, downloads: () => number, lastParams: () => unknown } {
  let downloads = 0
  let params: unknown
  const client = {
    async getMessages() {
      return [{ media }]
    },
    async downloadAsBuffer(_location: unknown, options?: unknown) {
      downloads += 1
      params = options
      return data
    },
  }
  return {
    reader: new TelegramReader(client as never, { authorized: true } as never),
    downloads: () => downloads,
    lastParams: () => params,
  }
}

test('a message attachment whose advertised size is over the limit is refused before any bytes are fetched', async () => {
  const fake = readerWith({ type: 'document', fileSize: MAX_ATTACHMENT_BYTES + 1, mimeType: 'video/mp4' }, new Uint8Array(1))
  await assert.rejects(
    () => fake.reader.download({ chatId: -1001234567890, messageId: 42 }),
    /消息 42 的附件过大（10 MB，上限 10 MB），已跳过下载/,
  )
  assert.equal(fake.downloads(), 0)
})

test('an attachment with unknown size is fetched only up to the probe limit, then refused for its length', async () => {
  const fake = readerWith({ type: 'document', mimeType: 'application/zip' }, new Uint8Array(MAX_ATTACHMENT_BYTES + 1))
  await assert.rejects(
    () => fake.reader.download({ chatId: -1001234567890, messageId: 7 }),
    /消息 7 的附件过大/,
  )
  assert.equal(fake.downloads(), 1)
  assert.deepEqual(fake.lastParams(), { limit: PROBE_DOWNLOAD_LIMIT_BYTES })
  assert.equal(PROBE_DOWNLOAD_LIMIT_BYTES % (1024 * 1024), 0)
})

test('a small attachment is downloaded whole with no artificial limit', async () => {
  const fake = readerWith({ type: 'photo', fileSize: 3 }, new Uint8Array([1, 2, 3]))
  const result = await fake.reader.download({ chatId: -1001234567890, messageId: 42 })
  assert.equal(result.size, 3)
  assert.equal(result.mime, 'image/jpeg')
  assert.equal(result.name, 'message-42')
  assert.equal(fake.downloads(), 1)
  assert.equal(fake.lastParams(), undefined)
})

test('a sticker over the limit is refused before its bytes are fetched', async () => {
  let downloads = 0
  const client = {
    async getStickerSet() {
      return { stickers: [{ sticker: { fileSize: MAX_ATTACHMENT_BYTES + 1, mimeType: 'image/webp' } }] }
    },
    async downloadAsBuffer() {
      downloads += 1
      return new Uint8Array(1)
    },
  }
  const reader = new TelegramReader(client as never, { authorized: true } as never)
  await assert.rejects(() => reader.stickerFile({ shortName: 'Cats', index: 0 }), /贴纸过大/)
  assert.equal(downloads, 0)
})
