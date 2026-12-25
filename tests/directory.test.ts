import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  fakeClient,
  installFakeAuthorizedClient,
  rawChannel,
  rawChannelForbidden,
  rawChat,
  rawChatForbidden,
  rawUser,
} from './directory-harness.ts'
import { authorizedCalls, useClient } from './fake-authorized-client.ts'
import { recordingLogger } from './route-harness.ts'

// The client factory has to be in place before the directory module resolves its import of it.
installFakeAuthorizedClient()
const { searchDirectory } = await import('../lib/directory.js')

/** The account every search runs as. */
const ACCOUNT = '4242'

/**
 * Search as the given account, with the client a test installed.
 *
 * @param data - what the fake client answers with.
 * @param query - what the operator typed.
 * @param limit - largest answer to ask for; omitted uses the module's default.
 * @returns the entries and the record of what the client was asked.
 */
async function search(data: Parameters<typeof fakeClient>[0], query = '', limit?: number) {
  const { client, calls } = fakeClient(data)
  useClient(client)
  const entries = await searchDirectory(undefined, {}, ACCOUNT, query, recordingLogger(), limit)
  return { entries, calls }
}

test('a sender is answered by its own id, without the chat mark', async () => {
  const { entries } = await search({ contacts: [rawUser(123, { firstName: 'Alice', lastName: 'Ng', username: 'alice' })] })
  assert.deepEqual(entries, [
    { kind: 'user', id: '123', title: 'Alice Ng', username: 'alice', group: false },
  ])
})

test('a sender with a username but no name keeps the id, and the username travels without the at', async () => {
  const { entries } = await search({ contacts: [rawUser(321, { username: 'bob' })] })
  assert.equal(entries.length, 1)
  assert.equal(entries[0]?.username, 'bob')
  assert.equal(entries[0]?.title.includes('@'), false)
})

test('a deleted account is not something a rule can name, so it is left out', async () => {
  const { entries } = await search({
    contacts: [rawUser(1, { firstName: 'Gone', deleted: true }), rawUser(2, { firstName: 'Here' })],
  })
  assert.deepEqual(entries.map(entry => entry.id), ['2'])
})

test('a basic group is answered as the chat id it stores, negated', async () => {
  const { entries } = await search({ dialogs: [rawChat(456, 'Team')] })
  assert.deepEqual(entries, [{ kind: 'chat', id: '-456', title: 'Team', username: '', group: true }])
})

test('a channel is answered as its marked id, which is not simply the negated channel id', async () => {
  const { entries } = await search({ dialogs: [rawChannel(1234567890, 'News', { username: 'news' })] })
  assert.deepEqual(entries, [
    { kind: 'chat', id: '-1001234567890', title: 'News', username: 'news', group: true },
  ])
})

test('a supergroup carries a channel id and the same mark', async () => {
  const { entries } = await search({ dialogs: [rawChannel(777, 'Hive', { megagroup: true })] })
  assert.equal(entries[0]?.id, '-1000000000777')
  assert.equal(entries[0]?.group, true)
})

test('an empty query answers the address book and the recent chats, alternating people and chats', async () => {
  const { entries, calls } = await search({
    contacts: [rawUser(1, { firstName: 'Ann' }), rawUser(2, { firstName: 'Bob' })],
    dialogs: [rawChat(300, 'Team'), rawChannel(400, 'News')],
  })
  assert.deepEqual(entries.map(entry => entry.id), ['1', '-300', '2', '-1000000000400'])
  assert.equal(calls.contacts, 1)
  assert.deepEqual(calls.dialogLimits, [25])
  assert.deepEqual(calls.searches, [])
})

test('an empty query drops repeated peers and stops at the limit', async () => {
  const { entries } = await search(
    {
      contacts: [rawUser(1, { firstName: 'Ann' }), rawUser(1, { firstName: 'Ann again' }), rawUser(2, { firstName: 'Bob' })],
      dialogs: [rawChat(300, 'Team'), rawChat(300, 'Team again')],
    },
    '',
    2,
  )
  assert.deepEqual(entries.map(entry => entry.id), ['1', '-300'])
})

test('a query of only spaces is answered like an empty one', async () => {
  const { entries, calls } = await search({ contacts: [rawUser(1, { firstName: 'Ann' })] }, '   ')
  assert.deepEqual(entries.map(entry => entry.id), ['1'])
  assert.deepEqual(calls.searches, [])
})

test('a typed query asks Telegram to search and leaves the address book alone', async () => {
  const { entries, calls } = await search(
    {
      contacts: [rawUser(9, { firstName: 'Unrelated' })],
      dialogs: [rawChat(900, 'Unrelated')],
      searchAnswer: {
        users: [rawUser(1, { firstName: 'Ann', username: 'ann' })],
        chats: [rawChannel(1234567890, 'News')],
      },
    },
    '  ann  ',
    10,
  )
  assert.deepEqual(entries.map(entry => entry.id), ['1', '-1001234567890'])
  assert.equal(calls.contacts, 0)
  assert.deepEqual(calls.dialogLimits, [])
  assert.deepEqual(calls.searches, [{ _: 'contacts.search', q: 'ann', limit: 10 }])
})

test('a search answer drops repeated peers and stops at the limit', async () => {
  const { entries } = await search(
    {
      searchAnswer: {
        users: [rawUser(1, { firstName: 'Ann' }), rawUser(1, { firstName: 'Ann' }), rawUser(2, { firstName: 'Bob' })],
        chats: [rawChat(300, 'Team')],
      },
    },
    'a',
    2,
  )
  assert.deepEqual(entries.map(entry => entry.id), ['1', '2'])
})

// A rule may only name a chat the account can post to: `userEntry` already drops deleted accounts,
// while `chatEntry` keeps `chatForbidden` and `channelForbidden` peers. This test states the missing
// half and fails until `directory` filters chats whose `isBanned` is true.
test('a chat the account was banned from is not offered as a rule value', async () => {
  const { entries } = await search(
    {
      searchAnswer: {
        users: [rawUser(1, { firstName: 'Ann' })],
        chats: [rawChatForbidden(300, 'Banned'), rawChannelForbidden(1234567890, 'Gone')],
      },
    },
    'ann',
  )
  assert.deepEqual(entries.map(entry => entry.id), ['1'])
})

// A sender white list is exactly for the people an account talks to without having added them, so a
// recent conversation with a person is offered beside the address book instead of being dropped.
test('a dialog whose peer is a person is offered as a sender', async () => {
  const { entries } = await search({
    contacts: [rawUser(1, { firstName: 'Ann' })],
    userDialogs: [rawUser(2, { firstName: 'Bob' })],
  })
  assert.deepEqual(entries.map(entry => entry.id), ['1', '2'])
})

test('an address book that cannot be read still answers the recent chats', async () => {
  const { entries } = await search({ contactsError: 'FLOOD_WAIT', dialogs: [rawChat(300, 'Team')] })
  assert.deepEqual(entries.map(entry => entry.id), ['-300'])
})

test('recent chats that cannot be read still answer the address book', async () => {
  const { entries } = await search({
    contacts: [rawUser(1, { firstName: 'Ann' })],
    dialogsError: 'FLOOD_WAIT',
  })
  assert.deepEqual(entries.map(entry => entry.id), ['1'])
})

test('a refused search travels out instead of being answered as an empty list', async () => {
  useClient(fakeClient({ searchError: 'SEARCH_QUERY_EMPTY' }).client)
  await assert.rejects(
    searchDirectory(undefined, {}, ACCOUNT, 'ann', recordingLogger()),
    /SEARCH_QUERY_EMPTY/,
  )
})

test('the search runs as the named account, with the row configuration', async () => {
  const before = authorizedCalls.length
  useClient(fakeClient({ contacts: [rawUser(1, { firstName: 'Ann' })] }).client)
  await searchDirectory(undefined, { apiId: 123456 }, ACCOUNT, '', recordingLogger())
  assert.equal(authorizedCalls.length, before + 1)
  assert.equal(authorizedCalls[before]?.account, ACCOUNT)
  assert.deepEqual(authorizedCalls[before]?.config, { apiId: 123456 })
})
