import assert from 'node:assert/strict'
import { test } from 'node:test'

const { TelegramReader } = await import('../scripts/mtcute-client.mjs')

/** A minimal mtcute-like user. */
function user(id: number, name: string, username: string): Record<string, unknown> {
  return { id, displayName: name, username, type: 'user' }
}

/** A minimal mtcute-like admin log event. */
function logEvent(
  id: number,
  date: number,
  actor: Record<string, unknown>,
  action: Record<string, unknown> | null,
  rawAction: Record<string, unknown> = { _: 'channelAdminLogEventActionUnknown' },
): Record<string, unknown> {
  return {
    id: String(id),
    date: new Date(date),
    actor,
    action,
    raw: { _: 'channelAdminLogEvent', id: String(id), date, action: rawAction },
  }
}

/** An object shaped like an mtcute RpcError for a flood wait. */
function floodWait(seconds: number): Error & { code: number, seconds: number } {
  return Object.assign(new Error(`Telegram API error 420: FLOOD_WAIT_${seconds}`), { code: 420, seconds })
}

test('adminLog pages through the log, retries only the flooded page, and summarizes actions', async () => {
  const admin = user(1, 'Admin', 'admin')
  const bob = user(2, 'Bob', 'bob')
  const carol = user(3, 'Carol', 'carol')
  const dave = user(4, 'Dave', 'dave')
  const ann = user(5, 'Ann', 'ann')
  const t0 = Date.UTC(2026, 11, 25, 9, 0)
  const first: Array<Record<string, unknown>> = [
    logEvent(200, t0, admin, { type: 'title_changed', old: 'Old title', new: 'New title' }, { _: 'channelAdminLogEventActionChangeTitle' }),
    logEvent(199, t0 - 1000, admin, {
      type: 'user_perms_changed',
      old: { user: bob, status: 'member', restrictions: null },
      new: { user: bob, status: 'banned', isMember: false, restrictions: { _: 'chatBannedRights', viewMessages: true } },
    }, { _: 'channelAdminLogEventActionParticipantToggleBan' }),
    logEvent(198, t0 - 2000, admin, {
      type: 'user_admin_perms_changed',
      old: { user: carol, status: 'member', permissions: null },
      new: { user: carol, status: 'admin', permissions: { _: 'chatAdminRights', deleteMessages: true, banUsers: true } },
    }, { _: 'channelAdminLogEventActionParticipantToggleAdmin' }),
    logEvent(197, t0 - 3000, admin, {
      type: 'participant_rank_edited', user: dave, prevRank: '', newRank: 'Helper',
    }, { _: 'channelAdminLogEventActionParticipantEditRank' }),
  ]
  for (let id = 196; id >= 101; id -= 1) {
    first.push(logEvent(id, t0 - (200 - id) * 1000, admin, { type: 'user_joined' }, { _: 'channelAdminLogEventActionParticipantJoin' }))
  }
  const oldMessage = { id: 43, text: 'old text', sender: ann }
  const newMessage = { id: 43, text: 'new text', sender: ann }
  const second: Array<Record<string, unknown>> = [
    logEvent(100, t0 - 100000, admin, {
      type: 'msg_deleted',
      message: { id: 42, text: 'secret text', sender: ann },
    }, { _: 'channelAdminLogEventActionDeleteMessage' }),
    logEvent(99, t0 - 101000, admin, {
      type: 'msg_edited', old: oldMessage, new: newMessage,
    }, { _: 'channelAdminLogEventActionEditMessage' }),
  ]
  const calls: Array<Record<string, any>> = []
  let secondPageAttempts = 0
  const client = {
    async getChatEventLog(_chatId: number | string, params: Record<string, any>) {
      calls.push(params)
      const maxId = params.maxId === undefined ? undefined : params.maxId.toString()
      if (maxId === undefined) return first
      if (maxId === '101') {
        secondPageAttempts += 1
        if (secondPageAttempts === 1) throw floodWait(3)
        return second
      }
      return []
    },
  }
  const waits: number[] = []
  const reader = new TelegramReader(client as never, { authorized: true } as never, {
    pageIntervalMs: 0,
    wait: async (milliseconds: number) => { waits.push(milliseconds) },
  })
  const result = await reader.adminLog({ chatId: -1001234567890, limit: 102 })
  assert.equal(result.events.length, 102)
  assert.equal(result.hasMore, true)
  assert.equal(result.nextBefore, '99')
  assert.deepEqual(calls.map(params => params.maxId?.toString()), [undefined, '101', '101'])
  assert.deepEqual(waits, [4000])

  assert.equal(result.events[0]?.id, '200')
  assert.match(result.events[0]?.summary ?? '', /修改群标题：Old title → New title/)
  assert.equal(result.events[1]?.summary, '封禁 Bob (@bob)')
  assert.equal(result.events[1]?.target?.name, 'Bob')
  assert.equal(result.events[1]?.details?.newStatus, 'banned')
  assert.equal(result.events[2]?.summary, '任命 Carol (@carol) 为管理员')
  assert.equal(result.events[2]?.details?.oldStatus, 'member')
  assert.equal(result.events[3]?.summary, '修改 Dave (@dave) 的头衔：(无) → Helper')
  assert.equal(result.events[4]?.summary, '加入群组')

  const deleted = result.events[100]
  assert.equal(deleted?.type, 'msg_deleted')
  assert.equal(deleted?.messageId, 42)
  assert.equal(deleted?.text, 'secret text')
  assert.equal(deleted?.target?.name, 'Ann')
  assert.equal(deleted?.summary, '删除消息 #42（Ann (@ann)：secret text）')
  const edited = result.events[101]
  assert.equal(edited?.type, 'msg_edited')
  assert.equal(edited?.oldText, 'old text')
  assert.equal(edited?.newText, 'new text')
  assert.equal(edited?.summary, '编辑消息 #43：old text → new text')
})

test('adminLog forwards keyword, actor, and event id bounds to the platform request', async () => {
  const calls: Array<Record<string, any>> = []
  const client = {
    async getChatEventLog(_chatId: number | string, params: Record<string, any>) {
      calls.push(params)
      return [logEvent(50, Date.UTC(2026, 11, 25, 8, 0), user(1, 'Admin', 'admin'), { type: 'user_joined' }, { _: 'channelAdminLogEventActionParticipantJoin' })]
    },
  }
  const reader = new TelegramReader(client as never, { authorized: true } as never, { pageIntervalMs: 0 })
  const result = await reader.adminLog({
    chatId: -1001234567890,
    limit: 10,
    text: 'kick',
    fromUser: '42',
    afterId: '7',
    beforeId: '90',
  })
  assert.equal(result.events.length, 1)
  assert.equal(result.hasMore, false)
  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.limit, 10)
  assert.equal(calls[0]?.query, 'kick')
  assert.deepEqual(calls[0]?.users, [42])
  assert.equal(calls[0]?.minId?.toString(), '7')
  assert.equal(calls[0]?.maxId?.toString(), '90')
})
