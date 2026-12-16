import assert from 'node:assert/strict'
import { test } from 'node:test'

import { User } from '@mtcute/core'

import { installFakeAuthorizedClient } from './contacts-harness.ts'
import { rawUser } from './directory-harness.ts'
import { authorizedCalls, useClient, type AddContactRequest } from './fake-authorized-client.ts'
import { recordingLogger } from './route-harness.ts'

// The client factory has to be in place before the contact module resolves its import of it.
installFakeAuthorizedClient()
const { listBlocked, listContacts, removeContacts, saveContact, setBlocked } = await import('../lib/contacts.js')

/** The account every write runs as. */
const ACCOUNT = '4242'

/** The row configuration every call passes through. */
const CONFIG = {}

/** A logger that records what it was told. */
const logger = recordingLogger()

/** What one stand-in client recorded. */
interface Recorded {
  added: AddContactRequest[]
  removed: unknown[][]
  blocked: unknown[]
  unblocked: unknown[]
  calls: { _: string }[]
}

/**
 * Install a client that answers with the people a test supplies.
 *
 * @param people - the address book.
 * @param blocked - ids the block list reports.
 * @returns the record of what the module asked it, filled as the test runs.
 */
function install(people: { id: number, firstName?: string, username?: string }[], blocked: number[] = []): Recorded {
  const recorded: Recorded = { added: [], removed: [], blocked: [], unblocked: [], calls: [] }
  useClient({
    async getContacts() {
      return people.map(person => new User(rawUser(person.id, {
        firstName: person.firstName,
        username: person.username,
      })))
    },
    async addContact(request) {
      recorded.added.push(request)
      return new User(rawUser(1, { firstName: request.firstName }))
    },
    async deleteContacts(userIds) {
      recorded.removed.push(userIds)
      return [new User(rawUser(7, { firstName: 'Gone' }))]
    },
    async blockUser(id) {
      recorded.blocked.push(id)
    },
    async unblockUser(id) {
      recorded.unblocked.push(id)
    },
    async getUser() {
      return new User(rawUser(9, { firstName: 'Target' }))
    },
    async call(request) {
      recorded.calls.push(request)
      return { users: blocked.map(id => rawUser(id, { firstName: `Blocked${id}` })) }
    },
  })
  return recorded
}

test('the address book is answered by display name with the block mark', async () => {
  install([
    { id: 2, firstName: 'Zoe' },
    { id: 1, firstName: 'Ann', username: 'ann' },
  ], [2])
  const contacts = await listContacts(undefined, CONFIG, ACCOUNT, logger)
  assert.deepEqual(contacts.map(contact => contact.title), ['Ann', 'Zoe'])
  assert.deepEqual(contacts.map(contact => contact.id), ['1', '2'])
  assert.deepEqual(contacts.map(contact => contact.blocked), [false, true])
  assert.equal(contacts[0]?.username, 'ann')
})

test('an unreadable block list still answers the address book, every row unmarked', async () => {
  useClient({
    async getContacts() {
      return [new User(rawUser(1, { firstName: 'Ann' }))]
    },
    async call() {
      throw new Error('FLOOD_WAIT')
    },
  })
  const contacts = await listContacts(undefined, CONFIG, ACCOUNT, logger)
  assert.deepEqual(contacts.map(contact => contact.blocked), [false])
})

test('the block list is read from the block list itself, not from the address book', async () => {
  // The people this account blocked were never added as contacts, which is the usual case: a list
  // that filtered the address book would answer nothing while the client shows dozens blocked.
  install([], [11, 22])
  const blocked = await listBlocked(undefined, CONFIG, ACCOUNT, logger)
  assert.deepEqual(blocked.map(person => person.id).sort(), ['11', '22'])
  assert.deepEqual(blocked.map(person => person.title).sort(), ['Blocked11', 'Blocked22'])
})

test('the block list pages until Telegram has no more to give', async () => {
  const pageSize = 100
  const pages: unknown[][] = [
    Array.from({ length: pageSize }, (_, index) => rawUser(index + 1, { firstName: `A${index + 1}` })),
    Array.from({ length: 5 }, (_, index) => rawUser(pageSize + index + 1, { firstName: `B${index + 1}` })),
  ]
  let call = 0
  useClient({
    async getContacts() { return [] },
    async call() {
      const users = pages[call] ?? []
      call += 1
      return { users }
    },
  })
  const blocked = await listBlocked(undefined, CONFIG, ACCOUNT, logger)
  assert.equal(blocked.length, 105)
  assert.equal(call, 2)
})

test('writing a contact never shares this account\'s phone number', async () => {
  const recorded = install([])
  await saveContact(undefined, CONFIG, ACCOUNT, { user: 'ann' }, { firstName: 'Ann' }, logger)
  assert.equal(recorded.added.length, 1)
  // Explicitly false, not merely omitted: the wire flag follows this field, so a missing value
  // would leave the decision to a library default that a later version could change.
  assert.equal(recorded.added[0]?.sharePhone, false)
  assert.equal(recorded.added[0]?.firstName, 'Ann')
  assert.equal(recorded.added[0]?.userId, 'ann')
})

test('a last name travels when one is given, and is absent otherwise', async () => {
  const recorded = install([])
  await saveContact(undefined, CONFIG, ACCOUNT, { user: '1' }, { firstName: 'Ann', lastName: 'Lee' }, logger)
  await saveContact(undefined, CONFIG, ACCOUNT, { user: '2' }, { firstName: 'Bob' }, logger)
  assert.equal(recorded.added[0]?.lastName, 'Lee')
  assert.equal(recorded.added[1] === undefined ? 'missing' : Object.hasOwn(recorded.added[1], 'lastName'), false)
})

test('an empty first name is refused before any write', async () => {
  const recorded = install([])
  await assert.rejects(() => saveContact(undefined, CONFIG, ACCOUNT, { user: '1' }, { firstName: '   ' }, logger),
    /firstName/)
  assert.equal(recorded.added.length, 0)
})

test('an empty person is refused before any write', async () => {
  const recorded = install([])
  await assert.rejects(() => saveContact(undefined, CONFIG, ACCOUNT, { user: '  ' }, { firstName: 'Ann' }, logger),
    /user/)
  assert.equal(recorded.added.length, 0)
})

test('removal sends every named person in one call', async () => {
  const recorded = install([])
  const removed = await removeContacts(undefined, CONFIG, ACCOUNT, [{ user: '1' }, { user: 'ann' }], logger)
  assert.deepEqual(recorded.removed, [['1', 'ann']])
  assert.deepEqual(removed.map(person => person.id), ['7'])
})

test('a removal with nobody named is refused before any write', async () => {
  const recorded = install([])
  await assert.rejects(() => removeContacts(undefined, CONFIG, ACCOUNT, [], logger), /至少需要一个/)
  assert.equal(recorded.removed.length, 0)
})

test('blocking and unblocking reach the matching call', async () => {
  const recorded = install([])
  await setBlocked(undefined, CONFIG, ACCOUNT, { user: 'ann' }, true, logger)
  await setBlocked(undefined, CONFIG, ACCOUNT, { user: 'bob' }, false, logger)
  assert.deepEqual(recorded.blocked, ['ann'])
  assert.deepEqual(recorded.unblocked, ['bob'])
})

test('every write runs as the account the row authorized', async () => {
  install([])
  authorizedCalls.length = 0
  await saveContact(undefined, CONFIG, ACCOUNT, { user: 'ann' }, { firstName: 'Ann' }, logger)
  assert.equal(authorizedCalls.at(-1)?.account, ACCOUNT)
})
