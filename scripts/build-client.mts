/**
 * Bundle the browser half into `lib/client.js`.
 *
 * `lib/client.js` is not a tsc artifact: DSH evaluates it as a script, so the file must register
 * itself through `window.__ModuleLoader__.load({ id, factory, meta })` and take React and the UI
 * primitives from the loader's `require`. The wrapper is emitted as the banner and footer of the
 * CJS build of `src/client/index.ts`; both externals stay outside the bundle.
 *
 * @module dsh-im-telegram-userbot/scripts/build-client
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { build } from 'tsdown'

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { name: string }
const settingsCss = readFileSync(new URL('../src/client/settings.css', import.meta.url), 'utf8')

/** Specifiers the loader resolves; they must never be inlined into the bundle. */
const EXTERNAL = ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives/client']

/** Opens the registration wrapper around the CJS body of `src/client/index.ts`. */
const BANNER = `window.__ModuleLoader__.load({ id: ${JSON.stringify(manifest.name)}, factory: (require) => {\nconst module = { exports: {} };\nconst exports = module.exports;`

/** Closes the wrapper, handing the factory's exports to the loader. */
const FOOTER = `return module.exports;
}, meta: () => ({ stylesheets: { 'settings.css': { text: () => ${JSON.stringify(settingsCss)} } } }) })`

await build({
  entry: { client: 'src/client/index.ts' },
  outDir: 'lib',
  format: 'cjs',
  platform: 'browser',
  target: 'es2022',
  deps: { neverBundle: EXTERNAL },
  dts: false,
  clean: false,
  banner: BANNER,
  footer: FOOTER,
  outExtensions: () => ({ js: '.js' }),
})

// Bundlers emit no trailing newline, and every file in this repository ends with exactly one.
const bundle = new URL('../lib/client.js', import.meta.url)
const emitted = readFileSync(bundle, 'utf8')
const terminated = `${emitted.trimEnd()}\n`
if (terminated !== emitted) writeFileSync(bundle, terminated)
