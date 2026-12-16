/**
 * Fixtures for the contact tests.
 *
 * `contacts` opens its own MTProto client through `withAuthorizedClient`, which reads a stored grant
 * and connects, so the tests point that one import at `fake-authorized-client` and install the
 * client they want. The raw peer constructors come from the directory harness, because both modules
 * describe the same Telegram objects.
 *
 * @module dsh-im-telegram-userbot/tests/contacts-harness
 */

import { registerHooks } from 'node:module'

/** File the contact module under test is built to. */
const CONTACTS_URL = new URL('../lib/contacts.js', import.meta.url).href

/** Module the substitute lives in. */
const FAKE_URL = new URL('./fake-authorized-client.ts', import.meta.url).href

/**
 * Point `lib/contacts.js`'s client factory at the fake.
 *
 * The hook only rewrites that one import, so a test can still import the real
 * `lib/authorized-client.js` for its own assertions. It must run before the contact module is
 * imported, which is why a test imports `lib/contacts.js` dynamically.
 */
export function installFakeAuthorizedClient(): void {
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const resolved = nextResolve(specifier, context)
      if (context.parentURL === CONTACTS_URL && resolved.url.endsWith('/lib/authorized-client.js')) {
        return { ...resolved, url: FAKE_URL, shortCircuit: true }
      }
      return resolved
    },
  })
}
