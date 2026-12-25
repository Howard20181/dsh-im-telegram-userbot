/**
 * The browser half, exercised the way DSH loads it: `lib/client.js` runs in a page-like context,
 * registers through `window.__ModuleLoader__.load`, and its row page is rendered with React and the
 * UI primitives served through the loader's `require`.
 *
 * @module dsh-im-telegram-userbot/tests/client-bundle
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import {
  applyClient,
  button,
  createCredentials,
  image,
  loadClientBundle,
  mountRowPage,
  paragraphs,
  secretField,
  secretFields,
  type FetchAnswer,
  type FetchInit,
} from './client-harness.ts'

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

const LOGIN_PATH = '/telegram-userbot/login'

/** One `fetch` call the section made. */
interface FetchCall {
  input: string
  init: FetchInit | undefined
}

/**
 * Answers the login route with a scripted status, and records what the section asked for.
 * @param answer - builds the answer for one call.
 * @returns the fake and the calls it received.
 */
function fakeFetch(answer: (call: FetchCall) => FetchAnswer): {
  fetch: (input: string, init?: FetchInit) => Promise<FetchAnswer>
  calls: FetchCall[]
} {
  const calls: FetchCall[] = []
  return {
    calls,
    fetch: async (input: string, init?: FetchInit) => {
      const call: FetchCall = { input, init }
      calls.push(call)
      return answer(call)
    },
  }
}

/**
 * A status answer for the login route.
 * @param body - the status the host half would report.
 * @returns the answer the section reads.
 */
function statusAnswer(body: Record<string, unknown>): FetchAnswer {
  return {
    ok: true,
    status: 200,
    json: async () => ({ error: '', hint: '', me: null, savedTo: '', qr: null, ...body }),
  }
}

/** The status the route answers a successful start with. */
const QR_STATUS = { state: 'qr', qr: { url: 'tg://login?token=probe', expires: 0 } }

/** A body the section posted to the login route. */
const posted = (call: FetchCall): unknown => JSON.parse(call.init?.body ?? 'null')

test('the package declares a client half the browser can load', () => {
  assert.deepEqual(manifest.dsh.client.platform, 'web')
  assert.equal(manifest.exports['./client'], './lib/client.js')
  assert.ok(manifest.files.includes('lib'), 'the published files must carry lib/')
})

test('the bundle registers one factory under the package id', () => {
  const bundle = loadClientBundle()
  assert.equal(bundle.id, 'dsh-im-telegram-userbot')
  assert.equal(typeof bundle.meta, 'function')
  const meta = bundle.meta()
  assert.deepEqual(Object.keys(meta.stylesheets), ['settings.css'])
  assert.match(meta.stylesheets['settings.css'].text(), /\.dsh-telegram-settings-modal/)
  assert.equal(typeof bundle.exports.apply, 'function')
  assert.ok(Array.isArray(bundle.exports.inject))
})

test('the client half asks for the slot registry, the credentials remote, and the locale', () => {
  const bundle = loadClientBundle()
  assert.deepEqual([...bundle.exports.inject], ['slots', 'remote', 'remote.credentials', 'locale'])
})

test('apply contributes the row page to plugins.row.config under this package row', () => {
  const bundle = loadClientBundle()
  const applied = applyClient(bundle, {})
  assert.deepEqual(applied.injections, ['plugins.row.config'])
  assert.deepEqual(applied.effects, ['dsh-im-telegram-userbot: row page'])
  assert.equal(applied.registration.name, 'plugins.row.config')
  assert.equal(applied.registration.key, 'dsh-im-telegram-userbot#im-telegram')
  // The section receives this registration's own context, by identity.
  assert.equal(applied.registration.inject().ctx, applied.ctx)
})

test('the row page offers the credential form, the sign-in panel, and the settings entry', async () => {
  const { fetch } = fakeFetch(() => statusAnswer({ state: 'idle' }))
  const { mounted } = mountRowPage({ globals: { fetch } })
  await mounted.settle()

  const rendered = mounted.findAll('div').map(node => node.props.className)
  assert.ok(rendered.includes('dsh-telegram-cred'))
  assert.ok(rendered.includes('dsh-telegram-login'))
  assert.ok(rendered.includes('dsh-telegram-settings'))
  assert.equal(mounted.find('h3').children.join(''), '扫码登录')
  assert.equal(secretField(mounted, 'plugin-config-telegram-api-id').label, 'api_id')
  assert.equal(secretField(mounted, 'plugin-config-telegram-api-hash').label, 'api_hash')
})

test('the summary states whether the application pair is configured', async () => {
  const unset = mountRowPage({ view: 'summary', credentials: createCredentials({ configured: false }) })
  await unset.mounted.settle()
  assert.deepEqual(unset.mounted.texts(), ['未配置 API 凭据'])

  const set = mountRowPage({ view: 'summary', credentials: createCredentials({ configured: true }) })
  await set.mounted.settle()
  assert.deepEqual(set.mounted.texts(), ['已配置 api_id / api_hash'])
})

test('the summary renders the credential one-liner alone', async () => {
  const { mounted } = mountRowPage({ view: 'summary' })
  await mounted.settle()
  assert.deepEqual(mounted.nodes().map(node => (typeof node === 'string' ? 'text' : node.type)), ['span'])
  assert.equal(mounted.findAll('button').length, 0)
  assert.equal(mounted.findAll('field').length, 0)
})

test('saving writes api_id then api_hash and reports the new pair', async () => {
  const credentials = createCredentials({ configured: false })
  const { fetch } = fakeFetch(() => statusAnswer({ state: 'idle' }))
  const { mounted } = mountRowPage({ credentials, globals: { fetch } })
  await mounted.settle()

  secretField(mounted, 'plugin-config-telegram-api-id').edit('1234567')
  secretField(mounted, 'plugin-config-telegram-api-hash').edit('0123456789abcdef0123456789abcdef')
  button(mounted, '保存到 DSH 凭据').click()
  await mounted.settle()

  assert.deepEqual(credentials.writes, [
    { ref: 'TG_API_ID', value: '1234567' },
    { ref: 'TG_API_HASH', value: '0123456789abcdef0123456789abcdef' },
  ])
  assert.deepEqual(credentials.describes[0], ['TG_API_ID', 'TG_API_HASH'])
  assert.equal(credentials.describes.length, 2)
  assert.deepEqual(paragraphs(mounted, 'dsh-telegram-cred-ok'), ['已保存，连接会使用新的凭据。'])
  assert.deepEqual(secretField(mounted, 'plugin-config-telegram-api-id').text, '')
})

test('an invalid api_id or api_hash reaches neither the store nor the other field', async () => {
  const credentials = createCredentials()
  const { fetch } = fakeFetch(() => statusAnswer({ state: 'idle' }))
  const { mounted } = mountRowPage({ credentials, globals: { fetch } })
  await mounted.settle()

  secretField(mounted, 'plugin-config-telegram-api-id').edit('1234')
  secretField(mounted, 'plugin-config-telegram-api-hash').edit('0123456789abcdef0123456789abcdef')
  button(mounted, '保存到 DSH 凭据').click()
  await mounted.settle()
  assert.deepEqual(credentials.writes, [])
  assert.deepEqual(paragraphs(mounted, 'dsh-telegram-cred-error'), ['api_id 应该是 5–10 位数字。'])

  secretField(mounted, 'plugin-config-telegram-api-id').edit('1234567')
  secretField(mounted, 'plugin-config-telegram-api-hash').edit('not-a-hash')
  button(mounted, '保存到 DSH 凭据').click()
  await mounted.settle()
  assert.deepEqual(credentials.writes, [])
  assert.deepEqual(paragraphs(mounted, 'dsh-telegram-cred-error'), ['api_hash 应该是 32 位十六进制字符。'])
})

test('a refused write reports the refusal and keeps the staged values', async () => {
  const credentials = createCredentials({ refuse: { message: '凭据存储只读' } })
  const { fetch } = fakeFetch(() => statusAnswer({ state: 'idle' }))
  const { mounted } = mountRowPage({ credentials, globals: { fetch } })
  await mounted.settle()

  secretField(mounted, 'plugin-config-telegram-api-id').edit('1234567')
  secretField(mounted, 'plugin-config-telegram-api-hash').edit('0123456789abcdef0123456789abcdef')
  button(mounted, '保存到 DSH 凭据').click()
  await mounted.settle()

  // The refusal stopped the write, so api_hash was never attempted.
  assert.deepEqual(credentials.writes, [{ ref: 'TG_API_ID', value: '1234567' }])
  assert.deepEqual(paragraphs(mounted, 'dsh-telegram-cred-error'), ['保存失败：凭据存储只读'])
  assert.equal(secretField(mounted, 'plugin-config-telegram-api-id').text, '1234567')
})

test('a read-only store offers no fields and says so', async () => {
  const { fetch } = fakeFetch(() => statusAnswer({ state: 'idle' }))
  const { mounted } = mountRowPage({
    credentials: createCredentials({ writable: false }),
    globals: { fetch },
  })
  await mounted.settle()

  assert.deepEqual(secretFields(mounted), [])
  assert.deepEqual(paragraphs(mounted, 'dsh-telegram-cred-state')[0], '当前凭据存储只读，无法在这里保存。')
})

test('a credential change on another surface re-reads the stored state', async () => {
  const credentials = createCredentials({ configured: false })
  const { mounted } = mountRowPage({ view: 'summary', credentials })
  await mounted.settle()
  assert.deepEqual(mounted.texts(), ['未配置 API 凭据'])

  credentials.store({ configured: true })
  credentials.notify('TG_API_ID')
  await mounted.settle()
  assert.deepEqual(mounted.texts(), ['已配置 api_id / api_hash'])
  assert.equal(credentials.describes.length, 2)
})

test('the sign-in panel starts an attempt at the host route and draws the fresh code', async () => {
  const { fetch, calls } = fakeFetch(call => statusAnswer(
    call.init?.method === 'POST' ? QR_STATUS : { state: 'idle' },
  ))
  const intervals: { ms: number; callback: () => void }[] = []
  const { mounted } = mountRowPage({
    globals: {
      fetch,
      setInterval: (callback: () => void, ms: number) => {
        intervals.push({ ms, callback })
        return intervals.length
      },
      clearInterval: () => {},
    },
  })
  await mounted.settle()

  assert.equal(calls[0].input, LOGIN_PATH)
  assert.equal(calls[0].init?.method, undefined)
  assert.equal(calls[0].init?.credentials, 'same-origin')

  button(mounted, '开始扫码').click()
  await mounted.settle()

  assert.equal(calls[1].input, LOGIN_PATH)
  assert.equal(calls[1].init?.method, 'POST')
  assert.equal(calls[1].init?.credentials, 'same-origin')
  assert.deepEqual(posted(calls[1]), { action: 'start' })

  assert.deepEqual(image(mounted), { src: `${LOGIN_PATH}/qr.svg?v=1`, alt: '扫码登录' })
  assert.equal(intervals[0]?.ms, 2000)
  assert.equal(button(mounted, '取消').disabled, false)
})

test('the panel polls while an attempt runs and stops once it settles', async () => {
  const { fetch, calls } = fakeFetch(() => statusAnswer(QR_STATUS))
  const intervals: { ms: number; callback: () => void }[] = []
  const cleared: unknown[] = []
  const { mounted } = mountRowPage({
    globals: {
      fetch,
      setInterval: (callback: () => void, ms: number) => {
        intervals.push({ ms, callback })
        return intervals.length
      },
      clearInterval: (handle: unknown) => { cleared.push(handle) },
    },
  })
  await mounted.settle()

  assert.equal(intervals.length, 1)
  intervals[0]?.callback()
  await mounted.settle()
  assert.equal(calls.length, 2)
  assert.deepEqual(cleared, [])
})

test('the panel submits the two-step password and drops the draft', async () => {
  const { fetch, calls } = fakeFetch(call => statusAnswer(
    call.init?.body === undefined ? { state: 'password_required', hint: '出生的城市' } : { state: 'verifying' },
  ))
  const intervals: { callback: () => void }[] = []
  const { mounted } = mountRowPage({
    globals: {
      fetch,
      setInterval: (callback: () => void) => {
        intervals.push({ callback })
        return intervals.length
      },
      clearInterval: () => {},
    },
  })
  await mounted.settle()

  assert.ok(mounted.texts().includes('这个账号有两步验证密码：'))
  assert.ok(mounted.texts().includes('提示：出生的城市'))
  secretField(mounted, 'plugin-config-telegram-2fa').edit('hunter2')
  button(mounted, '提交').click()
  await mounted.settle()
  assert.deepEqual(posted(calls[1]), { action: 'password', password: 'hunter2' })
  // While the two-step check runs the control is gone, so nothing can resubmit.
  assert.deepEqual(secretFields(mounted).filter(entry => entry.id === 'plugin-config-telegram-2fa'), [])

  // A later poll that asks for the password again starts from an empty draft.
  const poll = intervals.at(-1)?.callback
  assert.ok(poll, 'the panel polls while the attempt verifies')
  poll()
  await mounted.settle()
  assert.equal(secretField(mounted, 'plugin-config-telegram-2fa').text, '')
})

test('the panel reports an absent plugin or a failed attempt', async () => {
  const absent = mountRowPage({ globals: { fetch: async () => { throw new Error('offline') } } })
  await absent.mounted.settle()
  assert.ok(absent.mounted.texts().includes('登录失败'))
  assert.equal(absent.mounted.findAll('img').length, 0)

  const failed = mountRowPage({
    globals: { fetch: fakeFetch(() => statusAnswer({ state: 'failed', error: '二维码已过期' })).fetch },
  })
  await failed.mounted.settle()
  assert.deepEqual(paragraphs(failed.mounted, 'dsh-telegram-cred-error'), ['二维码已过期'])
})

test('an authorized attempt names the signed-in account', async () => {
  const { fetch } = fakeFetch(() => statusAnswer({
    state: 'authorized',
    me: { id: 42, username: 'probe_user', name: 'Probe User' },
  }))
  const { mounted } = mountRowPage({ globals: { fetch } })
  await mounted.settle()
  assert.deepEqual(paragraphs(mounted, 'dsh-telegram-cred-ok'), ['已登录：Probe User (@probe_user)'])
})

test('the settings entry opens the React settings panel with official controls and closes it', async () => {
  const fetch = async (input: string): Promise<FetchAnswer> => {
    if (input.includes('/telegram-userbot/settings/state')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          loggedIn: true,
          account: '4242',
          config: {
            hasApiHash: true,
            richMessages: 'auto',
            debug: false,
            projectDir: '/srv/dsh',
            logFile: '/srv/dsh/telegram.log',
            sources: [{
              id: 'team',
              chats: ['-1001234567890'],
              users: ['42'],
              writable: true,
              store: 'addressed',
              dispatch: { agentPreset: 'chat-reply', provider: 'command-code', model: 'deepseek/deepseek-v4.1-flash', cwd: '/srv/dsh/im', delivery: 'steer' },
            }],
          },
        }),
      }
    }
    if (input.includes('/telegram-userbot/settings/options')) {
      return {
        ok: true,
        status: 200,
        json: async () => input.includes('provider=')
          ? { models: [{ value: 'deepseek/deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash · deepseek/deepseek-v4.1-flash' }] }
          : {
            presets: [{ value: 'chat-reply', label: '聊天回复 · chat-reply' }, { value: 'standard', label: 'standard' }],
            providers: [{ value: 'command-code', label: 'Command Code · command-code' }],
          },
      }
    }
    if (input.includes('/telegram-userbot/settings/search')) return { ok: true, status: 200, json: async () => ({ entries: [] }) }
    return statusAnswer({ state: 'idle' })
  }
  const { mounted } = mountRowPage({ globals: { fetch } })
  await mounted.settle()
  assert.equal(mounted.findAll('iframe').length, 0)

  button(mounted, '打开设置页').click()
  await mounted.settle()
  assert.ok(mounted.findAll('div').some(node => node.props.className === 'dsh-telegram-settings-modal'))
  assert.ok(mounted.findAll('div').some(node => String(node.props.className).includes('dsh-telegram-settings-view')))
  const triggers = mounted.findAll('button').filter(node => node.props['aria-haspopup'] === 'menu')
  assert.ok(triggers.length >= 4)
  assert.ok(mounted.findAll('input').length >= 4)
  const switches = mounted.findAll('button').filter(node => node.props.role === 'switch')
  assert.ok(switches.length >= 2)
  assert.ok(mounted.texts().join(' ').includes('准入规则'))
  assert.equal(button(mounted, '保存更改').disabled, true)

  button(mounted, '关闭').click()
  await mounted.settle()
  assert.equal(mounted.findAll('button').filter(node => node.props['aria-haspopup'] === 'menu').length, 0)
})

test('an English page renders the English copy', async () => {
  const { mounted } = mountRowPage({
    locale: 'en-US',
    view: 'summary',
    credentials: createCredentials({ configured: false }),
  })
  await mounted.settle()
  assert.deepEqual(mounted.texts(), ['API credentials missing'])
})
