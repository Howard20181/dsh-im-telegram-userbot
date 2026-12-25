import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { recordingLogger } from './route-harness.ts'

// Ledger writes go to a throwaway state directory, never the operator's own.
const STATE = await mkdtemp(join(tmpdir(), 'tg-tools-'))
process.env.DSH_TG_STATE_DIR = STATE

const { registerTelegramActionTools } = await import('../lib/telegram-tools.js')
const { assertAttachmentFits, MAX_ATTACHMENT_BYTES } = await import('../lib/telegram-format.js')

/** One tool a test captured. */
interface CapturedTool {
  name: string
  description: string
  parameters: Record<string, { enum?: string[], required?: boolean }>
  output: { schema: unknown, render: (args: unknown, value: string) => unknown }
  execute: (args: Record<string, unknown>) => Promise<string>
}

/** Call recorder and fake reader a test supplies. */
interface FakeReader {
  calls: Array<[string, unknown]>
  dialogs: Array<Record<string, unknown>>
  messages: Array<Record<string, unknown>>
  adminLog: Array<Record<string, unknown>>
  hasMore: boolean
  sendMessageId: number
}

/** A message that is complete enough for every formatter. */
function message(id: number, fields: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    date: Date.UTC(2026, 0, 2, 3, 4),
    chat: { id: -1001234567890, kind: 'channel', title: 'Group', username: 'grp' },
    sender: { id: 7, name: 'Ann', username: 'ann' },
    text: `hello ${id}`,
    entities: [],
    media: null,
    ...fields,
  }
}

/** Build a fake reader with defaults for every member the tools call. */
function makeReader(options: Partial<FakeReader> = {}): { reader: Record<string, unknown>; state: FakeReader } {
  const state: FakeReader = {
    calls: [],
    dialogs: options.dialogs ?? [],
    messages: options.messages ?? [],
    adminLog: options.adminLog ?? [],
    hasMore: options.hasMore ?? false,
    sendMessageId: options.sendMessageId ?? 77,
  }
  const record = (name: string, value: unknown): void => {
    state.calls.push([name, value])
  }
  const reader = {
    async dialogs(query: unknown) {
      record('dialogs', query)
      return { chats: state.dialogs }
    },
    async messages(query: unknown) {
      record('messages', query)
      return { messages: state.messages, hasMore: state.hasMore }
    },
    async search(query: unknown) {
      record('search', query)
      return { messages: state.messages, hasMore: state.hasMore }
    },
    async message(query: unknown) {
      record('message', query)
      const found = state.messages.find(row => row.id === (query as { messageId: number }).messageId)
      if (found === undefined) throw new Error('not found')
      return { message: found }
    },
    async admins(query: unknown) {
      record('admins', query)
      return { admins: [] }
    },
    async adminLog(query: unknown) {
      record('adminLog', query)
      return { events: state.adminLog, hasMore: false }
    },
    async mentions(query: unknown) {
      record('mentions', query)
      return { messages: state.messages }
    },
    async upload(data: Uint8Array, meta: unknown) {
      record('upload', { data, meta })
      return { token: 'token-1' }
    },
    async send(body: unknown) {
      record('send', body)
      return { chatId: -1001234567890, messageId: state.sendMessageId, messageIds: [state.sendMessageId], date: 1 }
    },
    async edit(body: unknown) {
      record('edit', body)
      return { messageId: (body as { messageId: number }).messageId }
    },
    async delete(body: unknown) {
      record('delete', body)
      return { deleted: ((body as { messageIds: number[] }).messageIds).length }
    },
    async forward(body: unknown) {
      record('forward', body)
      return { messageIds: [88] }
    },
    async pin(body: unknown) {
      record('pin', body)
      return { messageId: (body as { messageId: number }).messageId }
    },
    async markRead(query: unknown) {
      record('markRead', query)
      return { upTo: (query as { maxId: number }).maxId }
    },
    async reactions(query: unknown) {
      record('reactions', query)
      return { counts: [], reactors: [] }
    },
    async reactionReport(query: unknown) {
      record('reactionReport', query)
      return { scanned: 0, withReactions: 0, reactors: [] }
    },
    async rights(chatId: unknown) {
      record('rights', chatId)
      return { role: 'member', rank: '', creator: false, rights: {} }
    },
    async restrict(body: unknown) {
      record('restrict', body)
      return {}
    },
    async purge(body: unknown) {
      record('purge', body)
      return {}
    },
    async report(body: unknown) {
      record('report', body)
      return {}
    },
    async stickerSets() {
      record('stickerSets', undefined)
      return { sets: [{ shortName: 'Cats', title: 'Cats', count: 2 }] }
    },
    async stickers(shortName: string) {
      record('stickers', shortName)
      return { title: 'Cats', stickers: [{ index: 0, mime: 'image/webp', size: 2048, emoji: '😺' }] }
    },
    async gifs() {
      record('gifs', undefined)
      return { gifs: [{ index: 0, mime: 'video/mp4', size: 4096, width: 10, height: 20 }] }
    },
    async sendSticker(body: unknown) {
      record('sendSticker', body)
      return { messageId: 90 }
    },
    async sendGif(body: unknown) {
      record('sendGif', body)
      return { messageId: 91 }
    },
    async stickerFile(body: unknown) {
      record('stickerFile', body)
      return { data: new Uint8Array([1, 2]), mime: 'image/webp', name: 'sticker-Cats-0', emoji: '😺' }
    },
    async gifFile(body: unknown) {
      record('gifFile', body)
      return { data: new Uint8Array([3, 4]), mime: 'video/mp4', name: 'gif-0' }
    },
    async download(query: unknown) {
      record('download', query)
      return { data: new Uint8Array([5, 6, 7]), name: 'x.jpg', mime: 'image/jpeg', size: 3 }
    },
  }
  return { reader, state }
}

/** Register the action tools against a stand-in context and one fake reader. */
function mount(options: { signedIn?: boolean, noRegistry?: boolean, fake?: { reader: Record<string, unknown>; state: FakeReader } } = {}): {
  tools: Map<string, CapturedTool>
  state: FakeReader
  warnings: string[]
  accounts: string[]
} {
  const tools = new Map<string, CapturedTool>()
  const warnings: string[] = []
  const accounts: string[] = []
  const registry = {
    register(tool: CapturedTool) {
      tools.set(tool.name, tool)
      return () => tools.delete(tool.name)
    },
  }
  const built = options.fake ?? makeReader()
  registerTelegramActionTools({
    ctx: {
      get: (name: string) => {
        if (name === 'tools') return options.noRegistry === true ? undefined : registry
        return undefined
      },
      effect: (dispose: () => unknown) => dispose,
    } as never,
    config: () => ({}),
    authorize: async () => (options.signedIn === false ? null : '4242'),
    logger: recordingLogger(warnings),
    withReader: async (account: string, run: (reader: any) => Promise<string>) => {
      accounts.push(account)
      return await run(built.reader)
    },
  })
  return { tools, state: built.state, warnings, accounts }
}

test.after(async () => {
  await rm(STATE, { recursive: true, force: true })
})

test('four account tools register with their action sets', () => {
  const { tools } = mount()
  assert.deepEqual([...tools.keys()].sort(), ['telegram_chat', 'telegram_media', 'telegram_moderate', 'telegram_send'])
  assert.deepEqual(tools.get('telegram_chat')?.parameters.action?.enum, ['chats', 'read', 'message', 'mentions', 'search', 'stats', 'admins', 'admin_log', 'rights', 'reactors', 'reactions', 'style'])
  assert.deepEqual(tools.get('telegram_send')?.parameters.action?.enum, ['send', 'reply', 'edit', 'delete', 'forward', 'pin', 'mark-read'])
  assert.deepEqual(tools.get('telegram_media')?.parameters.action?.enum, ['media', 'stickers', 'gifs', 'sticker-file', 'gif-file', 'send-sticker', 'send-gif'])
  assert.deepEqual(tools.get('telegram_moderate')?.parameters.action?.enum, ['ban', 'unban'])
})

test('a profile without a tool registry says so and registers nothing', () => {
  const { tools, warnings } = mount({ noRegistry: true })
  assert.equal(tools.size, 0)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0] ?? '', /tools/)
})

test('every action refuses before a sign-in', async () => {
  const { tools } = mount({ signedIn: false })
  await assert.rejects(() => tools.get('telegram_chat')!.execute({ action: 'chats' }), /还没有登录/)
  await assert.rejects(() => tools.get('telegram_send')!.execute({ action: 'send', chat: '1', text: 'x', confirm: true }), /还没有登录/)
})

test('an unknown action is refused', async () => {
  const { tools } = mount()
  await assert.rejects(() => tools.get('telegram_chat')!.execute({ action: 'nope' }), /未知的 action/)
  await assert.rejects(() => tools.get('telegram_send')!.execute({}), /action 必填/)
})

test('chats lists id, kind, title, unread counts and a t.me handle', async () => {
  const fake = makeReader({ dialogs: [
    { id: -1001234567890, kind: 'channel', title: 'Group', username: 'grp', unread: 3, unreadMentions: 1 },
    { id: 42, kind: 'user', title: 'Ann', username: '', unread: 0, unreadMentions: 0 },
  ] })
  const { tools } = mount({ fake })
  const answer = await tools.get('telegram_chat')!.execute({ action: 'chats', unread: true })
  assert.match(answer, /-1001234567890 channel Group unread=3 mentions=1 t\.me\/grp/)
  assert.match(answer, /42 user Ann\s+-/)
  assert.deepEqual(fake.state.calls[0], ['dialogs', { limit: 50, unreadOnly: true }])
})

test('read returns formatted messages with author, link and resolved quote', async () => {
  const fake = makeReader({ messages: [
    message(1),
    message(2, { text: 'reply', replyToId: 1 }),
  ] })
  const { tools } = mount({ fake })
  const answer = await tools.get('telegram_chat')!.execute({ action: 'read', chat: '-1001234567890', limit: 2 })
  assert.match(answer, /#1 \[01-02 03:04\] Ann \(@ann\): hello 1 .*https:\/\/t\.me\/grp\/1/)
  assert.match(answer, /#2 .*reply.*reply-to:#1 "hello 1".*https:\/\/t\.me\/grp\/2/)
})

test('read unread takes its count from the dialog unread counter', async () => {
  const fake = makeReader({ dialogs: [{ id: -1001234567890, unread: 2 }], messages: [message(5)] })
  const { tools } = mount({ fake })
  await tools.get('telegram_chat')!.execute({ action: 'read', chat: '-1001234567890', unread: true })
  const messageCall = fake.state.calls.find(([name]) => name === 'messages')?.[1] as { limit: number }
  assert.equal(messageCall.limit, 2)
})

test('read with a topic passes threadId to the reader and labels topic messages', async () => {
  const fake = makeReader({ messages: [message(10, { threadId: 1234, text: 'topic post' })] })
  const { tools } = mount({ fake })
  const answer = await tools.get('telegram_chat')!.execute({ action: 'read', chat: '-1001234567890', topic: 1234, limit: 5 })
  assert.match(answer, /topic post/)
  assert.match(answer, /topic:1234/)
  assert.deepEqual(fake.state.calls.find(([name]) => name === 'messages')?.[1], {
    chatId: -1001234567890,
    limit: 5,
    fromSelf: false,
    threadId: 1234,
  })
})

test('a t.me topic link supplies chat and topic, and topic read refuses unread', async () => {
  const fake = makeReader({ messages: [message(11, { threadId: 1234 })] })
  const { tools } = mount({ fake })
  await tools.get('telegram_chat')!.execute({
    action: 'read',
    topic: 'https://t.me/c/1234567890/1234',
    limit: 1,
  })
  const call = fake.state.calls.find(([name]) => name === 'messages')?.[1] as { chatId: number; threadId: number }
  assert.equal(call.chatId, -1001234567890)
  assert.equal(call.threadId, 1234)
  await tools.get('telegram_chat')!.execute({
    action: 'read',
    chat: 'https://t.me/c/1234567890/1234',
    limit: 1,
  })
  const second = fake.state.calls.filter(([name]) => name === 'messages')[1]?.[1] as { chatId: number; threadId: number }
  assert.equal(second.chatId, -1001234567890)
  assert.equal(second.threadId, 1234)
  await assert.rejects(
    () => tools.get('telegram_chat')!.execute({ action: 'read', chat: '-1001234567890', topic: 1234, unread: true }),
    /话题读取不支持 unread/,
  )
})

test('topic read also applies to chunked output, search and stats', async () => {
  const fake = makeReader({ messages: [message(12, { threadId: 1234 })] })
  const { tools } = mount({ fake })
  await tools.get('telegram_chat')!.execute({
    action: 'read', chat: '-1001234567890', topic: 1234, limit: 1, chunk: 10, out: join(STATE, 'topic-chunk'),
  })
  const chunkCall = fake.state.calls.find(([name]) => name === 'messages')?.[1] as { threadId: number }
  assert.equal(chunkCall.threadId, 1234)
  await tools.get('telegram_chat')!.execute({
    action: 'search', chat: '-1001234567890', topic: 1234, query: 'hello', limit: 1,
  })
  const searchCall = fake.state.calls.find(([name]) => name === 'search')?.[1] as { threadId: number }
  assert.equal(searchCall.threadId, 1234)
  await tools.get('telegram_chat')!.execute({ action: 'stats', chat: '-1001234567890', topic: 1234, limit: 1 })
  const statsCall = fake.state.calls.filter(([name]) => name === 'messages')[1]?.[1] as { threadId: number }
  assert.equal(statsCall.threadId, 1234)
})

test('a message action renders one message and refuses a missing id', async () => {
  const fake = makeReader({ messages: [message(5)] })
  const { tools } = mount({ fake })
  assert.match(await tools.get('telegram_chat')!.execute({ action: 'message', chat: '-1001234567890', id: 5 }), /#5 \[01-02 03:04\] Ann \(@ann\): hello 5/)
  await assert.rejects(() => tools.get('telegram_chat')!.execute({ action: 'message', chat: '-1001234567890' }), /id 需要正整数|id 必填/)
})

test('send previews by default and executes with confirm against the authorized account', async () => {
  const { tools, state, accounts } = mount()
  const preview = await tools.get('telegram_send')!.execute({ action: 'send', chat: '-1001234567890', text: 'hello' })
  assert.match(preview, /dry-run/)
  assert.match(preview, /hello/)
  assert.equal(state.calls.length, 0)
  const answer = await tools.get('telegram_send')!.execute({ action: 'send', chat: '-1001234567890', text: 'hello', confirm: true })
  assert.match(answer, /已发送 messageId=77/)
  assert.deepEqual(accounts, ['4242'])
  const sent = state.calls.find(([name]) => name === 'send')?.[1] as { chatId: number; text: string }
  assert.equal(sent.chatId, -1001234567890)
  assert.equal(sent.text, 'hello')
})

test('sending content that looks like a credential is refused before any call', async () => {
  const { tools, state } = mount()
  await assert.rejects(
    () => tools.get('telegram_send')!.execute({ action: 'send', chat: '1', text: 'TG_API_HASH=secret', confirm: true }),
    /拒绝发送/,
  )
  assert.equal(state.calls.length, 0)
})

test('reply without an id is refused', async () => {
  const { tools, state } = mount()
  await assert.rejects(() => tools.get('telegram_send')!.execute({ action: 'reply', chat: '1', text: 'x', confirm: true }), /id 需要正整数|id 必填/)
  assert.equal(state.calls.length, 0)
})

test('edit, forward, pin and mark-read execute only on confirm', async () => {
  const { tools, state } = mount()
  assert.match(await tools.get('telegram_send')!.execute({ action: 'edit', chat: '1', id: 3, text: 'new' }), /dry-run/)
  await tools.get('telegram_send')!.execute({ action: 'edit', chat: '1', id: 3, text: 'new', confirm: true })
  await tools.get('telegram_send')!.execute({ action: 'forward', chat: '2', from: '1', id: 3 })
  await tools.get('telegram_send')!.execute({ action: 'forward', chat: '2', from: '1', id: 3, confirm: true })
  await tools.get('telegram_send')!.execute({ action: 'pin', chat: '1', id: 3, unpin: true, silent: true, confirm: true })
  await tools.get('telegram_send')!.execute({ action: 'mark-read', chat: '1', id: 3, confirm: true })
  const names = state.calls.map(([name]) => name)
  assert.deepEqual(names, ['edit', 'forward', 'pin', 'markRead'])
  assert.deepEqual(state.calls.find(([name]) => name === 'forward')?.[1], { fromChatId: 1, toChatId: 2, messageIds: [3] })
  assert.equal((state.calls.find(([name]) => name === 'pin')?.[1] as { unpin: boolean }).unpin, true)
  assert.deepEqual(state.calls.find(([name]) => name === 'markRead')?.[1], { chatId: 1, maxId: 3 })
})

test('delete takes id and ids, and confirm removes the ledger entries', async () => {
  const { tools, state } = mount()
  const preview = await tools.get('telegram_send')!.execute({ action: 'delete', chat: '1', ids: [4, 5] })
  assert.match(preview, /#4, #5/)
  const answer = await tools.get('telegram_send')!.execute({ action: 'delete', chat: '1', id: 4, ids: [5], confirm: true })
  assert.match(answer, /已删除 2 条/)
  assert.deepEqual(state.calls.find(([name]) => name === 'delete')?.[1], { chatId: 1, messageIds: [4, 5] })
})

test('moderation refuses a phone number, previews by default and restricts on confirm', async () => {
  const { tools, state } = mount()
  await assert.rejects(() => tools.get('telegram_moderate')!.execute({ action: 'ban', chat: '1', user: '+8613800000000' }), /不接受手机号码/)
  const preview = await tools.get('telegram_moderate')!.execute({ action: 'ban', chat: '1', user: 'ann', mode: 'kick', until: 60 })
  assert.match(preview, /dry-run/)
  assert.match(preview, /kick/)
  assert.equal(state.calls.length, 0)
  const answer = await tools.get('telegram_moderate')!.execute({
    action: 'ban', chat: '1', user: 'ann', mode: 'kick', until: 60, purge: true, report: true, confirm: true,
  })
  assert.match(answer, /已执行 kick/)
  assert.deepEqual(state.calls.map(([name]) => name), ['restrict', 'purge', 'report'])
  assert.deepEqual(state.calls[0]?.[1], { chatId: 1, userId: '@ann', mode: 'kick', until: 60 })
})

test('unban always releases and rejects an unknown mode', async () => {
  const { tools, state } = mount()
  await tools.get('telegram_moderate')!.execute({ action: 'unban', chat: '1', user: '4242', confirm: true })
  assert.deepEqual(state.calls.find(([name]) => name === 'restrict')?.[1], { chatId: 1, userId: '4242', mode: 'release' })
  await assert.rejects(
    () => tools.get('telegram_moderate')!.execute({ action: 'ban', chat: '1', user: 'ann', mode: 'bogus' }),
    /mode 只能是/,
  )
})

test('media lists sticker packs and saved GIFs as rows', async () => {
  const { tools } = mount()
  assert.match(await tools.get('telegram_media')!.execute({ action: 'stickers' }), /Cats\t2\tCats/)
  assert.match(await tools.get('telegram_media')!.execute({ action: 'gifs' }), /0\t4KB\t10x20\tvideo\/mp4/)
  assert.match(await tools.get('telegram_media')!.execute({ action: 'stickers', set: 'Cats' }), /0\t😺\t2KB\timage\/webp/)
})

test('send-sticker and send-gif preview without confirm and execute with it', async () => {
  const { tools, state } = mount()
  assert.match(await tools.get('telegram_media')!.execute({ action: 'send-sticker', chat: '1', set: 'Cats' }), /dry-run/)
  const sticker = await tools.get('telegram_media')!.execute({ action: 'send-sticker', chat: '1', set: 'Cats', index: 1, confirm: true })
  assert.match(sticker, /已发送贴纸 messageId=90/)
  const gif = await tools.get('telegram_media')!.execute({ action: 'send-gif', chat: '1', confirm: true })
  assert.match(gif, /已发送动图 messageId=91/)
  assert.deepEqual(state.calls.find(([name]) => name === 'sendGif')?.[1], { chatId: 1, index: 0 })
})

test('the reply ledger is written for a sent text and read back into a later read', async () => {
  const { tools } = mount()
  await tools.get('telegram_send')!.execute({ action: 'send', chat: '-1001234567890', text: 'from the agent', confirm: true })
  const raw = JSON.parse(await readFile(join(STATE, 'agent-replies.json'), 'utf8')) as { replies: Record<string, unknown> }
  assert.ok(raw.replies['-1001234567890:77'] !== undefined)
  const reading = mount({ fake: makeReader({ messages: [message(77, { text: 'from the agent' })] }) })
  const answer = await reading.tools.get('telegram_chat')!.execute({ action: 'read', chat: '-1001234567890' })
  assert.match(answer, /agent-reply/)
})

test('an attachment over the download limit is refused, one at the limit is allowed', () => {
  assert.doesNotThrow(() => assertAttachmentFits('附件', MAX_ATTACHMENT_BYTES))
  assert.doesNotThrow(() => assertAttachmentFits('附件', undefined))
  assert.throws(
    () => assertAttachmentFits('附件', MAX_ATTACHMENT_BYTES + 1),
    /附件过大（10 MB，上限 10 MB），已跳过下载/,
  )
})

test('read with media skips oversized attachments and downloads the rest', async () => {
  const fake = makeReader({ messages: [
    message(1, { media: { kind: 'photo', size: 1024 } }),
    message(2, { media: { kind: 'video', size: MAX_ATTACHMENT_BYTES + 1 } }),
  ] })
  const { tools } = mount({ fake })
  const answer = await tools.get('telegram_chat')!.execute({
    action: 'read', chat: '-1001234567890', out: join(STATE, 'chunk'), limit: 2, chunk: 10, media: true,
  })
  assert.match(answer, /total=2/)
  const downloads = fake.state.calls.filter(([name]) => name === 'download')
  assert.deepEqual(downloads.map(([, query]) => (query as { messageId: number }).messageId), [1])
})

test('admin_log forwards filters and renders an event line with its actor and message link', async () => {
  const fake = makeReader({ adminLog: [{
    id: '900',
    date: Date.UTC(2026, 11, 25, 9, 30),
    type: 'msg_deleted',
    actor: { id: 1, name: 'Admin', username: 'admin' },
    summary: '删除消息 #42（Ann：secret）',
    target: { id: 2, name: 'Ann', username: 'ann' },
    messageId: 42,
    text: 'secret',
  }] })
  const { tools, state } = mount({ fake })
  const text = await tools.get('telegram_chat')!.execute({
    action: 'admin_log', chat: '-1001234567890', limit: 5, before: 900, after: 800, query: 'kick', user: '42',
  })
  assert.match(text, /#900 \[12-25 09:30\] Admin \(@admin\): 删除消息 #42（Ann：secret） https:\/\/t\.me\/c\/1234567890\/42/)
  assert.deepEqual(state.calls.find(([name]) => name === 'adminLog')?.[1], {
    chatId: -1001234567890,
    limit: 5,
    beforeId: '900',
    afterId: '800',
    text: 'kick',
    fromUser: '42',
  })
  const json = JSON.parse(await tools.get('telegram_chat')!.execute({
    action: 'admin_log', chat: '-1001234567890', json: true,
  })) as { events: Array<Record<string, unknown>>; hasMore: boolean }
  assert.equal(json.hasMore, false)
  assert.equal(json.events[0]?.type, 'msg_deleted')
  assert.equal(json.events[0]?.text, 'secret')
})

test('admin_log rejects a malformed event cursor before calling the reader', async () => {
  const { tools, state } = mount()
  await assert.rejects(
    () => tools.get('telegram_chat')!.execute({ action: 'admin_log', chat: '-1001234567890', before: 'abc' }),
    /before 需要管理员日志事件 id/,
  )
  assert.equal(state.calls.some(([name]) => name === 'adminLog'), false)
})
